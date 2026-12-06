/** Driver access plans. A driver must hold an active plan to go online. */

export type SubscriptionInterval =
  | 'day'
  | 'week'
  | 'month'
  | 'quarter'
  | 'year';

export type SubscriptionPlan = {
  id: string;
  name: string;
  /** Naira. Paystack is charged in kobo by PaystackService. */
  price: number;
  /** Calendar days added by one payment. */
  days: number;
  interval: SubscriptionInterval;
  perk: string;
  active: boolean;
};

export type DriverSubscriptionStatus =
  | 'active'
  | 'renewed'
  | 'expired'
  | 'cancelled';

export type DriverSubscriptionRecord = {
  id: string;
  driverId: string;
  planId: string;
  planName: string;
  /** Naira paid for this period. Manual grants record the list price. */
  price: number;
  status: DriverSubscriptionStatus;
  /** Purchase time. */
  startedAt: number;
  /** End of access. Renewals stack onto an unexpired period. */
  expiresAt: number;
  paymentRef: string | null;
  paymentMethod: string;
  note: string | null;
  createdAt: number;
  updatedAt: number;
};

/** Admin table row: subscription joined to the driver account. */
export type DriverSubscriptionRow = DriverSubscriptionRecord & {
  driverName: string;
  phone: string;
  publicCode: string | null;
  city: string | null;
};

export type SubscriptionReminderLevel =
  | 'none'
  | '3d'
  | '24h'
  | '1h'
  | 'expired';

/** How a driver pays for dispatch access. */
export type DriverPayMode = 'none' | 'commission' | 'subscription';

export type SubscriptionSnapshot = {
  active: boolean;
  status: 'active' | 'expired' | 'cancelled' | 'none';
  planId: string | null;
  planName: string | null;
  price: number | null;
  startedAt: number | null;
  expiresAt: number | null;
  daysLeft: number;
  hoursLeft: number;
  /** 0 on a paid plan, 10 on pay-as-you-go, 0 when access has lapsed. */
  commissionPercent: number;
  payMode: DriverPayMode;
  reminder: { level: SubscriptionReminderLevel; message: string } | null;
  subscription: {
    id: string;
    status: DriverSubscriptionStatus;
    startedAt: number;
    expiresAt: number;
    paymentMethod: string;
    note: string | null;
  } | null;
};

export type SubscriptionPaymentMeta = {
  purpose: 'driver_subscription';
  driverId: string;
  planId: string;
  planName: string;
  days: number;
  price: number;
  subscriptionId?: string;
};
