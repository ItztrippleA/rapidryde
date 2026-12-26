// Keep this unit test free of Nest bootstrap/ESM-only config imports.
jest.mock('../storage/pg-store', () => ({ PgStore: class PgStore {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));

import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DojahService } from './dojah.service';

describe('DojahService', () => {
  const values: Record<string, string> = {};
  const store = { getKv: jest.fn(), setKv: jest.fn() };
  const config = { get: jest.fn((key: string) => values[key]) };
  const service = new DojahService(config as never, store as never);
  const fetchMock = jest.fn();
  const realFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of Object.keys(values)) delete values[key];
    Object.assign(values, {
      DOJAH_APP_ID: 'app-id',
      DOJAH_SECRET_KEY: 'secret-key',
      DOJAH_BASE_URL: 'https://sandbox.dojah.io/',
    });
    (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  });

  afterAll(() => {
    (global as unknown as { fetch: typeof realFetch }).fetch = realFetch;
  });

  function ok(body: unknown) {
    return new Response(JSON.stringify(body), { status: 200 });
  }

  it('calls NIN lookup with raw secret key and AppId headers', async () => {
    fetchMock.mockResolvedValue(
      ok({
        entity: {
          nin: '*******1234',
          firstname: 'Ada',
          surname: 'Okafor',
          birthdate: '02-01-1990',
        },
      }),
    );
    const res = await service.lookupNin('12345678901');
    expect(res).toMatchObject({
      firstName: 'Ada',
      lastName: 'Okafor',
      birthdate: '02-01-1990',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://sandbox.dojah.io/api/v1/kyc/nin?nin=12345678901');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({
      Authorization: 'secret-key',
      AppId: 'app-id',
    });
    expect(init.signal).toBeDefined();
  });

  it('reads the Dojah wallet balance', async () => {
    fetchMock.mockResolvedValueOnce(
      ok({ entity: { wallet_balance: '49940.00' } }),
    );
    await expect(service.walletBalance()).resolves.toBe(49940);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://sandbox.dojah.io/api/v1/balance');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({
      Authorization: 'secret-key',
      AppId: 'app-id',
    });
  });

  it('uses the live Dojah host for prod_ keys even when env says sandbox', async () => {
    values.DOJAH_SECRET_KEY = 'prod_abcdef';
    values.DOJAH_BASE_URL = 'https://sandbox.dojah.io';
    fetchMock.mockResolvedValueOnce(
      ok({ entity: { wallet_balance: '49940.00' } }),
    );
    await expect(service.walletBalance()).resolves.toBe(49940);
    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.dojah.io/api/v1/balance');
  });

  it('sends only documented fields to NIN selfie verify and applies local cutoff', async () => {
    fetchMock.mockResolvedValueOnce(
      ok({
        entity: {
          nin: '*******1234',
          firstname: 'Ada',
          surname: 'Okafor',
          selfie_verification: { match: true, confidence_value: 85 },
        },
      }),
    );
    const low = await service.verifyNinWithSelfie({
      nin: '12345678901',
      selfieImage: `data:image/jpeg;base64,${'A'.repeat(120)}`,
    });
    const lowBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(lowBody).toEqual({
      nin: '12345678901',
      selfie_image: 'A'.repeat(120),
    });
    expect(low.selfie).toEqual({ match: false, confidence: 85 });

    fetchMock.mockResolvedValueOnce(
      ok({
        entity: {
          nin: '*******1234',
          firstname: 'Ada',
          surname: 'Okafor',
          selfie_verification: { match: true, confidence_value: 95 },
        },
      }),
    );
    const high = await service.verifyNinWithSelfie({
      nin: '12345678901',
      selfieImage: 'A'.repeat(120),
      firstName: 'Ada',
      threshold: 80,
    });
    const highBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(highBody).toEqual({
      nin: '12345678901',
      selfie_image: 'A'.repeat(120),
      first_name: 'Ada',
    });
    expect(high.selfie).toEqual({ match: true, confidence: 95 });
  });

  it('reports an empty Dojah wallet as service unavailable', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 'Your balance is low' }), {
        status: 402,
      }),
    );
    const err = await service.lookupNin('12345678901').catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.message).toMatch(/wallet needs funding/i);
  });

  it('reports rejected keys as service unavailable', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    );
    const err = await service.lookupNin('12345678901').catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.message).toMatch(/API keys/i);
  });

  it('maps a 400 to bad request and a 500 to bad gateway', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Invalid NIN' }), { status: 400 }),
    );
    const bad = await service.lookupNin('12345678901').catch((e) => e);
    expect(bad).toBeInstanceOf(BadRequestException);
    expect(bad.message).toBe('Invalid NIN');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Upstream down' }), { status: 500 }),
    );
    const down = await service.lookupNin('12345678901').catch((e) => e);
    expect(down.constructor.name).toBe('BadGatewayException');
  });

  it('rejects NIN values that are not 11 digits before calling Dojah', async () => {
    await expect(service.lookupNin('1234')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
