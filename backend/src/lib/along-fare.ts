/** Passenger seats on an Along cabin (excludes the driver). */
export const ALONG_SEATS = 3;
/** Floor for one seat's distance share (mirrors customer lib/fare.ts). */
export const ALONG_SEAT_MIN = 400;

const SEAT_LABELS = ['Front seat', 'Rear left seat', 'Rear right seat'] as const;

export function alongSeatLabel(index: number) {
  if (index >= 0 && index < SEAT_LABELS.length) return SEAT_LABELS[index];
  return `Seat ${Math.max(1, index + 1)}`;
}

/**
 * Distance-share of a corridor quote. `otherKm` are riders already (or also)
 * in the cabin; `yourKm` is the rider whose share we want.
 */
export function alongSeatFare(
  routeQuote: number,
  otherKm: number[],
  yourKm: number,
  minimumFare = ALONG_SEAT_MIN,
) {
  const step = 100;
  const weights = [
    ...otherKm.map((km) => Math.max(0.3, Number(km) || 0)),
    Math.max(0.3, Number(yourKm) || 0),
  ];
  const total = weights.reduce((sum, km) => sum + km, 0) || 1;
  const share = weights[weights.length - 1] / total;
  const raw = Math.round((Math.max(0, routeQuote) * share) / step) * step;
  return Math.max(minimumFare, raw);
}
