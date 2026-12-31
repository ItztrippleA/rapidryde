import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { suggestVehicleClass } from '../lib/vehicle-class';
import { PgStore } from '../storage/pg-store';
import type {
  DriverApplication,
  StoredUser,
  UserIdentity,
} from '../storage/types';

@Injectable()
export class UsersService {
  constructor(
    private readonly store: PgStore,
    private readonly auth: AuthService,
  ) {}

  async me(userId: string) {
    const user = await this.store.findUserById(userId);
    if (!user) throw new NotFoundException('User not found');
    const application =
      user.role === 'driver'
        ? await this.store.getDriverApplication(userId)
        : null;
    const ridePrefs =
      user.role === 'customer'
        ? await this.store.getCustomerRidePrefs(userId)
        : null;
    return {
      user: this.auth.publicUser(user),
      application,
      ridePrefs,
    };
  }

  async getRidePrefs(userId: string) {
    return this.store.getCustomerRidePrefs(userId);
  }

  async setRidePrefs(userId: string, prefs: { alongEnabled?: boolean }) {
    return this.store.setCustomerRidePrefs(userId, prefs);
  }

  async updateProfile(
    userId: string,
    patch: Partial<
      Pick<
        StoredUser,
        | 'firstName'
        | 'lastName'
        | 'middleName'
        | 'email'
        | 'phone'
        | 'referral'
        | 'photoUrl'
        | 'dob'
        | 'gender'
        | 'address'
        | 'state'
        | 'city'
        | 'lga'
        | 'name'
      >
    >,
  ) {
    const user = await this.store.findUserById(userId);
    if (!user) throw new NotFoundException('User not found');

    let phone = user.phone;
    if (patch.phone != null && patch.phone.trim()) {
      const nextPhone = normalizeNigerianPhone(patch.phone);
      if (!nextPhone) {
        throw new BadRequestException('Enter a valid Nigerian mobile number.');
      }
      if (nextPhone !== user.phone) {
        const taken = await this.store.findUserByPhoneAndRole(
          nextPhone,
          user.role,
        );
        if (taken && taken.id !== user.id) {
          throw new ConflictException(
            'That mobile number is already on another account.',
          );
        }
        phone = nextPhone;
      }
    }

    const next = await this.store.upsertUser({
      ...user,
      ...patch,
      phone,
      email: patch.email ?? user.email,
      firstName: patch.firstName ?? user.firstName,
      lastName: patch.lastName ?? user.lastName,
      middleName: patch.middleName ?? user.middleName,
      referral: patch.referral ?? user.referral,
      photoUrl: patch.photoUrl ?? user.photoUrl,
      dob: patch.dob ?? user.dob,
      gender: patch.gender ?? user.gender,
      address: patch.address ?? user.address,
      state: patch.state ?? user.state,
      city: patch.city ?? user.city,
      lga: patch.lga ?? user.lga,
      name:
        patch.name ||
        [
          patch.firstName ?? user.firstName,
          patch.middleName ?? user.middleName,
          patch.lastName ?? user.lastName,
        ]
          .filter(Boolean)
          .join(' ') ||
        user.name,
    });
    return this.auth.publicUser(next);
  }

  async saveDriverApplication(
    userId: string,
    role: string,
    body: Partial<DriverApplication> & { submit?: boolean },
  ) {
    if (role !== 'driver' && role !== 'admin') {
      throw new ForbiddenException('Drivers only');
    }
    const user = await this.store.findUserById(userId);
    if (!user) throw new NotFoundException('User not found');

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

    const submit = Boolean(body.submit);
    const vehicle = { ...current.vehicle, ...(body.vehicle || {}) };
    if (!String(vehicle.classId || vehicle.class || '').trim()) {
      vehicle.classId = suggestVehicleClass({
        year: vehicle.year as string | number | undefined,
        category: vehicle.category as string | undefined,
        fuelType: vehicle.fuelType as string | undefined,
      });
    }
    const next: DriverApplication = {
      userId,
      profile: { ...current.profile, ...(body.profile || {}) },
      identity: { ...current.identity, ...(body.identity || {}) },
      licence: { ...current.licence, ...(body.licence || {}) },
      vehicle,
      inspection: { ...current.inspection, ...(body.inspection || {}) },
      bank: { ...current.bank, ...(body.bank || {}) },
      emergency: { ...current.emergency, ...(body.emergency || {}) },
      status: submit ? 'under_review' : body.status || current.status,
      submittedAt: submit ? Date.now() : current.submittedAt,
      updatedAt: Date.now(),
    };

    await this.store.upsertDriverApplication(next);

    // Mirror personal profile onto the user row when provided
    const profile = next.profile as Record<string, string>;
    if (profile.firstName || profile.lastName || profile.email) {
      await this.updateProfile(userId, {
        firstName: profile.firstName,
        middleName: profile.middleName,
        lastName: profile.lastName,
        email: profile.email,
        dob: profile.dob,
        gender: profile.gender,
        address: profile.address,
        state: profile.state,
        city: profile.city,
        lga: profile.lga,
        photoUrl: profile.photoUri || profile.photoUrl,
      });
    }

    if (submit) {
      await this.store.upsertUser({ ...user, status: 'under_review' });
    }

    return next;
  }

  getDriverApplication(userId: string) {
    return this.store.getDriverApplication(userId);
  }

  async listCustomers(limit = 300) {
    const users = await this.store.listUsers({ role: 'customer' });
    return users.slice(0, Math.min(500, Math.max(1, limit))).map((user) =>
      this.summarizeCustomer(user),
    );
  }

  /** Admin desk: referral rewards, active discounts and referred signup count. */
  listReferrals() {
    return this.store.referralOverview();
  }

  async updateCustomer(
    customerId: string,
    body: {
      firstName?: string;
      middleName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
      city?: string;
      state?: string;
      lga?: string;
      address?: string;
      dob?: string;
      gender?: string;
      status?: string;
      identityStatus?: string;
      maskedNin?: string | null;
      slipUrl?: string | null;
    },
  ) {
    const user = await this.store.findUserById(customerId);
    if (!user || user.role !== 'customer') {
      throw new NotFoundException('Customer not found');
    }
    const identity: UserIdentity = { ...(user.identity || {}) };
    if (body.identityStatus != null) {
      identity.status = coerceIdentityStatus(body.identityStatus, identity.status);
    }
    if (body.maskedNin !== undefined) {
      identity.maskedNin = body.maskedNin || undefined;
    }
    if (body.slipUrl !== undefined) {
      const slipUrl = String(body.slipUrl || '').trim();
      identity.slipUrl = slipUrl || undefined;
      identity.slipAttached = Boolean(slipUrl);
    }
    const next = await this.store.upsertUser({
      ...user,
      firstName: body.firstName ?? user.firstName,
      middleName: body.middleName ?? user.middleName,
      lastName: body.lastName ?? user.lastName,
      email: body.email ?? user.email,
      phone: body.phone ?? user.phone,
      city: body.city ?? user.city,
      state: body.state ?? user.state,
      lga: body.lga ?? user.lga,
      address: body.address ?? user.address,
      dob: body.dob ?? user.dob,
      gender: body.gender ?? user.gender,
      status: coerceUserStatus(body.status, user.status),
      identity,
      name:
        [
          body.firstName ?? user.firstName,
          body.middleName ?? user.middleName,
          body.lastName ?? user.lastName,
        ]
          .filter(Boolean)
          .join(' ') || user.name,
    });
    return this.summarizeCustomer(next);
  }

  /** Desk unapprove: clear the NIN state so the next sign-in collects it again. */
  async unapproveCustomer(customerId: string) {
    const user = await this.store.findUserById(customerId);
    if (!user || user.role !== 'customer') {
      throw new NotFoundException('Customer not found');
    }
    const now = Date.now();
    const identity: UserIdentity = {
      status: 'empty',
      needsAdminReview: true,
      updatedAt: now,
    };
    const next = await this.store.upsertUser({
      ...user,
      identity,
      updatedAt: now,
    });
    return this.summarizeCustomer(next);
  }

  private summarizeCustomer(user: StoredUser) {
    const identity = user.identity || {};
    const ninRaw = String(
      identity.status || (identity.maskedNin ? 'pending' : 'missing'),
    );
    const ninStatus =
      ninRaw === 'approved' || ninRaw === 'verified'
        ? 'verified'
        : ninRaw === 'rejected' || ninRaw === 'failed'
          ? 'failed'
          : 'pending';
    const accountStatus =
      user.status === 'active'
        ? 'active'
        : user.status === 'suspended' || user.status === 'closed'
          ? user.status
          : 'pending';
    return {
      id: user.id,
      code: user.publicCode || null,
      name:
        user.name ||
        [user.firstName, user.lastName].filter(Boolean).join(' ') ||
        user.phone,
      phone: user.phone,
      email: user.email || '',
      city: String(user.city || 'abuja').toLowerCase(),
      firstName: user.firstName || '',
      middleName: user.middleName || '',
      lastName: user.lastName || '',
      dob: user.dob || '',
      gender: user.gender || '',
      address: user.address || '',
      state: user.state || '',
      lga: user.lga || '',
      ninStatus,
      identityStatus: identity.status || 'missing',
      maskedNin: identity.maskedNin || null,
      slipUrl: identity.slipUrl || null,
      dojah: identity.dojah || null,
      provider: identity.provider || null,
      verifiedAt: identity.verifiedAt || null,
      failureReason: identity.failureReason || null,
      matchConfidence:
        typeof identity.matchConfidence === 'number'
          ? identity.matchConfidence
          : null,
      slipAttached: Boolean(identity.slipAttached),
      consented: Boolean(identity.consented),
      status: accountStatus,
      rating: 5,
      trips: 0,
      wallet: 0,
      rideSpend: 0,
      joined: new Date(user.createdAt).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }),
      createdAt: user.createdAt,
    };
  }
}

function coerceIdentityStatus(
  value: string,
  fallback: UserIdentity['status'],
): UserIdentity['status'] {
  if (
    value === 'empty' ||
    value === 'pending' ||
    value === 'approved' ||
    value === 'rejected'
  ) {
    return value;
  }
  if (value === 'missing') return 'empty';
  return fallback;
}

function coerceUserStatus(
  value: string | undefined,
  fallback: StoredUser['status'],
): StoredUser['status'] {
  if (
    value === 'active' ||
    value === 'pending' ||
    value === 'suspended' ||
    value === 'closed' ||
    value === 'under_review'
  ) {
    return value;
  }
  return fallback;
}

/** Normalise to E.164 +234… or null. */
function normalizeNigerianPhone(raw: string) {
  const digits = String(raw || '').replace(/\D/g, '');
  let national = digits;
  if (national.startsWith('234')) national = national.slice(3);
  if (national.startsWith('0')) national = national.slice(1);
  if (!/^[789]\d{9}$/.test(national)) return null;
  return `+234${national}`;
}
