import type { SubscriptionPlan } from './subscription.types';

/** Stored in app_kv so the admin desk can change price and length without a deploy. */
export const SUBSCRIPTION_PLANS_KEY = 'driver_subscription_plans';
/** One-time flag: hide all launch plans on existing databases. */
export const SUBSCRIPTION_PLANS_HIDDEN_KEY = 'driver_subscription_plans_hidden_v1';

export const DEFAULT_SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'p_day',
    name: 'Daily',
    price: 2000,
    days: 1,
    interval: 'day',
    perk: 'One day online. No commission on fares.',
    active: false,
  },
  {
    id: 'p_care',
    name: 'Weekly',
    price: 5000,
    days: 7,
    interval: 'week',
    perk: 'Seven days online. No commission on fares.',
    active: false,
  },
  {
    id: 'p_pro',
    name: 'Monthly',
    price: 15000,
    days: 30,
    interval: 'month',
    perk: 'Thirty days online. Best value for full-time drivers.',
    active: false,
  },
  {
    id: 'p_quarter',
    name: 'Quarterly',
    price: 45000,
    days: 90,
    interval: 'quarter',
    perk: 'Ninety days online, paid once a quarter.',
    active: false,
  },
  {
    id: 'p_year',
    name: 'Yearly',
    price: 180000,
    days: 365,
    interval: 'year',
    perk: 'A full year online at the lowest daily rate.',
    active: false,
  },
];

function asPlan(value: unknown): SubscriptionPlan | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  if (!id) return null;
  const price = Number(row.price);
  const days = Number(row.days);
  const interval = row.interval;
  if (!Number.isFinite(price) || price < 0) return null;
  if (!Number.isFinite(days) || days <= 0) return null;
  if (
    interval !== 'day' &&
    interval !== 'week' &&
    interval !== 'month' &&
    interval !== 'quarter' &&
    interval !== 'year'
  ) {
    return null;
  }
  return {
    id,
    name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id,
    price: Math.round(price),
    days: Math.round(days),
    interval,
    perk: typeof row.perk === 'string' ? row.perk : '',
    active: row.active !== false,
  };
}

/**
 * The five launch plans keep their ids; a stored card may change their numbers
 * but cannot remove a plan (a paid period must stay readable). Unknown ids are
 * ignored so a malformed row cannot add a new price point.
 */
export function normalizeSubscriptionPlans(raw: unknown): SubscriptionPlan[] {
  const stored = new Map<string, SubscriptionPlan>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const plan = asPlan(entry);
      if (plan) stored.set(plan.id, plan);
    }
  }
  return DEFAULT_SUBSCRIPTION_PLANS.map((fallback) => {
    const saved = stored.get(fallback.id);
    return saved ? { ...fallback, ...saved, id: fallback.id } : { ...fallback };
  });
}
