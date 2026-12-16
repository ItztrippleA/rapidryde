jest.mock('../storage/pg-store', () => ({ PgStore: class PgStore {} }));

import { ForbiddenException } from '@nestjs/common';
import type { RideSession } from '../rides/ride.types';
import type { PgStore } from '../storage/pg-store';
import { CommissionService } from './commission.service';

function harness(opts: {
  balance?: number;
  graceUsed?: number;
  payMode?: 'commission' | 'subscription' | 'none';
}) {
  const store = {
    getWallet: jest.fn(async () => ({
      userId: 'drv_1',
      balance: opts.balance ?? 0,
      currency: 'NGN',
      updatedAt: 1,
    })),
    countCommissionGraceTrips: jest.fn(async () => opts.graceUsed ?? 0),
    findUserById: jest.fn(async () => ({
      id: 'drv_1',
      role: 'driver',
      payMode: opts.payMode ?? 'commission',
    })),
    sumLedgerForRideDriver: jest.fn(async () => -1000),
    applyCommissionRideEffect: jest.fn(async () => ({
      outcome: 'grace_trip',
      graceUsed: 1,
    })),
    forceDriverOffline: jest.fn(async () => true),
  };
  return {
    service: new CommissionService(store as unknown as PgStore),
    store,
  };
}

const ride = {
  id: 'ride_1',
  driverId: 'drv_1',
  payment: 'cash',
} as unknown as RideSession;

describe('CommissionService', () => {
  it('reports no debt and no block for a clean wallet', async () => {
    const { service } = harness({ balance: 0, graceUsed: 3 });

    const status = await service.status('drv_1');

    expect(status).toMatchObject({
      debt: 0,
      graceUsed: 0,
      tripsLeft: 2,
      blocked: false,
    });
  });

  it('lets a driver in debt take the next two trips', async () => {
    const { service } = harness({ balance: -1000, graceUsed: 0 });

    const status = await service.status('drv_1');

    expect(status).toMatchObject({
      debt: 1000,
      graceUsed: 0,
      tripsLeft: 2,
      blocked: false,
    });
    await expect(service.assertCanGoOnline('drv_1')).resolves.toMatchObject({
      blocked: false,
    });
  });

  it('blocks duty after two trips leave the debt unpaid', async () => {
    const { service } = harness({ balance: -1000, graceUsed: 2 });

    const status = await service.status('drv_1');

    expect(status).toMatchObject({ debt: 1000, tripsLeft: 0, blocked: true });
    await expect(service.assertCanGoOnline('drv_1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.assertCanTakeRide('drv_1')).rejects.toMatchObject({
      response: { code: 'commission_pending' },
    });
  });

  it('forces a blocked driver offline after a settlement', async () => {
    const { service, store } = harness({ balance: -1000, graceUsed: 2 });
    store.applyCommissionRideEffect.mockResolvedValueOnce({
      outcome: 'grace_trip',
      graceUsed: 2,
    });

    const result = await service.recordRideSettlement(ride);

    expect(store.applyCommissionRideEffect).toHaveBeenCalledWith(
      expect.objectContaining({
        rideId: 'ride_1',
        driverId: 'drv_1',
        balanceAfter: -1000,
        rideDelta: -1000,
      }),
    );
    expect(store.forceDriverOffline).toHaveBeenCalledWith('drv_1');
    expect(result?.blocked).toBe(true);
  });

  it('clears the debt when a wallet ride earns enough to cover it', async () => {
    const { service, store } = harness({ balance: 1500, graceUsed: 1 });

    const status = await service.status('drv_1');

    expect(status).toMatchObject({
      debt: 0,
      graceUsed: 0,
      tripsLeft: 2,
      blocked: false,
    });
    expect(store.forceDriverOffline).not.toHaveBeenCalled();
  });
});
