import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PgStore } from '../storage/pg-store';
import { LedgerService } from './ledger.service';
import { PaystackService } from './paystack.service';
import type { WalletOverview } from './wallet.types';

type WebhookEvent = {
  event?: string;
  data?: Record<string, unknown>;
};

@Injectable()
export class WalletService {
  private readonly log = new Logger(WalletService.name);

  constructor(
    private readonly store: PgStore,
    private readonly ledger: LedgerService,
    private readonly paystack: PaystackService,
  ) {}

  async overview(userId: string): Promise<WalletOverview> {
    const [account, entries] = await Promise.all([
      this.store.getWallet(userId),
      this.store.listLedger(userId, 50),
    ]);
    return {
      balance: account.balance,
      currency: account.currency,
      entries,
    };
  }

  /** Create a pending payment and hand back the Paystack checkout URL. */
  async initFunding(userId: string, amount: number) {
    const user = await this.store.findUserById(userId);
    if (!user) throw new NotFoundException('Account not found.');
    const email = (user.email || '').trim();
    if (!email) {
      throw new BadRequestException(
        'Add an email address to your account before funding your wallet.',
      );
    }

    const value = Math.round(amount);
    const reference = `rrt_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
    const now = Date.now();

    await this.store.upsertPayment({
      id: `pay_${now.toString(36)}${randomBytes(3).toString('hex')}`,
      rideId: null,
      userId,
      method: 'card',
      provider: 'paystack',
      providerRef: reference,
      amount: value,
      status: 'pending',
      raw: { purpose: 'wallet_topup' },
      createdAt: now,
      updatedAt: now,
    });

    const init = await this.paystack.initialize({
      email,
      amount: value,
      reference,
      metadata: { userId, purpose: 'wallet_topup' },
    });

    return {
      reference: init.reference || reference,
      authorizationUrl: init.authorization_url,
      amount: value,
    };
  }

  /**
   * Called by the app after the checkout browser closes. Verifies with Paystack
   * directly, so a forged redirect cannot credit anything.
   */
  async confirmFunding(userId: string, reference: string) {
    const payment = await this.store.getPaymentByRef(reference);
    if (!payment || payment.userId !== userId) {
      throw new NotFoundException('Funding not found.');
    }
    // Only a wallet top-up reference can credit wallet cash. Driver plans and
    // ride payments have their own settlement paths.
    if ((payment.raw || {}).purpose !== 'wallet_topup') {
      throw new BadRequestException(
        'That payment is not a wallet top-up.',
      );
    }
    if (payment.status === 'succeeded') return this.overview(userId);

    const verified = await this.paystack.verify(reference);
    if (verified.status !== 'success') {
      throw new BadRequestException(
        'That payment has not completed yet. Finish it in Paystack, then try again.',
      );
    }
    const credited = Math.round(verified.amountKobo / 100);
    if (credited !== payment.amount) {
      this.log.warn(
        `top-up amount mismatch ${reference}: expected ${payment.amount}, got ${credited}`,
      );
      throw new BadRequestException('Payment amount did not match this top-up.');
    }

    await this.ledger.post({
      userId: payment.userId,
      kind: 'topup',
      direction: 'credit',
      amount: payment.amount,
      idempotencyKey: `topup:${reference}`,
      meta: { provider: 'paystack', reference, channel: verified.channel },
    });
    await this.store.setPaymentStatus(payment.id, 'succeeded', verified.raw);

    return this.overview(userId);
  }

  /** Signature is verified by the controller before this runs. */
  async handleWebhook(event: WebhookEvent) {
    if (event.event !== 'charge.success' || !event.data) return;
    const reference = String(event.data.reference || '');
    if (!reference) return;

    const payment = await this.store.getPaymentByRef(reference);
    // Not a wallet top-up we created — ignore rather than guess at an owner.
    if (!payment) return;
    // Only wallet top-ups are credited as cash. Driver plans and ride
    // payments are settled by their own handlers.
    if ((payment.raw || {}).purpose !== 'wallet_topup') return;
    if (payment.status === 'succeeded') return;

    await this.ledger.post({
      userId: payment.userId,
      kind: 'topup',
      direction: 'credit',
      amount: payment.amount,
      idempotencyKey: `topup:${reference}`,
      meta: { provider: 'paystack', reference, source: 'webhook' },
    });
    await this.store.setPaymentStatus(payment.id, 'succeeded', event.data);
    this.log.log(`wallet top-up settled by webhook: ${reference}`);
  }

  async receipt(rideId: string, userId: string, role: string) {
    const ride = await this.store.getRide(rideId);
    if (!ride) throw new NotFoundException('Ride not found.');
    const allowed =
      role === 'admin' ||
      ride.customerId === userId ||
      ride.driverId === userId;
    if (!allowed) throw new ForbiddenException('Not your trip.');

    const entries = await this.store.listLedgerForRide(rideId);
    return {
      rideId,
      status: ride.status,
      payment: ride.payment,
      quoted: ride.quoted,
      fare: ride.fare,
      grossFare: ride.grossFare,
      promoCode: ride.promoCode,
      promoDiscount: ride.promoDiscount,
      earnings: ride.earnings,
      commissionPercent: ride.commissionPercent,
      paymentStatus: ride.paymentStatus,
      paymentRef: ride.paymentRef,
      paidAt: ride.paidAt,
      paymentChannel: ride.paymentChannel,
      paymentSettlement: ride.paymentSettlement,
      charges: ride.charges,
      endedAt: ride.endedAt,
      entries,
    };
  }
}
