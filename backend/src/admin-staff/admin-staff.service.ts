import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { compareSync, hashSync } from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service';
import { PgStore } from '../storage/pg-store';
import type { AdminInvite, AdminRole, StoredUser } from '../storage/types';

const ROLES: AdminRole[] = ['owner', 'operations', 'support', 'finance', 'viewer'];
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type InviteStatus = 'pending' | 'accepted' | 'expired';

@Injectable()
export class AdminStaffService {
  constructor(
    private readonly store: PgStore,
    private readonly auth: AuthService,
  ) {}

  private inviteStatus(invite: AdminInvite): InviteStatus {
    if (invite.acceptedAt) return 'accepted';
    if (invite.expiresAt <= Date.now()) return 'expired';
    return 'pending';
  }

  /** Safe invite fields for the admin console. */
  private showInvite(invite: AdminInvite) {
    return {
      token: invite.token,
      email: invite.email,
      name: invite.name || null,
      role: invite.role,
      status: this.inviteStatus(invite),
      createdAt: invite.createdAt,
      expiresAt: invite.expiresAt,
      acceptedAt: invite.acceptedAt ?? null,
    };
  }

  /** Safe staff fields. Never includes the password hash. */
  private publicStaff(user: StoredUser) {
    return {
      id: user.id,
      name: user.name || user.email || 'Operator',
      email: user.email || '',
      role: user.adminRole || 'owner',
      status: user.status === 'active' ? 'active' : 'suspended',
    };
  }

  async createInvite(
    input: { email: string; name?: string; role: AdminRole },
    invitedBy?: string,
  ) {
    const email = String(input.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      throw new BadRequestException('Enter a valid email address.');
    }
    if (!ROLES.includes(input.role)) {
      throw new BadRequestException('Pick a valid role.');
    }
    const existing = await this.store.findUserByEmailAndRole(email, 'admin');
    if (existing) {
      throw new ConflictException('An operator already uses this email.');
    }
    const now = Date.now();
    const invite: AdminInvite = {
      token: `inv_${randomBytes(24).toString('hex')}`,
      email,
      name: input.name?.trim() || undefined,
      role: input.role,
      invitedBy,
      createdAt: now,
      expiresAt: now + INVITE_TTL_MS,
    };
    await this.store.saveAdminInvite(invite);
    return this.showInvite(invite);
  }

  async listInvites() {
    const rows = await this.store.listAdminInvites();
    return rows.map((invite) => this.showInvite(invite));
  }

  async revokeInvite(token: string) {
    const invite = await this.store.getAdminInvite(token);
    if (!invite) throw new NotFoundException('Invite not found.');
    if (invite.acceptedAt) {
      throw new BadRequestException('This invite link was already used.');
    }
    await this.store.deleteAdminInvite(token);
    return { ok: true };
  }

  async getInvite(token: string) {
    const invite = await this.store.getAdminInvite(token);
    if (!invite) throw new NotFoundException('This invite link is not valid.');
    return {
      email: invite.email,
      name: invite.name || null,
      role: invite.role,
      status: this.inviteStatus(invite),
      expiresAt: invite.expiresAt,
    };
  }

  async acceptInvite(
    token: string,
    input: { name: string; password: string },
  ) {
    const invite = await this.store.getAdminInvite(token);
    if (!invite) throw new NotFoundException('This invite link is not valid.');
    if (invite.acceptedAt) {
      throw new ConflictException('This invite link has already been used.');
    }
    if (invite.expiresAt <= Date.now()) {
      throw new BadRequestException('This invite link has expired.');
    }
    const name = String(input.name || '').trim();
    const password = String(input.password || '');
    if (name.length < 2) {
      throw new BadRequestException('Enter your full name.');
    }
    if (password.length < 8) {
      throw new BadRequestException('Use a password with at least 8 characters.');
    }
    const email = invite.email.trim().toLowerCase();
    const existing = await this.store.findUserByEmailAndRole(email, 'admin');
    if (existing) {
      throw new ConflictException('An operator already uses this email.');
    }
    const user = await this.store.upsertUser({
      id: `admin_${Date.now().toString(36)}${randomBytes(2).toString('hex')}`,
      role: 'admin',
      phone: email,
      email,
      name,
      passwordHash: hashSync(password, 10),
      adminRole: invite.role,
      status: 'active',
      createdAt: Date.now(),
    });
    await this.store.saveAdminInvite({
      ...invite,
      acceptedAt: Date.now(),
      acceptedUserId: user.id,
    });
    return this.publicStaff(user);
  }

  async login(email: string, password: string) {
    const normalised = String(email || '').trim().toLowerCase();
    if (!normalised) throw new UnauthorizedException('Bad credentials');
    const user = await this.store.findUserByEmailAndRole(normalised, 'admin');
    if (
      !user ||
      !user.passwordHash ||
      !compareSync(String(password || ''), user.passwordHash)
    ) {
      throw new UnauthorizedException('Bad credentials');
    }
    if (user.status !== 'active') {
      throw new ForbiddenException(
        'This operator account is suspended. Ask an owner to restore it.',
      );
    }
    const session = await this.auth.issue(user);
    return {
      token: session.token,
      refresh: session.refresh,
      staff: this.publicStaff(user),
    };
  }

  async listStaff() {
    const users = await this.store.listUsers({ role: 'admin' });
    return users
      .filter((user) => Boolean(user.email))
      .map((user) => this.publicStaff(user));
  }
}
