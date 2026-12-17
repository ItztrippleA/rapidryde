// Keep this unit test free of Nest bootstrap/ESM-only config imports.
jest.mock('../storage/pg-store', () => ({ PgStore: class PgStore {} }));
jest.mock('../subscriptions/subscriptions.service', () => ({
  SubscriptionsService: class SubscriptionsService {},
}));

import { ForbiddenException } from '@nestjs/common';
import { DriversService } from './drivers.service';

describe('DriversService duty approval gate', () => {
  const subscriptions = { assertCanGoOnline: jest.fn() };
  const commission = {
    assertCanGoOnline: jest.fn(),
    status: jest.fn(),
  };

  function completeApplication() {
    return {
      identity: {
        maskedNin: '*******1234',
        slipAttached: true,
        slipUrl: 'file:///nin-slip.jpg',
      },
      vehicle: {
        make: 'Toyota',
        model: 'Camry',
        year: '2015',
        colour: 'Black',
        plate: 'ABC-123',
        category: 'Sedan',
        fuelType: 'Fuel',
        insuranceExpiry: '2030-01-01',
        regUri: 'file:///reg.jpg',
        photoUri: 'file:///car.jpg',
        insuranceUri: 'file:///insurance.jpg',
      },
      bank: {
        bankName: 'Zenith Bank',
        bankCode: '057',
        maskedAccount: '******1234',
        status: 'verified',
      },
    };
  }

  function harness(status: string, application = completeApplication()) {
    const store = {
      getPresence: jest.fn().mockResolvedValue(null),
      findUserById: jest.fn().mockResolvedValue({ id: 'driver-1', status }),
      getDriverApplication: jest.fn().mockResolvedValue(application),
      assertPresenceOnline: jest.fn().mockResolvedValue({ online: true }),
    };
    return {
      service: new DriversService(
        store as never,
        subscriptions as never,
        commission as never,
      ),
      store,
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    subscriptions.assertCanGoOnline.mockResolvedValue({
      active: true,
      status: 'active',
    });
    commission.assertCanGoOnline.mockResolvedValue({
      debt: 0,
      graceLimit: 2,
      graceUsed: 0,
      tripsLeft: 2,
      blocked: false,
    });
  });

  it('refuses duty while the account is under review', async () => {
    const { service, store } = harness('under_review');

    await expect(service.goOnline('driver-1', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(store.assertPresenceOnline).not.toHaveBeenCalled();
    expect(subscriptions.assertCanGoOnline).not.toHaveBeenCalled();
  });

  it('refuses duty while the account is suspended', async () => {
    const { service } = harness('suspended');

    await expect(service.goOnline('driver-1', {})).rejects.toMatchObject({
      response: { code: 'account_suspended' },
    });
  });

  it('allows duty once the account is active', async () => {
    const { service, store } = harness('active');

    await service.goOnline('driver-1', {});

    expect(subscriptions.assertCanGoOnline).toHaveBeenCalledWith('driver-1');
    expect(commission.assertCanGoOnline).toHaveBeenCalledWith('driver-1');
    expect(store.assertPresenceOnline).toHaveBeenCalled();
  });

  it('refuses duty while pending commission blocks the driver', async () => {
    const { service, store } = harness('active');
    commission.assertCanGoOnline.mockRejectedValueOnce(
      new ForbiddenException({ code: 'commission_pending' }),
    );

    await expect(service.goOnline('driver-1', {})).rejects.toMatchObject({
      response: { code: 'commission_pending' },
    });
    expect(store.assertPresenceOnline).not.toHaveBeenCalled();
  });

  it('refuses duty without a NIN and NIN photo', async () => {
    const application = completeApplication();
    application.identity = {
      maskedNin: '*******1234',
      slipAttached: false,
      slipUrl: '',
    };
    const { service, store } = harness('active', application);

    await expect(service.goOnline('driver-1', {})).rejects.toMatchObject({
      response: { code: 'identity_required' },
    });
    expect(subscriptions.assertCanGoOnline).not.toHaveBeenCalled();
    expect(store.assertPresenceOnline).not.toHaveBeenCalled();
  });

  it('refuses duty without vehicle information', async () => {
    const application = completeApplication();
    application.vehicle = { ...application.vehicle, make: '' };
    const { service, store } = harness('active', application);

    await expect(service.goOnline('driver-1', {})).rejects.toMatchObject({
      response: { code: 'vehicle_required' },
    });
    expect(subscriptions.assertCanGoOnline).not.toHaveBeenCalled();
    expect(store.assertPresenceOnline).not.toHaveBeenCalled();
  });

  it('refuses duty without bank details', async () => {
    const application = completeApplication();
    application.bank = {
      bankName: '',
      bankCode: '',
      maskedAccount: '',
      status: 'missing',
    };
    const { service, store } = harness('active', application);

    await expect(service.goOnline('driver-1', {})).rejects.toMatchObject({
      response: { code: 'bank_required' },
    });
    expect(subscriptions.assertCanGoOnline).not.toHaveBeenCalled();
    expect(store.assertPresenceOnline).not.toHaveBeenCalled();
  });
});
