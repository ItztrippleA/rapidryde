import {
  DAY_MS,
  HOUR_MS,
  daysLeft,
  reminderLevel,
  subscriptionWindow,
} from './subscription.math';

describe('subscriptionWindow', () => {
  const now = Date.UTC(2026, 0, 10, 12, 0, 0);

  it('starts a fresh period now when nothing is active', () => {
    expect(subscriptionWindow(now, null, 30)).toEqual({
      startsAt: now,
      expiresAt: now + 30 * DAY_MS,
    });
  });

  it('stacks a renewal onto an unexpired period', () => {
    const current = now + 5 * DAY_MS;
    expect(subscriptionWindow(now, current, 7).expiresAt).toBe(
      current + 7 * DAY_MS,
    );
  });

  it('ignores an expired period instead of extending from the past', () => {
    const stale = now - 20 * DAY_MS;
    expect(subscriptionWindow(now, stale, 1).expiresAt).toBe(now + DAY_MS);
  });
});

describe('countdowns', () => {
  const now = Date.UTC(2026, 0, 10, 12, 0, 0);

  it('rounds a partial day up and never goes negative', () => {
    expect(daysLeft(now + 1, now)).toBe(1);
    expect(daysLeft(now - 1, now)).toBe(0);
  });

  it('picks the most urgent reminder band', () => {
    expect(reminderLevel(now + 30 * 60_000, now)).toBe('1h');
    expect(reminderLevel(now + 20 * HOUR_MS, now)).toBe('24h');
    expect(reminderLevel(now + 2 * DAY_MS, now)).toBe('3d');
    expect(reminderLevel(now + 10 * DAY_MS, now)).toBeNull();
    expect(reminderLevel(now - 1, now)).toBe('expired');
  });
});
