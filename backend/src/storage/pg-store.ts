import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import {
  DEFAULT_EMAIL_TEMPLATES,
  DEFAULT_EMAIL_THEME,
  type EmailOutboxItem,
  type EmailTemplate,
  type EmailTheme,
} from '../mail/email.types';
import { DEFAULT_FARE_FACTORS, type FareFactors } from '../pricing/fare.types';
import {
  normalizePromo,
  type PromoRecord,
} from '../promos/promo.types';
import { normalizeRide, type RideSession } from '../rides/ride.types';
import type {
  DriverSubscriptionRecord,
  DriverSubscriptionRow,
} from '../subscriptions/subscription.types';
import type {
  AdminInvite,
  DriverApplication,
  OtpVerification,
  StoredOtp,
  StoredRefresh,
  StoredUser,
  TripIssue,
} from './types';
import type { AuditFilter, AuditLogRow } from '../audit/audit.types';
import type {
  LedgerEntry,
  PaymentRecord,
  WalletAccount,
} from '../wallet/wallet.types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  google_id TEXT,
  password_hash TEXT,
  name TEXT,
  first_name TEXT,
  last_name TEXT,
  middle_name TEXT,
  referral TEXT,
  photo_url TEXT,
  dob TEXT,
  gender TEXT,
  address TEXT,
  state TEXT,
  city TEXT,
  lga TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  pay_mode TEXT NOT NULL DEFAULT 'none',
  commission_percent INTEGER,
  created_at BIGINT NOT NULL,
  updated_at BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_role_uidx ON users (phone, role);
CREATE INDEX IF NOT EXISTS users_email_idx ON users (email);
CREATE INDEX IF NOT EXISTS users_google_idx ON users (google_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS middle_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS dob TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS gender TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS state TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS city TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lga TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS identity JSONB NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS public_code TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS nin_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pay_mode TEXT NOT NULL DEFAULT 'none';
ALTER TABLE users ADD COLUMN IF NOT EXISTS commission_percent INTEGER;
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_driver_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_discount_until BIGINT;
CREATE UNIQUE INDEX IF NOT EXISTS users_public_code_uidx ON users (public_code) WHERE public_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_nin_hash_uidx ON users (nin_hash) WHERE nin_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS app_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS otps (
  phone TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  PRIMARY KEY (phone, purpose)
);

CREATE TABLE IF NOT EXISTS otp_verifications (
  token TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  purpose TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS otp_verifications_phone_idx ON otp_verifications (phone, purpose);

CREATE TABLE IF NOT EXISTS driver_applications (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  profile JSONB NOT NULL DEFAULT '{}',
  identity JSONB NOT NULL DEFAULT '{}',
  licence JSONB NOT NULL DEFAULT '{}',
  vehicle JSONB NOT NULL DEFAULT '{}',
  inspection JSONB NOT NULL DEFAULT '{}',
  bank JSONB NOT NULL DEFAULT '{}',
  emergency JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  submitted_at BIGINT,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS driver_presence (
  driver_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'offline',
  city TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  heading DOUBLE PRECISION,
  active_ride_id TEXT,
  pool_id TEXT,
  online BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_at BIGINT NOT NULL,
  max_dispatch_radius_km DOUBLE PRECISION NOT NULL DEFAULT 10,
  expand_radius_when_idle BOOLEAN NOT NULL DEFAULT FALSE,
  effective_radius_km DOUBLE PRECISION NOT NULL DEFAULT 10,
  destination_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  destination_label TEXT,
  destination_lat DOUBLE PRECISION,
  destination_lng DOUBLE PRECISION,
  destination_radius_km DOUBLE PRECISION NOT NULL DEFAULT 8,
  destination_expires_at BIGINT
);
CREATE INDEX IF NOT EXISTS driver_presence_status_idx ON driver_presence (status);
CREATE INDEX IF NOT EXISTS driver_presence_city_idx ON driver_presence (city);
CREATE INDEX IF NOT EXISTS driver_presence_online_idx ON driver_presence (online);

CREATE TABLE IF NOT EXISTS ride_declines (
  driver_id TEXT NOT NULL,
  ride_id TEXT NOT NULL,
  declined_at BIGINT NOT NULL,
  PRIMARY KEY (driver_id, ride_id)
);
CREATE INDEX IF NOT EXISTS ride_declines_ride_idx ON ride_declines (ride_id);
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS max_dispatch_radius_km DOUBLE PRECISION NOT NULL DEFAULT 10;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS expand_radius_when_idle BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS effective_radius_km DOUBLE PRECISION NOT NULL DEFAULT 10;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS destination_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS destination_label TEXT;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS destination_lat DOUBLE PRECISION;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS destination_lng DOUBLE PRECISION;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS destination_radius_km DOUBLE PRECISION NOT NULL DEFAULT 8;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS destination_expires_at BIGINT;
ALTER TABLE driver_presence ADD COLUMN IF NOT EXISTS along_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS ride_pools (
  id TEXT PRIMARY KEY,
  city TEXT NOT NULL,
  class_id TEXT NOT NULL DEFAULT 'along',
  status TEXT NOT NULL DEFAULT 'open',
  driver_id TEXT,
  capacity INT NOT NULL DEFAULT 3,
  seats_taken INT NOT NULL DEFAULT 0,
  pickup_label TEXT,
  dropoff_label TEXT,
  pickup_lat DOUBLE PRECISION,
  pickup_lng DOUBLE PRECISION,
  drop_lat DOUBLE PRECISION,
  drop_lng DOUBLE PRECISION,
  ride_ids JSONB NOT NULL DEFAULT '[]',
  scheduled_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_reminders (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ride_id TEXT,
  user_id TEXT,
  fire_at BIGINT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS scheduled_reminders_fire_idx ON scheduled_reminders (status, fire_at);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rides (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  driver_id TEXT,
  city TEXT,
  payload JSONB NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rides_customer_idx ON rides (customer_id);
CREATE INDEX IF NOT EXISTS rides_driver_idx ON rides (driver_id);
CREATE INDEX IF NOT EXISTS rides_status_idx ON rides (status);
CREATE INDEX IF NOT EXISTS rides_updated_idx ON rides (updated_at DESC);

CREATE TABLE IF NOT EXISTS trip_issues (
  id TEXT PRIMARY KEY,
  ride_id TEXT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  driver_id TEXT,
  customer_id TEXT,
  reason TEXT NOT NULL,
  urgency TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  note TEXT,
  desk_note TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  radius_m DOUBLE PRECISION,
  avg_speed_kmh DOUBLE PRECISION,
  window_ms BIGINT,
  city TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS trip_issues_status_idx ON trip_issues (status, created_at DESC);
CREATE INDEX IF NOT EXISTS trip_issues_ride_idx ON trip_issues (ride_id, created_at DESC);
CREATE INDEX IF NOT EXISTS trip_issues_urgency_idx ON trip_issues (urgency, status);

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  city TEXT NOT NULL,
  vehicle_type TEXT,
  interest TEXT,
  note TEXT,
  source TEXT NOT NULL DEFAULT 'landing',
  status TEXT NOT NULL DEFAULT 'new',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS waitlist_created_idx ON waitlist_entries (created_at DESC);
CREATE INDEX IF NOT EXISTS waitlist_role_idx ON waitlist_entries (role);
CREATE INDEX IF NOT EXISTS waitlist_status_idx ON waitlist_entries (status);
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_phone_role_uidx ON waitlist_entries (phone, role);

CREATE TABLE IF NOT EXISTS app_downloads (
  id TEXT PRIMARY KEY,
  app TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_downloads_app_idx ON app_downloads (app, platform);

CREATE TABLE IF NOT EXISTS pricing (
  id TEXT PRIMARY KEY DEFAULT 'default',
  factors JSONB NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS promos (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS promos_active_idx ON promos (active);
CREATE INDEX IF NOT EXISTS promos_code_idx ON promos (code);

CREATE TABLE IF NOT EXISTS mail_theme (
  id TEXT PRIMARY KEY DEFAULT 'default',
  theme JSONB NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS mail_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  system_key TEXT NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS mail_outbox (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  recipients JSONB NOT NULL,
  audience TEXT NOT NULL,
  status TEXT NOT NULL,
  template_id TEXT,
  note TEXT,
  sent INT NOT NULL DEFAULT 0,
  failed INT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS mail_outbox_created_idx ON mail_outbox (created_at DESC);

CREATE TABLE IF NOT EXISTS support_threads (
  id TEXT PRIMARY KEY,
  party TEXT NOT NULL,
  party_id TEXT NOT NULL,
  party_name TEXT NOT NULL DEFAULT '',
  party_phone TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT 'abuja',
  subject TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'waiting',
  messages JSONB NOT NULL DEFAULT '[]',
  updated_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS support_updated_idx ON support_threads (updated_at DESC);
CREATE INDEX IF NOT EXISTS support_party_idx ON support_threads (party, party_id);
CREATE INDEX IF NOT EXISTS support_status_idx ON support_threads (status);

CREATE TABLE IF NOT EXISTS wallet_accounts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance BIGINT NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'NGN',
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ride_id TEXT,
  kind TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted',
  idempotency_key TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_idem_uidx ON ledger_entries (idempotency_key);
CREATE INDEX IF NOT EXISTS ledger_user_idx ON ledger_entries (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ledger_ride_idx ON ledger_entries (ride_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  ride_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'internal',
  provider_ref TEXT UNIQUE,
  amount BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  raw JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_ride_idx ON payments (ride_id);
CREATE INDEX IF NOT EXISTS payments_user_idx ON payments (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS driver_subscriptions (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  price BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  started_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  payment_ref TEXT,
  payment_method TEXT NOT NULL DEFAULT 'paystack',
  note TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS driver_subscriptions_driver_idx ON driver_subscriptions (driver_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS driver_subscriptions_status_idx ON driver_subscriptions (status, expires_at);

CREATE TABLE IF NOT EXISTS driver_commission_effects (
  ride_id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS driver_commission_effects_driver_idx ON driver_commission_effects (driver_id);

CREATE TABLE IF NOT EXISTS driver_commission_grace_trips (
  ride_id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS driver_commission_grace_driver_idx ON driver_commission_grace_trips (driver_id);

CREATE TABLE IF NOT EXISTS referral_rewards (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL,
  customer_id TEXT NOT NULL UNIQUE,
  ride_id TEXT,
  reward_days INT NOT NULL DEFAULT 7,
  discount_percent DOUBLE PRECISION NOT NULL DEFAULT 6.5,
  driver_discount_until BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS referral_rewards_driver_idx ON referral_rewards (driver_id, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_invites (
  token TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT,
  admin_role TEXT NOT NULL,
  invited_by TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  accepted_at BIGINT,
  accepted_user_id TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'success',
  actor_id TEXT,
  actor_name TEXT,
  actor_email TEXT,
  actor_role TEXT,
  target_type TEXT,
  target_id TEXT,
  target_label TEXT,
  detail TEXT,
  ip TEXT,
  user_agent TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_target_idx ON audit_logs (target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_kind_idx ON audit_logs (kind, status, created_at DESC);
`;

@Injectable()
export class PgStore implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(PgStore.name);
  private pool!: Pool;

  constructor(private readonly config: ConfigService) {}

  async onModuleInit() {
    const url = this.config.get<string>('DATABASE_URL')?.trim();
    if (!url || url.includes('USER:PASSWORD@HOST')) {
      throw new Error(
        'DATABASE_URL is missing or still a placeholder. Paste your Railway Postgres URL into backend/.env (do not run `cp .env.example .env` or it will wipe it).',
      );
    }
    this.pool = new Pool({
      connectionString: url,
      ssl: this.sslOption(url),
      max: Number(this.config.get('DB_POOL_MAX') || 10),
    });
    try {
      await this.pool.query('SELECT 1');
      await this.pool.query(SCHEMA);
      await this.seed();
      this.log.log('Postgres connected and schema ready');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.pool.end().catch(() => undefined);
      throw new Error(
        `Postgres connection failed (${message}). Check DATABASE_URL, that Railway Postgres is running, and set DATABASE_SSL=false only for local Postgres.`,
      );
    }
  }

  async onModuleDestroy() {
    await this.pool?.end();
  }

  private sslOption(url: string) {
    if (this.config.get('DATABASE_SSL') === 'false') return undefined;
    if (url.includes('localhost') || url.includes('127.0.0.1'))
      return undefined;
    return { rejectUnauthorized: false };
  }

  private async seed() {
    const users = await this.pool.query(
      `SELECT id FROM users WHERE role = 'admin' LIMIT 1`,
    );
    if (!users.rowCount) {
      await this.upsertUser({
        id: 'admin_desk',
        role: 'admin',
        phone: 'admin',
        passwordHash: 'desk',
        name: 'Desk admin',
        status: 'active',
        createdAt: Date.now(),
      });
    }

    const pricing = await this.pool.query(
      `SELECT id, factors FROM pricing WHERE id = 'default'`,
    );
    if (!pricing.rowCount) {
      await this.setPricing(DEFAULT_FARE_FACTORS);
    } else if (!(pricing.rows[0].factors as { surge?: unknown })?.surge) {
      // One-time move from the pre-launch card (no surge policy) to Abuja launch.
      await this.setPricing(DEFAULT_FARE_FACTORS);
    }

    const theme = await this.pool.query(
      `SELECT id FROM mail_theme WHERE id = 'default'`,
    );
    if (!theme.rowCount) {
      await this.setMailTheme(DEFAULT_EMAIL_THEME);
    }

    const templates = await this.pool.query(
      `SELECT id FROM mail_templates LIMIT 1`,
    );
    if (!templates.rowCount) {
      for (const tpl of DEFAULT_EMAIL_TEMPLATES) {
        await this.saveMailTemplate({ ...tpl, updatedAt: Date.now() });
      }
    }
  }

  /** Transaction helper for multi-step writes */
  async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private mapUser(row: QueryResultRow): StoredUser {
    return {
      id: row.id,
      role: row.role,
      adminRole: row.admin_role || undefined,
      phone: row.phone,
      email: row.email || undefined,
      googleId: row.google_id || undefined,
      passwordHash: row.password_hash || undefined,
      name: row.name || undefined,
      firstName: row.first_name || undefined,
      lastName: row.last_name || undefined,
      middleName: row.middle_name || undefined,
      referral: row.referral || undefined,
      referredByDriverId: row.referred_by_driver_id || undefined,
      referralDiscountUntil:
        row.referral_discount_until === null ||
        row.referral_discount_until === undefined
          ? null
          : Number(row.referral_discount_until),
      photoUrl: row.photo_url || undefined,
      dob: row.dob || undefined,
      gender: row.gender || undefined,
      address: row.address || undefined,
      state: row.state || undefined,
      city: row.city || undefined,
      lga: row.lga || undefined,
      identity: (row.identity as StoredUser['identity']) || {},
      ninHash: row.nin_hash || undefined,
      publicCode: row.public_code || undefined,
      payMode: (row.pay_mode as StoredUser['payMode']) || 'none',
      commissionPercent:
        row.commission_percent === null || row.commission_percent === undefined
          ? null
          : Number(row.commission_percent),
      status: row.status,
      createdAt: Number(row.created_at),
      updatedAt: row.updated_at ? Number(row.updated_at) : undefined,
    };
  }

  async publicCodeTaken(code: string) {
    const { rows } = await this.pool.query(
      `SELECT 1 FROM users WHERE public_code = $1 LIMIT 1`,
      [code],
    );
    return rows.length > 0;
  }

  /** Resolve a driver referral code (their public code) to the driver account. */
  async findDriverByPublicCode(code: string) {
    const key = String(code || '').trim().toUpperCase();
    if (!key) return null;
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE UPPER(public_code) = $1 AND role = 'driver' LIMIT 1`,
      [key],
    );
    return rows[0] ? this.mapUser(rows[0]) : null;
  }

  /**
   * A referred customer completed a trip. Give the referring driver 7 days of
   * 6.5% commission discount (stacks on any remaining discount). Once per customer.
   */
  async qualifyReferral(customerId: string, rideId: string) {
    const now = Date.now();
    return this.withTx(async (client) => {
      const customer = await client.query(
        `SELECT referred_by_driver_id FROM users WHERE id = $1`,
        [customerId],
      );
      const driverId = customer.rows[0]?.referred_by_driver_id as
        | string
        | undefined;
      if (!driverId) return null;
      const already = await client.query(
        `SELECT 1 FROM referral_rewards WHERE customer_id = $1 LIMIT 1`,
        [customerId],
      );
      if (already.rows.length) return null;
      const driver = await client.query(
        `SELECT role, referral_discount_until FROM users WHERE id = $1 FOR UPDATE`,
        [driverId],
      );
      if (!driver.rows[0] || driver.rows[0].role !== 'driver') return null;
      const currentUntil = Number(driver.rows[0].referral_discount_until || 0);
      const until = Math.max(now, currentUntil) + 7 * 86_400_000;
      await client.query(
        `UPDATE users SET referral_discount_until = $2, updated_at = $3 WHERE id = $1`,
        [driverId, until, now],
      );
      const id = `ref_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      await client.query(
        `INSERT INTO referral_rewards (id, driver_id, customer_id, ride_id, reward_days, discount_percent, driver_discount_until, created_at)
         VALUES ($1,$2,$3,$4,7,6.5,$5,$6)`,
        [id, driverId, customerId, rideId, until, now],
      );
      return { id, driverId, until };
    });
  }

  /** Admin desk: referral rewards, active driver discounts and referred signups. */
  async referralOverview() {
    const now = Date.now();
    const rewards = await this.pool.query(
      `SELECT r.id, r.driver_id, r.customer_id, r.ride_id, r.reward_days,
              r.discount_percent, r.driver_discount_until, r.created_at,
              d.name AS driver_name, d.first_name AS driver_first,
              d.last_name AS driver_last, d.public_code AS driver_code,
              c.name AS customer_name, c.first_name AS customer_first,
              c.last_name AS customer_last, c.public_code AS customer_code
       FROM referral_rewards r
       LEFT JOIN users d ON d.id = r.driver_id
       LEFT JOIN users c ON c.id = r.customer_id
       ORDER BY r.created_at DESC
       LIMIT 500`,
    );
    const active = await this.pool.query(
      `SELECT id, name, first_name, last_name, public_code,
              referral_discount_until
       FROM users
       WHERE role = 'driver'
         AND referral_discount_until IS NOT NULL
         AND referral_discount_until > $1
       ORDER BY referral_discount_until DESC
       LIMIT 500`,
      [now],
    );
    const referred = await this.pool.query(
      `SELECT COUNT(*)::int AS count
       FROM users
       WHERE role = 'customer' AND referred_by_driver_id IS NOT NULL`,
    );
    const rowName = (row: QueryResultRow, prefix: 'driver' | 'customer') =>
      row[`${prefix}_name`] ||
      [row[`${prefix}_first`], row[`${prefix}_last`]]
        .filter(Boolean)
        .join(' ') ||
      '';
    const plainName = (row: QueryResultRow) =>
      row.name ||
      [row.first_name, row.last_name].filter(Boolean).join(' ') ||
      '';
    return {
      rewards: rewards.rows.map((row) => ({
        id: String(row.id),
        driverId: String(row.driver_id),
        driverName: rowName(row, 'driver'),
        driverCode: row.driver_code || null,
        customerId: String(row.customer_id),
        customerName: rowName(row, 'customer'),
        customerCode: row.customer_code || null,
        rideId: row.ride_id || null,
        rewardDays: Number(row.reward_days),
        discountPercent: Number(row.discount_percent),
        discountUntil: Number(row.driver_discount_until),
        createdAt: Number(row.created_at),
      })),
      activeDiscounts: active.rows.map((row) => ({
        driverId: String(row.id),
        driverName: plainName(row),
        driverCode: row.public_code || null,
        discountPercent: 6.5,
        discountUntil: Number(row.referral_discount_until),
      })),
      referredCustomers: Number(referred.rows[0]?.count || 0),
      now,
    };
  }

  /** Another account already claimed this NIN fingerprint. */
  async findUserByNinHash(ninHash: string, excludeUserId?: string) {
    const { rows } = excludeUserId
      ? await this.pool.query(
          `SELECT * FROM users WHERE nin_hash = $1 AND id <> $2 LIMIT 1`,
          [ninHash, excludeUserId],
        )
      : await this.pool.query(
          `SELECT * FROM users WHERE nin_hash = $1 LIMIT 1`,
          [ninHash],
        );
    return rows[0] ? this.mapUser(rows[0]) : null;
  }

  async getKv(key: string) {
    const { rows } = await this.pool.query(
      `SELECT value FROM app_kv WHERE key = $1 LIMIT 1`,
      [key],
    );
    return rows[0]?.value ? String(rows[0].value) : null;
  }

  async setKv(key: string, value: string) {
    await this.pool.query(
      `INSERT INTO app_kv (key, value, updated_at) VALUES ($1,$2,$3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [key, value, Date.now()],
    );
  }

  async deleteKv(key: string) {
    await this.pool.query(`DELETE FROM app_kv WHERE key = $1`, [key]);
  }

  private mapInvite(row: QueryResultRow): AdminInvite {
    return {
      token: row.token,
      email: row.email,
      name: row.name || undefined,
      role: row.admin_role as AdminInvite['role'],
      invitedBy: row.invited_by || undefined,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      acceptedAt: row.accepted_at ? Number(row.accepted_at) : undefined,
      acceptedUserId: row.accepted_user_id || undefined,
    };
  }

  async saveAdminInvite(invite: AdminInvite) {
    await this.pool.query(
      `INSERT INTO admin_invites (token, email, name, admin_role, invited_by, created_at, expires_at, accepted_at, accepted_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (token) DO UPDATE SET
         email = EXCLUDED.email,
         name = EXCLUDED.name,
         admin_role = EXCLUDED.admin_role,
         expires_at = EXCLUDED.expires_at,
         accepted_at = EXCLUDED.accepted_at,
         accepted_user_id = EXCLUDED.accepted_user_id`,
      [
        invite.token,
        invite.email,
        invite.name || null,
        invite.role,
        invite.invitedBy || null,
        invite.createdAt,
        invite.expiresAt,
        invite.acceptedAt ?? null,
        invite.acceptedUserId || null,
      ],
    );
    return invite;
  }

  async getAdminInvite(token: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM admin_invites WHERE token = $1 LIMIT 1`,
      [token],
    );
    return rows[0] ? this.mapInvite(rows[0]) : null;
  }

  async listAdminInvites() {
    const { rows } = await this.pool.query(
      `SELECT * FROM admin_invites ORDER BY created_at DESC`,
    );
    return rows.map((row) => this.mapInvite(row));
  }

  async deleteAdminInvite(token: string) {
    const { rowCount } = await this.pool.query(
      `DELETE FROM admin_invites WHERE token = $1`,
      [token],
    );
    return (rowCount || 0) > 0;
  }

  private cancelFeeKey(customerId: string) {
    return `customer_cancel_fee:${customerId}`;
  }

  /** Pending cancellation fees rolled onto the customer's next trip. */
  async getPendingCancelFee(customerId: string): Promise<{
    amount: number;
    items: { rideId: string; amount: number; reason: string; at: number }[];
  }> {
    const raw = await this.getKv(this.cancelFeeKey(customerId));
    if (!raw) return { amount: 0, items: [] };
    try {
      const parsed = JSON.parse(raw) as {
        amount?: number;
        items?: { rideId: string; amount: number; reason: string; at: number }[];
      };
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      const amount = Math.max(
        0,
        Math.round(
          Number.isFinite(parsed.amount)
            ? Number(parsed.amount)
            : items.reduce((sum, item) => sum + (item.amount || 0), 0),
        ),
      );
      return { amount, items };
    } catch {
      return { amount: 0, items: [] };
    }
  }

  async addPendingCancelFee(
    customerId: string,
    entry: { rideId: string; amount: number; reason: string },
  ) {
    const amount = Math.max(0, Math.round(entry.amount));
    if (!amount) return this.getPendingCancelFee(customerId);
    const current = await this.getPendingCancelFee(customerId);
    if (current.items.some((item) => item.rideId === entry.rideId)) {
      return current;
    }
    const next = {
      amount: current.amount + amount,
      items: [
        ...current.items,
        {
          rideId: entry.rideId,
          amount,
          reason: entry.reason || '',
          at: Date.now(),
        },
      ],
    };
    await this.setKv(this.cancelFeeKey(customerId), JSON.stringify(next));
    return next;
  }

  /** Read + clear pending cancel fees (applied onto a new ride). */
  async consumePendingCancelFee(customerId: string) {
    const current = await this.getPendingCancelFee(customerId);
    if (current.amount > 0) {
      await this.deleteKv(this.cancelFeeKey(customerId));
    }
    return current;
  }

  async findUserById(id: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE id = $1`,
      [id],
    );
    return rows[0] ? this.mapUser(rows[0]) : null;
  }

  async findUserByPhone(phone: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE phone = $1 LIMIT 1`,
      [phone],
    );
    return rows[0] ? this.mapUser(rows[0]) : null;
  }

  async findUsersByPhone(phone: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE phone = $1 ORDER BY created_at ASC`,
      [phone],
    );
    return rows.map((row) => this.mapUser(row));
  }

  async findUserByPhoneAndRole(phone: string, role: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE phone = $1 AND role = $2 LIMIT 1`,
      [phone, role],
    );
    return rows[0] ? this.mapUser(rows[0]) : null;
  }

  async findUserByGoogleId(googleId: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE google_id = $1 LIMIT 1`,
      [googleId],
    );
    return rows[0] ? this.mapUser(rows[0]) : null;
  }

  async findUserByEmailAndRole(email: string, role: string) {
    const normalised = email.trim().toLowerCase();
    if (!normalised) return null;
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE lower(email) = $1 AND role = $2 LIMIT 1`,
      [normalised, role],
    );
    return rows[0] ? this.mapUser(rows[0]) : null;
  }

  async listUsers(opts?: {
    role?: string;
    activeOnly?: boolean;
    withEmail?: boolean;
  }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (opts?.role) {
      params.push(opts.role);
      clauses.push(`role = $${params.length}`);
    }
    if (opts?.activeOnly) clauses.push(`status = 'active'`);
    if (opts?.withEmail) clauses.push(`email IS NOT NULL AND email <> ''`);
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const { rows } = await this.pool.query(
      `SELECT * FROM users ${where} ORDER BY created_at DESC`,
      params,
    );
    return rows.map((row) => this.mapUser(row));
  }

  async upsertUser(user: StoredUser) {
    const updatedAt = Date.now();
    const name =
      user.name ||
      [user.firstName, user.middleName, user.lastName]
        .filter(Boolean)
        .join(' ') ||
      null;
    await this.pool.query(
      `INSERT INTO users (
         id, role, phone, email, google_id, password_hash, name,
         first_name, last_name, middle_name, referral, photo_url,
         dob, gender, address, state, city, lga, identity, nin_hash, public_code, status, created_at, updated_at, admin_role,
         referred_by_driver_id, referral_discount_until
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27
       )
       ON CONFLICT (id) DO UPDATE SET
         role = EXCLUDED.role,
         phone = EXCLUDED.phone,
         email = EXCLUDED.email,
         google_id = EXCLUDED.google_id,
         password_hash = COALESCE(EXCLUDED.password_hash, users.password_hash),
         name = EXCLUDED.name,
         first_name = EXCLUDED.first_name,
         last_name = EXCLUDED.last_name,
         middle_name = EXCLUDED.middle_name,
         referral = EXCLUDED.referral,
         referred_by_driver_id = COALESCE(EXCLUDED.referred_by_driver_id, users.referred_by_driver_id),
         referral_discount_until = COALESCE(EXCLUDED.referral_discount_until, users.referral_discount_until),
         photo_url = EXCLUDED.photo_url,
         dob = EXCLUDED.dob,
         gender = EXCLUDED.gender,
         address = EXCLUDED.address,
         state = EXCLUDED.state,
         city = EXCLUDED.city,
         lga = EXCLUDED.lga,
         identity = COALESCE(EXCLUDED.identity, users.identity),
         nin_hash = COALESCE(EXCLUDED.nin_hash, users.nin_hash),
         public_code = COALESCE(EXCLUDED.public_code, users.public_code),
         status = EXCLUDED.status,
         updated_at = EXCLUDED.updated_at,
         admin_role = COALESCE(EXCLUDED.admin_role, users.admin_role)`,
      [
        user.id,
        user.role,
        user.phone,
        user.email || null,
        user.googleId || null,
        user.passwordHash || null,
        name,
        user.firstName || null,
        user.lastName || null,
        user.middleName || null,
        user.referral || null,
        user.photoUrl || null,
        user.dob || null,
        user.gender || null,
        user.address || null,
        user.state || null,
        user.city || null,
        user.lga || null,
        JSON.stringify(user.identity || {}),
        user.ninHash || null,
        user.publicCode || null,
        user.status,
        user.createdAt,
        updatedAt,
        user.adminRole || null,
        user.referredByDriverId || null,
        user.referralDiscountUntil ?? null,
      ],
    );
    return { ...user, name: name || undefined, updatedAt };
  }

  async deleteUser(userId: string) {
    const user = await this.findUserById(userId);
    await this.pool.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [
      userId,
    ]);
    await this.pool.query(`DELETE FROM scheduled_reminders WHERE user_id = $1`, [
      userId,
    ]);
    if (user?.phone) {
      await this.pool.query(`DELETE FROM otps WHERE phone = $1`, [user.phone]);
      await this.pool.query(`DELETE FROM otp_verifications WHERE phone = $1`, [
        user.phone,
      ]);
    }
    // Keep ride history for ops; strip live presence / apps via CASCADE on users.
    await this.pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
  }

  async saveOtp(otp: StoredOtp) {
    await this.pool.query(
      `INSERT INTO otps (phone, purpose, code, expires_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (phone, purpose) DO UPDATE SET code = EXCLUDED.code, expires_at = EXCLUDED.expires_at`,
      [otp.phone, otp.purpose, otp.code, otp.expiresAt],
    );
  }

  async takeOtp(phone: string, code: string, purpose: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM otps WHERE phone = $1 AND purpose = $2 AND code = $3 AND expires_at > $4`,
      [phone, purpose, code, Date.now()],
    );
    if (!rows[0]) return null;
    await this.pool.query(
      `DELETE FROM otps WHERE phone = $1 AND purpose = $2`,
      [phone, purpose],
    );
    return {
      phone: rows[0].phone as string,
      code: rows[0].code as string,
      purpose: rows[0].purpose as string,
      expiresAt: Number(rows[0].expires_at),
    } satisfies StoredOtp;
  }

  async saveOtpVerification(row: OtpVerification) {
    await this.pool.query(
      `DELETE FROM otp_verifications WHERE phone = $1 AND purpose = $2`,
      [row.phone, row.purpose],
    );
    await this.pool.query(
      `INSERT INTO otp_verifications (token, phone, purpose, expires_at) VALUES ($1,$2,$3,$4)`,
      [row.token, row.phone, row.purpose, row.expiresAt],
    );
  }

  async takeOtpVerification(token: string, phone: string, purpose: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM otp_verifications WHERE token = $1 AND phone = $2 AND purpose = $3 AND expires_at > $4`,
      [token, phone, purpose, Date.now()],
    );
    if (!rows[0]) return null;
    await this.pool.query(`DELETE FROM otp_verifications WHERE token = $1`, [
      token,
    ]);
    return {
      token: rows[0].token as string,
      phone: rows[0].phone as string,
      purpose: rows[0].purpose as string,
      expiresAt: Number(rows[0].expires_at),
    } satisfies OtpVerification;
  }

  /** Driver access choice. Kept out of upsertUser so profile edits cannot reset it. */
  async setDriverPayMode(
    driverId: string,
    mode: 'none' | 'commission' | 'subscription',
  ) {
    const { rowCount } = await this.pool.query(
      `UPDATE users SET pay_mode = $2, updated_at = $3
       WHERE id = $1 AND role = 'driver'`,
      [driverId, mode, Date.now()],
    );
    return Boolean(rowCount);
  }

  /** Per-driver commission override. Null clears the override. */
  async setDriverCommissionPercent(
    driverId: string,
    percent: number | null,
  ) {
    const value =
      percent === null ? null : Math.max(0, Math.min(100, Math.round(percent)));
    const { rowCount } = await this.pool.query(
      `UPDATE users SET commission_percent = $2, updated_at = $3
       WHERE id = $1 AND role = 'driver'`,
      [driverId, value, Date.now()],
    );
    return Boolean(rowCount);
  }

  async getDriverApplication(
    userId: string,
  ): Promise<DriverApplication | null> {
    const { rows } = await this.pool.query(
      `SELECT * FROM driver_applications WHERE user_id = $1`,
      [userId],
    );
    if (!rows[0]) return null;
    return this.mapDriverApplication(rows[0]);
  }

  async listDriverApplications(opts?: {
    status?: string;
    limit?: number;
  }): Promise<
    Array<{
      application: DriverApplication;
      user: StoredUser;
    }>
  > {
    const limit = Math.min(500, Math.max(1, opts?.limit ?? 200));
    const params: unknown[] = [];
    const clauses: string[] = [`u.role = 'driver'`];
    if (opts?.status) {
      params.push(opts.status);
      clauses.push(`da.status = $${params.length}`);
    }
    params.push(limit);
    const { rows } = await this.pool.query(
      `SELECT da.*,
              u.id AS u_id, u.role AS u_role, u.phone AS u_phone, u.email AS u_email,
              u.name AS u_name, u.first_name AS u_first_name, u.last_name AS u_last_name,
              u.middle_name AS u_middle_name, u.public_code AS u_public_code,
              u.status AS u_status, u.city AS u_city, u.state AS u_state,
              u.address AS u_address, u.lga AS u_lga, u.dob AS u_dob,
              u.gender AS u_gender, u.photo_url AS u_photo_url,
              u.identity AS u_identity, u.created_at AS u_created_at,
              u.updated_at AS u_updated_at
       FROM driver_applications da
       INNER JOIN users u ON u.id = da.user_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY COALESCE(da.submitted_at, da.updated_at) DESC
       LIMIT $${params.length}`,
      params,
    );
    return rows.map((row) => ({
      application: this.mapDriverApplication(row),
      user: {
        id: row.u_id,
        role: row.u_role,
        phone: row.u_phone,
        email: row.u_email || undefined,
        name: row.u_name || undefined,
        firstName: row.u_first_name || undefined,
        lastName: row.u_last_name || undefined,
        middleName: row.u_middle_name || undefined,
        publicCode: row.u_public_code || undefined,
        status: row.u_status,
        city: row.u_city || undefined,
        state: row.u_state || undefined,
        address: row.u_address || undefined,
        lga: row.u_lga || undefined,
        dob: row.u_dob || undefined,
        gender: row.u_gender || undefined,
        photoUrl: row.u_photo_url || undefined,
        identity: row.u_identity || undefined,
        createdAt: Number(row.u_created_at),
        updatedAt: row.u_updated_at ? Number(row.u_updated_at) : undefined,
      } satisfies StoredUser,
    }));
  }

  async upsertDriverApplication(app: DriverApplication) {
    await this.pool.query(
      `INSERT INTO driver_applications (
         user_id, profile, identity, licence, vehicle, inspection, bank, emergency, status, submitted_at, updated_at
       ) VALUES ($1,$2::jsonb,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11)
       ON CONFLICT (user_id) DO UPDATE SET
         profile = EXCLUDED.profile,
         identity = EXCLUDED.identity,
         licence = EXCLUDED.licence,
         vehicle = EXCLUDED.vehicle,
         inspection = EXCLUDED.inspection,
         bank = EXCLUDED.bank,
         emergency = EXCLUDED.emergency,
         status = EXCLUDED.status,
         submitted_at = EXCLUDED.submitted_at,
         updated_at = EXCLUDED.updated_at`,
      [
        app.userId,
        JSON.stringify(app.profile || {}),
        JSON.stringify(app.identity || {}),
        JSON.stringify(app.licence || {}),
        JSON.stringify(app.vehicle || {}),
        JSON.stringify(app.inspection || {}),
        JSON.stringify(app.bank || {}),
        JSON.stringify(app.emergency || {}),
        app.status,
        app.submittedAt,
        app.updatedAt,
      ],
    );
    return app;
  }

  private mapDriverApplication(row: QueryResultRow): DriverApplication {
    return {
      userId: row.user_id,
      profile: row.profile || {},
      identity: row.identity || {},
      licence: row.licence || {},
      vehicle: row.vehicle || {},
      inspection: row.inspection || {},
      bank: row.bank || {},
      emergency: row.emergency || {},
      status: row.status,
      submittedAt: row.submitted_at ? Number(row.submitted_at) : null,
      updatedAt: Number(row.updated_at),
    };
  }

  async saveRefresh(row: StoredRefresh) {
    await this.pool.query(
      `INSERT INTO refresh_tokens (token, user_id, expires_at) VALUES ($1,$2,$3)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at`,
      [row.token, row.userId, row.expiresAt],
    );
  }

  async takeRefresh(token: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM refresh_tokens WHERE token = $1 AND expires_at > $2`,
      [token, Date.now()],
    );
    if (!rows[0]) return null;
    await this.pool.query(`DELETE FROM refresh_tokens WHERE token = $1`, [
      token,
    ]);
    return {
      token: rows[0].token as string,
      userId: rows[0].user_id as string,
      expiresAt: Number(rows[0].expires_at),
    } satisfies StoredRefresh;
  }

  async getPricing(): Promise<FareFactors> {
    const { rows } = await this.pool.query(
      `SELECT factors FROM pricing WHERE id = 'default'`,
    );
    const raw = (rows[0]?.factors || {}) as Partial<FareFactors>;
    return {
      ...DEFAULT_FARE_FACTORS,
      ...raw,
      bands: raw.bands ?? DEFAULT_FARE_FACTORS.bands,
      classes: raw.classes ?? DEFAULT_FARE_FACTORS.classes,
      surge: {
        ...DEFAULT_FARE_FACTORS.surge,
        ...(raw.surge || {}),
        levels: raw.surge?.levels ?? DEFAULT_FARE_FACTORS.surge.levels,
      },
      consistency: {
        ...DEFAULT_FARE_FACTORS.consistency,
        ...(raw.consistency || {}),
      },
      ops: {
        ...DEFAULT_FARE_FACTORS.ops,
        ...(raw.ops || {}),
        trafficCompClassIds:
          raw.ops?.trafficCompClassIds ??
          DEFAULT_FARE_FACTORS.ops.trafficCompClassIds,
        trafficCompCities:
          raw.ops?.trafficCompCities ??
          DEFAULT_FARE_FACTORS.ops.trafficCompCities,
      },
    };
  }

  async setPricing(factors: FareFactors) {
    await this.pool.query(
      `INSERT INTO pricing (id, factors, updated_at) VALUES ('default', $1::jsonb, $2)
       ON CONFLICT (id) DO UPDATE SET factors = EXCLUDED.factors, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(factors), Date.now()],
    );
    return factors;
  }

  async listPromos(opts?: { activeOnly?: boolean }): Promise<PromoRecord[]> {
    const { rows } = await this.pool.query(
      opts?.activeOnly
        ? `SELECT payload FROM promos WHERE active = TRUE ORDER BY updated_at DESC`
        : `SELECT payload FROM promos ORDER BY updated_at DESC`,
    );
    return rows.map((row) =>
      normalizePromo((row.payload || {}) as Parameters<typeof normalizePromo>[0]),
    );
  }

  async getPromoByCode(code: string): Promise<PromoRecord | null> {
    const key = String(code || '')
      .trim()
      .toUpperCase();
    if (!key) return null;
    const { rows } = await this.pool.query(
      `SELECT payload FROM promos WHERE code = $1 LIMIT 1`,
      [key],
    );
    if (!rows[0]) return null;
    return normalizePromo(
      (rows[0].payload || {}) as Parameters<typeof normalizePromo>[0],
    );
  }

  async getPromoById(id: string): Promise<PromoRecord | null> {
    const { rows } = await this.pool.query(
      `SELECT payload FROM promos WHERE id = $1 LIMIT 1`,
      [id],
    );
    if (!rows[0]) return null;
    return normalizePromo(
      (rows[0].payload || {}) as Parameters<typeof normalizePromo>[0],
    );
  }

  async upsertPromo(promo: PromoRecord): Promise<PromoRecord> {
    const next = normalizePromo({ ...promo, updatedAt: Date.now() });
    await this.pool.query(
      `INSERT INTO promos (id, code, payload, active, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (id) DO UPDATE SET
         code = EXCLUDED.code,
         payload = EXCLUDED.payload,
         active = EXCLUDED.active,
         updated_at = EXCLUDED.updated_at`,
      [
        next.id,
        next.code,
        JSON.stringify(next),
        next.active,
        next.updatedAt,
      ],
    );
    return next;
  }

  async deletePromo(id: string) {
    await this.pool.query(`DELETE FROM promos WHERE id = $1`, [id]);
  }

  async bumpPromoUses(code: string) {
    const promo = await this.getPromoByCode(code);
    if (!promo) return null;
    promo.uses = Math.max(0, promo.uses) + 1;
    return this.upsertPromo(promo);
  }

  async listRides(opts?: {
    status?: string;
    customerId?: string;
    driverId?: string;
    limit?: number;
  }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (opts?.status) {
      params.push(opts.status);
      clauses.push(`status = $${params.length}`);
    }
    if (opts?.customerId) {
      params.push(opts.customerId);
      clauses.push(`customer_id = $${params.length}`);
    }
    if (opts?.driverId) {
      params.push(opts.driverId);
      clauses.push(`driver_id = $${params.length}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(opts?.limit ?? 100);
    const { rows } = await this.pool.query(
      `SELECT payload FROM rides ${where} ORDER BY updated_at DESC LIMIT $${params.length}`,
      params,
    );
    return rows.map((row) => normalizeRide(row.payload as never));
  }

  async getRide(id: string) {
    const { rows } = await this.pool.query(
      `SELECT payload FROM rides WHERE id = $1`,
      [id],
    );
    return rows[0] ? normalizeRide(rows[0].payload as never) : null;
  }

  async upsertRide(ride: RideSession) {
    const normalized = normalizeRide(ride);
    await this.pool.query(
      `INSERT INTO rides (id, status, customer_id, driver_id, city, payload, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         customer_id = EXCLUDED.customer_id,
         driver_id = EXCLUDED.driver_id,
         city = EXCLUDED.city,
         payload = EXCLUDED.payload,
         updated_at = EXCLUDED.updated_at`,
      [
        normalized.id,
        normalized.status,
        normalized.customerId,
        normalized.driverId,
        normalized.city,
        JSON.stringify(normalized),
        normalized.createdAt,
        normalized.updatedAt,
      ],
    );
    return normalized;
  }

  async getMailTheme(): Promise<EmailTheme> {
    const { rows } = await this.pool.query(
      `SELECT theme FROM mail_theme WHERE id = 'default'`,
    );
    return { ...DEFAULT_EMAIL_THEME, ...(rows[0]?.theme || {}) };
  }

  async setMailTheme(theme: EmailTheme) {
    await this.pool.query(
      `INSERT INTO mail_theme (id, theme, updated_at) VALUES ('default', $1::jsonb, $2)
       ON CONFLICT (id) DO UPDATE SET theme = EXCLUDED.theme, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(theme), Date.now()],
    );
    return theme;
  }

  async listMailTemplates(): Promise<EmailTemplate[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM mail_templates ORDER BY updated_at DESC`,
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      subject: row.subject,
      html: row.html,
      text: row.text,
      systemKey: row.system_key,
      updatedAt: Number(row.updated_at),
    }));
  }

  async saveMailTemplate(template: EmailTemplate) {
    await this.pool.query(
      `INSERT INTO mail_templates (id, name, subject, html, text, system_key, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         subject = EXCLUDED.subject,
         html = EXCLUDED.html,
         text = EXCLUDED.text,
         system_key = EXCLUDED.system_key,
         updated_at = EXCLUDED.updated_at`,
      [
        template.id,
        template.name,
        template.subject,
        template.html,
        template.text,
        template.systemKey || '',
        template.updatedAt || Date.now(),
      ],
    );
    return template;
  }

  async deleteMailTemplate(id: string) {
    await this.pool.query(`DELETE FROM mail_templates WHERE id = $1`, [id]);
  }

  async listMailOutbox(limit = 40): Promise<EmailOutboxItem[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM mail_outbox ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return rows.map((row) => ({
      id: row.id,
      subject: row.subject,
      to: row.recipients,
      audience: row.audience,
      status: row.status,
      templateId: row.template_id || undefined,
      at: Number(row.created_at),
      note: row.note || undefined,
      sent: row.sent,
      failed: row.failed,
    }));
  }

  async pushMailOutbox(item: EmailOutboxItem) {
    await this.pool.query(
      `INSERT INTO mail_outbox (id, subject, recipients, audience, status, template_id, note, sent, failed, created_at)
       VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10)`,
      [
        item.id,
        item.subject,
        JSON.stringify(item.to),
        item.audience,
        item.status,
        item.templateId || null,
        item.note || null,
        item.sent,
        item.failed,
        item.at,
      ],
    );
  }

  async patchMailOutbox(id: string, partial: Partial<EmailOutboxItem>) {
    const current = (await this.listMailOutbox(200)).find(
      (item) => item.id === id,
    );
    if (!current) return;
    const next = { ...current, ...partial };
    await this.pool.query(
      `UPDATE mail_outbox SET subject=$2, recipients=$3::jsonb, audience=$4, status=$5, template_id=$6, note=$7, sent=$8, failed=$9 WHERE id=$1`,
      [
        id,
        next.subject,
        JSON.stringify(next.to),
        next.audience,
        next.status,
        next.templateId || null,
        next.note || null,
        next.sent,
        next.failed,
      ],
    );
  }

  async upsertPresence(row: {
    driverId: string;
    status: 'offline' | 'available' | 'on_trip' | 'busy';
    city?: string;
    latitude?: number | null;
    longitude?: number | null;
    heading?: number | null;
    activeRideId?: string | null;
    poolId?: string | null;
    online: boolean;
    maxDispatchRadiusKm?: number | null;
    expandRadiusWhenIdle?: boolean | null;
    effectiveRadiusKm?: number | null;
    destinationEnabled?: boolean | null;
    destinationLabel?: string | null;
    destinationLat?: number | null;
    destinationLng?: number | null;
    destinationRadiusKm?: number | null;
    destinationExpiresAt?: number | null;
    alongEnabled?: boolean | null;
  }) {
    const now = Date.now();
    const current = await this.getPresence(row.driverId);
    const maxKm =
      row.maxDispatchRadiusKm ?? current?.maxDispatchRadiusKm ?? 10;
    const expand =
      row.expandRadiusWhenIdle ?? current?.expandRadiusWhenIdle ?? false;
    const effective =
      row.effectiveRadiusKm ?? current?.effectiveRadiusKm ?? maxKm;
    const destinationEnabled =
      row.destinationEnabled ?? current?.destinationEnabled ?? false;
    const destinationLabel = destinationEnabled
      ? (row.destinationLabel !== undefined
          ? row.destinationLabel
          : (current?.destinationLabel ?? null))
      : null;
    const destinationLat = destinationEnabled
      ? (row.destinationLat !== undefined
          ? row.destinationLat
          : (current?.destinationLat ?? null))
      : null;
    const destinationLng = destinationEnabled
      ? (row.destinationLng !== undefined
          ? row.destinationLng
          : (current?.destinationLng ?? null))
      : null;
    const destinationRadiusKm =
      row.destinationRadiusKm ?? current?.destinationRadiusKm ?? 8;
    const destinationExpiresAt = destinationEnabled
      ? row.destinationExpiresAt !== undefined
        ? row.destinationExpiresAt
        : (current?.destinationExpiresAt ?? null)
      : null;
    const alongEnabled = row.alongEnabled ?? current?.alongEnabled ?? false;
    await this.pool.query(
      `INSERT INTO driver_presence (
         driver_id, status, city, latitude, longitude, heading, active_ride_id, pool_id, online, last_seen_at,
         max_dispatch_radius_km, expand_radius_when_idle, effective_radius_km,
         destination_enabled, destination_label, destination_lat, destination_lng, destination_radius_km, destination_expires_at,
         along_enabled
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT (driver_id) DO UPDATE SET
         status = EXCLUDED.status,
         city = COALESCE(EXCLUDED.city, driver_presence.city),
         latitude = COALESCE(EXCLUDED.latitude, driver_presence.latitude),
         longitude = COALESCE(EXCLUDED.longitude, driver_presence.longitude),
         heading = COALESCE(EXCLUDED.heading, driver_presence.heading),
         active_ride_id = EXCLUDED.active_ride_id,
         pool_id = EXCLUDED.pool_id,
         online = EXCLUDED.online,
         last_seen_at = EXCLUDED.last_seen_at,
         max_dispatch_radius_km = EXCLUDED.max_dispatch_radius_km,
         expand_radius_when_idle = EXCLUDED.expand_radius_when_idle,
         effective_radius_km = EXCLUDED.effective_radius_km,
         destination_enabled = EXCLUDED.destination_enabled,
         destination_label = EXCLUDED.destination_label,
         destination_lat = EXCLUDED.destination_lat,
         destination_lng = EXCLUDED.destination_lng,
         destination_radius_km = EXCLUDED.destination_radius_km,
         destination_expires_at = EXCLUDED.destination_expires_at,
         along_enabled = EXCLUDED.along_enabled`,
      [
        row.driverId,
        row.status,
        row.city || null,
        row.latitude ?? null,
        row.longitude ?? null,
        row.heading ?? null,
        row.activeRideId ?? null,
        row.poolId ?? null,
        row.online,
        now,
        maxKm,
        expand,
        effective,
        destinationEnabled,
        destinationLabel,
        destinationLat,
        destinationLng,
        destinationRadiusKm,
        destinationExpiresAt,
        alongEnabled,
      ],
    );
    return this.getPresence(row.driverId);
  }

  /**
   * Location-only write. Never touches status / online / activeRideId / poolId,
   * so a ping cannot restore a finished trip or undo Go Online.
   */
  async pingPresence(
    driverId: string,
    point: {
      latitude: number;
      longitude: number;
      heading?: number;
      city?: string;
    },
  ) {
    const now = Date.now();
    const city = point.city?.trim().toLowerCase() || null;
    await this.pool.query(
      `INSERT INTO driver_presence (
         driver_id, status, city, latitude, longitude, heading, active_ride_id, pool_id, online, last_seen_at,
         max_dispatch_radius_km, expand_radius_when_idle, effective_radius_km,
         destination_enabled, destination_label, destination_lat, destination_lng, destination_radius_km
       ) VALUES ($1,'offline',$2,$3,$4,$5,NULL,NULL,FALSE,$6,10,FALSE,10,FALSE,NULL,NULL,NULL,8)
       ON CONFLICT (driver_id) DO UPDATE SET
         city = COALESCE(EXCLUDED.city, driver_presence.city),
         latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude,
         heading = COALESCE(EXCLUDED.heading, driver_presence.heading),
         last_seen_at = EXCLUDED.last_seen_at`,
      [
        driverId,
        city,
        point.latitude,
        point.longitude,
        point.heading ?? null,
        now,
      ],
    );
    return this.getPresence(driverId);
  }

  /**
   * Go Online / reconnect: set online=true and refresh coords/prefs without
   * yanking an in-progress trip back to "available".
   */
  async assertPresenceOnline(row: {
    driverId: string;
    city?: string;
    latitude?: number | null;
    longitude?: number | null;
    heading?: number | null;
    maxDispatchRadiusKm?: number | null;
    expandRadiusWhenIdle?: boolean | null;
    effectiveRadiusKm?: number | null;
    destinationEnabled?: boolean | null;
    destinationLabel?: string | null;
    destinationLat?: number | null;
    destinationLng?: number | null;
    destinationRadiusKm?: number | null;
    destinationExpiresAt?: number | null;
    alongEnabled?: boolean | null;
  }) {
    const current = await this.getPresence(row.driverId);
    const maxKm =
      row.maxDispatchRadiusKm ?? current?.maxDispatchRadiusKm ?? 10;
    const expand =
      row.expandRadiusWhenIdle ?? current?.expandRadiusWhenIdle ?? false;
    const effective =
      row.effectiveRadiusKm ?? current?.effectiveRadiusKm ?? maxKm;
    const destinationEnabled =
      row.destinationEnabled ?? current?.destinationEnabled ?? false;
    const destinationLabel = destinationEnabled
      ? row.destinationLabel !== undefined
        ? row.destinationLabel
        : (current?.destinationLabel ?? null)
      : null;
    const destinationLat = destinationEnabled
      ? row.destinationLat !== undefined
        ? row.destinationLat
        : (current?.destinationLat ?? null)
      : null;
    const destinationLng = destinationEnabled
      ? row.destinationLng !== undefined
        ? row.destinationLng
        : (current?.destinationLng ?? null)
      : null;
    const destinationRadiusKm =
      row.destinationRadiusKm ?? current?.destinationRadiusKm ?? 8;
    const destinationExpiresAt = destinationEnabled
      ? row.destinationExpiresAt !== undefined
        ? row.destinationExpiresAt
        : (current?.destinationExpiresAt ?? null)
      : null;
    const alongEnabled = row.alongEnabled ?? current?.alongEnabled ?? false;
    const now = Date.now();
    const city = (row.city || current?.city || 'abuja').toLowerCase();
    await this.pool.query(
      `INSERT INTO driver_presence (
         driver_id, status, city, latitude, longitude, heading, active_ride_id, pool_id, online, last_seen_at,
         max_dispatch_radius_km, expand_radius_when_idle, effective_radius_km,
         destination_enabled, destination_label, destination_lat, destination_lng, destination_radius_km, destination_expires_at,
         along_enabled
       ) VALUES ($1,'available',$2,$3,$4,$5,NULL,NULL,TRUE,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (driver_id) DO UPDATE SET
         status = CASE
           WHEN driver_presence.status IN ('on_trip', 'busy') THEN driver_presence.status
           ELSE 'available'
         END,
         city = COALESCE(EXCLUDED.city, driver_presence.city),
         latitude = COALESCE(EXCLUDED.latitude, driver_presence.latitude),
         longitude = COALESCE(EXCLUDED.longitude, driver_presence.longitude),
         heading = COALESCE(EXCLUDED.heading, driver_presence.heading),
         active_ride_id = CASE
           WHEN driver_presence.status IN ('on_trip', 'busy') THEN driver_presence.active_ride_id
           ELSE NULL
         END,
         pool_id = CASE
           WHEN driver_presence.status IN ('on_trip', 'busy') THEN driver_presence.pool_id
           ELSE NULL
         END,
         online = TRUE,
         last_seen_at = EXCLUDED.last_seen_at,
         max_dispatch_radius_km = EXCLUDED.max_dispatch_radius_km,
         expand_radius_when_idle = EXCLUDED.expand_radius_when_idle,
         effective_radius_km = EXCLUDED.effective_radius_km,
         destination_enabled = EXCLUDED.destination_enabled,
         destination_label = EXCLUDED.destination_label,
         destination_lat = EXCLUDED.destination_lat,
         destination_lng = EXCLUDED.destination_lng,
         destination_radius_km = EXCLUDED.destination_radius_km,
         destination_expires_at = EXCLUDED.destination_expires_at,
         along_enabled = EXCLUDED.along_enabled`,
      [
        row.driverId,
        city,
        row.latitude ?? null,
        row.longitude ?? null,
        row.heading ?? null,
        now,
        maxKm,
        expand,
        effective,
        destinationEnabled,
        destinationLabel,
        destinationLat,
        destinationLng,
        destinationRadiusKm,
        destinationExpiresAt,
        alongEnabled,
      ],
    );
    return this.getPresence(row.driverId);
  }

  /** Preference-only write — does not rewrite duty / online / ride linkage. */
  async patchPresencePreferences(
    driverId: string,
    body: {
      maxDispatchRadiusKm?: number | null;
      expandRadiusWhenIdle?: boolean | null;
      effectiveRadiusKm?: number | null;
      destinationEnabled?: boolean | null;
      destinationLabel?: string | null;
      destinationLat?: number | null;
      destinationLng?: number | null;
      destinationRadiusKm?: number | null;
      destinationExpiresAt?: number | null;
      alongEnabled?: boolean | null;
    },
  ) {
    const current = await this.getPresence(driverId);
    if (!current) {
      return this.upsertPresence({
        driverId,
        status: 'offline',
        online: false,
        latitude: null,
        longitude: null,
        heading: null,
        activeRideId: null,
        poolId: null,
        maxDispatchRadiusKm: body.maxDispatchRadiusKm,
        expandRadiusWhenIdle: body.expandRadiusWhenIdle,
        effectiveRadiusKm: body.effectiveRadiusKm,
        destinationEnabled: body.destinationEnabled,
        destinationLabel: body.destinationLabel,
        destinationLat: body.destinationLat,
        destinationLng: body.destinationLng,
        destinationRadiusKm: body.destinationRadiusKm,
        destinationExpiresAt: body.destinationExpiresAt,
        alongEnabled: body.alongEnabled,
      });
    }
    const maxKm =
      body.maxDispatchRadiusKm ?? current.maxDispatchRadiusKm ?? 10;
    const expand =
      body.expandRadiusWhenIdle ?? current.expandRadiusWhenIdle ?? false;
    const effective =
      body.effectiveRadiusKm ?? current.effectiveRadiusKm ?? maxKm;
    const destinationEnabled =
      body.destinationEnabled ?? current.destinationEnabled ?? false;
    const destinationLabel = destinationEnabled
      ? body.destinationLabel !== undefined
        ? body.destinationLabel
        : (current.destinationLabel ?? null)
      : null;
    const destinationLat = destinationEnabled
      ? body.destinationLat !== undefined
        ? body.destinationLat
        : (current.destinationLat ?? null)
      : null;
    const destinationLng = destinationEnabled
      ? body.destinationLng !== undefined
        ? body.destinationLng
        : (current.destinationLng ?? null)
      : null;
    const destinationRadiusKm =
      body.destinationRadiusKm ?? current.destinationRadiusKm ?? 8;
    const destinationExpiresAt = destinationEnabled
      ? body.destinationExpiresAt !== undefined
        ? body.destinationExpiresAt
        : (current.destinationExpiresAt ?? null)
      : null;
    const alongEnabled =
      body.alongEnabled != null
        ? Boolean(body.alongEnabled)
        : Boolean(current.alongEnabled);
    await this.pool.query(
      `UPDATE driver_presence SET
         max_dispatch_radius_km = $2,
         expand_radius_when_idle = $3,
         effective_radius_km = $4,
         destination_enabled = $5,
         destination_label = $6,
         destination_lat = $7,
         destination_lng = $8,
         destination_radius_km = $9,
         destination_expires_at = $10,
         along_enabled = $11
       WHERE driver_id = $1`,
      [
        driverId,
        maxKm,
        expand,
        effective,
        destinationEnabled,
        destinationLabel,
        destinationLat,
        destinationLng,
        destinationRadiusKm,
        destinationExpiresAt,
        alongEnabled,
      ],
    );
    return this.getPresence(driverId);
  }

  async getPresence(driverId: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM driver_presence WHERE driver_id = $1`,
      [driverId],
    );
    if (!rows[0]) return null;
    return this.mapPresence(rows[0]);
  }

  async noteRideDecline(driverId: string, rideId: string) {
    await this.pool.query(
      `INSERT INTO ride_declines (driver_id, ride_id, declined_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (driver_id, ride_id) DO UPDATE SET declined_at = EXCLUDED.declined_at`,
      [driverId, rideId, Date.now()],
    );
  }

  async driverDeclinedRide(driverId: string, rideId: string) {
    const { rows } = await this.pool.query(
      `SELECT 1 FROM ride_declines WHERE driver_id = $1 AND ride_id = $2 LIMIT 1`,
      [driverId, rideId],
    );
    return Boolean(rows[0]);
  }

  async declinedRideIdsForDriver(driverId: string) {
    const { rows } = await this.pool.query(
      `SELECT ride_id FROM ride_declines WHERE driver_id = $1 ORDER BY declined_at DESC LIMIT 80`,
      [driverId],
    );
    return rows.map((row) => row.ride_id as string);
  }

  async listLiveDrivers(opts?: { city?: string; onlineOnly?: boolean }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (opts?.city) {
      params.push(opts.city.toLowerCase());
      clauses.push(`LOWER(COALESCE(p.city, '')) = $${params.length}`);
    }
    if (opts?.onlineOnly !== false) {
      clauses.push(`p.online = TRUE`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const { rows } = await this.pool.query(
      `SELECT p.*, u.name, u.phone, u.first_name, u.last_name, u.status AS account_status
       FROM driver_presence p
       JOIN users u ON u.id = p.driver_id
       ${where}
       ORDER BY p.last_seen_at DESC`,
      params,
    );
    return rows.map((row) => ({
      ...this.mapPresence(row),
      name:
        row.name ||
        [row.first_name, row.last_name].filter(Boolean).join(' ') ||
        'Driver',
      phone: row.phone as string,
      accountStatus: row.account_status as string,
    }));
  }

  private mapPresence(row: QueryResultRow) {
    const destinationExpiresAt =
      row.destination_expires_at != null
        ? Number(row.destination_expires_at)
        : null;
    // A destination without a future midnight expiry is spent: the filter is a
    // daily commute tool, not a standing preference.
    const destinationOn =
      Boolean(row.destination_enabled) &&
      destinationExpiresAt != null &&
      destinationExpiresAt > Date.now();
    return {
      driverId: row.driver_id as string,
      status: row.status as 'offline' | 'available' | 'on_trip' | 'busy',
      city: (row.city as string) || null,
      latitude: row.latitude != null ? Number(row.latitude) : null,
      longitude: row.longitude != null ? Number(row.longitude) : null,
      heading: row.heading != null ? Number(row.heading) : null,
      activeRideId: (row.active_ride_id as string) || null,
      poolId: (row.pool_id as string) || null,
      online: Boolean(row.online),
      lastSeenAt: Number(row.last_seen_at),
      maxDispatchRadiusKm:
        row.max_dispatch_radius_km != null
          ? Number(row.max_dispatch_radius_km)
          : 10,
      expandRadiusWhenIdle: Boolean(row.expand_radius_when_idle),
      effectiveRadiusKm:
        row.effective_radius_km != null
          ? Number(row.effective_radius_km)
          : row.max_dispatch_radius_km != null
            ? Number(row.max_dispatch_radius_km)
            : 10,
      destinationEnabled: destinationOn,
      destinationLabel: destinationOn
        ? (row.destination_label as string) || null
        : null,
      destinationLat:
        destinationOn && row.destination_lat != null
          ? Number(row.destination_lat)
          : null,
      destinationLng:
        destinationOn && row.destination_lng != null
          ? Number(row.destination_lng)
          : null,
      destinationRadiusKm:
        row.destination_radius_km != null
          ? Number(row.destination_radius_km)
          : 8,
      destinationExpiresAt: destinationOn ? destinationExpiresAt : null,
      alongEnabled: Boolean(row.along_enabled),
    };
  }

  private customerPrefsKey(userId: string) {
    return `customer_ride_prefs:${userId}`;
  }

  async getCustomerRidePrefs(userId: string): Promise<{ alongEnabled: boolean }> {
    const raw = await this.getKv(this.customerPrefsKey(userId));
    if (!raw) return { alongEnabled: false };
    try {
      const parsed = JSON.parse(raw) as { alongEnabled?: boolean };
      return { alongEnabled: Boolean(parsed.alongEnabled) };
    } catch {
      return { alongEnabled: false };
    }
  }

  async setCustomerRidePrefs(
    userId: string,
    prefs: { alongEnabled?: boolean },
  ) {
    const current = await this.getCustomerRidePrefs(userId);
    const next = {
      alongEnabled:
        prefs.alongEnabled != null
          ? Boolean(prefs.alongEnabled)
          : current.alongEnabled,
    };
    await this.setKv(this.customerPrefsKey(userId), JSON.stringify(next));
    return next;
  }

  async upsertPool(pool: {
    id: string;
    city: string;
    classId?: string;
    status: string;
    driverId?: string | null;
    capacity?: number;
    seatsTaken?: number;
    pickupLabel?: string;
    dropoffLabel?: string;
    pickupLat?: number;
    pickupLng?: number;
    dropLat?: number;
    dropLng?: number;
    rideIds?: string[];
    scheduledAt?: number | null;
    createdAt: number;
    updatedAt: number;
  }) {
    await this.pool.query(
      `INSERT INTO ride_pools (
         id, city, class_id, status, driver_id, capacity, seats_taken,
         pickup_label, dropoff_label, pickup_lat, pickup_lng, drop_lat, drop_lng,
         ride_ids, scheduled_at, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         driver_id = EXCLUDED.driver_id,
         seats_taken = EXCLUDED.seats_taken,
         ride_ids = EXCLUDED.ride_ids,
         scheduled_at = EXCLUDED.scheduled_at,
         updated_at = EXCLUDED.updated_at`,
      [
        pool.id,
        pool.city,
        pool.classId || 'along',
        pool.status,
        pool.driverId || null,
        pool.capacity ?? 3,
        pool.seatsTaken ?? 0,
        pool.pickupLabel || null,
        pool.dropoffLabel || null,
        pool.pickupLat ?? null,
        pool.pickupLng ?? null,
        pool.dropLat ?? null,
        pool.dropLng ?? null,
        JSON.stringify(pool.rideIds || []),
        pool.scheduledAt ?? null,
        pool.createdAt,
        pool.updatedAt,
      ],
    );
    return this.getPool(pool.id);
  }

  async getPool(id: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM ride_pools WHERE id = $1`,
      [id],
    );
    if (!rows[0]) return null;
    return this.mapPool(rows[0]);
  }

  async listOpenPools(city?: string) {
    const params: unknown[] = [];
    let where = `WHERE status = 'open'`;
    if (city) {
      params.push(city);
      where += ` AND city = $${params.length}`;
    }
    // A cabin nobody touched for 30 minutes is stale; do not offer it to joiners.
    params.push(Date.now() - 30 * 60_000);
    where += ` AND updated_at > $${params.length}`;
    const { rows } = await this.pool.query(
      `SELECT * FROM ride_pools ${where} ORDER BY updated_at DESC LIMIT 50`,
      params,
    );
    return rows.map((row) => this.mapPool(row));
  }

  /**
   * Reserve one seat on an open pool atomically, so two riders cannot both take
   * the last seat. Null when the pool is gone or already full.
   */
  async claimPoolSeat(poolId: string) {
    const { rows } = await this.pool.query(
      `UPDATE ride_pools
          SET seats_taken = seats_taken + 1,
              status = CASE WHEN seats_taken + 1 >= capacity THEN 'full' ELSE status END,
              updated_at = $2
        WHERE id = $1 AND status = 'open' AND seats_taken < capacity
        RETURNING *`,
      [poolId, Date.now()],
    );
    return rows[0] ? this.mapPool(rows[0]) : null;
  }

  /** Give a reserved seat back when the ride could not be created. */
  async releasePoolSeat(poolId: string) {
    const { rows } = await this.pool.query(
      `UPDATE ride_pools
          SET seats_taken = GREATEST(0, seats_taken - 1),
              status = CASE
                WHEN status = 'full' AND seats_taken - 1 < capacity THEN 'open'
                ELSE status
              END,
              updated_at = $2
        WHERE id = $1
        RETURNING *`,
      [poolId, Date.now()],
    );
    return rows[0] ? this.mapPool(rows[0]) : null;
  }

  async appendRideToPool(poolId: string, rideId: string) {
    await this.pool.query(
      `UPDATE ride_pools
          SET ride_ids = ride_ids || to_jsonb($2::text), updated_at = $3
        WHERE id = $1`,
      [poolId, rideId, Date.now()],
    );
  }

  private mapPool(row: QueryResultRow) {
    return {
      id: row.id as string,
      city: row.city as string,
      classId: row.class_id as string,
      status: row.status as string,
      driverId: (row.driver_id as string) || null,
      capacity: Number(row.capacity),
      seatsTaken: Number(row.seats_taken),
      pickupLabel: (row.pickup_label as string) || '',
      dropoffLabel: (row.dropoff_label as string) || '',
      pickupLat: row.pickup_lat != null ? Number(row.pickup_lat) : null,
      pickupLng: row.pickup_lng != null ? Number(row.pickup_lng) : null,
      dropLat: row.drop_lat != null ? Number(row.drop_lat) : null,
      dropLng: row.drop_lng != null ? Number(row.drop_lng) : null,
      rideIds: (row.ride_ids as string[]) || [],
      scheduledAt: row.scheduled_at ? Number(row.scheduled_at) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  async saveReminder(row: {
    id: string;
    kind: string;
    rideId?: string;
    userId?: string;
    fireAt: number;
    payload?: Record<string, unknown>;
  }) {
    await this.pool.query(
      `INSERT INTO scheduled_reminders (id, kind, ride_id, user_id, fire_at, payload, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,'pending',$7)
       ON CONFLICT (id) DO UPDATE SET fire_at = EXCLUDED.fire_at, payload = EXCLUDED.payload, status = 'pending'`,
      [
        row.id,
        row.kind,
        row.rideId || null,
        row.userId || null,
        row.fireAt,
        JSON.stringify(row.payload || {}),
        Date.now(),
      ],
    );
  }

  async dueReminders(now = Date.now(), limit = 50) {
    const { rows } = await this.pool.query(
      `SELECT * FROM scheduled_reminders WHERE status = 'pending' AND fire_at <= $1 ORDER BY fire_at ASC LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => ({
      id: row.id as string,
      kind: row.kind as string,
      rideId: (row.ride_id as string) || null,
      userId: (row.user_id as string) || null,
      fireAt: Number(row.fire_at),
      payload: (row.payload as Record<string, unknown>) || {},
      status: row.status as string,
    }));
  }

  async markReminder(id: string, status: 'sent' | 'cancelled' | 'failed') {
    await this.pool.query(
      `UPDATE scheduled_reminders SET status = $2 WHERE id = $1`,
      [id, status],
    );
  }

  /** Drop pending wait-clock emails/pushes when the trip starts or waiting is cancelled. */
  async cancelRemindersForRide(
    rideId: string,
    kinds?: string[],
  ): Promise<number> {
    if (!kinds?.length) {
      const { rowCount } = await this.pool.query(
        `UPDATE scheduled_reminders SET status = 'cancelled'
         WHERE ride_id = $1 AND status = 'pending'`,
        [rideId],
      );
      return rowCount || 0;
    }
    const { rowCount } = await this.pool.query(
      `UPDATE scheduled_reminders SET status = 'cancelled'
       WHERE ride_id = $1 AND status = 'pending' AND kind = ANY($2::text[])`,
      [rideId, kinds],
    );
    return rowCount || 0;
  }

  async listScheduledRides(before?: number, after?: number) {
    const rides = await this.listRides({ limit: 500 });
    return rides.filter((ride) => {
      if (!ride.scheduledAt) return false;
      if (before != null && ride.scheduledAt > before) return false;
      if (after != null && ride.scheduledAt < after) return false;
      return ['searching', 'assigned'].includes(ride.status);
    });
  }

  async insertWaitlistEntry(row: {
    id: string;
    role: 'rider' | 'driver';
    firstName: string;
    lastName: string;
    phone: string;
    email?: string | null;
    city: string;
    vehicleType?: string | null;
    interest?: string | null;
    note?: string | null;
    source?: string;
    status?: string;
    createdAt: number;
  }) {
    await this.pool.query(
      `INSERT INTO waitlist_entries (
        id, role, first_name, last_name, phone, email, city,
        vehicle_type, interest, note, source, status, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (phone, role) DO UPDATE SET
        first_name = EXCLUDED.first_name,
        last_name = EXCLUDED.last_name,
        email = EXCLUDED.email,
        city = EXCLUDED.city,
        vehicle_type = EXCLUDED.vehicle_type,
        interest = EXCLUDED.interest,
        note = EXCLUDED.note,
        source = EXCLUDED.source,
        status = 'new',
        created_at = EXCLUDED.created_at`,
      [
        row.id,
        row.role,
        row.firstName,
        row.lastName,
        row.phone,
        row.email || null,
        row.city,
        row.vehicleType || null,
        row.interest || null,
        row.note || null,
        row.source || 'landing',
        row.status || 'new',
        row.createdAt,
      ],
    );
    return this.findWaitlistByPhoneRole(row.phone, row.role);
  }

  async getWaitlistEntry(id: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM waitlist_entries WHERE id = $1 LIMIT 1`,
      [id],
    );
    return rows[0] ? this.mapWaitlist(rows[0]) : null;
  }

  async findWaitlistByPhoneRole(phone: string, role: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM waitlist_entries WHERE phone = $1 AND role = $2 LIMIT 1`,
      [phone, role],
    );
    return rows[0] ? this.mapWaitlist(rows[0]) : null;
  }

  async listWaitlistEntries(opts?: {
    role?: string;
    status?: string;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(opts?.limit || 200, 1), 500);
    const params: unknown[] = [];
    const where: string[] = [];
    if (opts?.role) {
      params.push(opts.role);
      where.push(`role = $${params.length}`);
    }
    if (opts?.status) {
      params.push(opts.status);
      where.push(`status = $${params.length}`);
    }
    params.push(limit);
    const sql = `SELECT * FROM waitlist_entries
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC
      LIMIT $${params.length}`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((row) => this.mapWaitlist(row));
  }

  async recordAuditLog(row: AuditLogRow) {
    await this.pool.query(
      `INSERT INTO audit_logs (id, kind, action, status, actor_id, actor_name, actor_email, actor_role,
         target_type, target_id, target_label, detail, ip, user_agent, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        row.id,
        row.kind,
        row.action,
        row.status,
        row.actorId,
        row.actorName,
        row.actorEmail,
        row.actorRole,
        row.targetType,
        row.targetId,
        row.targetLabel,
        row.detail,
        row.ip,
        row.userAgent,
        row.createdAt,
      ],
    );
  }

  async listAuditLogs(filter: AuditFilter = {}): Promise<AuditLogRow[]> {
    const limit = Math.min(500, Math.max(1, Number(filter.limit) || 200));
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (clause: string, value: unknown) => {
      args.push(value);
      where.push(clause.replace('?', `$${args.length}`));
    };
    if (filter.kind) add('kind = ?', filter.kind);
    if (filter.status) add('status = ?', filter.status);
    if (filter.actorId) add('actor_id = ?', filter.actorId);
    if (filter.targetId) add('target_id = ?', filter.targetId);
    args.push(limit);
    const { rows } = await this.pool.query(
      `SELECT * FROM audit_logs ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC LIMIT $${args.length}`,
      args,
    );
    return rows.map((row) => ({
      id: row.id as string,
      kind: row.kind as AuditLogRow['kind'],
      action: row.action as string,
      status: row.status as AuditLogRow['status'],
      actorId: (row.actor_id as string) || null,
      actorName: (row.actor_name as string) || null,
      actorEmail: (row.actor_email as string) || null,
      actorRole: (row.actor_role as string) || null,
      targetType: (row.target_type as string) || null,
      targetId: (row.target_id as string) || null,
      targetLabel: (row.target_label as string) || null,
      detail: (row.detail as string) || null,
      ip: (row.ip as string) || null,
      userAgent: (row.user_agent as string) || null,
      createdAt: Number(row.created_at),
    }));
  }

  async recordAppDownload(row: {
    id: string;
    app: 'driver' | 'rider';
    platform: 'android' | 'ios';
    createdAt: number;
  }) {
    await this.pool.query(
      `INSERT INTO app_downloads (id, app, platform, created_at) VALUES ($1,$2,$3,$4)`,
      [row.id, row.app, row.platform, row.createdAt],
    );
  }

  async countAppDownloads() {
    const { rows } = await this.pool.query(
      `SELECT app, platform, COUNT(*)::int AS total FROM app_downloads GROUP BY app, platform`,
    );
    const blank = () => ({ total: 0, android: 0, ios: 0 });
    const result: Record<'driver' | 'rider', { total: number; android: number; ios: number }> = {
      driver: blank(),
      rider: blank(),
    };
    for (const row of rows) {
      const app = row.app as 'driver' | 'rider';
      if (!result[app]) continue;
      const count = Number(row.total) || 0;
      result[app].total += count;
      if (row.platform === 'ios') result[app].ios += count;
      else result[app].android += count;
    }
    return result;
  }

  async updateWaitlistStatus(id: string, status: string) {
    await this.pool.query(
      `UPDATE waitlist_entries SET status = $2 WHERE id = $1`,
      [id, status],
    );
    return this.getWaitlistEntry(id);
  }

  private mapWaitlist(row: QueryResultRow) {
    return {
      id: row.id as string,
      role: row.role as 'rider' | 'driver',
      firstName: row.first_name as string,
      lastName: row.last_name as string,
      phone: row.phone as string,
      email: (row.email as string) || null,
      city: row.city as string,
      vehicleType: (row.vehicle_type as string) || null,
      interest: (row.interest as string) || null,
      note: (row.note as string) || null,
      source: (row.source as string) || 'landing',
      status: (row.status as string) || 'new',
      createdAt: Number(row.created_at),
    };
  }

  async findOpenSupportThread(party: string, partyId: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM support_threads
       WHERE party = $1 AND party_id = $2 AND status <> 'closed'
       ORDER BY updated_at DESC LIMIT 1`,
      [party, partyId],
    );
    return rows[0] ? this.mapSupportThread(rows[0]) : null;
  }

  async getSupportThread(id: string) {
    const { rows } = await this.pool.query(
      `SELECT * FROM support_threads WHERE id = $1 LIMIT 1`,
      [id],
    );
    return rows[0] ? this.mapSupportThread(rows[0]) : null;
  }

  async listSupportThreads(opts?: {
    party?: string;
    status?: string;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(opts?.limit || 100, 1), 300);
    const params: unknown[] = [];
    const where: string[] = [];
    if (opts?.party) {
      params.push(opts.party);
      where.push(`party = $${params.length}`);
    }
    if (opts?.status) {
      params.push(opts.status);
      where.push(`status = $${params.length}`);
    }
    params.push(limit);
    const sql = `SELECT * FROM support_threads
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY updated_at DESC
      LIMIT $${params.length}`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((row) => this.mapSupportThread(row));
  }

  async upsertSupportThread(thread: {
    id: string;
    party: string;
    partyId: string;
    partyName: string;
    partyPhone: string;
    city: string;
    subject: string;
    status: string;
    messages: unknown[];
    updatedAt: number;
    createdAt: number;
  }) {
    await this.pool.query(
      `INSERT INTO support_threads (
        id, party, party_id, party_name, party_phone, city, subject, status, messages, updated_at, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
      ON CONFLICT (id) DO UPDATE SET
        party_name = EXCLUDED.party_name,
        party_phone = EXCLUDED.party_phone,
        city = EXCLUDED.city,
        subject = EXCLUDED.subject,
        status = EXCLUDED.status,
        messages = EXCLUDED.messages,
        updated_at = EXCLUDED.updated_at`,
      [
        thread.id,
        thread.party,
        thread.partyId,
        thread.partyName,
        thread.partyPhone,
        thread.city,
        thread.subject,
        thread.status,
        JSON.stringify(thread.messages || []),
        thread.updatedAt,
        thread.createdAt,
      ],
    );
    return this.getSupportThread(thread.id);
  }

  private mapSupportThread(row: QueryResultRow) {
    return {
      id: row.id as string,
      party: row.party as 'driver' | 'customer',
      partyId: row.party_id as string,
      partyName: (row.party_name as string) || '',
      partyPhone: (row.party_phone as string) || '',
      city: (row.city as string) || 'abuja',
      subject: (row.subject as string) || '',
      status: (row.status as 'waiting' | 'open' | 'closed') || 'waiting',
      messages: Array.isArray(row.messages) ? row.messages : [],
      updatedAt: Number(row.updated_at),
      createdAt: Number(row.created_at),
    };
  }

  // ---- wallet + ledger --------------------------------------------------

  private mapLedgerEntry(row: QueryResultRow): LedgerEntry {
    return {
      id: row.id as string,
      userId: row.user_id as string,
      rideId: (row.ride_id as string) || null,
      kind: row.kind as LedgerEntry['kind'],
      direction: row.direction as LedgerEntry['direction'],
      amount: Number(row.amount),
      status: row.status as LedgerEntry['status'],
      idempotencyKey: row.idempotency_key as string,
      meta: (row.meta as Record<string, unknown>) || {},
      createdAt: Number(row.created_at),
    };
  }

  async getWallet(userId: string): Promise<WalletAccount> {
    const { rows } = await this.pool.query(
      `SELECT * FROM wallet_accounts WHERE user_id = $1`,
      [userId],
    );
    if (!rows[0]) {
      return { userId, balance: 0, currency: 'NGN', updatedAt: Date.now() };
    }
    return {
      userId: rows[0].user_id as string,
      balance: Number(rows[0].balance),
      currency: (rows[0].currency as string) || 'NGN',
      updatedAt: Number(rows[0].updated_at),
    };
  }

  async listLedger(userId: string, limit = 50): Promise<LedgerEntry[]> {
    const take = Math.min(200, Math.max(1, limit));
    const { rows } = await this.pool.query(
      `SELECT * FROM ledger_entries WHERE user_id = $1
       ORDER BY created_at DESC, id DESC LIMIT $2`,
      [userId, take],
    );
    return rows.map((row) => this.mapLedgerEntry(row));
  }

  async listLedgerForRide(rideId: string): Promise<LedgerEntry[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM ledger_entries WHERE ride_id = $1
       ORDER BY created_at ASC, id ASC`,
      [rideId],
    );
    return rows.map((row) => this.mapLedgerEntry(row));
  }

  /**
   * Insert one ledger line and move the wallet balance inside one transaction.
   * A repeated idempotency key returns the original line and leaves the balance
   * untouched, so queued retries and duplicate webhooks are safe.
   */
  async postLedgerEntry(entry: {
    id: string;
    userId: string;
    rideId: string | null;
    kind: string;
    direction: 'credit' | 'debit';
    amount: number;
    status: string;
    idempotencyKey: string;
    meta: Record<string, unknown>;
    createdAt: number;
  }): Promise<{ entry: LedgerEntry; created: boolean; balance: number }> {
    const delta = entry.direction === 'credit' ? entry.amount : -entry.amount;
    return this.withTx(async (client) => {
      const inserted = await client.query(
        `INSERT INTO ledger_entries (
           id, user_id, ride_id, kind, direction, amount, status, idempotency_key, meta, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [
          entry.id,
          entry.userId,
          entry.rideId,
          entry.kind,
          entry.direction,
          entry.amount,
          entry.status,
          entry.idempotencyKey,
          JSON.stringify(entry.meta || {}),
          entry.createdAt,
        ],
      );

      if (!inserted.rowCount) {
        const existing = await client.query(
          `SELECT * FROM ledger_entries WHERE idempotency_key = $1`,
          [entry.idempotencyKey],
        );
        const wallet = await client.query(
          `SELECT balance FROM wallet_accounts WHERE user_id = $1`,
          [entry.userId],
        );
        return {
          entry: this.mapLedgerEntry(existing.rows[0]),
          created: false,
          balance: wallet.rows[0] ? Number(wallet.rows[0].balance) : 0,
        };
      }

      const wallet = await client.query(
        `INSERT INTO wallet_accounts (user_id, balance, currency, updated_at)
         VALUES ($1, $2, 'NGN', $3)
         ON CONFLICT (user_id) DO UPDATE SET
           balance = wallet_accounts.balance + EXCLUDED.balance,
           updated_at = EXCLUDED.updated_at
         RETURNING balance`,
        [entry.userId, delta, Date.now()],
      );

      return {
        entry: this.mapLedgerEntry(inserted.rows[0]),
        created: true,
        balance: Number(wallet.rows[0].balance),
      };
    });
  }

  /** Net wallet effect of one ride for one user (credits minus debits). */
  async sumLedgerForRideDriver(rideId: string, userId: string): Promise<number> {
    const { rows } = await this.pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0) AS delta
       FROM ledger_entries WHERE ride_id = $1 AND user_id = $2`,
      [rideId, userId],
    );
    return Number(rows[0]?.delta || 0);
  }

  async countCommissionGraceTrips(driverId: string): Promise<number> {
    const { rows } = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM driver_commission_grace_trips WHERE driver_id = $1`,
      [driverId],
    );
    return Number(rows[0]?.count || 0);
  }

  /**
   * Record the commission effect of a settled ride once. A ride that clears
   * the debt or starts a fresh debt resets the grace count; a ride taken while
   * debt stays unpaid uses one of the two grace trips. Retries are no-ops.
   */
  async applyCommissionRideEffect(opts: {
    rideId: string;
    driverId: string;
    balanceAfter: number;
    rideDelta: number;
    now: number;
  }): Promise<{
    outcome: 'cleared' | 'debt_started' | 'grace_trip';
    graceUsed: number;
  }> {
    const debtBefore = Math.max(0, -(opts.balanceAfter - opts.rideDelta));
    const debtAfter = Math.max(0, -opts.balanceAfter);
    const outcome: 'cleared' | 'debt_started' | 'grace_trip' =
      debtAfter <= 0
        ? 'cleared'
        : debtBefore <= 0
          ? 'debt_started'
          : 'grace_trip';
    return this.withTx(async (client) => {
      const claimed = await client.query(
        `INSERT INTO driver_commission_effects (
           ride_id, driver_id, outcome, created_at
         ) VALUES ($1,$2,$3,$4)
         ON CONFLICT (ride_id) DO NOTHING
         RETURNING ride_id`,
        [opts.rideId, opts.driverId, outcome, opts.now],
      );
      if (claimed.rowCount) {
        if (outcome === 'grace_trip') {
          await client.query(
            `INSERT INTO driver_commission_grace_trips (ride_id, driver_id, created_at)
             VALUES ($1,$2,$3)
             ON CONFLICT (ride_id) DO NOTHING`,
            [opts.rideId, opts.driverId, opts.now],
          );
        } else {
          await client.query(
            `DELETE FROM driver_commission_grace_trips WHERE driver_id = $1`,
            [opts.driverId],
          );
        }
      }
      const count = await client.query(
        `SELECT COUNT(*)::int AS count FROM driver_commission_grace_trips WHERE driver_id = $1`,
        [opts.driverId],
      );
      return {
        outcome,
        graceUsed: Number(count.rows[0]?.count || 0),
      };
    });
  }

  async upsertPayment(row: {
    id: string;
    rideId: string | null;
    userId: string;
    method: string;
    provider: string;
    providerRef: string | null;
    amount: number;
    status: string;
    raw: Record<string, unknown>;
    createdAt: number;
    updatedAt: number;
  }) {
    await this.pool.query(
      `INSERT INTO payments (
         id, ride_id, user_id, method, provider, provider_ref, amount, status, raw, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
       ON CONFLICT (id) DO UPDATE SET
         provider_ref = EXCLUDED.provider_ref,
         amount = EXCLUDED.amount,
         status = EXCLUDED.status,
         raw = EXCLUDED.raw,
         updated_at = EXCLUDED.updated_at`,
      [
        row.id,
        row.rideId,
        row.userId,
        row.method,
        row.provider,
        row.providerRef,
        row.amount,
        row.status,
        JSON.stringify(row.raw || {}),
        row.createdAt,
        row.updatedAt,
      ],
    );
  }

  /** Latest Paystack payment for a ride (used to reuse an open checkout). */
  async getLatestRidePayment(
    rideId: string,
    provider = 'paystack',
  ): Promise<PaymentRecord | null> {
    const { rows } = await this.pool.query(
      `SELECT * FROM payments
       WHERE ride_id = $1 AND provider = $2 AND raw->>'purpose' = 'ride_payment'
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [rideId, provider],
    );
    return rows[0] ? this.mapPayment(rows[0]) : null;
  }

  /**
   * Mark a ride's Paystack payment successful and update the ride in one
   * transaction. Confirm and webhook can race: only the first caller settles
   * the ride. A second successful charge is recorded as a duplicate for refund
   * without overwriting the first settlement.
   */
  async settleRidePaymentAtomic(opts: {
    paymentId: string;
    paymentRef: string;
    paymentRaw: Record<string, unknown>;
    rideId: string;
    ridePatch: Partial<RideSession>;
    now: number;
  }): Promise<{
    outcome: 'settled' | 'already' | 'duplicate' | 'missing' | 'ride_missing';
    ride: RideSession | null;
  }> {
    return this.withTx(async (client) => {
      const payment = await client.query(
        `SELECT * FROM payments WHERE id = $1 FOR UPDATE`,
        [opts.paymentId],
      );
      if (!payment.rows[0]) {
        return { outcome: 'missing' as const, ride: null };
      }
      if (payment.rows[0].status === 'succeeded') {
        const existing = await client.query(
          `SELECT payload FROM rides WHERE id = $1`,
          [opts.rideId],
        );
        return {
          outcome: 'already' as const,
          ride: existing.rows[0]
            ? normalizeRide(existing.rows[0].payload as never)
            : null,
        };
      }

      const rideRow = await client.query(
        `SELECT payload FROM rides WHERE id = $1 FOR UPDATE`,
        [opts.rideId],
      );
      if (!rideRow.rows[0]) {
        return { outcome: 'ride_missing' as const, ride: null };
      }
      const ride = normalizeRide(rideRow.rows[0].payload as never);

      const paidReference =
        ride.paymentRef || ride.paymentSettlement?.reference || null;
      if (ride.paymentStatus === 'paid' && paidReference !== opts.paymentRef) {
        const duplicateRaw = {
          ...opts.paymentRaw,
          duplicateRidePayment: true,
          duplicateOf: paidReference,
        };
        await client.query(
          `UPDATE payments
           SET status = 'succeeded', raw = $2::jsonb, updated_at = $3
           WHERE id = $1`,
          [opts.paymentId, JSON.stringify(duplicateRaw), opts.now],
        );
        return { outcome: 'duplicate' as const, ride };
      }

      const next = normalizeRide({
        ...ride,
        ...opts.ridePatch,
        updatedAt: opts.now,
      } as never);
      await client.query(
        `UPDATE rides
         SET payload = $2::jsonb, status = $3, updated_at = $4
         WHERE id = $1`,
        [opts.rideId, JSON.stringify(next), next.status, opts.now],
      );
      await client.query(
        `UPDATE payments
         SET status = 'succeeded', raw = $2::jsonb, updated_at = $3
         WHERE id = $1`,
        [opts.paymentId, JSON.stringify(opts.paymentRaw), opts.now],
      );
      return { outcome: 'settled' as const, ride: next };
    });
  }

  async getPaymentByRef(reference: string): Promise<PaymentRecord | null> {
    const { rows } = await this.pool.query(
      `SELECT * FROM payments WHERE provider_ref = $1 LIMIT 1`,
      [reference],
    );
    return rows[0] ? this.mapPayment(rows[0]) : null;
  }

  private mapPayment(row: QueryResultRow): PaymentRecord {
    return {
      id: row.id as string,
      rideId: (row.ride_id as string) || null,
      userId: row.user_id as string,
      method: row.method as string,
      provider: row.provider as string,
      providerRef: (row.provider_ref as string) || null,
      amount: Number(row.amount),
      status: row.status as PaymentRecord['status'],
      raw: (row.raw as Record<string, unknown>) || {},
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * Settle a paid plan exactly once. The app confirm and the Paystack webhook
   * can arrive together; the conditional payment update and the period insert
   * share one transaction, so only one caller adds days and a crash rolls back
   * the claim instead of leaving a paid reference unspent.
   */
  async settleSubscriptionPeriod(opts: {
    paymentId: string;
    paymentRaw: Record<string, unknown>;
    row: DriverSubscriptionRecord;
  }) {
    const { row } = opts;
    return this.withTx(async (client) => {
      const claim = await client.query(
        `UPDATE payments SET status = 'succeeded', updated_at = $2
         WHERE id = $1 AND status <> 'succeeded'
         RETURNING id`,
        [opts.paymentId, row.updatedAt],
      );
      if (!claim.rowCount) return false;

      const claimedAt = Date.now();
      await client.query(
        `UPDATE driver_subscriptions
         SET status = 'renewed', updated_at = $2
         WHERE driver_id = $1 AND status = 'active'`,
        [row.driverId, claimedAt],
      );
      await client.query(
        `INSERT INTO driver_subscriptions (
           id, driver_id, plan_id, plan_name, price, status, started_at,
           expires_at, payment_ref, payment_method, note, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          row.id,
          row.driverId,
          row.planId,
          row.planName,
          row.price,
          row.status,
          row.startedAt,
          row.expiresAt,
          row.paymentRef,
          row.paymentMethod,
          row.note,
          row.createdAt,
          row.updatedAt,
        ],
      );
      await client.query(
        `UPDATE payments SET raw = $2::jsonb, updated_at = $3 WHERE id = $1`,
        [opts.paymentId, JSON.stringify(opts.paymentRaw), claimedAt],
      );
      return true;
    });
  }

  async setPaymentStatus(
    id: string,
    status: string,
    raw?: Record<string, unknown>,
  ) {
    await this.pool.query(
      `UPDATE payments
       SET status = $2, raw = COALESCE($3::jsonb, raw), updated_at = $4
       WHERE id = $1`,
      [id, status, raw ? JSON.stringify(raw) : null, Date.now()],
    );
  }

  // ------------------------------------------------- driver subscriptions

  private mapDriverSubscription(row: QueryResultRow): DriverSubscriptionRecord {
    return {
      id: row.id as string,
      driverId: row.driver_id as string,
      planId: row.plan_id as string,
      planName: row.plan_name as string,
      price: Number(row.price),
      status: row.status as DriverSubscriptionRecord['status'],
      startedAt: Number(row.started_at),
      expiresAt: Number(row.expires_at),
      paymentRef: (row.payment_ref as string) || null,
      paymentMethod: (row.payment_method as string) || 'paystack',
      note: (row.note as string) || null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  async listDriverAccounts() {
    const { rows } = await this.pool.query(
      `SELECT id, name, first_name, last_name, phone, public_code, city, status, pay_mode, commission_percent
       FROM users
       WHERE role = 'driver'
       ORDER BY created_at DESC
       LIMIT 1000`,
    );
    return rows.map((row) => ({
      id: row.id as string,
      name:
        (row.name as string) ||
        [row.first_name, row.last_name].filter(Boolean).join(' ') ||
        'Driver',
      phone: (row.phone as string) || '',
      publicCode: (row.public_code as string) || null,
      city: (row.city as string) || null,
      status: (row.status as string) || 'active',
      payMode: (row.pay_mode as string) || 'none',
      commissionPercent:
        row.commission_percent === null || row.commission_percent === undefined
          ? null
          : Number(row.commission_percent),
    }));
  }

  /** Paid plans only; commission access is deliberately excluded. */
  async listActivePaidDriverIds(
    driverIds: string[],
    now = Date.now(),
  ): Promise<Set<string>> {
    if (!driverIds.length) return new Set();
    const { rows } = await this.pool.query(
      `SELECT DISTINCT driver_id FROM driver_subscriptions
       WHERE driver_id = ANY($1::text[])
         AND status = 'active' AND expires_at > $2`,
      [driverIds, now],
    );
    return new Set(rows.map((row) => row.driver_id as string));
  }

  async getLatestDriverSubscription(
    driverId: string,
  ): Promise<DriverSubscriptionRecord | null> {
    const { rows } = await this.pool.query(
      `SELECT * FROM driver_subscriptions
       WHERE driver_id = $1
       ORDER BY expires_at DESC, created_at DESC
       LIMIT 1`,
      [driverId],
    );
    return rows[0] ? this.mapDriverSubscription(rows[0]) : null;
  }

  async listDriverSubscriptions(opts?: {
    driverId?: string;
    limit?: number;
  }): Promise<DriverSubscriptionRow[]> {
    const limit = Math.min(1000, Math.max(1, opts?.limit ?? 200));
    const params: unknown[] = [];
    const where = opts?.driverId ? 'WHERE s.driver_id = $1' : '';
    if (opts?.driverId) params.push(opts.driverId);
    params.push(limit);
    const { rows } = await this.pool.query(
      `SELECT s.*, u.name, u.first_name, u.last_name, u.phone, u.public_code, u.city
       FROM driver_subscriptions s
       JOIN users u ON u.id = s.driver_id
       ${where}
       ORDER BY s.expires_at DESC, s.created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return rows.map((row) => ({
      ...this.mapDriverSubscription(row),
      driverName:
        (row.name as string) ||
        [row.first_name, row.last_name].filter(Boolean).join(' ') ||
        'Driver',
      phone: (row.phone as string) || '',
      publicCode: (row.public_code as string) || null,
      city: (row.city as string) || null,
    }));
  }

  /**
   * Close the current period and open the next one in a single transaction, so
   * two purchases can never leave a driver with two active rows.
   */
  async replaceActiveDriverSubscription(row: DriverSubscriptionRecord) {
    await this.withTx(async (client) => {
      await client.query(
        `UPDATE driver_subscriptions
         SET status = 'renewed', updated_at = $2
         WHERE driver_id = $1 AND status = 'active'`,
        [row.driverId, row.updatedAt],
      );
      await client.query(
        `INSERT INTO driver_subscriptions (
           id, driver_id, plan_id, plan_name, price, status, started_at,
           expires_at, payment_ref, payment_method, note, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           expires_at = EXCLUDED.expires_at,
           updated_at = EXCLUDED.updated_at`,
        [
          row.id,
          row.driverId,
          row.planId,
          row.planName,
          row.price,
          row.status,
          row.startedAt,
          row.expiresAt,
          row.paymentRef,
          row.paymentMethod,
          row.note,
          row.createdAt,
          row.updatedAt,
        ],
      );
    });
  }

  async expireDriverSubscriptions(
    now = Date.now(),
  ): Promise<DriverSubscriptionRecord[]> {
    const { rows } = await this.pool.query(
      `UPDATE driver_subscriptions
       SET status = 'expired', updated_at = $1
       WHERE status = 'active' AND expires_at <= $1
       RETURNING *`,
      [now],
    );
    return rows.map((row) => this.mapDriverSubscription(row));
  }

  async cancelActiveDriverSubscriptions(driverId: string, now = Date.now()) {
    const { rows } = await this.pool.query(
      `UPDATE driver_subscriptions
       SET status = 'cancelled', updated_at = $2
       WHERE driver_id = $1 AND status = 'active'
       RETURNING *`,
      [driverId, now],
    );
    return rows.map((row) => this.mapDriverSubscription(row));
  }

  async listActiveSubscriptionsExpiring(now: number, until: number) {
    const { rows } = await this.pool.query(
      `SELECT * FROM driver_subscriptions
       WHERE status = 'active' AND expires_at > $1 AND expires_at <= $2
       ORDER BY expires_at ASC
       LIMIT 500`,
      [now, until],
    );
    return rows.map((row) => this.mapDriverSubscription(row));
  }

  async countDriversWithoutActiveSubscription(now = Date.now()) {
    const { rows } = await this.pool.query(
      `SELECT COUNT(*)::int AS count
       FROM users u
       WHERE u.role = 'driver' AND u.status = 'active'
         AND u.pay_mode <> 'commission'
         AND NOT EXISTS (
           SELECT 1 FROM driver_subscriptions s
           WHERE s.driver_id = u.id AND s.status = 'active' AND s.expires_at > $1
         )`,
      [now],
    );
    return Number(rows[0]?.count || 0);
  }

  async listOnlineDriverIdsWithoutSubscription(now = Date.now()) {
    const { rows } = await this.pool.query(
      `SELECT p.driver_id
       FROM driver_presence p
       JOIN users u ON u.id = p.driver_id
       WHERE p.online = TRUE AND p.active_ride_id IS NULL
         AND u.pay_mode <> 'commission'
         AND NOT EXISTS (
           SELECT 1 FROM driver_subscriptions s
           WHERE s.driver_id = p.driver_id AND s.status = 'active' AND s.expires_at > $1
         )`,
      [now],
    );
    return rows.map((row) => row.driver_id as string);
  }

  /** Take a driver off the board, but never out of a live trip. */
  async forceDriverOffline(driverId: string) {
    const { rowCount } = await this.pool.query(
      `UPDATE driver_presence
       SET status = 'offline', online = FALSE, last_seen_at = $2
       WHERE driver_id = $1 AND active_ride_id IS NULL`,
      [driverId, Date.now()],
    );
    return (rowCount || 0) > 0;
  }

  /** Insert only once; a sent reminder must never be reset to pending. */
  async saveReminderOnce(row: {
    id: string;
    kind: string;
    rideId?: string;
    userId?: string;
    fireAt: number;
    payload?: Record<string, unknown>;
  }) {
    await this.pool.query(
      `INSERT INTO scheduled_reminders (id, kind, ride_id, user_id, fire_at, payload, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,'pending',$7)
       ON CONFLICT (id) DO NOTHING`,
      [
        row.id,
        row.kind,
        row.rideId || null,
        row.userId || null,
        row.fireAt,
        JSON.stringify(row.payload || {}),
        Date.now(),
      ],
    );
  }

  async cancelSubscriptionReminders(driverId: string) {
    await this.pool.query(
      `UPDATE scheduled_reminders SET status = 'cancelled'
       WHERE user_id = $1 AND status = 'pending' AND kind LIKE 'sub%'`,
      [driverId],
    );
  }
}
