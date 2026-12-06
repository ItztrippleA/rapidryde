/**
 * Admin-editable fare factors.
 * Standard fare = B + (D × Rd) + (T × Rt), then condition multipliers, floor, round.
 */

export type DistanceMode = 'flat' | 'banded';

export type DistanceBand = {
  id: string;
  label: string;
  upToKm: number | null;
  perKm: number;
};

export type ClassRate = {
  id: string;
  label: string;
  multiplier: number;
};

/** Soft surge ladder — ops picks the current level, never a free number. */
export type SurgeLevel = {
  id: string;
  /** Shown to the rider, e.g. "Higher demand". */
  label: string;
  multiplier: number;
};

export type SurgePolicy = {
  enabled: boolean;
  /** Current demand level id (one of levels). */
  levelId: string;
  /** Hard ceiling for surge, 1.30 at launch. */
  max: number;
  levels: SurgeLevel[];
};

/**
 * Same pickup → same destination price consistency.
 * A fare above the recent route price by more than the allowed difference is capped.
 */
export type ConsistencyPolicy = {
  enabled: boolean;
  /** First window, tighter cap. */
  windowMinutes: number;
  /** Max difference inside the first window (0.10 = 10%). */
  windowMaxDifference: number;
  /** Wider window, looser cap. */
  extendedWindowMinutes: number;
  extendedMaxDifference: number;
};

/** Admin-editable route / waiting / traffic compensation policy. */
export type OpsPolicy = {
  /** Max intermediate stops on a trip (booking + mid-trip). */
  maxStops: number;
  /** Detour thresholds vs original driving route (metres). */
  minorDetourMeters: number;
  moderateDetourMeters: number;
  /** Free waiting minutes before charges. */
  freeWaitMinutes: number;
  /** Send warning this many minutes after arrival. */
  waitWarningMinutes: number;
  /** Extra minutes after free wait before billing starts. */
  waitGraceMinutes: number;
  waitAppliesToPickup: boolean;
  waitAppliesToStops: boolean;
  /** Driver must be within this distance to start waiting. */
  arrivalGeofenceMeters: number;
  /** Unexpected traffic compensation (driver ledger, not auto passenger debit). */
  trafficCompMinDelayMinutes: number;
  trafficCompPerMinute: number;
  trafficCompMaxPerTrip: number;
  /** Empty = all classes / cities. */
  trafficCompClassIds: string[];
  trafficCompCities: string[];
  /** Never auto-bill riders for traffic unless explicitly enabled. */
  chargePassengerForTraffic: boolean;
};

export type FareFactors = {
  /** B — base / start fee in naira */
  baseFare: number;
  /** Rd — price per kilometre */
  perKm: number;
  /** Rt — price per minute */
  perMinute: number;
  /** Floor after all parts */
  minimumFare: number;
  /** Part of E — booking fee (₦0 on the launch card) */
  bookingFee: number;
  cancellationFee: number;
  /** Part of E — wait charge per minute */
  waitPerMinute: number;
  /** Driver commission percent (earnings take) */
  commissionPercent: number;
  /** Night rate multiplier (10pm–5am at launch). */
  nightMultiplier: number;
  /** Hour the night rate starts (24h clock, local time). */
  nightStartHour: number;
  /** Hour the night rate ends (24h clock, local time). */
  nightEndHour: number;
  /** Public holiday multiplier. */
  holidayMultiplier: number;
  /** Desk switch: apply the holiday multiplier to every quote. */
  holidayActive: boolean;
  /** Reserved — weather adjustments are not applied until weather is wired in. */
  rainMultiplier: number;
  /** Fixed airport pickup add-on in naira (0 disables). */
  airportAddOn: number;
  /** Hard cap on stacked condition multipliers (night × holiday × surge). */
  maxTotalMultiplier: number;
  /**
   * Round the final fare to this step. 1 keeps the exact rate-card figures
   * (₦4,210, ₦4,715 …); set 50 or 100 for cleaner displayed prices.
   */
  roundingStep: number;
  surge: SurgePolicy;
  consistency: ConsistencyPolicy;
  intercityPerKm: number;
  /** flat uses perKm; banded uses bands[] for D × Rd */
  distanceMode: DistanceMode;
  /** Kept for the desk; only used when distanceMode is banded. */
  bands: DistanceBand[];
  classes: ClassRate[];
  ops: OpsPolicy;
};

export type QuoteInput = {
  km: number;
  minutes: number;
  classId?: string;
  waitMinutes?: number;
  airport?: boolean;
  /** Explicit override; otherwise derived from nightStartHour/nightEndHour. */
  night?: boolean;
  /** Explicit override; otherwise the desk holiday switch decides. */
  holiday?: boolean;
  /** Epoch ms used to decide the night rate (defaults to now). */
  at?: number;
  intercity?: boolean;
  promoCode?: string;
};

/** One named line for what the rider sees, e.g. "Night rate +15%". */
export type FareAdjustment = {
  kind: 'night' | 'holiday' | 'surge' | 'airport' | 'consistency' | 'minimum';
  label: string;
  /** Multiplier applied by this condition (absent for fixed amounts). */
  multiplier?: number;
  /** Naira effect when known (airport add-on, consistency hold). */
  amount?: number;
};

export type FareBreakdown = {
  /** B */
  base: number;
  /** D × Rd (or banded equivalent) */
  distance: number;
  /** T × Rt */
  time: number;
  bookingFee: number;
  waitFee: number;
  airportAddOn: number;
  /** Standard fare before class and condition multipliers. */
  standardFare: number;
  surcharge: number;
  classMultiplier: number;
  /** Capped condition multiplier (night × holiday × surge). */
  conditionalMultiplier: number;
  /** True when the raw condition stack was clipped by maxTotalMultiplier. */
  cappedByMax: boolean;
  /** Effective surge applied (1 when none). */
  surge: number;
  night: boolean;
  holiday: boolean;
  minimumApplied: boolean;
  adjustments: FareAdjustment[];
  discount: number;
  /** Fare before promo discount (driver payout basis). */
  grossFare: number;
  /** Final fare after min + promo (what the customer pays). */
  fare: number;
  driverEarnings: number;
  /** True when the same-route consistency rule capped this quote. */
  consistencyCapped?: boolean;
  formula: string;
  factors: Pick<
    FareFactors,
    'baseFare' | 'perKm' | 'perMinute' | 'bookingFee' | 'distanceMode'
  >;
  km: number;
  minutes: number;
  classId: string;
};

export const DEFAULT_OPS_POLICY: OpsPolicy = {
  maxStops: 2,
  minorDetourMeters: 500,
  moderateDetourMeters: 1000,
  freeWaitMinutes: 10,
  waitWarningMinutes: 8,
  waitGraceMinutes: 0,
  waitAppliesToPickup: true,
  waitAppliesToStops: true,
  arrivalGeofenceMeters: 120,
  trafficCompMinDelayMinutes: 10,
  trafficCompPerMinute: 20,
  trafficCompMaxPerTrip: 2000,
  trafficCompClassIds: [],
  trafficCompCities: [],
  chargePassengerForTraffic: false,
};

export const DEFAULT_SURGE_POLICY: SurgePolicy = {
  enabled: true,
  levelId: 'normal',
  max: 1.3,
  levels: [
    { id: 'normal', label: 'Normal', multiplier: 1 },
    { id: 'moderate', label: 'Slightly higher demand', multiplier: 1.1 },
    { id: 'busy', label: 'Higher demand', multiplier: 1.2 },
    { id: 'very_busy', label: 'High demand', multiplier: 1.3 },
  ],
};

export const DEFAULT_CONSISTENCY_POLICY: ConsistencyPolicy = {
  enabled: true,
  windowMinutes: 15,
  windowMaxDifference: 0.1,
  extendedWindowMinutes: 30,
  extendedMaxDifference: 0.12,
};

export const DEFAULT_FARE_FACTORS: FareFactors = {
  baseFare: 1400,
  perKm: 250,
  perMinute: 35,
  minimumFare: 2200,
  bookingFee: 0,
  cancellationFee: 300,
  waitPerMinute: 40,
  commissionPercent: 10,
  nightMultiplier: 1.15,
  nightStartHour: 22,
  nightEndHour: 5,
  holidayMultiplier: 1.15,
  holidayActive: false,
  rainMultiplier: 1.1,
  airportAddOn: 750,
  maxTotalMultiplier: 1.5,
  roundingStep: 1,
  surge: DEFAULT_SURGE_POLICY,
  consistency: DEFAULT_CONSISTENCY_POLICY,
  intercityPerKm: 180,
  distanceMode: 'flat',
  bands: [
    { id: 'b1', label: 'First 3 km', upToKm: 3, perKm: 250 },
    { id: 'b2', label: '3 to 10 km', upToKm: 10, perKm: 250 },
    { id: 'b3', label: 'Beyond 10 km', upToKm: null, perKm: 250 },
  ],
  classes: [
    { id: 'ryde', label: 'Ryde', multiplier: 1 },
    { id: 'along', label: 'Along', multiplier: 1 },
    { id: 'comfort', label: 'Comfort', multiplier: 1.35 },
    { id: 'xl', label: 'XL', multiplier: 1.55 },
    { id: 'executive', label: 'Executive', multiplier: 2.05 },
    { id: 'green', label: 'Green', multiplier: 1.12 },
    { id: 'keke', label: 'Keke', multiplier: 0.55 },
  ],
  ops: DEFAULT_OPS_POLICY,
};
