import {
  DEFAULT_CONSISTENCY_POLICY,
  DEFAULT_FARE_FACTORS,
  DEFAULT_OPS_POLICY,
  DEFAULT_SURGE_POLICY,
  type ConsistencyPolicy,
  type FareAdjustment,
  type FareBreakdown,
  type FareFactors,
  type OpsPolicy,
  type QuoteInput,
  type SurgePolicy,
} from './fare.types';

function bandedDistance(km: number, factors: FareFactors) {
  const bands = [...factors.bands].sort(
    (a, b) => (a.upToKm ?? 10_000) - (b.upToKm ?? 10_000),
  );
  let left = Math.max(0, km);
  let cursor = 0;
  let cost = 0;
  for (const band of bands) {
    const room = band.upToKm == null ? left : Math.max(0, band.upToKm - cursor);
    const slice = Math.min(left, room);
    cost += slice * band.perKm;
    left -= slice;
    cursor += slice;
    if (left <= 0) break;
  }
  return cost;
}

function distanceCharge(km: number, factors: FareFactors) {
  if (factors.distanceMode === 'flat') return Math.max(0, km) * factors.perKm;
  return bandedDistance(km, factors);
}

function classMultiplier(factors: FareFactors, classId?: string) {
  const id = classId || 'ryde';
  return factors.classes.find((item) => item.id === id)?.multiplier ?? 1;
}

export function roundToStep(value: number, step: number) {
  const size = Number.isFinite(step) && step > 0 ? step : 1;
  return Math.round(value / size) * size;
}

/** The launch city's clock — an Abuja/Lagos evening is not a server-tz evening. */
export const LAGOS_TIME_ZONE = 'Africa/Lagos';

const lagosHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: LAGOS_TIME_ZONE,
  hour: 'numeric',
  hourCycle: 'h23',
});

/** Hour of the day (0–23) in Africa/Lagos, whatever the server timezone is. */
export function hourInLagos(at: number = Date.now()) {
  return Number(lagosHour.format(new Date(at)));
}

/** Night rate window from the desk (10pm–5am at launch), in Africa/Lagos time. */
export function isNightRate(
  factors: Pick<FareFactors, 'nightStartHour' | 'nightEndHour'>,
  at: number = Date.now(),
) {
  const hour = hourInLagos(at);
  const start = Number(factors.nightStartHour);
  const end = Number(factors.nightEndHour);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) {
    return false;
  }
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

export function surgePolicy(factors: FareFactors): SurgePolicy {
  return { ...DEFAULT_SURGE_POLICY, ...(factors.surge || {}) };
}

export function surgeLevel(factors: FareFactors): {
  multiplier: number;
  label: string;
} {
  const policy = surgePolicy(factors);
  const cap = Math.max(1, Number(policy.max) || 1);
  if (!policy.enabled) return { multiplier: 1, label: '' };
  const current =
    policy.levels.find((item) => item.id === policy.levelId) ||
    policy.levels.find((item) => item.multiplier === 1) ||
    null;
  if (!current) return { multiplier: 1, label: '' };
  return {
    multiplier: Math.min(cap, Math.max(1, current.multiplier)),
    label: current.label,
  };
}

export function percentLabel(multiplier: number) {
  const pct = Math.round((multiplier - 1) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

type Promo = {
  code: string;
  kind: 'amount' | 'percent';
  value: number;
  cap: number | null;
  minFare: number;
};

function promoOff(
  fare: number,
  code: string | undefined,
  promos: Promo[] = [],
) {
  if (!code) return 0;
  const promo = promos.find((item) => item.code === code.trim().toUpperCase());
  if (!promo || fare < promo.minFare) return 0;
  if (promo.kind === 'amount') return Math.min(fare, promo.value);
  const raw = Math.round(fare * (promo.value / 100));
  return Math.min(promo.cap ?? raw, raw);
}

/**
 * Standard fare = B + (D × Rd) + (T × Rt) + E
 * then × class × night × holiday × soft surge (stacked, hard-capped),
 * add the airport add-on, floor at the minimum fare, round, minus promo.
 * Promos come from admin (Postgres) — no built-in demo codes.
 * Rain is intentionally not applied yet; weather turns it on later.
 */
export function calculateFare(
  input: QuoteInput,
  factors: FareFactors = DEFAULT_FARE_FACTORS,
  promos: Promo[] = [],
): FareBreakdown {
  const km = Math.max(0, Number(input.km) || 0);
  const minutes = Math.max(0, Number(input.minutes) || 0);
  const waitMinutes = Math.max(0, Number(input.waitMinutes) || 0);
  const classId = input.classId || 'ryde';
  const multiplier = classMultiplier(factors, classId);
  const at = Number(input.at) || Date.now();

  const B = factors.baseFare;
  const distance = distanceCharge(km, factors);
  const time = minutes * factors.perMinute;
  const bookingFee = Math.max(0, Number(factors.bookingFee) || 0);
  const waitFee = waitMinutes * factors.waitPerMinute;
  const intercity = input.intercity
    ? Math.max(0, km) * Math.max(0, Number(factors.intercityPerKm) || 0)
    : 0;
  const standardFare = B + distance + time + intercity;

  const night = input.night ?? isNightRate(factors, at);
  const holiday = input.holiday ?? Boolean(factors.holidayActive);
  const surge = surgeLevel(factors);
  const adjustments: FareAdjustment[] = [];

  let conditional = 1;
  if (night && factors.nightMultiplier > 1) {
    conditional *= factors.nightMultiplier;
    adjustments.push({
      kind: 'night',
      label: `Night rate ${percentLabel(factors.nightMultiplier)}`,
      multiplier: factors.nightMultiplier,
    });
  }
  if (holiday && factors.holidayMultiplier > 1) {
    conditional *= factors.holidayMultiplier;
    adjustments.push({
      kind: 'holiday',
      label: `Public holiday ${percentLabel(factors.holidayMultiplier)}`,
      multiplier: factors.holidayMultiplier,
    });
  }
  if (surge.multiplier > 1) {
    conditional *= surge.multiplier;
    adjustments.push({
      kind: 'surge',
      label: `${surge.label || 'Higher demand'} ${percentLabel(surge.multiplier)}`,
      multiplier: surge.multiplier,
    });
  }

  const maxMultiplier = Math.max(1, Number(factors.maxTotalMultiplier) || 1.5);
  const conditionalMultiplier = Math.min(maxMultiplier, conditional);
  const cappedByMax = conditional > conditionalMultiplier + 1e-9;
  if (cappedByMax) {
    adjustments.push({
      kind: 'surge',
      label: `Total adjustment capped at ${percentLabel(maxMultiplier)}`,
      multiplier: conditionalMultiplier,
    });
  }

  const airportAddOn = input.airport
    ? Math.max(0, Number(factors.airportAddOn) || 0)
    : 0;
  if (airportAddOn > 0) {
    adjustments.push({
      kind: 'airport',
      label: 'Airport pickup',
      amount: airportAddOn,
    });
  }

  const adjusted =
    standardFare * multiplier * conditionalMultiplier + airportAddOn;
  const step = Math.max(1, Number(factors.roundingStep) || 1);
  const rounded = roundToStep(adjusted + bookingFee + waitFee, step);
  const beforePromo = Math.max(factors.minimumFare, rounded);
  const minimumApplied = beforePromo > rounded;
  if (minimumApplied) {
    adjustments.push({
      kind: 'minimum',
      label: 'Minimum fare applied',
      amount: beforePromo - rounded,
    });
  }

  const discount = promoOff(beforePromo, input.promoCode, promos);
  const fare = Math.max(factors.minimumFare, beforePromo - discount);
  // Promos are company-funded — driver payout is always on the pre-promo fare.
  const driverEarnings = Math.max(
    0,
    Math.round(beforePromo * (1 - factors.commissionPercent / 100)),
  );

  return {
    base: Math.round(B),
    distance: Math.round(distance),
    time: Math.round(time),
    bookingFee: Math.round(bookingFee),
    waitFee: Math.round(waitFee),
    airportAddOn: Math.round(airportAddOn),
    standardFare: Math.round(standardFare),
    // Intercity per-km uplift only; the airport fee has its own line.
    surcharge: Math.round(intercity),
    classMultiplier: multiplier,
    conditionalMultiplier,
    cappedByMax,
    surge: surge.multiplier,
    night,
    holiday,
    minimumApplied,
    adjustments,
    discount,
    /** Gross fare before promo (what the driver is paid against). */
    grossFare: beforePromo,
    fare,
    driverEarnings,
    formula:
      'Standard fare = B + (D × Rd) + (T × Rt), then night / holiday / demand multipliers (capped), minimum, rounded',
    factors: {
      baseFare: factors.baseFare,
      perKm: factors.perKm,
      perMinute: factors.perMinute,
      bookingFee: factors.bookingFee,
      distanceMode: factors.distanceMode,
    },
    km,
    minutes,
    classId,
  };
}

export function mergeSurge(
  current: SurgePolicy = DEFAULT_SURGE_POLICY,
  patch?: Partial<SurgePolicy>,
): SurgePolicy {
  return {
    ...DEFAULT_SURGE_POLICY,
    ...current,
    ...(patch || {}),
    levels:
      patch?.levels ??
      current.levels ??
      DEFAULT_SURGE_POLICY.levels,
  };
}

export function mergeConsistency(
  current: ConsistencyPolicy = DEFAULT_CONSISTENCY_POLICY,
  patch?: Partial<ConsistencyPolicy>,
): ConsistencyPolicy {
  return {
    ...DEFAULT_CONSISTENCY_POLICY,
    ...current,
    ...(patch || {}),
  };
}

export function mergeOps(
  current: OpsPolicy = DEFAULT_OPS_POLICY,
  patch?: Partial<OpsPolicy>,
): OpsPolicy {
  if (!patch) return { ...DEFAULT_OPS_POLICY, ...current };
  return {
    ...DEFAULT_OPS_POLICY,
    ...current,
    ...patch,
    trafficCompClassIds:
      patch.trafficCompClassIds ??
      current.trafficCompClassIds ??
      DEFAULT_OPS_POLICY.trafficCompClassIds,
    trafficCompCities:
      patch.trafficCompCities ??
      current.trafficCompCities ??
      DEFAULT_OPS_POLICY.trafficCompCities,
  };
}

export type FareFactorsPatch = Partial<Omit<FareFactors, 'ops' | 'surge' | 'consistency'>> & {
  ops?: Partial<OpsPolicy>;
  surge?: Partial<SurgePolicy>;
  consistency?: Partial<ConsistencyPolicy>;
};

export function mergeFactors(
  current: FareFactors,
  patch: FareFactorsPatch,
): FareFactors {
  return {
    ...current,
    ...patch,
    bands: patch.bands ?? current.bands,
    classes: patch.classes ?? current.classes,
    distanceMode: patch.distanceMode ?? current.distanceMode,
    surge: mergeSurge(current.surge || DEFAULT_SURGE_POLICY, patch.surge),
    consistency: mergeConsistency(
      current.consistency || DEFAULT_CONSISTENCY_POLICY,
      patch.consistency,
    ),
    ops: mergeOps(current.ops || DEFAULT_OPS_POLICY, patch.ops),
  };
}

/** Extra fare for additional driving distance/time (stop detour). */
export function additionalStopFare(
  additionalKm: number,
  additionalMinutes: number,
  factors: FareFactors,
  classId?: string,
) {
  const multiplier =
    factors.classes.find((item) => item.id === (classId || 'ryde'))
      ?.multiplier ?? 1;
  const distance = Math.max(0, additionalKm) * factors.perKm;
  const time = Math.max(0, additionalMinutes) * factors.perMinute;
  return Math.max(0, Math.round((distance + time) * multiplier));
}

export function classifyDetour(
  additionalMeters: number,
  ops: OpsPolicy = DEFAULT_OPS_POLICY,
): 'none' | 'minor' | 'moderate' | 'significant' {
  const meters = Math.max(0, additionalMeters);
  if (meters <= 0) return 'none';
  if (meters <= ops.minorDetourMeters) return 'minor';
  if (meters <= ops.moderateDetourMeters) return 'moderate';
  return 'significant';
}
