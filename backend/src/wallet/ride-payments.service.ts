import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { DriverApplication, StoredUser } from '../storage/types';
import { PgStore } from '../storage/pg-store';
import {
  normalizeRide,
  type RidePaymentSettlement,
  type RideSession,
} from '../rides/ride.types';
import { LedgerService } from './ledger.service';
import { PaystackService } from './paystack.service';
import type { PaymentRecord } from './wallet.types';

type WebhookEvent = {
  event?: string;
  data?: Record<string, unknown>;
};

const RIDE_PAYMENT_PURPOSE = 'ride_payment';
/** Paystack subaccount default; ride transactions override it with a flat split. */
const SUBACCOUNT_DEFAULT_PERCENT = 10;
const BANK_CODE_RE = /^\d{3,6}$/;
const ACCOUNT_NUMBER_RE = /^\d{10}$/;
const SUBACCOUNT_RE = /^ACCT_[A-Za-z0-9]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** True when the driver has a Paystack subaccount for split payouts. */
export function hasPaystackSubaccount(
  bank: Record<string, unknown> | null | undefined,
): boolean {
  return SUBACCOUNT_RE.test(String(bank?.subaccountCode || '').trim());
}

type RidePaymentSnapshot = {
  purpose: typeof RIDE_PAYMENT_PURPOSE;
  rideId: string;
  customerId: string;
  driverId: string;
  driverName: string;
  subaccountCode: string;
  subaccountName: string;
  /** All amounts are integer naira. Paystack kobo is derived as needed. */
  amount: number;
  driverShare: number;
  platformShare: number;
  promoTopUp: number;
  authorizationUrl?: string;
};

function cleanEmail(value: unknown) {
  const email = String(value || '').trim();
  return EMAIL_RE.test(email) ? email : '';
}

function money(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/**
 * Per-trip Paystack Split settlement.
 *
 * Card / transfer rides are charged through Paystack Checkout with a dynamic
 * flat split: the driver's share goes straight to the driver's subaccount and
 * the platform keeps the rest. The app and webhook both verify the transaction
 * with Paystack before a ride is marked paid, and settlement is atomic so a
 * duplicate webhook or confirm call cannot settle twice.
 */
@Injectable()
export class RidePaymentsService {
  private readonly log = new Logger(RidePaymentsService.name);

  constructor(
    private readonly store: PgStore,
    private readonly paystack: PaystackService,
    private readonly ledger: LedgerService,
  ) {}

  // ------------------------------------------------ driver payout account

  private async defaultApplication(driverId: string): Promise<DriverApplication> {
    return (
      (await this.store.getDriverApplication(driverId)) || {
        userId: driverId,
        profile: {},
        identity: {},
        licence: {},
        vehicle: {},
        inspection: {},
        bank: {},
        emergency: {},
        status: 'draft',
        submittedAt: null,
        updatedAt: Date.now(),
      }
    );
  }

  /**
   * Resolve the driver's bank account with Paystack, then create or update the
   * driver's subaccount. Only the masked tail, bank code and subaccount code
   * are stored; the full account number is never persisted.
   */
  async setupDriverPayoutAccount(
    driverId: string,
    bankCodeRaw: string,
    accountNumberRaw: string,
  ) {
    const user = await this.store.findUserById(driverId);
    if (!user || user.role !== 'driver') {
      throw new NotFoundException('Driver not found.');
    }
    const bankCode = String(bankCodeRaw || '').trim();
    const accountNumber = String(accountNumberRaw || '').trim();
    if (!BANK_CODE_RE.test(bankCode)) {
      throw new BadRequestException('Choose a valid Nigerian bank.');
    }
    if (!ACCOUNT_NUMBER_RE.test(accountNumber)) {
      throw new BadRequestException(
        'Nigerian account numbers are 10 digits.',
      );
    }

    // Paystack rejects wrong bank/account combinations before any money moves.
    const accountName = await this.paystack.resolveAccount(
      accountNumber,
      bankCode,
    );
    if (!accountName) {
      throw new BadRequestException(
        'Paystack could not resolve that bank account.',
      );
    }

    const application = await this.defaultApplication(driverId);
    const currentBank = application.bank || {};
    const existingCode = String(currentBank.subaccountCode || '').trim();
    const businessName = [
      user.name,
      [user.firstName, user.lastName].filter(Boolean).join(' '),
      accountName,
      'Rapyd Ryd driver',
    ]
      .map((value) => String(value || '').trim())
      .find(Boolean) as string;
    const description = `Rapyd Ryd driver ${user.publicCode || driverId}`;
    const contact = {
      businessName,
      bankCode,
      accountNumber,
      percentageCharge: SUBACCOUNT_DEFAULT_PERCENT,
      description,
      email: cleanEmail(user.email) || undefined,
      phone: user.phone || undefined,
    };

    let subaccountCode = existingCode;
    let subaccountName = accountName;
    if (existingCode && SUBACCOUNT_RE.test(existingCode)) {
      const updated = await this.paystack.updateSubaccount(
        existingCode,
        contact,
      );
      subaccountCode = updated.subaccountCode;
      subaccountName = updated.accountName || accountName;
    } else {
      const created = await this.paystack.createSubaccount(contact);
      subaccountCode = created.subaccountCode;
      subaccountName = created.accountName || accountName;
    }

    const last4 = accountNumber.slice(-4);
    const bank = {
      ...currentBank,
      bankCode,
      maskedAccount: `•••• ${last4}`,
      accountLast4: last4,
      resolvedName: accountName,
      accountName: subaccountName,
      status: 'verified',
      failureReason: '',
      verifiedAt: Date.now(),
      payoutProvider: 'paystack',
      subaccountCode,
      subaccountName,
    };
    const next: DriverApplication = {
      ...application,
      bank,
      updatedAt: Date.now(),
    };
    await this.store.upsertDriverApplication(next);

    return {
      accountName,
      bankName: String(currentBank.bankName || currentBank.name || ''),
      maskedAccount: bank.maskedAccount,
      status: 'verified',
      payoutProvider: 'paystack',
      subaccountCode,
    };
  }

  /** True when the driver has a verified Paystack subaccount for split payouts. */
  async driverHasPayoutAccount(driverId: string): Promise<boolean> {
    const application = await this.store.getDriverApplication(driverId);
    return hasPaystackSubaccount(application?.bank);
  }

  /** Block accepting a card/transfer ride when no payout subaccount exists. */
  async assertDriverPayoutReady(driverId: string) {
    if (await this.driverHasPayoutAccount(driverId)) return;
    throw new BadRequestException(
      'This ride is paid by card. Verify your bank payout account before accepting it, or ask the rider to pay cash or wallet.',
    );
  }

  /** Driver must hold a Paystack subaccount before a card ride can be split. */
  private async driverSubaccount(driverId: string) {
    const [user, application] = await Promise.all([
      this.store.findUserById(driverId),
      this.store.getDriverApplication(driverId),
    ]);
    const bank = application?.bank || {};
    const subaccountCode = String(bank.subaccountCode || '').trim();
    if (!hasPaystackSubaccount(bank)) {
      throw new BadRequestException(
        'Your driver has not set up a verified payout account yet. Pay cash or wallet for this ride.',
      );
    }
    const subaccountName = String(
      bank.accountName ||
        bank.resolvedName ||
        bank.subaccountName ||
        user?.name ||
        'Driver',
    ).trim();
    return {
      user,
      subaccountCode,
      subaccountName: subaccountName || 'Driver',
    };
  }

  // ------------------------------------------------------- payment lifecycle

  private snapshotOf(payment: PaymentRecord): RidePaymentSnapshot | null {
    const raw = payment.raw || {};
    if (raw.purpose !== RIDE_PAYMENT_PURPOSE) return null;
    const rideId = String(raw.rideId || '');
    const customerId = String(raw.customerId || '');
    const driverId = String(raw.driverId || '');
    const subaccountCode = String(raw.subaccountCode || '');
    const amount = money(raw.amount);
    const driverShare = money(raw.driverShare);
    const platformShare = money(raw.platformShare);
    const promoTopUp = Math.max(0, money(raw.promoTopUp));
    if (
      !rideId ||
      !customerId ||
      !driverId ||
      !SUBACCOUNT_RE.test(subaccountCode) ||
      amount <= 0 ||
      driverShare <= 0 ||
      driverShare > amount ||
      platformShare !== amount - driverShare
    ) {
      return null;
    }
    return {
      purpose: RIDE_PAYMENT_PURPOSE,
      rideId,
      customerId,
      driverId,
      driverName: String(raw.driverName || 'Driver'),
      subaccountCode,
      subaccountName: String(raw.subaccountName || 'Driver'),
      amount,
      driverShare,
      platformShare,
      promoTopUp,
      authorizationUrl:
        typeof raw.authorizationUrl === 'string'
          ? raw.authorizationUrl
          : undefined,
    };
  }

  private canPayRide(ride: RideSession) {
    if (ride.status === 'completed') return true;
    return (
      ride.status === 'cancelled' &&
      ride.fare > 0 &&
      ride.settlementStatus === 'settled'
    );
  }

  private snapshotMatchesRide(
    snapshot: RidePaymentSnapshot,
    ride: RideSession,
  ) {
    const expectedPromoTopUp = Math.max(0, ride.earnings - ride.fare);
    const expectedDriverShare = Math.min(ride.earnings, ride.fare);
    return (
      snapshot.rideId === ride.id &&
      snapshot.customerId === ride.customerId &&
      snapshot.driverId === ride.driverId &&
      snapshot.amount === money(ride.fare) &&
      snapshot.driverShare === expectedDriverShare &&
      snapshot.promoTopUp === expectedPromoTopUp
    );
  }

  private async settleSummary(ride: RideSession) {
    const settlement = ride.paymentSettlement;
    if (!settlement) {
      throw new BadRequestException('Payment is not settled yet.');
    }
    if (settlement.promoTopUp > 0) {
      await this.ensurePromoTopUp(ride, settlement);
    }
    return {
      status: 'paid' as const,
      rideId: ride.id,
      reference: settlement.reference,
      amount: settlement.amount,
      driverShare: settlement.driverShare,
      platformShare: settlement.platformShare,
      promoTopUp: settlement.promoTopUp,
      paidAt: ride.paidAt,
      settlement,
    };
  }

  private async ensurePromoTopUp(
    ride: RideSession,
    settlement: RidePaymentSettlement,
  ) {
    if (settlement.promoTopUp <= 0 || !settlement.driverId) return;
    await this.ledger.post({
      userId: settlement.driverId,
      kind: 'promo_subsidy',
      direction: 'credit',
      amount: settlement.promoTopUp,
      rideId: ride.id,
      idempotencyKey: `ride_split_promo:${ride.id}`,
      meta: {
        provider: 'paystack',
        reference: settlement.reference,
        payment: 'card',
        note: 'Platform-funded promo shortfall for split-paid ride',
      },
    });
  }

  /**
   * Create or reuse a Paystack checkout for a completed card/transfer ride.
   * The amount and split come from the stored ride, never from the client.
   */
  async initRidePayment(rideId: string, customerId: string) {
    const ride = await this.store.getRide(rideId);
    if (!ride) throw new NotFoundException('Ride not found.');
    if (ride.customerId !== customerId) {
      throw new ForbiddenException('Not your ride.');
    }
    if (ride.payment !== 'card' && ride.payment !== 'transfer') {
      throw new BadRequestException(
        'This ride is not set to pay by card or bank transfer.',
      );
    }
    if (ride.paymentStatus === 'paid') {
      return { alreadyPaid: true, ...(await this.settleSummary(ride)) };
    }
    if (!this.canPayRide(ride)) {
      throw new BadRequestException(
        ride.status === 'cancelled'
          ? 'This cancelled ride is still waiting for desk approval before payment.'
          : 'You can pay by card once the trip is complete.',
      );
    }
    const fare = money(ride.fare);
    const earnings = money(ride.earnings);
    if (fare <= 0) {
      throw new BadRequestException('This ride has no fare to pay.');
    }
    if (!ride.driverId || earnings <= 0) {
      throw new BadRequestException('This ride has no driver earnings to split.');
    }

    const { user, subaccountCode, subaccountName } =
      await this.driverSubaccount(ride.driverId);
    const email = cleanEmail(user?.email);
    if (!email) {
      throw new BadRequestException(
        'Add an email address to your profile before paying by card.',
      );
    }

    // Platform-funded promos can make earnings higher than the customer fare.
    // Paystack cannot split more than the charge, so the shortfall is credited
    // to the driver wallet by the platform after the split is verified.
    const promoTopUp = Math.max(0, earnings - fare);
    const driverShare = Math.min(earnings, fare);
    const platformShare = fare - driverShare;
    if (driverShare <= 0 || driverShare > fare) {
      throw new BadRequestException('This fare cannot be split with the driver.');
    }

    const snapshotBase: RidePaymentSnapshot = {
      purpose: RIDE_PAYMENT_PURPOSE,
      rideId: ride.id,
      customerId,
      driverId: ride.driverId,
      driverName: ride.driver?.name || user?.name || 'Driver',
      subaccountCode,
      subaccountName,
      amount: fare,
      driverShare,
      platformShare,
      promoTopUp,
    };

    const latest = await this.store.getLatestRidePayment(ride.id, 'paystack');
    if (latest && latest.status === 'pending' && latest.providerRef) {
      const latestSnapshot = this.snapshotOf(latest);
      const reference = latest.providerRef;
      if (
        latestSnapshot &&
        latestSnapshot.authorizationUrl &&
        latestSnapshot.subaccountCode === subaccountCode &&
        this.snapshotMatchesRide(latestSnapshot, ride)
      ) {
        if (ride.paymentStatus !== 'pending' || ride.paymentRef !== reference) {
          await this.store.upsertRide(
            normalizeRide({
              ...ride,
              paymentStatus: 'pending',
              paymentRef: reference,
              updatedAt: Date.now(),
            }),
          );
        }
        return {
          alreadyPaid: false,
          reference,
          authorizationUrl: latestSnapshot.authorizationUrl,
          amount: fare,
          driverShare,
          platformShare,
          promoTopUp,
          driverName: latestSnapshot.driverName,
          status: 'pending' as const,
        };
      }
      // Never leave two open checkouts: invalidate an old pending reference
      // before creating one that matches the current fare and payout account.
      await this.store.setPaymentStatus(latest.id, 'failed', {
        ...latest.raw,
        invalidatedReason: 'snapshot_changed',
        invalidatedAt: Date.now(),
      });
      if (ride.paymentRef === reference) {
        await this.store.upsertRide(
          normalizeRide({
            ...ride,
            paymentStatus: 'unpaid',
            paymentRef: null,
            updatedAt: Date.now(),
          }),
        );
      }
    }

    const reference = `rrp-${Date.now().toString(36)}${randomBytes(5).toString('hex')}`;
    const now = Date.now();
    const paymentId = `pay_${now.toString(36)}${randomBytes(3).toString('hex')}`;
    const snapshot: RidePaymentSnapshot = snapshotBase;

    await this.store.upsertPayment({
      id: paymentId,
      rideId: ride.id,
      userId: customerId,
      method: 'paystack',
      provider: 'paystack',
      providerRef: reference,
      amount: fare,
      status: 'pending',
      raw: snapshot as unknown as Record<string, unknown>,
      createdAt: now,
      updatedAt: now,
    });

    let init: { authorization_url: string; reference: string };
    try {
      init = await this.paystack.initialize({
        email,
        amount: fare,
        reference,
        metadata: {
          purpose: RIDE_PAYMENT_PURPOSE,
          rideId: ride.id,
          customerId,
          driverId: ride.driverId,
        },
        split: {
          name: `Ride ${ride.id}`,
          type: 'flat',
          currency: 'NGN',
          bearer_type: 'account',
          subaccounts: [
            { subaccount: subaccountCode, share: driverShare * 100 },
          ],
        },
      });
    } catch (error) {
      await this.store.setPaymentStatus(paymentId, 'failed', {
        ...(snapshot as unknown as Record<string, unknown>),
        initializeError:
          error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    const authorizationUrl = init.authorization_url;
    const savedRaw = {
      ...(snapshot as unknown as Record<string, unknown>),
      authorizationUrl,
    };
    await this.store.setPaymentStatus(paymentId, 'pending', savedRaw);

    const next = normalizeRide({
      ...ride,
      paymentStatus: 'pending',
      paymentRef: reference,
      updatedAt: now,
    });
    await this.store.upsertRide(next);

    return {
      alreadyPaid: false,
      reference,
      authorizationUrl,
      amount: fare,
      driverShare,
      platformShare,
      promoTopUp,
      driverName: snapshot.driverName,
      status: 'pending' as const,
    };
  }

  private extractSplit(raw: Record<string, unknown>) {
    const split = raw.split;
    if (!split || typeof split !== 'object') return null;
    const splitObj = split as Record<string, unknown>;
    const shares = splitObj.shares;
    if (!shares || typeof shares !== 'object') return null;
    const sharesObj = shares as Record<string, unknown>;
    const subaccounts = Array.isArray(sharesObj.subaccounts)
      ? (sharesObj.subaccounts as Array<Record<string, unknown>>)
      : [];
    const formula = splitObj.formula as Record<string, unknown> | undefined;
    return { splitObj, sharesObj, subaccounts, formula };
  }

  /** Check Paystack's verified transaction and the applied split. */
  private validateVerifiedTransaction(
    verified: Awaited<ReturnType<PaystackService['verify']>>,
    snapshot: RidePaymentSnapshot,
    reference: string,
  ) {
    const raw = verified.raw || {};
    if (verified.status !== 'success') {
      throw new BadRequestException(
        'That payment has not completed yet. Finish it in Paystack, then try again.',
      );
    }
    if (String(verified.reference || '') !== reference) {
      throw new BadRequestException('Paystack returned a different reference.');
    }
    const amountKobo = snapshot.amount * 100;
    if (Math.round(verified.amountKobo) !== amountKobo) {
      this.log.warn(
        `ride payment amount mismatch ${reference}: expected ${amountKobo}, got ${verified.amountKobo}`,
      );
      throw new BadRequestException('Payment amount did not match this ride.');
    }
    const currency = String(verified.currency || raw.currency || 'NGN').toUpperCase();
    if (currency !== 'NGN') {
      throw new BadRequestException('Payment currency did not match NGN.');
    }

    // A normal success is not enough: the driver split must be present and
    // credited for the exact driver share we stored before checkout.
    const split = this.extractSplit(raw);
    if (!split) {
      this.log.error(
        `ride payment ${reference} has no split confirmation from Paystack`,
      );
      throw new BadRequestException(
        'Paystack did not confirm the driver split for this payment.',
      );
    }
    const share = split.subaccounts.find(
      (row) => String(row.subaccount_code || '') === snapshot.subaccountCode,
    );
    const shareAmount = share ? Number(share.amount) : NaN;
    const driverShareKobo = snapshot.driverShare * 100;
    if (!Number.isFinite(shareAmount) || shareAmount !== driverShareKobo) {
      this.log.error(
        `ride payment ${reference} split mismatch: expected ${snapshot.subaccountCode} ${driverShareKobo}, got ${JSON.stringify(split.subaccounts)}`,
      );
      throw new BadRequestException(
        'Paystack did not send the expected share to the driver account.',
      );
    }
    const formulaSubaccounts = Array.isArray(split.formula?.subaccounts)
      ? (split.formula?.subaccounts as Array<Record<string, unknown>>)
      : [];
    if (formulaSubaccounts.length > 0) {
      const formulaRow = formulaSubaccounts.find(
        (row) => String(row.subaccount_code || row.subaccount || '') === snapshot.subaccountCode,
      );
      if (!formulaRow) {
        throw new BadRequestException(
          'Paystack split was sent to a different driver account.',
        );
      }
    }
    return {
      raw,
      channel: String(verified.channel || raw.channel || '').trim() || null,
      paystackFee:
        raw.fees != null && Number.isFinite(Number(raw.fees))
          ? Math.round(Number(raw.fees)) / 100
          : null,
    };
  }

  private settlementFrom(
    snapshot: RidePaymentSnapshot,
    reference: string,
    verifiedRaw: Record<string, unknown>,
    channel: string | null,
    paystackFee: number | null,
  ): RidePaymentSettlement {
    const now = Date.now();
    return {
      provider: 'paystack',
      reference,
      driverId: snapshot.driverId,
      subaccountCode: snapshot.subaccountCode,
      subaccountName: snapshot.subaccountName,
      amount: snapshot.amount,
      driverShare: snapshot.driverShare,
      platformShare: snapshot.platformShare,
      promoTopUp: snapshot.promoTopUp,
      channel,
      paystackFee,
      verifiedAt: now,
      settledAt: now,
    };
  }

  private async settleVerified(
    payment: PaymentRecord,
    reference: string,
    verified: Awaited<ReturnType<PaystackService['verify']>>,
    duplicateMode: 'throw' | 'ignore' = 'throw',
  ) {
    const snapshot = this.snapshotOf(payment);
    if (!snapshot || payment.rideId !== snapshot.rideId) {
      throw new BadRequestException('Ride payment record is incomplete.');
    }
    const checked = this.validateVerifiedTransaction(verified, snapshot, reference);

    const ride = await this.store.getRide(snapshot.rideId);
    if (!ride) throw new NotFoundException('Ride not found.');
    const paidReference =
      ride.paymentRef || ride.paymentSettlement?.reference || null;
    const alreadyPaidByOther =
      ride.paymentStatus === 'paid' && paidReference !== reference;

    // A duplicate charge still gets recorded for refund even if the ride changed.
    if (!alreadyPaidByOther) {
      if (!this.canPayRide(ride)) {
        throw new BadRequestException(
          'This ride can no longer be paid by card. Contact support with reference ' +
            reference +
            '.',
        );
      }
      if (!this.snapshotMatchesRide(snapshot, ride)) {
        this.log.error(
          `ride payment ${reference} no longer matches ride ${ride.id}: fare, driver or earnings changed after checkout started`,
        );
        throw new BadRequestException(
          'The ride fare, driver or earnings changed after payment started. Contact support with reference ' +
            reference +
            '.',
        );
      }
    }

    const settlement = this.settlementFrom(
      snapshot,
      reference,
      checked.raw,
      checked.channel,
      checked.paystackFee,
    );
    const now = Date.now();
    const result = await this.store.settleRidePaymentAtomic({
      paymentId: payment.id,
      paymentRef: reference,
      paymentRaw: {
        ...payment.raw,
        verifiedAt: now,
        channel: checked.channel,
        paystackFee: checked.paystackFee,
        settlement: settlement as unknown as Record<string, unknown>,
        gateway: checked.raw,
      },
      rideId: ride.id,
      ridePatch: {
        paymentStatus: 'paid',
        paymentRef: reference,
        paymentChannel: checked.channel,
        paidAt: now,
        paymentSettlement: settlement,
        ...(ride.status === 'cancelled'
          ? { settlementStatus: 'settled' as const }
          : {}),
      },
      now,
    });

    if (result.outcome === 'duplicate') {
      this.log.error(
        `duplicate successful ride payment ${reference} for ride ${ride.id}; first payment ${paidReference || 'unknown'}`,
      );
      if (duplicateMode === 'ignore') return null;
      throw new BadRequestException(
        `This ride was already paid. The extra payment (${reference}) is recorded for refund.`,
      );
    }
    if (result.outcome === 'missing' || result.outcome === 'ride_missing' || !result.ride) {
      throw new NotFoundException('Ride or payment not found.');
    }

    if (result.outcome === 'settled') {
      this.log.log(
        `ride ${ride.id} paid by Paystack split ${reference}: driver ₦${settlement.driverShare}, platform ₦${settlement.platformShare}, promo top-up ₦${settlement.promoTopUp}`,
      );
    }
    return this.settleSummary(result.ride);
  }

  /** App confirm after Paystack Checkout closes. Safe to call repeatedly. */
  async confirmRidePayment(
    customerId: string,
    rideId: string,
    referenceRaw: string,
  ) {
    const reference = String(referenceRaw || '').trim();
    if (!reference) throw new BadRequestException('Payment reference is required.');
    const payment = await this.store.getPaymentByRef(reference);
    if (!payment || payment.raw?.purpose !== RIDE_PAYMENT_PURPOSE) {
      throw new NotFoundException('Ride payment not found.');
    }
    const snapshot = this.snapshotOf(payment);
    if (
      !snapshot ||
      payment.rideId !== rideId ||
      snapshot.rideId !== rideId ||
      payment.userId !== customerId ||
      snapshot.customerId !== customerId
    ) {
      throw new NotFoundException('Ride payment not found.');
    }
    if (payment.raw?.duplicateRidePayment) {
      throw new BadRequestException(
        `This ride was already paid. The extra payment (${reference}) is recorded for refund.`,
      );
    }
    if (payment.status === 'succeeded') {
      const ride = await this.store.getRide(rideId);
      if (ride?.paymentStatus === 'paid') return this.settleSummary(ride);
    }

    const verified = await this.paystack.verify(reference);
    const settled = await this.settleVerified(payment, reference, verified);
    if (!settled) {
      throw new BadRequestException('Ride payment is not settled yet.');
    }
    return settled;
  }

  /** Signed Paystack webhook; controller already verified the signature. */
  async handleWebhook(event: WebhookEvent) {
    if (event.event !== 'charge.success' || !event.data) return;
    const reference = String(event.data.reference || '').trim();
    if (!reference) return;
    const payment = await this.store.getPaymentByRef(reference);
    if (!payment || payment.raw?.purpose !== RIDE_PAYMENT_PURPOSE) return;
    if (payment.status === 'succeeded') {
      // Re-run only the idempotent promo top-up in case the first attempt failed
      // after settlement committed.
      if (payment.raw?.duplicateRidePayment) return;
      const ride = payment.rideId
        ? await this.store.getRide(payment.rideId)
        : null;
      if (ride?.paymentStatus === 'paid' && ride.paymentSettlement) {
        await this.ensurePromoTopUp(ride, ride.paymentSettlement);
      }
      return;
    }

    // Always verify with Paystack. Never settle on event fields alone.
    const verified = await this.paystack.verify(reference);
    const settled = await this.settleVerified(
      payment,
      reference,
      verified,
      'ignore',
    );
    if (settled) {
      this.log.log(`ride payment ${reference} settled by webhook`);
    }
  }
}
