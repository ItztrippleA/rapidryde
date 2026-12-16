import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PgStore } from '../storage/pg-store';
import { CommissionService } from './commission.service';
import type {
  LedgerDirection,
  LedgerEntry,
  LedgerKind,
} from './wallet.types';

/**
 * The only writer of wallet balances.
 *
 * Rules:
 *  - never write wallet_accounts directly from a feature;
 *  - every entry carries an idempotency key, so queued retries and duplicated
 *    provider webhooks cannot credit the same money twice.
 */
@Injectable()
export class LedgerService {
  private readonly log = new Logger(LedgerService.name);

  constructor(
    private readonly store: PgStore,
    private readonly commission: CommissionService,
  ) {}

  private makeId() {
    return `led_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  }

  /** Idempotent post. Returns null for a no-op amount. */
  async post(input: {
    userId: string;
    kind: LedgerKind;
    direction: LedgerDirection;
    amount: number;
    idempotencyKey: string;
    rideId?: string | null;
    meta?: Record<string, unknown>;
  }): Promise<{ entry: LedgerEntry; created: boolean; balance: number } | null> {
    const amount = Math.max(0, Math.round(input.amount));
    if (!amount || !input.userId) return null;
    const result = await this.store.postLedgerEntry({
      id: this.makeId(),
      userId: input.userId,
      rideId: input.rideId ?? null,
      kind: input.kind,
      direction: input.direction,
      amount,
      status: 'posted',
      idempotencyKey: input.idempotencyKey,
      meta: input.meta ?? {},
      createdAt: Date.now(),
    });
    if (!result.created) {
      this.log.debug(`ledger ${input.idempotencyKey} already posted`);
    }
    return result;
  }

  /**
   * Post the money lines for a finished trip.
   *
   * Wallet rides: debit the customer and credit the driver's wallet.
   * Cash rides: the driver already collected the fare, so only the difference
   * (their earnings minus the cash they hold) moves.
   * Card / transfer rides: Paystack Split settles the driver directly to their
   * subaccount when the customer pays, so no wallet credit is posted here.
   */
  async settleRide(rideId: string) {
    const ride = await this.store.getRide(rideId);
    if (!ride) return { posted: 0, skipped: 'not_found' as const };

    const cancelReady =
      ride.status === 'cancelled' &&
      ride.fare > 0 &&
      (ride.settlementStatus === 'approved' ||
        ride.settlementStatus === 'settled');
    const settleable = ride.status === 'completed' || cancelReady;
    if (!settleable) {
      return {
        posted: 0,
        skipped:
          ride.status === 'cancelled' && ride.settlementStatus === 'pending_review'
            ? ('pending_review' as const)
            : ('not_settled' as const),
      };
    }

    let posted = 0;
    const run = async (
      input: Parameters<LedgerService['post']>[0],
    ): Promise<void> => {
      const result = await this.post(input);
      if (result?.created) posted += 1;
    };

    if (ride.payment === 'wallet' && ride.fare > 0) {
      await run({
        userId: ride.customerId,
        kind: 'ride_charge',
        direction: 'debit',
        amount: ride.fare,
        rideId: ride.id,
        idempotencyKey: `ride_charge:${ride.id}`,
        meta: { fare: ride.fare, payment: ride.payment },
      });
    }

    if (ride.driverId && ride.earnings > 0) {
      if (ride.payment === 'cash') {
        const delta = ride.earnings - ride.fare;
        if (delta > 0) {
          await run({
            userId: ride.driverId,
            kind: 'driver_earning',
            direction: 'credit',
            amount: delta,
            rideId: ride.id,
            idempotencyKey: `ride_cash_earning:${ride.id}`,
            meta: { fare: ride.fare, earnings: ride.earnings, payment: 'cash' },
          });
        } else if (delta < 0) {
          await run({
            userId: ride.driverId,
            kind: 'commission',
            direction: 'debit',
            amount: -delta,
            rideId: ride.id,
            idempotencyKey: `ride_commission:${ride.id}`,
            meta: { fare: ride.fare, earnings: ride.earnings, payment: 'cash' },
          });
        }
      } else if (ride.payment === 'wallet') {
        await run({
          userId: ride.driverId,
          kind: 'driver_earning',
          direction: 'credit',
          amount: ride.earnings,
          rideId: ride.id,
          idempotencyKey: `ride_earning:${ride.id}`,
          meta: {
            fare: ride.fare,
            grossFare: ride.grossFare,
            commissionPercent: ride.commissionPercent,
            payment: ride.payment,
          },
        });
      }
      // card / transfer: Paystack Split pays the driver subaccount directly.
    }

    if (ride.driverId) {
      await this.commission.recordRideSettlement(ride);
    }

    return { posted, rideId: ride.id, payment: ride.payment };
  }

  balance(userId: string) {
    return this.store.getWallet(userId);
  }
}
