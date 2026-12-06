import type { SubscriptionReminderLevel } from './subscription.types';

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

/**
 * A renewal stacks onto an unexpired period. Paying early must never shorten
 * the time already bought.
 */
export function subscriptionWindow(
  now: number,
  currentExpiresAt: number | null | undefined,
  days: number,
) {
  const safeDays = Math.max(1, Math.floor(Number(days) || 0));
  const base =
    currentExpiresAt != null &&
    Number.isFinite(currentExpiresAt) &&
    currentExpiresAt > now
      ? currentExpiresAt
      : now;
  return { startsAt: now, expiresAt: base + safeDays * DAY_MS };
}

/** Whole days remaining, rounded up so "1 day left" appears until it ends. */
export function daysLeft(expiresAt: number, now = Date.now()) {
  return Math.max(0, Math.ceil((expiresAt - now) / DAY_MS));
}

export function hoursLeft(expiresAt: number, now = Date.now()) {
  return Math.max(0, Math.ceil((expiresAt - now) / HOUR_MS));
}

/** The most urgent reminder band for an active period. */
export function reminderLevel(
  expiresAt: number,
  now = Date.now(),
): SubscriptionReminderLevel | null {
  if (expiresAt <= now) return 'expired';
  if (expiresAt - now <= HOUR_MS) return '1h';
  if (expiresAt - now <= DAY_MS) return '24h';
  if (expiresAt - now <= 3 * DAY_MS) return '3d';
  return null;
}

export function reminderOffsetMs(level: SubscriptionReminderLevel | null) {
  if (level === '1h') return HOUR_MS;
  if (level === '24h') return DAY_MS;
  if (level === '3d') return 3 * DAY_MS;
  return 0;
}
