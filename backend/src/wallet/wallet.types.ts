/** Money records. Every balance change is a ledger_entries row. */

export type LedgerKind =
  | 'topup'
  | 'ride_charge'
  | 'driver_earning'
  | 'commission'
  | 'promo_subsidy'
  | 'refund'
  | 'payout'
  | 'adjustment';

export type LedgerDirection = 'credit' | 'debit';
export type LedgerStatus = 'pending' | 'posted' | 'reversed';

export type LedgerEntry = {
  id: string;
  userId: string;
  rideId: string | null;
  kind: LedgerKind;
  direction: LedgerDirection;
  /** Always positive. Direction carries the sign. */
  amount: number;
  status: LedgerStatus;
  idempotencyKey: string;
  meta: Record<string, unknown>;
  createdAt: number;
};

export type WalletAccount = {
  userId: string;
  balance: number;
  currency: string;
  updatedAt: number;
};

export type WalletOverview = {
  balance: number;
  currency: string;
  entries: LedgerEntry[];
};

export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';

export type PaymentRecord = {
  id: string;
  rideId: string | null;
  userId: string;
  method: string;
  provider: string;
  providerRef: string | null;
  amount: number;
  status: PaymentStatus;
  raw: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
};

/** Signed value of an entry — credits add, debits subtract. */
export function signedAmount(entry: Pick<LedgerEntry, 'direction' | 'amount'>) {
  return entry.direction === 'credit' ? entry.amount : -entry.amount;
}
