/** Paid plans see a new ride this many milliseconds before pay-as-you-go. */
export const PAID_OFFER_HEADSTART_MS = 5_000;

/**
 * Split matched drivers into the paid-plan first wave and the delayed standard
 * wave. Order inside each wave is preserved from the match ranking.
 */
export function splitOfferRecipients<T extends { driverId: string }>(
  matches: T[],
  paidDriverIds: Set<string>,
) {
  const priority: T[] = [];
  const standard: T[] = [];
  for (const match of matches) {
    if (paidDriverIds.has(match.driverId)) priority.push(match);
    else standard.push(match);
  }
  return { priority, standard };
}
