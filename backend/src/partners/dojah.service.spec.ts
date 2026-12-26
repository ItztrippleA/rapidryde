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
  const store = {
    getKv: jest.fn(),
    setKv: jest.fn(),
    deleteKv: jest.fn(),
  };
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

  it('analyses a NIN slip by URL and reads the status and fields', async () => {
    fetchMock.mockResolvedValueOnce(
      ok({
        entity: {
          status: { overall_status: 1, reason: 'VALID' },
          document_type: { document_name: 'NIN Slip' },
          text_data: [
            { field_key: 'document_number', status: 1, value: '12345678901' },
            { field_key: 'dob', status: 0, value: '' },
          ],
        },
      }),
    );
    const res = await service.analyseDocument({
      imageUrl: 'https://cdn.example/nin.jpg',
    });
    expect(res).toMatchObject({
      valid: true,
      reason: 'VALID',
      documentType: 'NIN Slip',
      extracted: { document_number: '12345678901' },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://sandbox.dojah.io/api/v1/document/analysis');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      input_type: 'url',
      imagefrontside: 'https://cdn.example/nin.jpg',
      document_type: 'NIN_SLIP',
    });
  });

  it('deletes the face collection when it only holds the deleted user', async () => {
    store.getKv.mockResolvedValue('col-1');
    fetchMock
      .mockResolvedValueOnce(
        ok({
          entity: {
            faces: [{ face_id: 'f1', subject_id: 'u1', quality_band: 'good' }],
          },
        }),
      )
      .mockResolvedValueOnce(
        ok({ entity: { collection_id: 'col-1', deleted: true } }),
      );
    await expect(service.deleteFaceForSubject('u1')).resolves.toBe(
      'collection_deleted',
    );
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(
      'https://sandbox.dojah.io/api/v1/face/collection?collection_id=col-1',
    );
    expect(init.method).toBe('DELETE');
    expect(store.deleteKv).toHaveBeenCalledWith('dojah_face_collection_id');
  });

  it('keeps the collection when it holds another user face', async () => {
    store.getKv.mockResolvedValue('col-1');
    fetchMock.mockResolvedValueOnce(
      ok({
        entity: {
          faces: [
            { face_id: 'f1', subject_id: 'u1' },
            { face_id: 'f2', subject_id: 'u2' },
          ],
        },
      }),
    );
    await expect(service.deleteFaceForSubject('u1')).resolves.toBe(
      'skipped_shared',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.deleteKv).not.toHaveBeenCalled();
  });

  it('does nothing when the user has no enrolled face', async () => {
    store.getKv.mockResolvedValue('col-1');
    fetchMock.mockResolvedValueOnce(ok({ entity: { faces: [] } }));
    await expect(service.deleteFaceForSubject('u1')).resolves.toBe('none');
    expect(store.deleteKv).not.toHaveBeenCalled();
  });

  it('rejects a slip that is not a public URL before calling Dojah', async () => {
    await expect(
      service.analyseDocument({ imageUrl: 'file:///nin.jpg' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects NIN values that are not 11 digits before calling Dojah', async () => {
    await expect(service.lookupNin('1234')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
