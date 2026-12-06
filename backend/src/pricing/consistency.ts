import { roundToStep } from './fare.engine';
import type { ConsistencyPolicy, FareBreakdown } from './fare.types';

export type PricePoint = { latitude: number; longitude: number };
export type RoutePrice = {
  fare: number;
  at: number;
  /** Condition multiplier the fare was quoted at (night, holiday, demand). */
  multiplier?: number;
};

function coordinate(value: number) {
  return Number.isFinite(value) ? value.toFixed(3) : '';
}

/** Places autocomplete returns 0,0 until details load; those are not a route. */
function hasPoint(point: PricePoint | undefined): point is PricePoint {
  return Boolean(
    point &&
      Number.isFinite(point.latitude) &&
      Number.isFinite(point.longitude) &&
      point.latitude !== 0 &&
      point.longitude !== 0,
  );
}

/** ~110 m buckets so the same landmark matches, different ends do not. */
export function priceRouteKey(
  pickup: PricePoint | undefined,
  dropoff: PricePoint | undefined,
  classId: string,
) {
  if (!hasPoint(pickup) || !hasPoint(dropoff)) return '';
  const from = `${coordinate(pickup.latitude)},${coordinate(pickup.longitude)}`;
  const to = `${coordinate(dropoff.latitude)},${coordinate(dropoff.longitude)}`;
  return `${from}→${to}@${classId}`;
}

export function medianPrice(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Cap a quote against recent confirmed fares for the same origin → destination.
 * 10% inside the first window, 12% in the extended window, never under the
 * desk minimum (a stale remembered price can be below today's floor).
 */
export function applyRouteCap(
  quote: FareBreakdown,
  policy: ConsistencyPolicy | undefined,
  recent: RoutePrice[],
  now: number = Date.now(),
  roundingStep: number = 1,
  commissionPercent: number = 10,
  minimumFare: number = 0,
): FareBreakdown {
  if (!policy?.enabled || quote.grossFare <= 0 || !recent.length) return quote;
  const extendedMinutes = Number.isFinite(policy.extendedWindowMinutes)
    ? policy.extendedWindowMinutes
    : 30;
  const extendedMs = Math.max(1, extendedMinutes) * 60_000;
  const windowMs = recent.filter((row) => now - row.at <= extendedMs);
  // A condition change (night starts, demand rises) is not a price jump to cap.
  const rows = windowMs.filter(
    (row) =>
      row.multiplier == null ||
      Math.abs(row.multiplier - quote.conditionalMultiplier) < 1e-9,
  );
  if (!rows.length) return quote;

  const windowMinutes = Number.isFinite(policy.windowMinutes)
    ? policy.windowMinutes
    : 15;
  const tightMs = Math.max(0, windowMinutes) * 60_000;
  const tight = rows.filter((row) => now - row.at <= tightMs);
  const basis = medianPrice((tight.length ? tight : rows).map((row) => row.fare));
  if (!(basis > 0)) return quote;
  const configured = tight.length
    ? policy.windowMaxDifference
    : policy.extendedMaxDifference;
  const maxDifference = Math.max(
    0,
    Number.isFinite(configured)
      ? configured
      : tight.length
        ? 0.1
        : 0.12,
  );
  const ceiling = Math.max(
    Math.max(0, minimumFare),
    roundToStep(basis * (1 + maxDifference), roundingStep),
  );
  if (quote.grossFare <= ceiling) return quote;

  const grossFare = ceiling;
  const discount = Math.min(quote.discount, grossFare);
  // Mirror the engine: a promo never takes the fare under the minimum.
  const fare = Math.max(Math.max(0, minimumFare), grossFare - discount);
  return {
    ...quote,
    grossFare,
    fare,
    driverEarnings: Math.max(
      0,
      Math.round(grossFare * (1 - commissionPercent / 100)),
    ),
    consistencyCapped: true,
    adjustments: [
      ...quote.adjustments,
      {
        kind: 'consistency',
        label: 'Same-route price held steady',
        amount: grossFare - quote.grossFare,
      },
    ],
  };
}
