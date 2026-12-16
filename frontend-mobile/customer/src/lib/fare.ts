import { kmBetween, pathKm, type Pin } from "./geo";
import { apiBase, hasApi } from "./api";

/**
 * Abuja launch rate card.
 * Standard fare = B + (D × Rd) + (T × Rt), then night / holiday / demand
 * multipliers (stacked, capped), airport add-on, minimum fare.
 * Values start local and are replaced when GET /pricing succeeds.
 */
export let pricing = {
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
  /** Reserved — weather adjustments are not applied yet. */
  rainMultiplier: 1.1,
  airportAddOn: 750,
  maxTotalMultiplier: 1.5,
  /** 1 keeps exact rate-card figures; 50 / 100 round for cleanliness. */
  roundingStep: 1,
  surge: {
    enabled: true,
    levelId: "normal",
    max: 1.3,
    levels: [
      { id: "normal", label: "Normal", multiplier: 1 },
      { id: "moderate", label: "Slightly higher demand", multiplier: 1.1 },
      { id: "busy", label: "Higher demand", multiplier: 1.2 },
      { id: "very_busy", label: "High demand", multiplier: 1.3 },
    ],
  },
  consistency: {
    enabled: true,
    windowMinutes: 15,
    windowMaxDifference: 0.1,
    extendedWindowMinutes: 30,
    extendedMaxDifference: 0.12,
  },
  intercityPerKm: 180,
  distanceMode: "flat" as "flat" | "banded",
  bands: [
    { upToKm: 3 as number | null, perKm: 250 },
    { upToKm: 10 as number | null, perKm: 250 },
    { upToKm: null as number | null, perKm: 250 },
  ],
  classes: [
    { id: "ryde", label: "Ryde", multiplier: 1 },
    { id: "along", label: "Along", multiplier: 1 },
    { id: "comfort", label: "Comfort", multiplier: 1.35 },
    { id: "xl", label: "XL", multiplier: 1.55 },
    { id: "executive", label: "Executive", multiplier: 2.05 },
    { id: "green", label: "Green", multiplier: 1.12 },
    { id: "keke", label: "Keke", multiplier: 0.55 },
  ],
};

/** Seats on an Along car (passenger seats). */
export const ALONG_SEATS = 3;
export const ALONG_MATCH_KM = 4;
/** Floor for one seat's distance share — matches backend/src/lib/along-fare.ts. */
export const ALONG_SEAT_MIN = 400;

export const MAX_STOPS = 2;
/** Standard matching radius around pickup — outside this, show “no ride nearby” until the rider extends. */
export const SEARCH_RADIUS_KM = 6;
/** Wider radius when the rider opts into extended search (drivers set their own pickup price). */
export const EXTENDED_SEARCH_RADIUS_KM = 25;
/**
 * Trips longer than this hide the customer estimate. Drivers bid first; the
 * trip only starts after the rider accepts a bid. Matches the platform price
 * scope (≤ 20 km is platform-set).
 */
export const DRIVER_BID_KM = 20;
export function needsDriverBid(km: number) {
  return Number.isFinite(km) && km > DRIVER_BID_KM;
}
/** Optional bump when nearby drivers are slow to accept — fraction of the original quote. */
export const FARE_TOPUP_RATIO = 0.2;
/** Schedule at most through end of tomorrow (today + 1 day). */
export const SCHEDULE_AHEAD_DAYS = 1;
/** @deprecated Prefer SCHEDULE_AHEAD_DAYS — kept for copy that still mentions hours. */
export const SCHEDULE_AHEAD_HOURS = 48;
export const RAISE = 0.4;
export const LOWER = 0.2;
export const STEP = 100;

export type ClassId = (typeof pricing.classes)[number]["id"];

export type FareAdjustment = {
  kind: "night" | "holiday" | "surge" | "airport" | "consistency" | "minimum";
  label: string;
  multiplier?: number;
  amount?: number;
};

export type FareFlags = {
  night?: boolean;
  holiday?: boolean;
  airport?: boolean;
};

export type FareParts = {
  base: number;
  distance: number;
  time: number;
  booking: number;
  /** Fixed airport pickup add-on. */
  airport: number;
  standard: number;
  adjustments: FareAdjustment[];
  conditionalMultiplier: number;
  cappedByMax: boolean;
  minimumApplied: boolean;
  discount: number;
  quote: number;
  minutes: number;
  km: number;
  formula: string;
};

/** Live codes come from GET /promos/active — no built-in demo codes. */
export type Promo = {
  code: string;
  kind: "amount" | "percent";
  value: number;
  cap: number | null;
  minFare: number;
  name?: string;
};

export const promos: Promo[] = [];

export function classById(id: string) {
  return pricing.classes.find((item) => item.id === id) ?? pricing.classes[0];
}

function bandedDistance(km: number) {
  const bands = [...pricing.bands].sort((a, b) => (a.upToKm ?? 10_000) - (b.upToKm ?? 10_000));
  let left = Math.max(0, km);
  let cost = 0;
  let cursor = 0;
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

function distanceCharge(km: number) {
  if (pricing.distanceMode === "flat") return Math.max(0, km) * pricing.perKm;
  return bandedDistance(km);
}

function roundTo(value: number, step: number) {
  const size = Number.isFinite(step) && step > 0 ? step : 1;
  return Math.round(value / size) * size;
}

/** Africa/Lagos is UTC+1 all year (no DST). */
const LAGOS_OFFSET_MS = 60 * 60_000;

/** Hour of the day (0–23) in Lagos, even when the phone's clock is elsewhere. */
export function lagosHour(at: Date = new Date()) {
  return new Date(at.getTime() + LAGOS_OFFSET_MS).getUTCHours();
}

/** Night rate window from the desk (10pm–5am at launch), in Lagos time. */
export function isNightNow(at: Date = new Date()) {
  const hour = lagosHour(at);
  const start = Number(pricing.nightStartHour);
  const end = Number(pricing.nightEndHour);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) return false;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

function percentLabel(multiplier: number) {
  const pct = Math.round((multiplier - 1) * 100);
  return `${pct >= 0 ? "+" : ""}${pct}%`;
}

function surgeChoice() {
  const policy = pricing.surge;
  const cap = Math.max(1, Number(policy.max) || 1);
  if (!policy.enabled) return { multiplier: 1, label: "" };
  const current =
    policy.levels.find((item) => item.id === policy.levelId) ??
    policy.levels.find((item) => item.multiplier === 1) ??
    null;
  if (!current) return { multiplier: 1, label: "" };
  return {
    multiplier: Math.min(cap, Math.max(1, current.multiplier)),
    label: current.label,
  };
}

export function alongSeatFare(routeQuote: number, riderKm: number[], yourKm: number) {
  const weights = [...riderKm.map((km) => Math.max(0.3, km)), Math.max(0.3, yourKm)];
  const total = weights.reduce((sum, km) => sum + km, 0) || 1;
  const share = weights[weights.length - 1] / total;
  const raw = Math.round((routeQuote * share) / STEP) * STEP;
  // A shared seat is not a solo trip: floor at the seat minimum, not the ride minimum.
  return Math.max(ALONG_SEAT_MIN, raw);
}

/**
 * Standard fare then the launch condition rules. Pass traffic-aware `minutes`
 * when known. Mirrors backend/src/pricing/fare.engine.ts for offline quotes;
 * the server quote wins whenever the API is reachable.
 */
export function estimateFare(
  km: number,
  classId: string,
  promoCode: string,
  minutesOverride?: number,
  flags: FareFlags = {},
): FareParts {
  const ride = classById(classId);
  const minutes = Math.max(5, minutesOverride ?? Math.round((km / 25) * 60));
  const formula =
    "Standard fare = B + (D × Rd) + (T × Rt), then night / holiday / demand (capped), minimum";
  if (ride.id === "along") {
    const solo = estimateFare(km, "ryde", promoCode, minutesOverride, flags);
    const alone = alongSeatFare(solo.quote, [], km);
    return { ...solo, quote: alone };
  }

  const B = pricing.baseFare;
  const distance = distanceCharge(km);
  const time = minutes * pricing.perMinute;
  const standard = B + distance + time;

  const night = flags.night ?? isNightNow();
  const holiday = flags.holiday ?? Boolean(pricing.holidayActive);
  const surge = surgeChoice();
  const adjustments: FareAdjustment[] = [];
  let conditional = 1;
  if (night && pricing.nightMultiplier > 1) {
    conditional *= pricing.nightMultiplier;
    adjustments.push({
      kind: "night",
      label: `Night rate ${percentLabel(pricing.nightMultiplier)}`,
      multiplier: pricing.nightMultiplier,
    });
  }
  if (holiday && pricing.holidayMultiplier > 1) {
    conditional *= pricing.holidayMultiplier;
    adjustments.push({
      kind: "holiday",
      label: `Public holiday ${percentLabel(pricing.holidayMultiplier)}`,
      multiplier: pricing.holidayMultiplier,
    });
  }
  if (surge.multiplier > 1) {
    conditional *= surge.multiplier;
    adjustments.push({
      kind: "surge",
      label: `${surge.label || "Higher demand"} ${percentLabel(surge.multiplier)}`,
      multiplier: surge.multiplier,
    });
  }
  const maxMultiplier = Math.max(1, Number(pricing.maxTotalMultiplier) || 1.5);
  const conditionalMultiplier = Math.min(maxMultiplier, conditional);
  const cappedByMax = conditional > conditionalMultiplier + 1e-9;
  if (cappedByMax) {
    adjustments.push({
      kind: "surge",
      label: `Total adjustment capped at ${percentLabel(maxMultiplier)}`,
      multiplier: conditionalMultiplier,
    });
  }

  const airport = flags.airport ? Math.max(0, Number(pricing.airportAddOn) || 0) : 0;
  if (airport > 0) {
    adjustments.push({ kind: "airport", label: "Airport pickup", amount: airport });
  }

  const raw =
    standard * ride.multiplier * conditionalMultiplier + airport + pricing.bookingFee;
  const rounded = roundTo(raw, pricing.roundingStep);
  const beforeDiscount = Math.max(pricing.minimumFare, rounded);
  const minimumApplied = beforeDiscount > rounded;
  if (minimumApplied) {
    adjustments.push({
      kind: "minimum",
      label: "Minimum fare applied",
      amount: beforeDiscount - rounded,
    });
  }
  const discount = promoOff(beforeDiscount, promoCode);
  return {
    base: B,
    distance: Math.round(distance),
    time: Math.round(time),
    booking: pricing.bookingFee,
    airport,
    standard: Math.round(standard),
    adjustments,
    conditionalMultiplier,
    cappedByMax,
    minimumApplied,
    discount,
    quote: Math.max(pricing.minimumFare, beforeDiscount - discount),
    minutes,
    km,
    formula,
  };
}

function promoOff(fare: number, code: string) {
  const promo = promos.find((item) => item.code === code.trim().toUpperCase());
  if (!promo || fare < promo.minFare) return 0;
  if (promo.kind === "amount") return Math.min(fare, promo.value);
  const raw = Math.round(fare * (promo.value / 100));
  return Math.min(promo.cap ?? raw, raw);
}

export function fareBounds(quoted: number) {
  const min = Math.max(STEP, Math.round((quoted * (1 - LOWER)) / STEP) * STEP);
  const max = Math.max(min, Math.round((quoted * (1 + RAISE)) / STEP) * STEP);
  return { min, max };
}

export function clampFare(quoted: number, fare: number) {
  const { min, max } = fareBounds(quoted);
  const snapped = Math.round(fare / STEP) * STEP;
  return Math.min(max, Math.max(min, snapped));
}

export function routeKm(pickup: Pin, dropoff: Pin, stops: Pin[]) {
  return pathKm([pickup, ...stops, dropoff]);
}

export function minutesBetween(a: Pin, b: Pin) {
  return Math.max(1, Math.round((kmBetween(a, b) / 25) * 60));
}

/** Pull admin-edited factors from NestJS when EXPO_PUBLIC_API_URL is set. */
export async function hydratePricingFromApi() {
  if (!hasApi()) return false;
  try {
    const response = await fetch(`${apiBase}/pricing`);
    if (!response.ok) return false;
    const remote = (await response.json()) as Partial<typeof pricing>;
    pricing = {
      ...pricing,
      ...remote,
      bands: Array.isArray(remote.bands) ? remote.bands.map((band) => ({ upToKm: band.upToKm ?? null, perKm: band.perKm })) : pricing.bands,
      classes: Array.isArray(remote.classes) && remote.classes.length ? (remote.classes as typeof pricing.classes) : pricing.classes,
      distanceMode: remote.distanceMode === "banded" ? "banded" : "flat",
      surge: { ...pricing.surge, ...(remote.surge || {}) },
      consistency: { ...pricing.consistency, ...(remote.consistency || {}) },
    };
    return true;
  } catch {
    return false;
  }
}

export type RemoteQuote = FareParts & {
  fare: number;
  classId: string;
  consistencyCapped?: boolean;
};

type QuotePoint = { latitude: number; longitude: number } | null | undefined;

/**
 * Server quote when the API is live. Sending pickup/dropoff lets the backend
 * hold the same pickup → same destination price steady. Night and holiday are
 * derived server-side, so only the airport flag is sent.
 */
export async function quoteFromApi(input: {
  km: number;
  minutes: number;
  classId: string;
  promoCode?: string;
  pickup?: QuotePoint;
  dropoff?: QuotePoint;
  flags?: Pick<FareFlags, "airport">;
}): Promise<RemoteQuote | null> {
  if (!hasApi()) return null;
  const { km, minutes, classId, promoCode, pickup, dropoff, flags } = input;
  try {
    const response = await fetch(`${apiBase}/pricing/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        km,
        minutes,
        classId,
        promoCode,
        airport: flags?.airport,
        pickup: pickup ? { latitude: pickup.latitude, longitude: pickup.longitude } : undefined,
        dropoff: dropoff ? { latitude: dropoff.latitude, longitude: dropoff.longitude } : undefined,
      }),
    });
    if (!response.ok) return null;
    const remote = (await response.json()) as {
      fare: number;
      base: number;
      distance: number;
      time: number;
      bookingFee: number;
      airportAddOn?: number;
      standardFare?: number;
      conditionalMultiplier?: number;
      cappedByMax?: boolean;
      minimumApplied?: boolean;
      discount: number;
      adjustments?: FareAdjustment[];
      classId?: string;
      km?: number;
      minutes?: number;
      formula?: string;
      consistencyCapped?: boolean;
    };
    if (!Number.isFinite(remote.fare)) return null;
    return {
      base: Math.round(remote.base || 0),
      distance: Math.round(remote.distance || 0),
      time: Math.round(remote.time || 0),
      booking: Math.round(remote.bookingFee || 0),
      airport: Math.round(remote.airportAddOn || 0),
      standard: Math.round(remote.standardFare || 0),
      adjustments: Array.isArray(remote.adjustments) ? remote.adjustments : [],
      conditionalMultiplier: Number(remote.conditionalMultiplier) || 1,
      cappedByMax: Boolean(remote.cappedByMax),
      minimumApplied: Boolean(remote.minimumApplied),
      discount: Math.round(remote.discount || 0),
      quote: Math.round(remote.fare),
      fare: Math.round(remote.fare),
      minutes: Number(remote.minutes) || minutes,
      km: Number(remote.km) || km,
      formula: remote.formula || "Standard fare = B + (D × Rd) + (T × Rt)",
      classId: remote.classId || classId,
      consistencyCapped: Boolean(remote.consistencyCapped),
    };
  } catch {
    return null;
  }
}
