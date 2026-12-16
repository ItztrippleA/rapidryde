import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PgStore } from '../storage/pg-store';
import type {
  DriverApplication,
  StoredUser,
  UserIdentity,
} from '../storage/types';
import { DojahService } from './dojah.service';
import { hashNin } from './nin-hash';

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
   * Face match is hidden for now. If a selfie is sent, the old NIN + face
   * path still runs. Without a selfie, a successful NIN lookup approves.
   *
   * Manual review is only used when KYC_AUTO_VERIFY=false or Dojah keys are
   * missing.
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

    // Fallback manual-review path: collect the NIN + uploaded NIN photo and
    // leave the account pending. Used only when Dojah is off (KYC_AUTO_VERIFY=false)
    // or the Dojah keys are not configured.
    if (!this.autoVerifyEnabled()) {
      return this.recordForReview(user, {
        nin,
        slipAttached: Boolean(input.slipAttached),
        slipUrl: input.slipUrl,
      });
    }

    const selfie = input.selfieImage?.trim() || '';

    const ninHash = hashNin(nin, this.ninPepper());
    const sandboxNin = this.isDevSandboxNin(nin);
    if (sandboxNin) {
      this.log.warn(
        `[kyc/nin] (dev) allowing reusable sandbox NIN *******${nin.slice(-4)}`,
      );
    } else {
      const ninOwner = await this.store.findUserByNinHash(ninHash, userId);
      if (ninOwner) {
        throw new ConflictException(
          'This NIN is already registered on another Rapyd Ryd account.',
        );
      }
    }

    let collectionId = '';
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

    const result = selfie
      ? await this.dojah.verifyNinWithSelfie({
          nin,
          selfieImage: selfie,
          firstName: user.firstName,
          lastName: user.lastName,
          threshold: input.threshold,
        })
      : await this.dojah.lookupNin(nin);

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
    if (approved) {
      if (!sandboxNin) {
        const raced = await this.store.findUserByNinHash(ninHash, userId);
        if (raced) {
          throw new ConflictException(
            'This NIN is already registered on another Rapyd Ryd account.',
          );
        }
      }

      if (selfie && collectionId) {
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
    }

    const identity: UserIdentity = {
      maskedNin: maskNin(nin),
      slipAttached: Boolean(input.slipAttached),
      status: approved ? 'approved' : 'rejected',
      failureReason,
      consented: true,
      matchConfidence: selfie ? result.selfie.confidence : undefined,
      provider: 'dojah',
      faceId: faceId || undefined,
      verifiedAt: Date.now(),
      updatedAt: Date.now(),
    };

    try {
      await this.store.upsertUser({
        ...user,
        identity,
        // Sandbox NIN is shared in (dev) — do not lock uniqueness on it.
        ninHash: approved && !sandboxNin ? ninHash : user.ninHash,
        firstName: user.firstName || result.firstName || user.firstName,
        lastName: user.lastName || result.lastName || user.lastName,
        middleName: user.middleName || result.middleName || user.middleName,
        gender: user.gender || result.gender || user.gender,
        dob: user.dob || normalizeDob(result.birthdate) || user.dob,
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

    if (user.role === 'driver') {
      await this.mergeApplicationIdentity(userId, {
        maskedNin: identity.maskedNin,
        slipAttached: identity.slipAttached,
        status: approved ? 'approved' : 'rejected',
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

  /** Admin-only live Dojah NIN lookup. The NIN is not stored. */
  async lookupNinForAdmin(ninRaw: string) {
    const nin = String(ninRaw || '').replace(/\D/g, '');
    if (!/^\d{11}$/.test(nin)) {
      throw new BadRequestException('Enter a valid 11-digit NIN.');
    }
    const result = await this.dojah.lookupNin(nin);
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

  /** Automated NIN + face checks are on by default when Dojah is configured. */
  private autoVerifyEnabled() {
    if (this.config.get<string>('KYC_AUTO_VERIFY') === 'false') return false;
    return this.dojah.configured();
  }

  /** Store the submission as pending and let the desk verify it by hand. */
  private async recordForReview(
    user: StoredUser,
    input: { nin: string; slipAttached: boolean; slipUrl?: string },
  ) {
    const identity: UserIdentity = {
      maskedNin: maskNin(input.nin),
      slipUrl: input.slipUrl?.trim() || undefined,
      slipAttached: input.slipAttached,
      status: 'pending',
      failureReason: '',
      consented: true,
      provider: 'manual',
      updatedAt: Date.now(),
    };

    const saved = await this.store.upsertUser({
      ...user,
      identity,
      updatedAt: Date.now(),
    });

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
