jest.mock('../storage/pg-store', () => ({ PgStore: class PgStore {} }));
jest.mock('./paystack.service', () => ({
  PaystackService: class PaystackService {},
}));

import type { PgStore } from '../storage/pg-store';
import { normalizeRide, type RideSession } from '../rides/ride.types';
import type { PaymentRecord } from './wallet.types';
import type { LedgerService } from './ledger.service';
import type { PaystackService } from './paystack.service';
import { RidePaymentsService } from './ride-payments.service';

const SUB = 'ACCT_6uujpqtzmnufzkw';

function makeRide(overrides: Partial<RideSession> = {}): RideSession {
  return normalizeRide({
    id: 'ride_test',
    status: 'completed',
    payment: 'card',
    customerId: 'cust_1',
    driverId: 'drv_1',
    driver: { id: 'drv_1', name: 'Ada Driver', phone: '080' },
    fare: 10000,
    grossFare: 10000,
    earnings: 9000,
    commissionPercent: 10,
    ...overrides,
  });
}

function makePayment(ride: RideSession, overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  const now = Date.now();
  return {
    id: 'pay_1',
    rideId: ride.id,
    userId: ride.customerId,
    method: 'paystack',
    provider: 'paystack',
    providerRef: 'rrp-ref',
    amount: ride.fare,
    status: 'pending',
    raw: {
      purpose: 'ride_payment',
      rideId: ride.id,
      customerId: ride.customerId,
      driverId: ride.driverId,
      driverName: 'Ada Driver',
      subaccountCode: SUB,
      subaccountName: 'Ada Driver',
      amount: ride.fare,
      driverShare: Math.min(ride.earnings, ride.fare),
      platformShare: ride.fare - Math.min(ride.earnings, ride.fare),
      promoTopUp: Math.max(0, ride.earnings - ride.fare),
      authorizationUrl: 'https://checkout.paystack.com/test',
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function setup(opts: { ride?: RideSession; payment?: PaymentRecord } = {}) {
  const ride = opts.ride || makeRide();
  const payment = opts.payment || makePayment(ride);
  const store = {
    getRide: jest.fn(async (id: string) => (id === ride.id ? ride : null)),
    findUserById: jest.fn(async (id: string) =>
      id === 'cust_1'
        ? { id, role: 'customer', email: 'rider@example.com', phone: '080' }
        : {
            id,
            role: 'driver',
            email: 'driver@example.com',
            phone: '081',
            name: 'Ada Driver',
          },
    ),
    getDriverApplication: jest.fn(async () => ({
      bank: {
        subaccountCode: SUB,
        accountName: 'Ada Driver',
        status: 'verified',
      },
    })),
    upsertPayment: jest.fn(async () => undefined),
    setPaymentStatus: jest.fn(async () => undefined),
    upsertRide: jest.fn(async () => undefined),
    getLatestRidePayment: jest.fn(async () => null),
    getPaymentByRef: jest.fn(async () => payment),
    settleRidePaymentAtomic: jest.fn(async (input: {
      ridePatch: Partial<RideSession>;
    }) => ({
      outcome: 'settled' as const,
      ride: normalizeRide({ ...ride, ...input.ridePatch }),
    })),
  };
  const paystack = {
    initialize: jest.fn(async (input: { reference: string }) => ({
      authorization_url: 'https://checkout.paystack.com/test',
      access_code: 'acc',
      reference: input.reference,
    })),
    verify: jest.fn(async (reference: string) => ({
      status: 'success',
      amountKobo: 1000000,
      reference,
      channel: 'card',
      currency: 'NGN',
      raw: {
        status: 'success',
        reference,
        amount: 1000000,
        currency: 'NGN',
        channel: 'card',
        fees: 13300,
        split: {
          formula: {
            type: 'flat',
            bearer_type: 'account',
            subaccounts: [{ subaccount_code: SUB, share: 900000 }],
          },
          shares: {
            paystack: 13300,
            subaccounts: [{ subaccount_code: SUB, amount: 900000 }],
            integration: 86700,
          },
        },
      },
    })),
  };
  const ledger = { post: jest.fn(async () => ({ created: true })) };
  const service = new RidePaymentsService(
    store as unknown as PgStore,
    paystack as unknown as PaystackService,
    ledger as unknown as LedgerService,
  );
  return { service, store, paystack, ledger, ride, payment };
}

describe('RidePaymentsService', () => {
  it('creates a flat Paystack split with the driver share and platform fee bearer', async () => {
    const { service, store, paystack } = setup();
    const result = await service.initRidePayment('ride_test', 'cust_1');

    expect(result.alreadyPaid).toBe(false);
    expect(result.driverShare).toBe(9000);
    expect(result.platformShare).toBe(1000);
    expect(paystack.initialize).toHaveBeenCalledTimes(1);
    const init = (paystack.initialize as jest.Mock).mock.calls[0][0];
    expect(init.amount).toBe(10000);
    expect(init.split).toEqual({
      name: 'Ride ride_test',
      type: 'flat',
      currency: 'NGN',
      bearer_type: 'account',
      subaccounts: [{ subaccount: SUB, share: 900000 }],
    });
    expect(init.metadata).toMatchObject({
      purpose: 'ride_payment',
      rideId: 'ride_test',
      driverId: 'drv_1',
    });
    expect(store.upsertRide).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentStatus: 'pending',
        paymentRef: expect.stringMatching(/^rrp-/),
      }),
    );
  });

  it('confirms a payment only after verifying the exact subaccount share', async () => {
    const { service, store, ledger } = setup();
    const result = await service.confirmRidePayment('cust_1', 'ride_test', 'rrp-ref');

    expect(result.status).toBe('paid');
    expect(result.driverShare).toBe(9000);
    expect(result.platformShare).toBe(1000);
    expect(store.settleRidePaymentAtomic).toHaveBeenCalledTimes(1);
    expect(
      (store.settleRidePaymentAtomic as jest.Mock).mock.calls[0][0].ridePatch,
    ).toMatchObject({ paymentStatus: 'paid', paymentRef: 'rrp-ref' });
    // No wallet credit for the main driver share: Paystack split already paid it.
    expect(ledger.post).not.toHaveBeenCalled();
  });

  it('rejects a verified payment when the driver split is missing or wrong', async () => {
    const { service, store, paystack } = setup();
    (paystack.verify as jest.Mock).mockResolvedValueOnce({
      status: 'success',
      amountKobo: 1000000,
      reference: 'rrp-ref',
      channel: 'card',
      currency: 'NGN',
      raw: {
        status: 'success',
        reference: 'rrp-ref',
        amount: 1000000,
        currency: 'NGN',
        channel: 'card',
        split: {
          shares: {
            subaccounts: [{ subaccount_code: SUB, amount: 800000 }],
          },
        },
      },
    });

    await expect(
      service.confirmRidePayment('cust_1', 'ride_test', 'rrp-ref'),
    ).rejects.toThrow(/expected share/);
    expect(store.settleRidePaymentAtomic).not.toHaveBeenCalled();
  });

  it('credits the promo shortfall to the driver wallet after a split payment', async () => {
    const ride = makeRide({
      fare: 8000,
      grossFare: 10000,
      earnings: 9000,
      promoDiscount: 2000,
    });
    const payment = makePayment(ride, {
      providerRef: 'rrp-promo',
      raw: {
        ...makePayment(ride).raw,
        amount: 8000,
        driverShare: 8000,
        platformShare: 0,
        promoTopUp: 1000,
      },
    });
    const { service, store, paystack, ledger } = setup({ ride, payment });
    (paystack.verify as jest.Mock).mockResolvedValueOnce({
      status: 'success',
      amountKobo: 800000,
      reference: 'rrp-promo',
      channel: 'card',
      currency: 'NGN',
      raw: {
        status: 'success',
        reference: 'rrp-promo',
        amount: 800000,
        currency: 'NGN',
        channel: 'card',
        split: {
          shares: {
            subaccounts: [{ subaccount_code: SUB, amount: 800000 }],
            integration: 0,
          },
        },
      },
    });

    const result = await service.confirmRidePayment('cust_1', 'ride_test', 'rrp-promo');
    expect(result.promoTopUp).toBe(1000);
    expect(ledger.post).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'drv_1',
        kind: 'promo_subsidy',
        direction: 'credit',
        amount: 1000,
        idempotencyKey: 'ride_split_promo:ride_test',
      }),
    );
    expect(store.settleRidePaymentAtomic).toHaveBeenCalledTimes(1);
  });

  it('rejects a payment when ride earnings changed after checkout started', async () => {
    const original = makeRide();
    const payment = makePayment(original);
    const changed = makeRide({ earnings: 8000 });
    const { service, store } = setup({ ride: changed, payment });

    await expect(
      service.confirmRidePayment('cust_1', 'ride_test', 'rrp-ref'),
    ).rejects.toThrow(/earnings changed/);
    expect(store.settleRidePaymentAtomic).not.toHaveBeenCalled();
  });

  it('keeps the duplicate refund error when the rider retries confirm', async () => {
    const ride = makeRide({ paymentStatus: 'paid', paymentRef: 'rrp-first' });
    const payment = makePayment(ride, {
      providerRef: 'rrp-second',
      status: 'succeeded',
      raw: {
        ...makePayment(ride).raw,
        duplicateRidePayment: true,
        duplicateOf: 'rrp-first',
      },
    });
    const { service, store, paystack } = setup({ ride, payment });

    await expect(
      service.confirmRidePayment('cust_1', 'ride_test', 'rrp-second'),
    ).rejects.toThrow(/recorded for refund/);
    expect(paystack.verify).not.toHaveBeenCalled();
    expect(store.settleRidePaymentAtomic).not.toHaveBeenCalled();
  });

  it('records a duplicate webhook without retrying it forever', async () => {
    const ride = makeRide({ paymentStatus: 'paid', paymentRef: 'rrp-first' });
    const payment = makePayment(ride, { providerRef: 'rrp-second' });
    const { service, store } = setup({ ride, payment });
    (store.settleRidePaymentAtomic as jest.Mock).mockResolvedValueOnce({
      outcome: 'duplicate',
      ride,
    });

    await expect(
      service.handleWebhook({
        event: 'charge.success',
        data: { reference: 'rrp-second' },
      }),
    ).resolves.toBeUndefined();
    expect(store.settleRidePaymentAtomic).toHaveBeenCalledTimes(1);
  });

  it('retries the promo top-up on a repeated settled webhook', async () => {
    const settlement = {
      provider: 'paystack' as const,
      reference: 'rrp-promo',
      driverId: 'drv_1',
      subaccountCode: SUB,
      subaccountName: 'Ada Driver',
      amount: 8000,
      driverShare: 8000,
      platformShare: 0,
      promoTopUp: 1000,
      channel: 'card',
      paystackFee: null,
      verifiedAt: 1,
      settledAt: 1,
    };
    const ride = makeRide({
      paymentStatus: 'paid',
      paymentRef: 'rrp-promo',
      paymentSettlement: settlement,
      paidAt: 1,
    });
    const payment = makePayment(ride, {
      providerRef: 'rrp-promo',
      status: 'succeeded',
    });
    const { service, ledger, paystack } = setup({ ride, payment });

    await service.handleWebhook({
      event: 'charge.success',
      data: { reference: 'rrp-promo' },
    });
    expect(paystack.verify).not.toHaveBeenCalled();
    expect(ledger.post).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'drv_1',
        kind: 'promo_subsidy',
        amount: 1000,
        idempotencyKey: 'ride_split_promo:ride_test',
      }),
    );
  });

  it('ignores wallet top-up and driver-plan webhooks', async () => {
    const { service, paystack, store } = setup({
      payment: {
        ...makePayment(makeRide()),
        raw: { purpose: 'wallet_topup' },
      },
    });
    await service.handleWebhook({
      event: 'charge.success',
      data: { reference: 'rrp-ref' },
    });
    expect((store as { getPaymentByRef: jest.Mock }).getPaymentByRef).toHaveBeenCalled();
    expect(paystack.verify).not.toHaveBeenCalled();
    expect((store as { settleRidePaymentAtomic: jest.Mock }).settleRidePaymentAtomic).not.toHaveBeenCalled();
  });
});
