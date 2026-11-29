import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PgStore } from '../storage/pg-store';
import {
  daysUntilBirthday,
  emptyRules,
  normalizePromo,
  type PromoRecord,
  type PromoRules,
  type UserPromoStats,
} from './promo.types';

const DAY_MS = 86_400_000;

@Injectable()
export class PromosService {
  constructor(private readonly store: PgStore) {}

  list(activeOnly = false) {
    return this.store.listPromos({ activeOnly });
  }

  async get(id: string) {
    const promo = await this.store.getPromoById(id);
    if (!promo) throw new NotFoundException('Promo not found');
    return promo;
  }

  async byCode(code: string) {
    return this.store.getPromoByCode(code);
  }

  async save(body: Partial<PromoRecord> & { code: string }, creating: boolean) {
    const code = String(body.code || '')
      .trim()
      .toUpperCase();
    if (!code) throw new BadRequestException('Promo code is required');
    const existing = await this.store.getPromoByCode(code);
    if (creating && existing) {
      throw new BadRequestException(`Code ${code} already exists`);
    }
    if (!creating && body.id) {
      const byId = await this.store.getPromoById(body.id);
      if (!byId) throw new NotFoundException('Promo not found');
      if (existing && existing.id !== body.id) {
        throw new BadRequestException(`Code ${code} already exists`);
      }
    }
    const base =
      !creating && body.id
        ? (await this.store.getPromoById(body.id)) || undefined
        : existing || undefined;
    const next = normalizePromo({
      ...base,
      ...body,
      code,
      id: creating
        ? body.id || `promo_${Date.now().toString(36)}`
        : body.id || base?.id,
      createdAt: base?.createdAt,
      uses: creating ? 0 : (body.uses ?? base?.uses ?? 0),
      rules: { ...emptyRules(), ...(base?.rules || {}), ...(body.rules || {}) },
    });
    return this.store.upsertPromo(next);
  }

  async remove(id: string) {
    await this.get(id);
    await this.store.deletePromo(id);
    return { ok: true };
  }

  /** Active, unexpired, under global max uses — catalog only. */
  async listLiveForAudience(audience: 'customers' | 'drivers' = 'customers') {
    const now = Date.now();
    const rows = await this.store.listPromos({ activeOnly: true });
    return rows.filter((promo) => {
      if (promo.audience !== 'both' && promo.audience !== audience) return false;
      if (promo.maxUses > 0 && promo.uses >= promo.maxUses) return false;
      if (promo.expires && Date.parse(`${promo.expires}T23:59:59`) < now) {
        return false;
      }
      return true;
    });
  }

  /**
   * Banner / home: only codes this signed-in user actually qualifies for.
   */
  async listEligibleForUser(
    userId: string,
    role: 'customer' | 'driver',
  ): Promise<PromoRecord[]> {
    const audience = role === 'driver' ? 'drivers' : 'customers';
    const live = await this.listLiveForAudience(audience);
    const matched: PromoRecord[] = [];
    for (const promo of live) {
      const stats = await this.userStats(userId, role, promo.code);
      if (!stats) continue;
      if (this.eligibilityFailures(promo, stats).length === 0) {
        matched.push(promo);
      }
    }
    return matched;
  }

  async customerStats(customerId: string, promoCode?: string) {
    return this.userStats(customerId, 'customer', promoCode);
  }

  async userStats(
    userId: string,
    role: 'customer' | 'driver',
    promoCode?: string,
  ): Promise<UserPromoStats | null> {
    const user = await this.store.findUserById(userId);
    if (!user || user.role !== role) return null;

    const rides =
      role === 'customer'
        ? await this.store.listRides({ customerId: userId, limit: 200 })
        : await this.store.listRides({ driverId: userId, limit: 200 });
    const completed = rides.filter((ride) => ride.status === 'completed');
    const lastCompleted = completed[0];
    const lastAny = rides[0];
    const code = (promoCode || '').trim().toUpperCase();
    const usesOfCode = code
      ? rides.filter(
          (ride) =>
            String(ride.promoCode || '')
              .trim()
              .toUpperCase() === code &&
            (ride.status === 'completed' ||
              (ride.status === 'cancelled' && (ride.fare || 0) > 0)),
        ).length
      : 0;
    const lastPromoRide = rides.find((ride) =>
      Boolean(String(ride.promoCode || '').trim()),
    );
    const createdAt = Number(user.createdAt) || Date.now();
    const presence =
      role === 'driver' ? await this.store.getPresence(userId) : null;
    const lastSeenAt = Math.max(
      Number(user.updatedAt) || 0,
      lastAny?.updatedAt || 0,
      lastAny?.endedAt || 0,
      presence?.lastSeenAt || 0,
      0,
    );
    const now = Date.now();
    const dob = String(user.dob || '').trim() || null;
    let rating: number | null = null;
    if (role === 'driver') {
      try {
        const app = await this.store.getDriverApplication(userId);
        const raw = Number(
          (app as { rating?: number } | null)?.rating ??
            (user as { rating?: number }).rating,
        );
        rating = Number.isFinite(raw) && raw > 0 ? raw : null;
      } catch {
        rating = null;
      }
    }

    return {
      userId,
      role,
      name:
        user.name ||
        [user.firstName, user.lastName].filter(Boolean).join(' ') ||
        user.phone,
      phone: user.phone,
      city: String(user.city || 'abuja').toLowerCase(),
      dob,
      daysUntilBirthday: daysUntilBirthday(dob),
      trips: completed.length,
      rating,
      accountAgeDays: Math.max(0, Math.floor((now - createdAt) / DAY_MS)),
      daysSinceLastTrip: lastCompleted
        ? Math.max(
            0,
            Math.floor(
              (now - (lastCompleted.endedAt || lastCompleted.updatedAt)) /
                DAY_MS,
            ),
          )
        : null,
      daysSinceLastPromoUse: lastPromoRide
        ? Math.max(
            0,
            Math.floor(
              (now - (lastPromoRide.endedAt || lastPromoRide.updatedAt)) /
                DAY_MS,
            ),
          )
        : null,
      usesOfCode,
      lastSeenAt: lastSeenAt || null,
      daysSinceLastSeen: lastSeenAt
        ? Math.max(0, Math.floor((now - lastSeenAt) / DAY_MS))
        : null,
    };
  }

  eligibilityFailures(promo: PromoRecord, stats: UserPromoStats): string[] {
    const fails: string[] = [];
    const rules = promo.rules || emptyRules();
    if (!promo.active) fails.push('Promo is paused');
    if (promo.maxUses > 0 && promo.uses >= promo.maxUses) {
      fails.push('Promo has reached its global use cap');
    }
    if (promo.expires && Date.parse(`${promo.expires}T23:59:59`) < Date.now()) {
      fails.push('Promo has expired');
    }
    if (stats.role === 'customer' && promo.audience === 'drivers') {
      fails.push('Promo is for drivers only');
    }
    if (stats.role === 'driver' && promo.audience === 'customers') {
      fails.push('Promo is for customers only');
    }
    if (rules.cities?.length && !rules.cities.includes(stats.city)) {
      fails.push(`City must be one of: ${rules.cities.join(', ')}`);
    }
    if (rules.minTrips != null && stats.trips < rules.minTrips) {
      fails.push(`Needs at least ${rules.minTrips} completed trips`);
    }
    if (rules.maxTrips != null && stats.trips > rules.maxTrips) {
      fails.push(`Only for accounts with up to ${rules.maxTrips} trips`);
    }
    if (
      rules.minRating != null &&
      stats.rating != null &&
      stats.rating < rules.minRating
    ) {
      fails.push(`Needs rating ≥ ${rules.minRating}`);
    }
    if (
      rules.maxRating != null &&
      stats.rating != null &&
      stats.rating > rules.maxRating
    ) {
      fails.push(`Needs rating ≤ ${rules.maxRating}`);
    }
    if (
      rules.minAccountAgeDays != null &&
      stats.accountAgeDays < rules.minAccountAgeDays
    ) {
      fails.push(`Account must be at least ${rules.minAccountAgeDays} days old`);
    }
    if (
      rules.maxAccountAgeDays != null &&
      stats.accountAgeDays > rules.maxAccountAgeDays
    ) {
      fails.push(`Account must be at most ${rules.maxAccountAgeDays} days old`);
    }
    if (rules.minDaysSinceLastTrip != null) {
      if (stats.daysSinceLastTrip == null) {
        if (rules.minDaysSinceLastTrip > 0) {
          fails.push(
            `Needs ${rules.minDaysSinceLastTrip}+ days since last trip (no completed trips yet)`,
          );
        }
      } else if (stats.daysSinceLastTrip < rules.minDaysSinceLastTrip) {
        fails.push(
          `Needs ${rules.minDaysSinceLastTrip}+ days since last trip`,
        );
      }
    }
    if (
      rules.maxDaysSinceLastTrip != null &&
      stats.daysSinceLastTrip != null &&
      stats.daysSinceLastTrip > rules.maxDaysSinceLastTrip
    ) {
      fails.push(
        `Last trip must be within ${rules.maxDaysSinceLastTrip} days`,
      );
    }
    if (rules.minDaysSinceLastPromoUse != null) {
      if (
        stats.daysSinceLastPromoUse != null &&
        stats.daysSinceLastPromoUse < rules.minDaysSinceLastPromoUse
      ) {
        fails.push(
          `Wait ${rules.minDaysSinceLastPromoUse} days between promo uses`,
        );
      }
    }
    if (
      rules.maxUsesPerUser != null &&
      rules.maxUsesPerUser > 0 &&
      stats.usesOfCode >= rules.maxUsesPerUser
    ) {
      fails.push('You have already used this promo the maximum times');
    }
    if (rules.birthdayWithinDays != null) {
      if (stats.daysUntilBirthday == null) {
        fails.push('Birthday date is required for this promo');
      } else if (stats.daysUntilBirthday > rules.birthdayWithinDays) {
        fails.push(
          `Birthday must be within ${rules.birthdayWithinDays} day(s)`,
        );
      }
    }
    if (rules.firstTripOnly) {
      if (stats.trips > 0) {
        fails.push('First-trip promo only — already completed a trip');
      }
      if (
        rules.maxUsesPerUser != null &&
        rules.maxUsesPerUser > 0 &&
        stats.usesOfCode >= rules.maxUsesPerUser
      ) {
        fails.push('First-trip promo already used');
      }
    }
    return fails;
  }

  /** Balance-sheet rollup for completed (and settled) promo rides. */
  async promoLedger(limit = 200) {
    const rides = await this.store.listRides({ limit: Math.min(500, limit) });
    const withPromo = rides.filter(
      (ride) =>
        Boolean(String(ride.promoCode || '').trim()) &&
        (ride.status === 'completed' ||
          (ride.status === 'cancelled' && (ride.promoDiscount || 0) > 0)),
    );
    const byCode = new Map<
      string,
      {
        code: string;
        trips: number;
        customerPaid: number;
        gross: number;
        subsidy: number;
        driverEarnings: number;
        users: Set<string>;
      }
    >();
    const users = new Map<
      string,
      {
        customerId: string;
        name: string;
        phone: string;
        trips: number;
        codes: Set<string>;
        customerPaid: number;
        subsidy: number;
      }
    >();

    for (const ride of withPromo) {
      const code = String(ride.promoCode).trim().toUpperCase();
      const subsidy = Math.max(
        0,
        Number(ride.promoDiscount) ||
          Math.max(0, (ride.grossFare || ride.fare) - ride.fare),
      );
      const gross =
        Number(ride.grossFare) > 0
          ? Number(ride.grossFare)
          : ride.fare + subsidy;
      const bucket = byCode.get(code) || {
        code,
        trips: 0,
        customerPaid: 0,
        gross: 0,
        subsidy: 0,
        driverEarnings: 0,
        users: new Set<string>(),
      };
      bucket.trips += 1;
      bucket.customerPaid += ride.fare;
      bucket.gross += gross;
      bucket.subsidy += subsidy;
      bucket.driverEarnings += ride.earnings || 0;
      if (ride.customerId) bucket.users.add(ride.customerId);
      byCode.set(code, bucket);

      if (ride.customerId) {
        const u = users.get(ride.customerId) || {
          customerId: ride.customerId,
          name: ride.customer?.name || ride.customerId,
          phone: ride.customer?.phone || '',
          trips: 0,
          codes: new Set<string>(),
          customerPaid: 0,
          subsidy: 0,
        };
        u.trips += 1;
        u.codes.add(code);
        u.customerPaid += ride.fare;
        u.subsidy += subsidy;
        users.set(ride.customerId, u);
      }
    }

    const codes = [...byCode.values()]
      .map((row) => ({
        code: row.code,
        trips: row.trips,
        uniqueUsers: row.users.size,
        customerPaid: row.customerPaid,
        gross: row.gross,
        subsidy: row.subsidy,
        driverEarnings: row.driverEarnings,
        /** Gross − driver pay − promo subsidy (company leftover / cost). */
        netAfterPromo: row.gross - row.driverEarnings - row.subsidy,
      }))
      .sort((a, b) => b.subsidy - a.subsidy);

    const people = [...users.values()]
      .map((row) => ({
        customerId: row.customerId,
        name: row.name,
        phone: row.phone,
        trips: row.trips,
        codes: [...row.codes],
        customerPaid: row.customerPaid,
        subsidy: row.subsidy,
      }))
      .sort((a, b) => b.subsidy - a.subsidy);

    const totals = codes.reduce(
      (acc, row) => ({
        trips: acc.trips + row.trips,
        customerPaid: acc.customerPaid + row.customerPaid,
        gross: acc.gross + row.gross,
        subsidy: acc.subsidy + row.subsidy,
        driverEarnings: acc.driverEarnings + row.driverEarnings,
        netAfterPromo: acc.netAfterPromo + row.netAfterPromo,
      }),
      {
        trips: 0,
        customerPaid: 0,
        gross: 0,
        subsidy: 0,
        driverEarnings: 0,
        netAfterPromo: 0,
      },
    );

    return {
      totals,
      byCode: codes,
      users: people,
      rides: withPromo.slice(0, 100).map((ride) => ({
        id: ride.id,
        status: ride.status,
        promoCode: ride.promoCode,
        customerId: ride.customerId,
        customerName: ride.customer?.name,
        customerPhone: ride.customer?.phone,
        fare: ride.fare,
        grossFare: ride.grossFare || ride.fare + (ride.promoDiscount || 0),
        promoDiscount: ride.promoDiscount || 0,
        earnings: ride.earnings,
        endedAt: ride.endedAt,
        createdAt: ride.createdAt,
      })),
    };
  }

  async assertCustomerEligible(code: string, customerId: string) {
    const promo = await this.store.getPromoByCode(code);
    if (!promo) throw new BadRequestException('Unknown promo code');
    const stats = await this.userStats(customerId, 'customer', promo.code);
    if (!stats) throw new BadRequestException('Customer not found');
    const fails = this.eligibilityFailures(promo, stats);
    if (fails.length) {
      throw new BadRequestException(fails[0]);
    }
    return { promo, stats };
  }

  async assertUserEligible(
    code: string,
    userId: string,
    role: 'customer' | 'driver',
  ) {
    const promo = await this.store.getPromoByCode(code);
    if (!promo) throw new BadRequestException('Unknown promo code');
    const stats = await this.userStats(userId, role, promo.code);
    if (!stats) throw new BadRequestException('Account not found');
    const fails = this.eligibilityFailures(promo, stats);
    if (fails.length) {
      throw new BadRequestException(fails[0]);
    }
    return { promo, stats };
  }

  /** Desk preview: how many people match these rules for the chosen audience. */
  async previewAudience(
    rules: PromoRules,
    audience: 'customers' | 'drivers' | 'both' = 'customers',
    sampleLimit = 12,
  ) {
    const roles: Array<'customer' | 'driver'> =
      audience === 'drivers'
        ? ['driver']
        : audience === 'both'
          ? ['customer', 'driver']
          : ['customer'];
    const matched: UserPromoStats[] = [];
    const probe = normalizePromo({
      code: 'PREVIEW',
      name: 'Preview',
      kind: 'percent',
      value: 0,
      active: true,
      uses: 0,
      maxUses: 0,
      expires: '',
      audience:
        audience === 'drivers'
          ? 'drivers'
          : audience === 'both'
            ? 'both'
            : 'customers',
      rules,
    });
    for (const role of roles) {
      const users = await this.store.listUsers({ role });
      for (const user of users) {
        const stats = await this.userStats(user.id, role);
        if (!stats) continue;
        if (this.eligibilityFailures(probe, stats).length === 0) {
          matched.push(stats);
        }
      }
    }
    return {
      matched: matched.length,
      sample: matched.slice(0, sampleLimit).map((row) => ({
        id: row.userId,
        role: row.role,
        name: row.name,
        phone: row.phone,
        city: row.city,
        trips: row.trips,
        accountAgeDays: row.accountAgeDays,
        daysSinceLastTrip: row.daysSinceLastTrip,
        daysSinceLastSeen: row.daysSinceLastSeen,
        daysUntilBirthday: row.daysUntilBirthday,
        dob: row.dob,
      })),
    };
  }

  /** Upcoming birthdays for the promos desk. */
  async upcomingBirthdays(
    withinDays = 30,
    role: 'customer' | 'driver' | 'both' = 'both',
  ) {
    const window = Math.max(0, Math.min(366, Math.round(withinDays)));
    const roles: Array<'customer' | 'driver'> =
      role === 'customer'
        ? ['customer']
        : role === 'driver'
          ? ['driver']
          : ['customer', 'driver'];
    const rows: Array<{
      id: string;
      role: 'customer' | 'driver';
      name: string;
      phone: string;
      city: string;
      dob: string;
      daysUntilBirthday: number;
    }> = [];
    for (const r of roles) {
      const users = await this.store.listUsers({ role: r });
      for (const user of users) {
        const dob = String(user.dob || '').trim();
        const days = daysUntilBirthday(dob);
        if (days == null || days > window) continue;
        rows.push({
          id: user.id,
          role: r,
          name:
            user.name ||
            [user.firstName, user.lastName].filter(Boolean).join(' ') ||
            user.phone,
          phone: user.phone,
          city: String(user.city || 'abuja').toLowerCase(),
          dob,
          daysUntilBirthday: days,
        });
      }
    }
    rows.sort((a, b) => a.daysUntilBirthday - b.daysUntilBirthday);
    return { withinDays: window, count: rows.length, people: rows };
  }

  /** Fare-engine shape used by calculateFare. */
  async fareEnginePromos() {
    const live = await this.listLiveForAudience('customers');
    return live.map((promo) => ({
      code: promo.code,
      kind: promo.kind,
      value: promo.value,
      cap: promo.cap,
      minFare: promo.minFare,
    }));
  }
}
