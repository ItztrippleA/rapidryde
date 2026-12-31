import {
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { compareSync, hashSync } from 'bcryptjs';
import { randomInt } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { v4 as uuidv4 } from 'uuid';
import { AuditService } from '../audit/audit.service';
import { allocatePublicCode } from '../lib/public-code';
import { DojahService } from '../partners/dojah.service';
import { JobsService } from '../queue/jobs.service';
import { CloudinaryService } from '../uploads/cloudinary.service';
import { PgStore } from '../storage/pg-store';
import type { StoredUser } from '../storage/types';
import type { JwtPayload, Role } from './auth.types';

export type RegisterInput = {
  phone: string;
  password: string;
  role: Role;
  verificationToken: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  middleName?: string;
  email?: string;
  referral?: string;
  photoUrl?: string;
};

export type ResetInput = {
  phone: string;
  password: string;
  verificationToken: string;
  role?: Role;
};

/** Request facts saved on audit rows. */
export type RequestMeta = { ip?: string; userAgent?: string };

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly log = new Logger(AuthService.name);
  private googleClient: OAuth2Client | null = null;

  constructor(
    private readonly store: PgStore,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly jobs: JobsService,
    private readonly dojah: DojahService,
    private readonly cloudinary: CloudinaryService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    await this.ensureAdmin();
    const audiences = this.googleAudiences();
    if (audiences.length) this.googleClient = new OAuth2Client(audiences[0]);
  }

  /** All Google OAuth client IDs that may mint ID tokens (customer + driver apps). */
  private googleAudiences(): string[] {
    const keys = [
      'GOOGLE_CLIENT_ID_WEB',
      'GOOGLE_CLIENT_ID_IOS',
      'GOOGLE_CLIENT_ID_ANDROID',
    ] as const;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const key of keys) {
      const raw = this.config.get<string>(key) || '';
      for (const part of raw.split(/[,\s]+/)) {
        const id = part.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  private async ensureAdmin() {
    const password = this.config.get<string>('RAPYD_ADMIN_PASSWORD') || 'desk';
    // Always repair the built-in desk admin, never an invited operator.
    const admin =
      (await this.store.findUserById('admin_desk')) ||
      (await this.store.listUsers({ role: 'admin' })).find(
        (user) => !user.adminRole || user.adminRole === 'owner',
      );
    if (!admin) return;
    if (
      !admin.passwordHash ||
      admin.passwordHash === 'desk' ||
      admin.passwordHash.length < 20 ||
      !admin.adminRole
    ) {
      await this.store.upsertUser({
        ...admin,
        adminRole: admin.adminRole || 'owner',
        passwordHash:
          !admin.passwordHash ||
          admin.passwordHash === 'desk' ||
          admin.passwordHash.length < 20
            ? hashSync(password, 10)
            : admin.passwordHash,
      });
    }
  }

  async requestOtp(phone: string, purpose: string, email?: string) {
    const code = String(randomInt(100000, 999999));
    const known = await this.store.findUserByPhone(phone);
    const destination = this.resolveEmail(email || phone, known?.email);
    await this.store.saveOtp({
      phone,
      code,
      purpose,
      expiresAt: Date.now() + 10 * 60_000,
    });
    if (destination && known && !known.email) {
      await this.store.upsertUser({ ...known, email: destination });
    }
    await this.jobs.enqueue('mail.send', {
      to: destination || phone,
      template: 'otp',
      vars: { code, purpose, email: destination || '' },
    });
    const expose = this.config.get<string>('EXPOSE_OTP') === 'true';
    return expose
      ? { ok: true, code, emailed: Boolean(destination) }
      : { ok: true, emailed: Boolean(destination) };
  }

  private resolveEmail(raw?: string, fallback?: string) {
    const candidate = (raw || fallback || '').trim();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : '';
  }

  async verifyOtp(phone: string, code: string, purpose: string) {
    const digits = String(code || '').replace(/\D/g, '');
    const allowAny = this.config.get<string>('ALLOW_ANY_OTP') === 'true';
    const row = await this.store.takeOtp(phone, digits, purpose);
    if (!row && !(allowAny && digits.length === 6)) {
      throw new UnauthorizedException('Invalid code');
    }
    const verificationToken = this.createVerificationToken();
    const verification = {
      token: verificationToken,
      phone,
      purpose,
      expiresAt: Date.now() + 15 * 60_000,
    };
    await this.store.saveOtpVerification(verification);
    return { ok: true, verificationToken };
  }

  private createVerificationToken(): string {
    // uuid has resolvable typings under nodenext (unlike some node:crypto named imports in eslint)
    return `ov_${uuidv4().replace(/-/g, '')}`;
  }

  async login(
    phone: string,
    password: string,
    role?: Role,
    meta?: RequestMeta,
  ) {
    const id = String(phone || '').trim();
    const fail = (detail: string, userId?: string) => {
      void this.audit.record({
        kind: 'login',
        action: role ? `login.${role}` : 'login',
        status: 'failed',
        actorId: userId || null,
        targetType: 'account',
        targetId: userId || null,
        targetLabel: id,
        detail: role ? `${detail} (role ${role})` : detail,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
      });
    };
    const done = (user: StoredUser) => {
      void this.audit.record({
        kind: 'login',
        action: role ? `login.${role}` : 'login',
        status: 'success',
        actorId: user.id,
        targetType: 'account',
        targetId: user.id,
        targetLabel: user.email || user.phone,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
      });
    };
    if (role) {
      const forRole = await this.store.findUserByPhoneAndRole(phone, role);
      if (!forRole) {
        const others = await this.store.findUsersByPhone(phone);
        if (others.length) {
          fail(`No ${role} account for this number`);
          throw new UnauthorizedException(
            `No ${role} account for this number — create one in the ${role} app.`,
          );
        }
        fail('Unknown account');
        throw new UnauthorizedException('Bad credentials');
      }
      if (
        !forRole.passwordHash ||
        !compareSync(password, forRole.passwordHash)
      ) {
        fail('Wrong password', forRole.id);
        throw new UnauthorizedException('Bad credentials');
      }
      const result = await this.issue(forRole);
      done(forRole);
      return result;
    }

    const candidates = await this.store.findUsersByPhone(phone);
    const user = candidates.find(
      (candidate) =>
        Boolean(candidate.passwordHash) &&
        compareSync(password, candidate.passwordHash as string),
    );
    if (!user) {
      fail('Wrong password or unknown account');
      throw new UnauthorizedException('Bad credentials');
    }
    const result = await this.issue(user);
    done(user);
    return result;
  }

  async register(input: RegisterInput, meta?: RequestMeta) {
    const role = input.role;
    if (role !== 'customer' && role !== 'driver') {
      throw new UnauthorizedException('Invalid role');
    }
    await this.consumeVerification(
      input.verificationToken,
      input.phone,
      'register',
    );

    const existing = await this.store.findUserByPhoneAndRole(input.phone, role);
    if (existing) throw new UnauthorizedException('Phone already registered');

    const rawReferral = input.referral?.trim() || '';
    let referredByDriverId: string | undefined;
    if (role === 'customer' && rawReferral) {
      const referrer = await this.store.findDriverByPublicCode(rawReferral);
      if (referrer) referredByDriverId = referrer.id;
    }

    const firstName = input.firstName?.trim() || '';
    const lastName = input.lastName?.trim() || '';
    const middleName = input.middleName?.trim() || '';
    const name =
      input.name?.trim() ||
      [firstName, middleName, lastName].filter(Boolean).join(' ') ||
      undefined;
    const resolvedEmail = this.resolveEmail(input.email || input.phone);
    const id = `${role}_${Date.now().toString(36)}`;
    const publicCode =
      role === 'driver' || role === 'customer'
        ? await allocatePublicCode(role, (code) =>
            this.store.publicCodeTaken(code),
          )
        : undefined;

    const user = await this.store.upsertUser({
      id,
      role,
      phone: input.phone,
      email: resolvedEmail || undefined,
      passwordHash: hashSync(input.password, 10),
      name,
      firstName: firstName || undefined,
      lastName: lastName || undefined,
      middleName: middleName || undefined,
      referral: rawReferral || undefined,
      referredByDriverId,
      photoUrl: input.photoUrl?.trim() || undefined,
      publicCode,
      status: role === 'driver' ? 'pending' : 'active',
      createdAt: Date.now(),
    });

    if (role === 'driver') {
      await this.store.upsertDriverApplication({
        userId: id,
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
      });
    }

    if (resolvedEmail) {
      await this.jobs.enqueue('mail.send', {
        to: resolvedEmail,
        template: 'welcome',
        vars: { name: name || 'there', email: resolvedEmail },
      });
    }
    const session = await this.issue(user);
    void this.audit.record({
      kind: 'action',
      action: 'account.register',
      actorId: id,
      targetType: 'account',
      targetId: id,
      targetLabel: resolvedEmail || input.phone,
      detail: `New ${role} account`,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
    });
    return session;
  }

  async resetPassword(input: ResetInput, meta?: RequestMeta) {
    const role = input.role || 'customer';
    await this.consumeVerification(
      input.verificationToken,
      input.phone,
      'reset',
    );

    let user = await this.store.findUserByPhoneAndRole(input.phone, role);
    if (!user) {
      // Prefer an exact role match; otherwise update the only account on that phone.
      const matches = await this.store.findUsersByPhone(input.phone);
      if (matches.length === 1) {
        user = matches[0];
      } else if (matches.length > 1) {
        throw new UnauthorizedException(
          'Multiple accounts on this phone — specify role',
        );
      } else {
        throw new UnauthorizedException('Account not found');
      }
    }

    const updated = await this.store.upsertUser({
      ...user,
      passwordHash: hashSync(input.password, 10),
    });
    void this.audit.record({
      kind: 'action',
      action: 'account.reset_password',
      actorId: updated.id,
      targetType: 'account',
      targetId: updated.id,
      targetLabel: updated.email || updated.phone,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
    });
    return this.issue(updated);
  }

  async loginWithGoogle(
    idToken: string,
    role: Role = 'customer',
    meta?: RequestMeta,
  ) {
    if (role !== 'customer' && role !== 'driver') {
      throw new UnauthorizedException('Invalid role');
    }

    const audiences = this.googleAudiences();

    if (!audiences.length) {
      throw new UnauthorizedException('Google Sign-In is not configured');
    }

    const client = this.googleClient || new OAuth2Client(audiences[0]);
    let ticket: any;
    try {
      ticket = await client.verifyIdToken({ idToken, audience: audiences });
    } catch {
      void this.audit.record({
        kind: 'login',
        action: `login.google.${role}`,
        status: 'failed',
        targetType: 'account',
        detail: 'Google token rejected',
        ip: meta?.ip,
        userAgent: meta?.userAgent,
      });
      throw new UnauthorizedException('Invalid Google token');
    }
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email) {
      void this.audit.record({
        kind: 'login',
        action: `login.google.${role}`,
        status: 'failed',
        targetType: 'account',
        detail: 'Google token has no email',
        ip: meta?.ip,
        userAgent: meta?.userAgent,
      });
      throw new UnauthorizedException('Invalid Google token');
    }

    let user =
      (await this.store.findUserByGoogleId(payload.sub)) ||
      (await this.store.findUserByEmailAndRole(payload.email, role)) ||
      // Legacy Google rows that stored the email in the phone column.
      (await this.store.findUserByPhoneAndRole(payload.email, role)) ||
      null;

    // Same Google account, wrong role → create a separate role row
    if (user && user.role !== role) {
      user =
        (await this.store.findUserByEmailAndRole(payload.email, role)) || null;
    }

    if (!user) {
      const id = `${role}_${Date.now().toString(36)}`;
      const firstName = payload.given_name || '';
      const lastName = payload.family_name || '';
      const publicCode =
        role === 'driver' || role === 'customer'
          ? await allocatePublicCode(role, (code) =>
              this.store.publicCodeTaken(code),
            )
          : undefined;
      // Placeholder phone until the customer adds a Nigerian mobile in-app.
      // Never use the Google email as phone — rides / OTP need a real number.
      const phonePlaceholder = `g_${payload.sub.replace(/[^a-zA-Z0-9]/g, '').slice(0, 28)}`;
      user = await this.store.upsertUser({
        id,
        role,
        phone: phonePlaceholder,
        email: payload.email,
        googleId: payload.sub,
        name: payload.name || payload.email,
        firstName: firstName || undefined,
        lastName: lastName || undefined,
        photoUrl: payload.picture || undefined,
        publicCode,
        status: role === 'driver' ? 'pending' : 'active',
        createdAt: Date.now(),
      });
      if (role === 'driver') {
        await this.store.upsertDriverApplication({
          userId: id,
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
        });
      }
      await this.jobs.enqueue('mail.send', {
        to: payload.email,
        template: 'welcome',
        vars: { name: user.name || 'there', email: payload.email },
      });
    } else if (!user.googleId) {
      user = await this.store.upsertUser({
        ...user,
        googleId: payload.sub,
        email: user.email || payload.email,
      });
    }

    const issued = await this.issue(user);
    void this.audit.record({
      kind: 'login',
      action: `login.google.${role}`,
      status: 'success',
      actorId: user.id,
      targetType: 'account',
      targetId: user.id,
      targetLabel: payload.email,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
    });
    return {
      ...issued,
      needsProfile: needsCustomerProfile(user),
    };
  }

  async refresh(refreshToken: string) {
    const row = await this.store.takeRefresh(refreshToken);
    if (!row) throw new UnauthorizedException('Refresh expired');
    const user = await this.store.findUserById(row.userId);
    if (!user) throw new UnauthorizedException('Unknown user');
    return this.issue(user);
  }

  async deleteAccount(userId: string) {
    const user = await this.store.findUserById(userId);
    if (!user) throw new UnauthorizedException('Unknown user');
    if (user.role === 'admin') {
      throw new ForbiddenException('Admin accounts cannot be deleted');
    }
    // Best effort: remove the enrolled face from Dojah before the row is gone.
    // A Dojah problem never blocks the account deletion.
    if (user.identity?.faceId) {
      try {
        const result = await this.dojah.deleteFaceForSubject(userId);
        if (result !== 'collection_deleted' && result !== 'none') {
          this.log.warn(
            `[auth] account delete user=${userId}: Dojah face not deleted (${result}). Ask Dojah support to remove subject_id=${userId} (face_id=${user.identity.faceId}).`,
          );
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.log.warn(
          `[auth] account delete user=${userId}: Dojah face cleanup failed: ${reason}`,
        );
      }
    }
    // Best effort: delete the NIN slip image from Cloudinary (user + driver app copy).
    await this.deleteSlipImages(user);
    await this.store.deleteUser(userId);
    return { ok: true };
  }

  /** Delete every saved NIN slip image for the user from Cloudinary. */
  private async deleteSlipImages(user: StoredUser) {
    const app = await this.store
      .getDriverApplication(user.id)
      .catch(() => null);
    const appIdentity = (app?.identity || {}) as Record<string, unknown>;
    const urls = new Set<string>();
    const add = (value: unknown) => {
      if (typeof value === 'string' && value.trim()) urls.add(value.trim());
    };
    add(user.identity?.slipUrl);
    add(appIdentity.slipUrl);
    add(appIdentity.slipUri);
    for (const url of urls) {
      try {
        const result = await this.cloudinary.deleteImageByUrl(url);
        if (result === 'failed' || result === 'skipped') {
          this.log.warn(
            `[auth] account delete user=${user.id}: Cloudinary slip image not deleted (${result}).`,
          );
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.log.warn(
          `[auth] account delete user=${user.id}: Cloudinary slip cleanup failed: ${reason}`,
        );
      }
    }
  }

  private async consumeVerification(
    token: string,
    phone: string,
    purpose: string,
  ) {
    const row = await this.store.takeOtpVerification(token, phone, purpose);
    if (!row) throw new UnauthorizedException('Verify your phone first');
  }

  /** Issue a session token for any account, including invited admin operators. */
  async issue(user: StoredUser) {
    const ensured = await this.ensurePublicCode(user);
    const payload: JwtPayload = {
      sub: ensured.id,
      role: ensured.role,
      phone: ensured.phone,
    };
    const token = this.jwt.sign(payload, { expiresIn: '7d' });
    const refresh = `rf_${Date.now().toString(36)}_${randomInt(1e9)}`;
    await this.store.saveRefresh({
      token: refresh,
      userId: ensured.id,
      expiresAt: Date.now() + 7 * 86_400_000,
    });
    return {
      token,
      refresh,
      user: this.publicUser(ensured),
    };
  }

  /** Backfill RRD-#### / RR-#### for accounts created before public codes. */
  private async ensurePublicCode(user: StoredUser) {
    if (user.role !== 'driver' && user.role !== 'customer') return user;
    if (user.publicCode) return user;
    const publicCode = await allocatePublicCode(user.role, (code) =>
      this.store.publicCodeTaken(code),
    );
    return this.store.upsertUser({ ...user, publicCode });
  }

  publicUser(user: StoredUser) {
    return {
      id: user.id,
      role: user.role,
      phone: user.phone,
      email: user.email || null,
      name: user.name || null,
      firstName: user.firstName || null,
      lastName: user.lastName || null,
      middleName: user.middleName || null,
      referral: user.referral || null,
      referredByDriverId: user.referredByDriverId || null,
      referralDiscountUntil: user.referralDiscountUntil ?? null,
      photoUrl: user.photoUrl || null,
      dob: user.dob || null,
      gender: user.gender || null,
      address: user.address || null,
      state: user.state || null,
      city: user.city || null,
      lga: user.lga || null,
      publicCode: user.publicCode || null,
      googleLinked: Boolean(user.googleId),
      needsProfile: needsCustomerProfile(user),
      identity: user.identity
        ? {
            maskedNin: user.identity.maskedNin || null,
            status: user.identity.status || null,
            failureReason: user.identity.failureReason || null,
            slipUrl: user.identity.slipUrl || null,
            slipAttached: Boolean(user.identity.slipAttached),
            matchConfidence: user.identity.matchConfidence ?? null,
            consented: Boolean(user.identity.consented),
            provider: user.identity.provider || null,
            verifiedAt: user.identity.verifiedAt || null,
          }
        : null,
      status: user.status,
      createdAt: user.createdAt,
    };
  }
}

/** True when a customer still owes a real phone and/or names after Google sign-in. */
function needsCustomerProfile(user: StoredUser) {
  if (user.role !== 'customer') return false;
  const phone = String(user.phone || '');
  const nigerian = /^\+234[789]\d{9}$/.test(phone);
  const first = String(user.firstName || '').trim();
  const last = String(user.lastName || '').trim();
  return !nigerian || first.length < 1 || last.length < 1;
}
