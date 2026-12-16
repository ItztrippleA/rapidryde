import { ForbiddenException, Injectable } from '@nestjs/common';
import type { RideSession } from '../rides/ride.types';
import { PgStore } from '../storage/pg-store';

/** Trips a driver may still take after a cash commute leaves commission unpaid. */
export const COMMISSION_GRACE_TRIPS = 2;

export type CommissionStatus = {
  /** Unpaid commission in naira (the negative part of the driver wallet). */
  debt: number;
  graceLimit: number;
  /** Trips already taken while the debt stayed unpaid. */
  graceUsed: number;
  tripsLeft: number;
  blocked: boolean;
  payMode: 'none' | 'commission' | 'subscription' | null;
};

/**
 * Tracks unpaid driver commission.
 *
 * Cash rides on the commission plan debit commission from the driver wallet.
 * When that balance is negative the driver owes commission. The driver may
 * still take the next two trips; if the debt is still unpaid after that, duty
 * and new rides are blocked until the wallet clears the debt. Wallet-ride
 * earnings and wallet top-ups both raise the balance, so they repay the debt.
 */
@Injectable()
export class CommissionService {
  constructor(private readonly store: PgStore) {}

  async status(driverId: string): Promise<CommissionStatus> {
    const [wallet, graceUsed, user] = await Promise.all([
      this.store.getWallet(driverId),
      this.store.countCommissionGraceTrips(driverId),
      this.store.findUserById(driverId),
    ]);
    const debt = Math.max(0, Math.round(-(wallet?.balance ?? 0)));
    const used = debt > 0 ? Math.min(COMMISSION_GRACE_TRIPS, Math.max(0, graceUsed)) : 0;
    return {
      debt,
      graceLimit: COMMISSION_GRACE_TRIPS,
      graceUsed: used,
      tripsLeft: Math.max(0, COMMISSION_GRACE_TRIPS - used),
      blocked: debt > 0 && used >= COMMISSION_GRACE_TRIPS,
      payMode: user?.payMode ?? null,
    };
  }

  private blockedError(status: CommissionStatus) {
    return new ForbiddenException({
      statusCode: 403,
      code: 'commission_pending',
      message: 'You still have commissions pending. Pay them to go online.',
      commission: status,
    });
  }

  async assertCanGoOnline(driverId: string) {
    const status = await this.status(driverId);
    if (status.blocked) throw this.blockedError(status);
    return status;
  }

  async assertCanTakeRide(driverId: string) {
    const status = await this.status(driverId);
    if (status.blocked) throw this.blockedError(status);
    return status;
  }

  /**
   * Called once per settled ride from the ledger. The balance before this ride
   * is derived from the ride's own ledger lines, so retries stay idempotent.
   */
  async recordRideSettlement(ride: RideSession) {
    if (!ride.driverId) return null;
    const [wallet, rideDelta] = await Promise.all([
      this.store.getWallet(ride.driverId),
      this.store.sumLedgerForRideDriver(ride.id, ride.driverId),
    ]);
    const effect = await this.store.applyCommissionRideEffect({
      rideId: ride.id,
      driverId: ride.driverId,
      balanceAfter: wallet?.balance ?? 0,
      rideDelta,
      now: Date.now(),
    });
    const status = await this.status(ride.driverId);
    if (status.blocked) {
      await this.store.forceDriverOffline(ride.driverId);
    }
    return { ...status, outcome: effect.outcome };
  }
}
