import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PgStore } from '../storage/pg-store';
import type { PaymentRecord } from '../wallet/wallet.types';
import { PaystackService } from '../wallet/paystack.service';
import {
  DEFAULT_SUBSCRIPTION_PLANS,
  SUBSCRIPTION_PLANS_HIDDEN_KEY,
  SUBSCRIPTION_PLANS_KEY,
  normalizeSubscriptionPlans,
} from './subscription.plans';
import {
  DAY_MS,
  daysLeft,
  hoursLeft,
  reminderLevel,
  reminderOffsetMs,
  subscriptionWindow,
} from './subscription.math';
import type {
  DriverPayMode,
  DriverSubscriptionRecord,
  DriverSubscriptionRow,
  SubscriptionPaymentMeta,
  SubscriptionPlan,
  SubscriptionSnapshot,
} from './subscription.types';

const PAYMENT_PURPOSE = 'driver_subscription';
const DEFAULT_COMMISSION_PERCENT = 10;
const COMMISSION_PERCENT_KEY = 'driver_commission_percent';

type WebhookEvent = {
  event?: string;
  data?: Record<string, unknown>;
};

type PlanPatch = {
  name?: string;
  price?: number;
  days?: number;
  perk?: string;
  active?: boolean;
};

/**
 * Driver access passes. One active period per driver; a renewal stacks onto the
 * remaining time. Going online is refused without an active period and the
 * scheduler warns at 3 days, 24 hours and 1 hour, then closes the gate.
 */
@Injectable()
export class SubscriptionsService {
  private readonly log = new Logger(SubscriptionsService.name);

  constructor(
    private readonly store: PgStore,
    private readonly paystack: PaystackService,
  ) {}

  // ---------------------------------------------------------------- plans

  async plans(includeInactive = false): Promise<SubscriptionPlan[]> {
    const raw = await this.store.getKv(SUBSCRIPTION_PLANS_KEY);
    let parsed: unknown = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    let plans = normalizeSubscriptionPlans(parsed);
    // One-time hide of all plans on databases that already store active plans.
    // Admins can turn plans back on in the desk afterwards.
    const hiddenFlag = await this.store.getKv(SUBSCRIPTION_PLANS_HIDDEN_KEY);
    if (!hiddenFlag) {
      plans = plans.map((plan) => ({ ...plan, active: false }));
      await this.store.setKv(SUBSCRIPTION_PLANS_KEY, JSON.stringify(plans));
      await this.store.setKv(SUBSCRIPTION_PLANS_HIDDEN_KEY, '1');
    } else if (!raw) {
      await this.store.setKv(
        SUBSCRIPTION_PLANS_KEY,
        JSON.stringify(DEFAULT_SUBSCRIPTION_PLANS),
      );
    }
    return includeInactive ? plans : plans.filter((plan) => plan.active);
  }

  async updatePlan(id: string, patch: PlanPatch): Promise<SubscriptionPlan[]> {
    const plans = await this.plans(true);
    const current = plans.find((plan) => plan.id === id);
    if (!current) throw new NotFoundException('Subscription plan not found.');

    const name = patch.name?.trim();
    const perk = patch.perk?.trim();
    const next: SubscriptionPlan = {
      ...current,
      ...(name !== undefined ? { name } : {}),
      ...(patch.price !== undefined
        ? { price: Math.round(patch.price) }
        : {}),
      ...(patch.days !== undefined ? { days: Math.round(patch.days) } : {}),
      ...(perk !== undefined ? { perk } : {}),
      ...(patch.active !== undefined ? { active: Boolean(patch.active) } : {}),
    };
    if (!next.name) throw new BadRequestException('Plan needs a name.');
    if (!Number.isFinite(next.price) || next.price < 100) {
      throw new BadRequestException('Plan price must be at least ₦100.');
    }
    if (!Number.isFinite(next.days) || next.days < 1 || next.days > 3650) {
      throw new BadRequestException('Plan length must be between 1 and 3650 days.');
    }

    const saved = plans.map((plan) => (plan.id === id ? next : plan));
    await this.store.setKv(SUBSCRIPTION_PLANS_KEY, JSON.stringify(saved));
    return saved;
  }

  // -------------------------------------------------------------- driver

  async me(driverId: string) {
    const [plans, record, user] = await Promise.all([
      this.plans(),
      this.store.getLatestDriverSubscription(driverId),
      this.store.findUserById(driverId),
    ]);
    const percent = await this.resolveCommissionPercent(user?.commissionPercent);
    return {
      ...this.describe(record, plans, Date.now(), user?.payMode ?? 'none', percent),
      plans,
    };
  }

  private async resolveCommissionPercent(override: number | null | undefined) {
    if (typeof override === 'number' && Number.isFinite(override)) {
      return Math.max(0, Math.min(100, Math.round(override)));
    }
    return this.globalCommissionPercent();
  }

  async globalCommissionPercent(): Promise<number> {
    const raw = await this.store.getKv(COMMISSION_PERCENT_KEY);
    const n = raw === null ? NaN : Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_COMMISSION_PERCENT;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  async setGlobalCommissionPercent(percent: number): Promise<number> {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    await this.store.setKv(COMMISSION_PERCENT_KEY, String(value));
    return value;
  }

  async setDriverCommissionPercent(
    driverId: string,
    percent: number | null,
  ): Promise<number | null> {
    const user = await this.store.findUserById(driverId);
    if (!user || user.role !== 'driver') {
      throw new NotFoundException('Driver not found.');
    }
    const value =
      percent === null
        ? null
        : Math.max(0, Math.min(100, Math.round(percent)));
    await this.store.setDriverCommissionPercent(driverId, value);
    return value;
  }

  private describe(
    record: DriverSubscriptionRecord | null,
    plans: SubscriptionPlan[],
    now: number,
    payMode: DriverPayMode = 'none',
    commissionPercent = DEFAULT_COMMISSION_PERCENT,
  ): SubscriptionSnapshot {
    const paidActive = Boolean(
      record && record.status === 'active' && record.expiresAt > now,
    );
    // Pay as you go is the default. A driver without a live paid plan is on
    // the commission plan, so there is no "choose a plan" or "plan ended"
    // block. A live paid plan still wins.
    const commissionActive = !paidActive;
    const active = paidActive || commissionActive;
    const status: SubscriptionSnapshot['status'] = active
      ? 'active'
      : !record
        ? 'none'
        : record.status === 'cancelled'
          ? 'cancelled'
          : 'expired';

    if (commissionActive) {
      return {
        active: true,
        status: 'active',
        planId: 'p_commission',
        planName: 'Pay as you go',
        price: 0,
        startedAt: null,
        expiresAt: null,
        daysLeft: 0,
        hoursLeft: 0,
        commissionPercent,
        payMode: 'commission',
        reminder: null,
        subscription: null,
      };
    }
    const planName =
      record?.planName ||
      plans.find((plan) => plan.id === record?.planId)?.name ||
      null;
    const leftDays = record ? daysLeft(record.expiresAt, now) : 0;
    const leftHours = record ? hoursLeft(record.expiresAt, now) : 0;

    let reminder: SubscriptionSnapshot['reminder'] = null;
    if (!active) {
      reminder = {
        level: status === 'none' ? 'none' : 'expired',
        message:
          status === 'none'
            ? 'Choose a subscription plan to go online.'
            : `Your ${planName || 'driver'} plan has ended. Renew to go back online.`,
      };
    } else if (leftHours <= 1) {
      reminder = {
        level: '1h',
        message: `Your ${planName} plan ends in ${Math.max(1, Math.ceil((record!.expiresAt - now) / 60_000))} min. Renew to stay online.`,
      };
    } else if (leftHours <= 24) {
      reminder = {
        level: '24h',
        message: `Your ${planName} plan ends in ${leftHours} hours. Renew to stay online.`,
      };
    } else if (leftDays <= 3) {
      reminder = {
        level: '3d',
        message: `Your ${planName} plan ends in ${leftDays} days. Renew to stay online.`,
      };
    }

    return {
      active,
      status,
      planId: record?.planId ?? null,
      planName,
      price: record?.price ?? null,
      startedAt: record?.startedAt ?? null,
      expiresAt: record?.expiresAt ?? null,
      daysLeft: leftDays,
      hoursLeft: leftHours,
      commissionPercent: 0,
      payMode: paidActive ? 'subscription' : payMode,
      reminder,
      subscription: record
        ? {
            id: record.id,
            status: record.status,
            startedAt: record.startedAt,
            expiresAt: record.expiresAt,
            paymentMethod: record.paymentMethod,
            note: record.note,
          }
        : null,
    };
  }

  /** Called by the driver API before presence is announced. */
  async assertCanGoOnline(driverId: string) {
    const snapshot = await this.me(driverId);
    if (snapshot.active) return snapshot;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'subscription_required',
      message:
        snapshot.status === 'none'
          ? 'Choose a paid plan or switch to 10% commission to go online.'
          : 'Your plan has ended. Renew it or switch to 10% commission to go online.',
      subscription: snapshot.subscription,
    });
  }

  /** Switch to the no-upfront-fee 10%-per-trip access mode. */
  async chooseCommission(driverId: string) {
    const user = await this.store.findUserById(driverId);
    if (!user || user.role !== 'driver') {
      throw new NotFoundException('Driver not found.');
    }
    if (user.status !== 'active') {
      throw new BadRequestException(
        'Your driver account must be approved before you can go online.',
      );
    }
    const current = await this.me(driverId);
    if (current.active && current.payMode === 'subscription') {
      throw new BadRequestException(
        'You already have an active paid plan. 10% commission can start after it ends.',
      );
    }
    await this.store.setDriverPayMode(driverId, 'commission');
    return this.me(driverId);
  }

  async checkout(driverId: string, planId: string) {
    const user = await this.store.findUserById(driverId);
    if (!user || user.role !== 'driver') {
      throw new NotFoundException('Driver not found.');
    }
    if (user.status !== 'active') {
      throw new BadRequestException(
        'Your driver account must be approved before you can subscribe.',
      );
    }
    const email = (user.email || '').trim();
    if (!email) {
      throw new BadRequestException(
        'Add an email address to your profile before paying for a plan.',
      );
    }

    const plans = await this.plans();
    const plan = plans.find((item) => item.id === planId);
    if (!plan) {
      throw new BadRequestException('That subscription plan is not on sale.');
    }

    const reference = `rrs_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const meta: SubscriptionPaymentMeta = {
      purpose: PAYMENT_PURPOSE,
      driverId,
      planId: plan.id,
      planName: plan.name,
      days: plan.days,
      price: plan.price,
    };
    await this.store.upsertPayment({
      id: `pay_${now.toString(36)}${randomBytes(3).toString('hex')}`,
      rideId: null,
      userId: driverId,
      method: 'card',
      provider: 'paystack',
      providerRef: reference,
      amount: plan.price,
      status: 'pending',
      raw: meta,
      createdAt: now,
      updatedAt: now,
    });

    const init = await this.paystack.initialize({
      email,
      amount: plan.price,
      reference,
      metadata: {
        purpose: PAYMENT_PURPOSE,
        driverId,
        planId: plan.id,
      },
    });

    return {
      reference: init.reference || reference,
      authorizationUrl: init.authorization_url,
      amount: plan.price,
      plan,
    };
  }

  async confirmCheckout(driverId: string, reference: string) {
    const payment = await this.store.getPaymentByRef(reference);
    const meta = payment ? this.metaOf(payment) : null;
    if (!payment || payment.userId !== driverId || !meta) {
      throw new NotFoundException('Subscription payment not found.');
    }
    if (payment.status === 'succeeded' && meta.subscriptionId) {
      return this.me(driverId);
    }

    const verified = await this.paystack.verify(reference);
    if (verified.status !== 'success') {
      throw new BadRequestException(
        'That payment has not completed yet. Finish it in Paystack, then try again.',
      );
    }
    const credited = Math.round(verified.amountKobo / 100);
    if (credited !== payment.amount) {
      this.log.warn(
        `subscription amount mismatch ${reference}: expected ${payment.amount}, got ${credited}`,
      );
      throw new BadRequestException(
        'Payment amount did not match this subscription.',
      );
    }

    await this.activate(meta, payment, verified.channel || 'card', verified.raw);
    return this.me(driverId);
  }

  /** Called from the signed Paystack webhook. */
  async handleWebhook(event: WebhookEvent) {
    if (event.event !== 'charge.success' || !event.data) return;
    const reference = String(event.data.reference || '');
    if (!reference) return;
    const payment = await this.store.getPaymentByRef(reference);
    const meta = payment ? this.metaOf(payment) : null;
    if (!payment || !meta) return;
    if (payment.status === 'succeeded' && meta.subscriptionId) return;

    const kobo = Number(event.data.amount);
    if (!Number.isFinite(kobo) || Math.round(kobo / 100) !== payment.amount) {
      this.log.warn(
        `webhook subscription amount mismatch ${reference}: expected ${payment.amount}, got ${kobo}`,
      );
      return;
    }
    await this.activate(
      meta,
      payment,
      String(event.data.channel || 'card'),
      event.data,
    );
    this.log.log(`driver subscription settled by webhook: ${reference}`);
  }

  private metaOf(payment: PaymentRecord): SubscriptionPaymentMeta | null {
    const raw = payment.raw || {};
    if (raw.purpose !== PAYMENT_PURPOSE) return null;
    const driverId = typeof raw.driverId === 'string' ? raw.driverId : '';
    const planId = typeof raw.planId === 'string' ? raw.planId : '';
    const days = Number(raw.days);
    const price = Number(raw.price);
    if (
      !driverId ||
      !planId ||
      !Number.isFinite(days) ||
      days <= 0 ||
      !Number.isFinite(price) ||
      price < 0
    ) {
      return null;
    }
    return {
      purpose: PAYMENT_PURPOSE,
      driverId,
      planId,
      planName: typeof raw.planName === 'string' ? raw.planName : planId,
      days,
      price,
      subscriptionId:
        typeof raw.subscriptionId === 'string'
          ? raw.subscriptionId
          : undefined,
    };
  }

  private async activate(
    meta: SubscriptionPaymentMeta,
    payment: PaymentRecord,
    channel: string,
    gateway: Record<string, unknown>,
  ) {
    const now = Date.now();
    const latest = await this.store.getLatestDriverSubscription(meta.driverId);
    const currentExpiry =
      latest && latest.status === 'active' && latest.expiresAt > now
        ? latest.expiresAt
        : null;
    const { expiresAt } = subscriptionWindow(now, currentExpiry, meta.days);
    const row: DriverSubscriptionRecord = {
      id: `sub_${now.toString(36)}${randomBytes(3).toString('hex')}`,
      driverId: meta.driverId,
      planId: meta.planId,
      planName: meta.planName,
      price: meta.price,
      status: 'active',
      startedAt: now,
      expiresAt,
      paymentRef: payment.providerRef,
      paymentMethod: 'paystack',
      note: null,
      createdAt: now,
      updatedAt: now,
    };

    const settled = await this.store.settleSubscriptionPeriod({
      paymentId: payment.id,
      paymentRaw: {
        ...payment.raw,
        subscriptionId: row.id,
        channel,
        gateway,
      },
      row,
    });
    // A paid period takes over from pay-as-you-go access.
    await this.store.setDriverPayMode(meta.driverId, 'subscription');
    if (!settled) {
      // The app confirm or the webhook already settled this reference.
      return this.store.getLatestDriverSubscription(meta.driverId);
    }
    await this.store.cancelSubscriptionReminders(meta.driverId);
    return row;
  }

  // --------------------------------------------------------------- admin

  async listForAdmin(opts: { status?: string; q?: string } = {}) {
    const [all, plans, driversWithoutPlan, drivers, commissionPercent] = await Promise.all([
      this.store.listDriverSubscriptions({ limit: 500 }),
      this.plans(true),
      this.store.countDriversWithoutActiveSubscription(Date.now()),
      this.store.listDriverAccounts(),
      this.globalCommissionPercent(),
    ]);
    const now = Date.now();
    const decorated = all.map((row) => ({
      ...row,
      effectiveStatus:
        row.status === 'active'
          ? row.expiresAt > now
            ? ('active' as const)
            : ('expired' as const)
          : row.status,
      daysLeft: daysLeft(row.expiresAt, now),
      planPrice:
        plans.find((plan) => plan.id === row.planId)?.price ?? row.price,
    }));

    // One row per driver for the headline counts: rows are newest first.
    const latestByDriver = new Map<string, (typeof decorated)[number]>();
    for (const row of decorated) {
      if (!latestByDriver.has(row.driverId)) {
        latestByDriver.set(row.driverId, row);
      }
    }
    const latest = [...latestByDriver.values()];
    const active = latest.filter((row) => row.effectiveStatus === 'active');
    const commission = drivers.filter(
      (driver) =>
        driver.payMode === 'commission' && driver.status === 'active',
    ).length;
    const summary = {
      active: active.length,
      commission,
      expiringSoon: active.filter((row) => row.expiresAt <= now + 7 * DAY_MS)
        .length,
      expired: latest.filter((row) => row.effectiveStatus === 'expired').length,
      cancelled: latest.filter(
        (row) => row.effectiveStatus === 'cancelled',
      ).length,
      driversWithoutPlan,
      collected30d: decorated
        .filter(
          (row) =>
            row.paymentMethod === 'paystack' &&
            row.createdAt >= now - 30 * DAY_MS,
        )
        .reduce((sum, row) => sum + Math.max(0, row.price), 0),
    };

    const q = opts.q?.trim().toLowerCase();
    const status = opts.status?.trim().toLowerCase();
    const subscriptions = decorated
      .filter((row) => {
        if (status && status !== 'all' && row.effectiveStatus !== status) {
          return false;
        }
        if (!q) return true;
        return (
          row.driverName.toLowerCase().includes(q) ||
          row.phone.toLowerCase().includes(q) ||
          (row.publicCode || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 250);

    return { summary, plans, subscriptions, drivers, commissionPercent };
  }

  async grant(
    driverId: string,
    body: { planId: string; days?: number; note?: string; comp?: boolean },
  ) {
    const user = await this.store.findUserById(driverId);
    if (!user || user.role !== 'driver') {
      throw new NotFoundException('Driver not found.');
    }
    const plans = await this.plans(true);
    const plan = plans.find((item) => item.id === body.planId);
    if (!plan) throw new BadRequestException('Unknown subscription plan.');
    const days = Math.round(body.days ?? plan.days);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      throw new BadRequestException('Length must be between 1 and 3650 days.');
    }

    const now = Date.now();
    const latest = await this.store.getLatestDriverSubscription(driverId);
    const currentExpiry =
      latest && latest.status === 'active' && latest.expiresAt > now
        ? latest.expiresAt
        : null;
    const { expiresAt } = subscriptionWindow(now, currentExpiry, days);
    const row: DriverSubscriptionRecord = {
      id: `sub_${now.toString(36)}${randomBytes(3).toString('hex')}`,
      driverId,
      planId: plan.id,
      planName: plan.name,
      price: body.comp ? 0 : plan.price,
      status: 'active',
      startedAt: now,
      expiresAt,
      paymentRef: null,
      paymentMethod: body.comp ? 'comp' : 'manual',
      note: body.note?.trim() || null,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.replaceActiveDriverSubscription(row);
    await this.store.setDriverPayMode(driverId, 'subscription');
    await this.store.cancelSubscriptionReminders(driverId);
    return this.me(driverId);
  }

  async cancel(driverId: string) {
    await this.store.cancelActiveDriverSubscriptions(driverId, Date.now());
    await this.store.cancelSubscriptionReminders(driverId);
    await this.store.setDriverPayMode(driverId, 'none');
    await this.store.forceDriverOffline(driverId);
    return this.me(driverId);
  }

  // ------------------------------------------------------------- scheduler

  /**
   * Runs on the scheduler tick: closes lapsed periods, takes unpaid drivers off
   * the board, and queues the 3-day / 24-hour / 1-hour / ended reminders once.
   */
  async tick(now = Date.now()) {
    const expired = await this.store.expireDriverSubscriptions(now);
    for (const row of expired) {
      await this.store.saveReminderOnce({
        id: `sub_expired_${row.id}`,
        kind: 'sub_expired',
        userId: row.driverId,
        fireAt: now + 5_000,
        payload: {
          subscriptionId: row.id,
          planName: row.planName,
          expiresAt: row.expiresAt,
        },
      });
      // An old paid period ending must not cut a driver who is already on the
      // 10%-commission access mode.
      const user = await this.store.findUserById(row.driverId);
      if (user?.payMode !== 'commission') {
        await this.store.forceDriverOffline(row.driverId);
      }
    }

    const active = await this.store.listActiveSubscriptionsExpiring(
      now,
      now + 3 * DAY_MS + 1_000,
    );
    for (const row of active) {
      const level = reminderLevel(row.expiresAt, now);
      if (!level || level === 'expired') continue;
      const offset = reminderOffsetMs(level);
      await this.store.saveReminderOnce({
        id: `sub_${level}_${row.id}`,
        kind: `sub_${level}`,
        userId: row.driverId,
        // A server restart must not replay an old reminder as a burst.
        fireAt: Math.max(now + 5_000, row.expiresAt - offset),
        payload: {
          subscriptionId: row.id,
          planName: row.planName,
          expiresAt: row.expiresAt,
        },
      });
    }

    // Backfill: every approved driver gets pay-as-you-go access by default, so
    // a freshly approved driver can go online without picking a plan first.
    const accounts = await this.store.listDriverAccounts();
    for (const account of accounts) {
      if (account.status !== 'active' || account.payMode !== 'none') continue;
      try {
        await this.chooseCommission(account.id);
      } catch {
        // Driver already holds a live paid plan or is not eligible; skip.
      }
    }

    // Drivers who were already online before this system shipped, or whose
    // period lapsed while the process was down, lose dispatch immediately.
    const stranded = await this.store.listOnlineDriverIdsWithoutSubscription(now);
    for (const driverId of stranded) {
      await this.store.forceDriverOffline(driverId);
    }
  }

  /** Used by dispatch to give paid plans the first 5 seconds of an offer. */
  async paidDriverIds(driverIds: string[], now = Date.now()) {
    return this.store.listActivePaidDriverIds(driverIds, now);
  }

  async history(driverId: string, limit = 20): Promise<DriverSubscriptionRow[]> {
    return this.store.listDriverSubscriptions({ driverId, limit });
  }
}
