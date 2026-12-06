/**
 * Desk preview of the fare card. Mirrors backend/src/pricing/fare.engine.ts —
 * change both together; the backend quote is the one the rider is charged.
 */
import type { Pricing } from "./types";

export type QuoteFlags = {
  night?: boolean;
  holiday?: boolean;
  airport?: boolean;
};

export type FareQuote = {
  base: number;
  distance: number;
  time: number;
  standard: number;
  airport: number;
  adjustments: { label: string; multiplier?: number; amount?: number }[];
  conditionalMultiplier: number;
  cappedByMax: boolean;
  minimumApplied: boolean;
  fare: number;
};

function bandedDistance(pricing: Pricing, km: number) {
  const bands = [...pricing.bands].sort((a, b) => (a.upToKm ?? 10_000) - (b.upToKm ?? 10_000));
  let remaining = Math.max(0, km);
  let cursor = 0;
  let distanceCost = 0;
  for (const band of bands) {
    const room = band.upToKm == null ? remaining : Math.max(0, band.upToKm - cursor);
    const slice = Math.min(remaining, room);
    distanceCost += slice * band.perKm;
    remaining -= slice;
    cursor += slice;
    if (remaining <= 0) break;
  }
  return distanceCost;
}

function percentLabel(multiplier: number) {
  return `${multiplier >= 1 ? "+" : ""}${Math.round((multiplier - 1) * 100)}%`;
}

function surgeChoice(pricing: Pricing) {
  const policy = pricing.surge;
  if (!policy) return { multiplier: 1, label: "" };
  const cap = Math.max(1, policy.max || 1);
  if (!policy.enabled) return { multiplier: 1, label: "" };
  const current =
    policy.levels.find((item) => item.id === policy.levelId) ??
    policy.levels.find((item) => item.multiplier === 1) ??
    null;
  if (!current) return { multiplier: 1, label: "" };
  return { multiplier: Math.min(cap, Math.max(1, current.multiplier)), label: current.label };
}

/**
 * Standard fare = B + (D × Rd) + (T × Rt), then × class × night × holiday ×
 * demand (stacked, hard-capped), airport add-on, minimum, rounded.
 */
export function fareQuote(
  pricing: Pricing,
  km: number,
  minutes: number,
  classMultiplier: number,
  flags: QuoteFlags = {},
): FareQuote {
  const base = pricing.baseFare;
  const distance = pricing.distanceMode === "flat" ? Math.max(0, km) * pricing.perKm : bandedDistance(pricing, km);
  const time = minutes * pricing.perMinute;
  const standard = base + distance + time;

  const night = flags.night ?? false;
  const holiday = flags.holiday ?? Boolean(pricing.holidayActive);
  const surge = surgeChoice(pricing);
  const adjustments: FareQuote["adjustments"] = [];
  let conditional = 1;
  if (night && pricing.nightMultiplier > 1) {
    conditional *= pricing.nightMultiplier;
    adjustments.push({ label: `Night rate ${percentLabel(pricing.nightMultiplier)}`, multiplier: pricing.nightMultiplier });
  }
  if (holiday && pricing.holidayMultiplier > 1) {
    conditional *= pricing.holidayMultiplier;
    adjustments.push({ label: `Public holiday ${percentLabel(pricing.holidayMultiplier)}`, multiplier: pricing.holidayMultiplier });
  }
  if (surge.multiplier > 1) {
    conditional *= surge.multiplier;
    adjustments.push({ label: `${surge.label || "Higher demand"} ${percentLabel(surge.multiplier)}`, multiplier: surge.multiplier });
  }
  const maxMultiplier = Math.max(1, pricing.maxTotalMultiplier || 1.5);
  const conditionalMultiplier = Math.min(maxMultiplier, conditional);
  const cappedByMax = conditional > conditionalMultiplier + 1e-9;
  if (cappedByMax) {
    adjustments.push({ label: `Total adjustment capped at ${percentLabel(maxMultiplier)}`, multiplier: conditionalMultiplier });
  }

  const airport = flags.airport ? Math.max(0, pricing.airportAddOn || 0) : 0;
  if (airport > 0) adjustments.push({ label: "Airport pickup", amount: airport });

  const step = Math.max(1, pricing.roundingStep || 1);
  const raw = standard * classMultiplier * conditionalMultiplier + airport + (pricing.bookingFee || 0);
  const rounded = Math.round(raw / step) * step;
  const fare = Math.max(pricing.minimumFare, rounded);
  const minimumApplied = fare > rounded;
  if (minimumApplied) adjustments.push({ label: "Minimum fare applied", amount: fare - rounded });

  return {
    base,
    distance: Math.round(distance),
    time: Math.round(time),
    standard: Math.round(standard),
    airport,
    adjustments,
    conditionalMultiplier,
    cappedByMax,
    minimumApplied,
    fare,
  };
}
