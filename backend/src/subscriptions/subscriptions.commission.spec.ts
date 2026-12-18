// Keep this unit test free of Nest bootstrap/ESM-only config imports.
jest.mock('../storage/pg-store', () => ({ PgStore: class PgStore {} }));
jest.mock('../wallet/paystack.service', () => ({
  PaystackService: class PaystackService {},
}));

import { BadRequestException } from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';
import { DAY_MS } from './subscription.math';
import type { DriverSubscriptionRecord } from './subscription.types';

type PayMode = 'none' | 'commission' | 'subscription';

function paidPeriod(driverId: string): DriverSubscriptionRecord {
  const now = Date.now();
  return {
    id: 'sub_paid',
    driverId,
    planId: 'p_pro',
    planName: 'Monthly',
    price: 15000,
    status: 'active',
    startedAt: now - DAY_MS,
    expiresAt: now + 10 * DAY_MS,
    paymentRef: 'rrs_test',
    paymentMethod: 'paystack',
    note: null,
    createdAt: now - DAY_MS,
    updatedAt: now - DAY_MS,
  };
}

function harness(initialMode: PayMode, record: DriverSubscriptionRecord | null) {
  let mode = initialMode;
  const store = {
    getKv: jest.fn().mockResolvedValue(null),
    setKv: jest.fn().mockResolvedValue(undefined),
    getLatestDriverSubscription: jest.fn().mockResolvedValue(record),
    findUserById: jest.fn(async () => ({
      id: 'driver-1',
      role: 'driver',
      phone: '08000000000',
      status: 'active',
      payMode: mode,
    })),
    setDriverPayMode: jest.fn(async (_id: string, next: PayMode) => {
      mode = next;
      return true;
    }),
  };
  return {
    service: new SubscriptionsService(store as never, {} as never),
    store,
  };
}

describe('SubscriptionsService commission access', () => {
  it('starts an active 10% pass without a paid period', async () => {
    const { service, store } = harness('none', null);

    // Pay as you go is the default, even before the driver picks anything.
    const before = await service.me('driver-1');
    expect(before.active).toBe(true);
    expect(before.payMode).toBe('commission');

    const after = await service.chooseCommission('driver-1');

    expect(store.setDriverPayMode).toHaveBeenCalledWith(
      'driver-1',
      'commission',
    );
    expect(after.active).toBe(true);
    expect(after.payMode).toBe('commission');
    expect(after.commissionPercent).toBe(10);
    expect(after.planId).toBe('p_commission');
    expect(after.expiresAt).toBeNull();
  });

  it('refuses to undercut an active paid plan', async () => {
    const { service, store } = harness('none', paidPeriod('driver-1'));

    await expect(service.chooseCommission('driver-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(store.setDriverPayMode).not.toHaveBeenCalled();
  });
});
