// Keep this unit test free of Nest bootstrap/ESM-only config imports.
jest.mock('../storage/pg-store', () => ({ PgStore: class PgStore {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));

import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { KycService } from './kyc.service';

describe('KycService Dojah NIN check', () => {
  const configValues: Record<string, string> = {};
  const store = {
    findUserById: jest.fn(),
    findUserByNinHash: jest.fn(),
    upsertUser: jest.fn(),
    getDriverApplication: jest.fn(),
    upsertDriverApplication: jest.fn(),
    getKv: jest.fn(),
    setKv: jest.fn(),
  };
  const dojah = {
    configured: jest.fn(),
    lookupNin: jest.fn(),
    verifyNinWithSelfie: jest.fn(),
    ensureFaceCollection: jest.fn(),
    searchFace: jest.fn(),
    enrollFace: jest.fn(),
    walletBalance: jest.fn(),
    analyseDocument: jest.fn(),
  };
  const config = { get: jest.fn((key: string) => configValues[key]) };
  const service = new KycService(
    store as never,
    dojah as never,
    config as never,
  );

  const user = {
    id: 'u1',
    role: 'customer',
    phone: '+2348000000000',
    status: 'active',
    createdAt: 1,
  };

  const holder = {
    maskedNin: '*******6789',
    firstName: 'Ada',
    lastName: 'Okafor',
    middleName: '',
    gender: 'f',
    birthdate: '1990-01-02',
    selfie: { match: false, confidence: 0 },
    raw: {},
  };

  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of Object.keys(configValues)) delete configValues[key];
    store.findUserById.mockResolvedValue(user);
    store.findUserByNinHash.mockResolvedValue(null);
    store.upsertUser.mockImplementation(async (next) => next);
    store.getDriverApplication.mockResolvedValue(null);
    store.upsertDriverApplication.mockImplementation(async (next) => next);
    store.getKv.mockResolvedValue(null);
    store.setKv.mockResolvedValue(undefined);
    dojah.configured.mockReturnValue(true);
    dojah.analyseDocument.mockResolvedValue({
      valid: true,
      reason: 'VALID',
      documentType: 'NIN Slip',
      extracted: { document_number: '12345678901' },
      checkedAt: 2,
    });
  });

  it('approves from a Dojah NIN lookup and stores the slip photo', async () => {
    dojah.lookupNin.mockResolvedValue(holder);
    const res = await service.verifyNin('u1', {
      nin: '12345678901',
      slipAttached: true,
      slipUrl: 'https://cdn.example/nin.jpg',
    });
    expect(res.status).toBe('approved');
    expect(dojah.lookupNin).toHaveBeenCalledWith('12345678901');
    const saved = store.upsertUser.mock.calls[0][0];
    expect(saved.identity).toMatchObject({
      status: 'approved',
      provider: 'dojah',
      maskedNin: '*******8901',
      slipUrl: 'https://cdn.example/nin.jpg',
      slipAttached: true,
    });
    expect(saved.ninHash).toMatch(/^[a-f0-9]{64}$/);
    expect(saved.firstName).toBe('Ada');
    expect(saved.identity.ninEnc).toMatch(/^v1:/);
    expect(JSON.stringify(saved.identity)).not.toContain('12345678901');
  });

  it('sends the NIN slip to Dojah document analysis and saves the masked result', async () => {
    dojah.lookupNin.mockResolvedValue(holder);
    const res = await service.verifyNin('u1', {
      nin: '12345678901',
      slipAttached: true,
      slipUrl: 'https://cdn.example/nin.jpg',
    });
    expect(res.status).toBe('approved');
    expect(dojah.analyseDocument).toHaveBeenCalledWith({
      imageUrl: 'https://cdn.example/nin.jpg',
    });
    const saved = store.upsertUser.mock.calls[0][0];
    expect(saved.identity.dojah.slipCheck).toMatchObject({
      valid: true,
      reason: 'VALID',
      documentType: 'NIN Slip',
      documentNumberMasked: '*******8901',
    });
    expect(JSON.stringify(saved.identity)).not.toContain('12345678901');
  });

  it('keeps the NIN lookup result when slip analysis fails', async () => {
    dojah.lookupNin.mockResolvedValue(holder);
    dojah.analyseDocument.mockRejectedValue(
      new ServiceUnavailableException('Dojah wallet needs funding before verification can run.'),
    );
    const res = await service.verifyNin('u1', {
      nin: '12345678901',
      slipAttached: true,
      slipUrl: 'https://cdn.example/nin.jpg',
    });
    expect(res.status).toBe('approved');
    const saved = store.upsertUser.mock.calls[0][0];
    expect(saved.identity.dojah.slipCheck).toMatchObject({ valid: null });
    expect(saved.identity.dojah.slipCheck.error).toMatch(/wallet needs funding/i);
  });

  it('queues manual review when the Dojah wallet is empty (402)', async () => {
    dojah.lookupNin.mockRejectedValue(
      new ServiceUnavailableException(
        'Dojah wallet needs funding before verification can run.',
      ),
    );
    const res = await service.verifyNin('u1', {
      nin: '12345678901',
      slipAttached: true,
      slipUrl: 'https://cdn.example/nin.jpg',
    });
    expect(res).toMatchObject({ status: 'pending', provider: 'manual' });
    const saved = store.upsertUser.mock.calls[0][0];
    expect(saved.identity.status).toBe('pending');
    expect(saved.identity.failureReason).toBe('');
    expect(saved.ninHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects when Dojah finds no holder details for the NIN', async () => {
    dojah.lookupNin.mockResolvedValue({
      ...holder,
      firstName: '',
      lastName: '',
      birthdate: '',
    });
    const res = await service.verifyNin('u1', { nin: '12345678901' });
    expect(res.status).toBe('rejected');
    expect(store.upsertUser.mock.calls[0][0].identity.status).toBe('rejected');
  });

  it('blocks a NIN that belongs to another account without calling Dojah', async () => {
    store.findUserByNinHash.mockResolvedValue({ id: 'u2' });
    await expect(
      service.verifyNin('u1', { nin: '12345678901' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(dojah.lookupNin).not.toHaveBeenCalled();
  });

  it('uses manual review when KYC_AUTO_VERIFY=false', async () => {
    configValues.KYC_AUTO_VERIFY = 'false';
    const res = await service.verifyNin('u1', { nin: '12345678901' });
    expect(res.status).toBe('pending');
    expect(dojah.lookupNin).not.toHaveBeenCalled();
  });

  it('passes through a Dojah 400 validation error', async () => {
    dojah.lookupNin.mockRejectedValue(new BadRequestException('Invalid NIN'));
    await expect(
      service.verifyNin('u1', { nin: '12345678901' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns a mapped admin lookup result', async () => {
    dojah.lookupNin.mockResolvedValue(holder);
    const res = await service.lookupNinForAdmin('12345678901');
    expect(res).toMatchObject({
      found: true,
      status: 'verified',
      masked: '*******8901',
      firstName: 'Ada',
    });
  });

  it('uses auto mode by default and reports it in settings', async () => {
    await expect(service.settings()).resolves.toEqual({
      mode: 'auto',
      autoVerify: true,
      dojahConfigured: true,
    });
  });

  it('switches to manual review through the admin toggle', async () => {
    store.setKv.mockResolvedValue(undefined);
    store.getKv.mockImplementation(async (key: string) =>
      key === 'kyc_verify_mode' ? 'manual' : null,
    );
    const res = await service.setVerifyMode('manual');
    expect(store.setKv).toHaveBeenCalledWith('kyc_verify_mode', 'manual');
    expect(res).toMatchObject({ mode: 'manual', autoVerify: false });

    const submitted = await service.verifyNin('u1', { nin: '12345678901' });
    expect(submitted).toMatchObject({ status: 'pending', provider: 'manual' });
    expect(dojah.lookupNin).not.toHaveBeenCalled();
  });

  it('turns auto mode back on from the admin toggle', async () => {
    store.getKv.mockImplementation(async (key: string) =>
      key === 'kyc_verify_mode' ? 'auto' : null,
    );
    dojah.lookupNin.mockResolvedValue(holder);
    const res = await service.setVerifyMode('auto');
    expect(store.setKv).toHaveBeenCalledWith('kyc_verify_mode', 'auto');
    expect(res).toMatchObject({ mode: 'auto', autoVerify: true });
  });

  it('rejects an unknown verification mode', async () => {
    await expect(service.setVerifyMode('nope')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('does not allow auto mode when Dojah keys are missing', async () => {
    dojah.configured.mockReturnValue(false);
    await expect(service.setVerifyMode('auto')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(store.setKv).not.toHaveBeenCalled();
  });

  it('reports a healthy Dojah wallet balance', async () => {
    dojah.walletBalance.mockResolvedValue(49940);
    await expect(service.walletStatus()).resolves.toEqual({
      configured: true,
      balance: 49940,
      low: false,
      threshold: 500,
    });
  });

  it('flags a low Dojah wallet balance', async () => {
    configValues.DOJAH_LOW_BALANCE_THRESHOLD = '1000';
    dojah.walletBalance.mockResolvedValue(250);
    await expect(service.walletStatus()).resolves.toMatchObject({
      balance: 250,
      low: true,
      threshold: 1000,
    });
  });

  it('returns an error field when the balance call fails', async () => {
    dojah.walletBalance.mockRejectedValue(
      new ServiceUnavailableException('Dojah rejected the API keys.'),
    );
    await expect(service.walletStatus()).resolves.toMatchObject({
      balance: null,
      low: false,
      error: 'Dojah rejected the API keys.',
    });
  });

  it('re-runs Dojah for a user with the saved encrypted NIN', async () => {
    dojah.lookupNin.mockRejectedValueOnce(
      new ServiceUnavailableException(
        'Dojah wallet needs funding before verification can run.',
      ),
    );
    const first = await service.verifyNin('u1', {
      nin: '12345678901',
      slipAttached: true,
    });
    expect(first.status).toBe('pending');
    const saved = store.upsertUser.mock.calls[0][0];
    expect(saved.identity.ninEnc).toMatch(/^v1:/);

    store.findUserById.mockResolvedValue(saved);
    dojah.lookupNin.mockResolvedValueOnce(holder);
    const res = await service.rerunDojahForUser('u1');
    expect(dojah.lookupNin).toHaveBeenLastCalledWith('12345678901');
    expect(res).toMatchObject({
      found: true,
      status: 'verified',
      savedStatus: 'approved',
      masked: '*******8901',
    });
    const updated = store.upsertUser.mock.calls[1][0];
    expect(updated.identity.status).toBe('approved');
    expect(updated.identity.ninEnc).toBe(saved.identity.ninEnc);
  });

  it('asks for a new NIN submission when no encrypted NIN is on file', async () => {
    await expect(service.rerunDojahForUser('u1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(dojah.lookupNin).not.toHaveBeenCalled();
  });
});
