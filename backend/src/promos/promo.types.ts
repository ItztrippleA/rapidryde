export type PromoKind = 'percent' | 'amount';
export type PromoAudience = 'customers' | 'drivers' | 'both';

/**
 * Segment rules for who may redeem a code.
 * Null / empty fields mean “no filter” on that axis.
 */
export type PromoRules = {
  /** Completed trips (inclusive). */
  minTrips?: number | null;
  maxTrips?: number | null;
  /** Customer rating when known. */
  minRating?: number | null;
  maxRating?: number | null;
  /** Days since last completed trip — win-back / dormant. */
  minDaysSinceLastTrip?: number | null;
  maxDaysSinceLastTrip?: number | null;
  /** Days since account created. */
  minAccountAgeDays?: number | null;
  maxAccountAgeDays?: number | null;
  /** Days since this user last redeemed any promo (or this code). */
  minDaysSinceLastPromoUse?: number | null;
  /** Per-user cap for this code. */
  maxUsesPerUser?: number | null;
  /**
   * Birthday window: eligible when their next birthday is within this many days
   * (0 = birthday today only). Requires a stored DOB.
   */
  birthdayWithinDays?: number | null;
  /**
   * First completed-trip only (once). Sets maxTrips=0 + maxUsesPerUser=1 when saving.
   * Discount is company-funded — driver payout stays on the pre-promo fare.
   */
  firstTripOnly?: boolean | null;
  /** Restrict to cities (lowercase). Empty = all. */
  cities?: string[];
};

export type PromoRecord = {
  id: string;
  code: string;
  name: string;
  kind: PromoKind;
  value: number;
  cap: number | null;
  minFare: number;
  audience: PromoAudience;
  active: boolean;
  uses: number;
  maxUses: number;
  /** ISO date string YYYY-MM-DD or empty */
  expires: string;
  rules: PromoRules;
  createdAt: number;
  updatedAt: number;
};

export type UserPromoStats = {
  userId: string;
  role: 'customer' | 'driver';
  name: string;
  phone: string;
  city: string;
  dob: string | null;
  /** Days until next birthday; null if DOB missing / unparseable. */
  daysUntilBirthday: number | null;
  trips: number;
  rating: number | null;
  accountAgeDays: number;
  daysSinceLastTrip: number | null;
  daysSinceLastPromoUse: number | null;
  usesOfCode: number;
  lastSeenAt: number | null;
  daysSinceLastSeen: number | null;
};

/** @deprecated alias — prefer UserPromoStats */
export type CustomerPromoStats = UserPromoStats;

export function emptyRules(): PromoRules {
  return {
    minTrips: null,
    maxTrips: null,
    minRating: null,
    maxRating: null,
    minDaysSinceLastTrip: null,
    maxDaysSinceLastTrip: null,
    minAccountAgeDays: null,
    maxAccountAgeDays: null,
    minDaysSinceLastPromoUse: null,
    maxUsesPerUser: null,
    birthdayWithinDays: null,
    firstTripOnly: false,
    cities: [],
  };
}

/** Parse common DOB strings → { month 0-11, day }. */
export function parseDobParts(raw: string | null | undefined) {
  const text = String(raw || '').trim();
  if (!text) return null;
  // YYYY-MM-DD
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) {
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) return { month, day };
  }
  // DD/MM/YYYY or DD-MM-YYYY
  match = text.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]) - 1;
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) return { month, day };
  }
  return null;
}

export function daysUntilBirthday(
  dob: string | null | undefined,
  now = new Date(),
): number | null {
  const parts = parseDobParts(dob);
  if (!parts) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let next = new Date(now.getFullYear(), parts.month, parts.day);
  if (next < today) next = new Date(now.getFullYear() + 1, parts.month, parts.day);
  return Math.round((next.getTime() - today.getTime()) / 86_400_000);
}

export function normalizePromo(
  raw: Partial<PromoRecord> & { code: string },
): PromoRecord {
  const now = Date.now();
  const rules = { ...emptyRules(), ...(raw.rules || {}) };
  rules.cities = Array.isArray(rules.cities)
    ? rules.cities.map((c) => String(c).trim().toLowerCase()).filter(Boolean)
    : [];
  if (rules.firstTripOnly) {
    rules.maxTrips = 0;
    rules.maxUsesPerUser =
      rules.maxUsesPerUser != null && rules.maxUsesPerUser > 0
        ? rules.maxUsesPerUser
        : 1;
  }
  return {
    id: raw.id || `promo_${now.toString(36)}`,
    code: String(raw.code || '')
      .trim()
      .toUpperCase(),
    name: String(raw.name || raw.code || '').trim(),
    kind: raw.kind === 'amount' ? 'amount' : 'percent',
    value: Math.max(0, Number(raw.value) || 0),
    cap:
      raw.kind === 'amount'
        ? null
        : raw.cap == null
          ? null
          : Math.max(0, Number(raw.cap) || 0),
    minFare: Math.max(0, Number(raw.minFare) || 0),
    audience:
      raw.audience === 'drivers' || raw.audience === 'both'
        ? raw.audience
        : 'customers',
    active: raw.active !== false,
    uses: Math.max(0, Number(raw.uses) || 0),
    maxUses: Math.max(0, Number(raw.maxUses) || 0),
    expires: String(raw.expires || '').trim(),
    rules,
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || now,
  };
}

export function promoDiscount(
  fare: number,
  promo: Pick<PromoRecord, 'kind' | 'value' | 'cap' | 'minFare'>,
) {
  if (fare < promo.minFare) return 0;
  if (promo.kind === 'amount') return Math.min(fare, promo.value);
  const raw = Math.round(fare * (promo.value / 100));
  return Math.min(promo.cap ?? raw, raw);
}
