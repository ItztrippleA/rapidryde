import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PgStore } from '../storage/pg-store';
import type {
  DojahIdentity,
  DriverApplication,
  StoredUser,
  UserIdentity,
} from '../storage/types';
import { DojahService, type DojahNinVerifyResult } from './dojah.service';
import { hashNin } from './nin-hash';
import { decryptNin, encryptNin } from './nin-crypto';

const VERIFY_MODE_KV = 'kyc_verify_mode';
export type KycVerifyMode = 'auto' | 'manual';

@Injectable()
export class KycService {
  private readonly log = new Logger(KycService.name);

  constructor(
    private readonly store: PgStore,
    private readonly dojah: DojahService,
    private readonly config: ConfigService,
  ) {}

  /**
   * NIN check via Dojah lookup with NIN uniqueness:
   * - same NIN cannot verify on two accounts
   *
   * Auto-verify runs when the admin toggle is on "auto" (default) and Dojah is
   * configured. The app sends the NIN + NIN slip photo. If a selfie is sent too,
   * the NIN + face path runs. Without a selfie, a successful NIN lookup that
   * returns holder details approves the account.
   *
   * Manual review is used when the admin toggle is on "manual", Dojah keys are missing, or
   * Dojah fails (wallet low, bad keys, rate limit, network error). A Dojah
   * outage never rejects or blocks the user.
   */
  async verifyNin(
    userId: string,
    input: {
      nin: string;
      selfieImage?: string;
      slipAttached?: boolean;
      slipUrl?: string;
      threshold?: number;
    },
  ) {
    const nin = String(input.nin || '').replace(/\D/g, '');
    if (!/^\d{11}$/.test(nin)) {
      throw new BadRequestException('Enter a valid 11-digit NIN.');
    }

    const user = await this.store.findUserById(userId);
    if (!user) throw new NotFoundException('User not found');

    const selfie = input.selfieImage?.trim() || '';
    const slip = {
      nin,
      slipAttached: Boolean(input.slipAttached),
      slipUrl: input.slipUrl,
    };

    if (!(await this.autoVerifyEnabled()) || user.identity?.needsAdminReview) {
      return this.recordForReview(user, slip);
    }

    const ninHash = hashNin(nin, this.ninPepper());
    // Sandbox test NIN is shared in (dev) — do not lock uniqueness on it.
    const sandboxNin = this.isDevSandboxNin(nin);
    if (!sandboxNin) {
      const ninOwner = await this.store.findUserByNinHash(ninHash, userId);
      if (ninOwner) {
        throw new ConflictException(
          'This NIN is already registered on another Rapyd Ryd account.',
        );
      }
    }

    let collectionId = '';
    let result: DojahNinVerifyResult;
    try {
      if (selfie) {
        collectionId = await this.dojah.ensureFaceCollection();
        const faceHits = await this.dojah.searchFace(selfie, collectionId);
        const foreignFace = faceHits.find((hit) => hit.subjectId !== userId);
        if (foreignFace) {
          throw new ConflictException(
            'This face is already registered on another Rapyd Ryd account.',
          );
        }
      }

      this.log.log(
        `[kyc/nin] user=${userId} mode=${selfie ? 'nin+selfie' : 'nin-lookup-only'} nin=*******${nin.slice(-4)}`,
      );

      result = selfie
        ? await this.dojah.verifyNinWithSelfie({
            nin,
            selfieImage: selfie,
            firstName: user.firstName,
            lastName: user.lastName,
            threshold: input.threshold,
          })
        : await this.dojah.lookupNin(nin);
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : String(error);
      this.log.warn(
        `[kyc/nin] Dojah check failed for user=${userId}: ${reason}. Queued for manual review.`,
      );
      return this.recordForReview(user, slip);
    }

    this.log.log(
      `[kyc/nin] dojah parsed result=${JSON.stringify({
        maskedNin: result.maskedNin,
        firstName: result.firstName,
        lastName: result.lastName,
        middleName: result.middleName,
        gender: result.gender,
        birthdate: result.birthdate,
        selfie: result.selfie,
      })}`,
    );

    // With no selfie, Dojah must return the NIN holder details to approve.
    const hasDojahDetails = Boolean(
      result.firstName.trim() ||
        result.lastName.trim() ||
        result.birthdate.trim(),
    );
    const approved = selfie ? result.selfie.match === true : hasDojahDetails;
    const failureReason = approved
      ? ''
      : selfie
        ? `Face did not match the NIN photo (score ${Math.round(result.selfie.confidence)}). Retake in even light, face the camera, no glasses if possible.`
        : 'Dojah could not identify your details for this NIN. Check the number and try again.';

    let faceId = user.identity?.faceId || '';
    if (approved && selfie && collectionId) {
      try {
        const enrolled = await this.dojah.enrollFace({
          selfieImage: selfie,
          subjectId: userId,
          collectionId,
        });
        faceId = enrolled.faceId || faceId;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Face enrollment failed.';
        throw new BadRequestException(
          `Identity matched, but we could not lock your face for uniqueness: ${message}`,
        );
      }
    }

    const now = Date.now();
    const slipCheck = await this.analyseSlip(
      input.slipUrl?.trim() || user.identity?.slipUrl,
    );
    const dojah: DojahIdentity = {
      ...dojahIdentity(result, hasDojahDetails, now),
      ...(slipCheck ? { slipCheck } : {}),
    };
    const identity: UserIdentity = {
      maskedNin: maskNin(nin),
      ninEnc: encryptNin(nin, this.ninPepper()),
      slipUrl: input.slipUrl?.trim() || undefined,
      slipAttached: Boolean(input.slipAttached),
      dojah,
      status: approved ? 'approved' : 'rejected',
      failureReason,
      consented: true,
      matchConfidence: selfie ? result.selfie.confidence : undefined,
      provider: 'dojah',
      faceId: faceId || undefined,
      verifiedAt: now,
      updatedAt: now,
    };

    try {
      await this.store.upsertUser({
        ...user,
        identity,
        ninHash: approved && !sandboxNin ? ninHash : user.ninHash,
        firstName: user.firstName || result.firstName || user.firstName,
        lastName: user.lastName || result.lastName || user.lastName,
        middleName: user.middleName || result.middleName || user.middleName,
        gender: user.gender || result.gender || user.gender,
        dob: user.dob || normalizeDob(result.birthdate) || user.dob,
        updatedAt: now,
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (/users_nin_hash_uidx|nin_hash/i.test(text)) {
        throw new ConflictException(
          'This NIN is already registered on another Rapyd Ryd account.',
        );
      }
      throw error;
    }

    if (user.role === 'driver') {
      await this.mergeApplicationIdentity(userId, {
        maskedNin: identity.maskedNin,
        slipUrl: identity.slipUrl,
        slipAttached: identity.slipAttached,
        dojah: identity.dojah,
        status: identity.status,
        failureReason,
        consented: true,
        matchConfidence: selfie ? result.selfie.confidence : undefined,
        provider: identity.provider,
        faceId: identity.faceId,
        verifiedAt: identity.verifiedAt,
      });
    }

    const payload = {
      status: identity.status,
      masked: identity.maskedNin,
      match: selfie ? result.selfie.match : approved,
      confidence: selfie ? result.selfie.confidence : undefined,
      failureReason: failureReason || undefined,
      firstName: result.firstName || undefined,
      lastName: result.lastName || undefined,
      selfieRequired: false,
    };
    this.log.log(`[kyc/nin] client response=${JSON.stringify(payload)}`);
    return payload;
  }

  /**
   * Admin-only re-run of the Dojah check for a user, using the NIN the user
   * submitted in the app (stored encrypted). No NIN typing by the desk.
   */
  async rerunDojahForUser(userId: string) {
    const user = await this.store.findUserById(userId);
    if (!user) throw new NotFoundException('User not found');

    const nin = decryptNin(user.identity?.ninEnc || '', this.ninPepper());
    if (!/^\d{11}$/.test(nin)) {
      throw new BadRequestException(
        'No saved NIN for this user. Ask the user to submit the NIN again in the app.',
      );
    }

    let result: DojahNinVerifyResult;
    try {
      result = await this.dojah.lookupNin(nin);
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ServiceUnavailableException ||
        error instanceof BadGatewayException ||
        error instanceof ConflictException
      ) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new BadGatewayException(`Dojah lookup failed: ${message}`);
    }

    const found = Boolean(
      result.firstName.trim() ||
        result.lastName.trim() ||
        result.birthdate.trim(),
    );
    const now = Date.now();
    const failureReason = found
      ? ''
      : 'Dojah could not identify your details for this NIN.';
    const sandboxNin = this.isDevSandboxNin(nin);
    let ninHash = user.ninHash;
    if (found && !sandboxNin && !ninHash) {
      ninHash = hashNin(nin, this.ninPepper());
      const owner = await this.store.findUserByNinHash(ninHash, userId);
      if (owner) {
        throw new ConflictException(
          'This NIN is already registered on another Rapyd Ryd account.',
        );
      }
    }

    const slipCheck = await this.analyseSlip(user.identity?.slipUrl);
    const dojah: DojahIdentity = {
      ...dojahIdentity(result, found, now),
      ...(slipCheck ? { slipCheck } : {}),
    };
    const identity: UserIdentity = {
      ...(user.identity || {}),
      maskedNin: maskNin(nin),
      ninEnc: user.identity?.ninEnc,
      dojah,
      status: found ? 'approved' : 'rejected',
      failureReason,
      consented: true,
      provider: 'dojah',
      verifiedAt: now,
      updatedAt: now,
    };

    try {
      await this.store.upsertUser({
        ...user,
        identity,
        ninHash,
        firstName: user.firstName || result.firstName || user.firstName,
        lastName: user.lastName || result.lastName || user.lastName,
        middleName: user.middleName || result.middleName || user.middleName,
        gender: user.gender || result.gender || user.gender,
        dob: user.dob || normalizeDob(result.birthdate) || user.dob,
        updatedAt: now,
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (/users_nin_hash_uidx|nin_hash/i.test(text)) {
        throw new ConflictException(
          'This NIN is already registered on another Rapyd Ryd account.',
        );
      }
      throw error;
    }

    if (user.role === 'driver') {
      await this.mergeApplicationIdentity(userId, {
        maskedNin: identity.maskedNin,
        dojah: identity.dojah,
        status: identity.status,
        failureReason,
        consented: true,
        provider: identity.provider,
        verifiedAt: now,
        updatedAt: now,
      });
    }

    this.log.log(
      `[kyc/admin-rerun] user=${userId} found=${found} savedStatus=${identity.status}`,
    );

    return {
      found,
      status: found ? 'verified' : 'not_found',
      masked: maskNin(nin),
      firstName: result.firstName || undefined,
      middleName: result.middleName || undefined,
      lastName: result.lastName || undefined,
      gender: result.gender || undefined,
      birthdate: result.birthdate || undefined,
      provider: 'dojah',
      checkedAt: now,
      dojah,
      savedStatus: identity.status,
      failureReason: failureReason || undefined,
    };
  }

  /** Admin-only live Dojah NIN lookup. The NIN is not stored. */
  async lookupNinForAdmin(ninRaw: string) {
    const nin = String(ninRaw || '').replace(/\D/g, '');
    if (!/^\d{11}$/.test(nin)) {
      throw new BadRequestException('Enter a valid 11-digit NIN.');
    }

    let result: DojahNinVerifyResult;
    try {
      result = await this.dojah.lookupNin(nin);
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ServiceUnavailableException ||
        error instanceof BadGatewayException
      ) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new BadGatewayException(`Dojah lookup failed: ${message}`);
    }

    const found = Boolean(
      result.firstName.trim() ||
        result.lastName.trim() ||
        result.birthdate.trim(),
    );
    return {
      found,
      status: found ? 'verified' : 'not_found',
      masked: maskNin(nin),
      firstName: result.firstName || undefined,
      middleName: result.middleName || undefined,
      lastName: result.lastName || undefined,
      gender: result.gender || undefined,
      birthdate: result.birthdate || undefined,
      provider: 'dojah',
      checkedAt: Date.now(),
    };
  }

  /** Current mode. The admin toggle wins over the KYC_AUTO_VERIFY default. */
  async verifyMode(): Promise<KycVerifyMode> {
    const stored = await this.store.getKv(VERIFY_MODE_KV);
    if (stored === 'manual' || stored === 'auto') return stored;
    return this.config.get<string>('KYC_AUTO_VERIFY') === 'false'
      ? 'manual'
      : 'auto';
  }

  async settings() {
    const mode = await this.verifyMode();
    const dojahConfigured = this.dojah.configured();
    return {
      mode,
      autoVerify: mode === 'auto' && dojahConfigured,
      dojahConfigured,
    };
  }

  /** Admin desk: Dojah wallet balance so low funds are seen before a 402. */
  async walletStatus() {
    const threshold = this.lowBalanceThreshold();
    if (!this.dojah.configured()) {
      return { configured: false, balance: null, low: false, threshold };
    }
    try {
      const balance = await this.dojah.walletBalance();
      return {
        configured: true,
        balance,
        low: balance < threshold,
        threshold,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn(`[kyc] could not read Dojah wallet balance: ${message}`);
      return {
        configured: true,
        balance: null,
        low: false,
        threshold,
        error: message,
      };
    }
  }

  private lowBalanceThreshold() {
    const raw = Number(this.config.get<string>('DOJAH_LOW_BALANCE_THRESHOLD'));
    return Number.isFinite(raw) && raw >= 0 ? raw : 500;
  }

  /** Admin switch: "auto" uses Dojah, "manual" sends new NINs to review. */
  async setVerifyMode(raw: string) {
    const mode: KycVerifyMode | null =
      raw === 'manual' ? 'manual' : raw === 'auto' ? 'auto' : null;
    if (!mode) {
      throw new BadRequestException('Mode must be "auto" or "manual".');
    }
    if (mode === 'auto' && !this.dojah.configured()) {
      throw new BadRequestException(
        'Dojah keys are not configured on the server.',
      );
    }
    await this.store.setKv(VERIFY_MODE_KV, mode);
    this.log.log(`[kyc] verification mode set to ${mode}`);
    return this.settings();
  }

  /**
   * Send the uploaded NIN slip to Dojah document analysis. Never throws:
   * a failure is saved on the result and never blocks or rejects the user.
   */
  private async analyseSlip(slipUrl?: string): Promise<DojahIdentity['slipCheck']> {
    const url = slipUrl?.trim() || '';
    if (!url || !/^https?:\/\//i.test(url) || !this.dojah.configured()) {
      return undefined;
    }
    try {
      const result = await this.dojah.analyseDocument({ imageUrl: url });
      const number = (result.extracted.document_number || '').replace(/\D/g, '');
      return {
        valid: result.valid,
        reason: result.reason || undefined,
        documentType: result.documentType || undefined,
        documentNumberMasked: number ? maskNin(number) : undefined,
        checkedAt: result.checkedAt,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.log.warn(`[kyc/nin] Dojah slip analysis failed: ${reason}`);
      return { valid: null, error: reason, checkedAt: Date.now() };
    }
  }

  /** Automated NIN checks run in auto mode when Dojah is configured. */
  private async autoVerifyEnabled() {
    if ((await this.verifyMode()) === 'manual') return false;
    return this.dojah.configured();
  }

  /** Store the submission as pending and let the desk verify it by hand. */
  private async recordForReview(
    user: StoredUser,
    input: { nin: string; slipAttached: boolean; slipUrl?: string },
  ) {
    const identity: UserIdentity = {
      maskedNin: maskNin(input.nin),
      ninEnc: encryptNin(input.nin, this.ninPepper()),
      slipUrl: input.slipUrl?.trim() || undefined,
      slipAttached: input.slipAttached,
      status: 'pending',
      failureReason: '',
      consented: true,
      provider: 'manual',
      updatedAt: Date.now(),
    };

    const ninHash = hashNin(input.nin, this.ninPepper());
    const sandboxNin = this.isDevSandboxNin(input.nin);
    if (!sandboxNin) {
      const owner = await this.store.findUserByNinHash(ninHash, user.id);
      if (owner) {
        throw new ConflictException(
          'This NIN is already registered on another Rapyd Ryd account.',
        );
      }
    }

    let saved: StoredUser;
    try {
      saved = await this.store.upsertUser({
        ...user,
        identity,
        ninHash: sandboxNin ? user.ninHash : ninHash,
        updatedAt: Date.now(),
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (/users_nin_hash_uidx|nin_hash/i.test(text)) {
        throw new ConflictException(
          'This NIN is already registered on another Rapyd Ryd account.',
        );
      }
      throw error;
    }

    this.log.log(
      `[kyc/nin] user=${saved.id} queued for manual review nin=*******${input.nin.slice(-4)} slip=${input.slipAttached}`,
    );

    if (saved.role === 'driver') {
      await this.mergeApplicationIdentity(
        saved.id,
        {
          maskedNin: identity.maskedNin,
          slipUrl: identity.slipUrl,
          slipAttached: identity.slipAttached,
          status: 'pending',
          failureReason: '',
          consented: true,
          provider: 'manual',
          updatedAt: identity.updatedAt,
        },
        true,
      );
    }

    return {
      status: 'pending' as const,
      masked: identity.maskedNin,
      selfieRequired: false,
      provider: 'manual',
    };
  }

  /** Dojah sandbox test NIN — reusable while not in production. */
  private isDevSandboxNin(nin: string) {
    if (this.config.get<string>('NODE_ENV') === 'production') return false;
    return nin === '70123456789';
  }

  private ninPepper() {
    return (
      this.config.get<string>('DOJAH_NIN_PEPPER')?.trim() ||
      this.config.get<string>('JWT_SECRET')?.trim() ||
      'rapyd-ryd'
    );
  }

  private async mergeApplicationIdentity(
    userId: string,
    identity: Record<string, unknown>,
    replace = false,
  ) {
    const current =
      (await this.store.getDriverApplication(userId)) ||
      ({
        userId,
        profile: {},
        identity: {},
        licence: {},
        vehicle: {},
        inspection: {},
        bank: {},
        emergency: {},
        status: 'draft',
        submittedAt: null,
        updatedAt: Date.now(),
      } satisfies DriverApplication);

    await this.store.upsertDriverApplication({
      ...current,
      identity: replace ? { ...identity } : { ...current.identity, ...identity },
      updatedAt: Date.now(),
    });
  }
}

function maskNin(nin: string) {
  return `*******${nin.slice(-4)}`;
}

/** Trim a Dojah result into the stored admin details. */
function dojahIdentity(
  result: DojahNinVerifyResult,
  found: boolean,
  checkedAt: number,
): DojahIdentity {
  return {
    found,
    firstName: result.firstName.trim() || undefined,
    middleName: result.middleName.trim() || undefined,
    lastName: result.lastName.trim() || undefined,
    gender: result.gender.trim() || undefined,
    birthdate: result.birthdate.trim() || undefined,
    checkedAt,
  };
}

function normalizeDob(value: string) {
  const raw = value.trim();
  if (!raw) return '';
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return raw;
}
