/** Full ride session kept for ops, receipts, disputes, and relaunch. */

import type {
  DriverCompensation,
  PendingStopProposal,
  RouteSnapshot,
  TrafficObservation,
  TripCharge,
  WaitingSession,
} from './trip-ops.types';

export type RideStatus =
  | 'searching'
  | 'assigned'
  | 'to_pickup'
  | 'arrived'
  | 'on_trip'
  | 'completed'
  | 'cancelled'
  | 'timeout'
  | 'no_drivers';

export type PaymentMethod = 'cash' | 'wallet' | 'card' | 'transfer';

/** Customer payment state for Paystack-settled rides (card / transfer). */
export type RidePaymentStatus = 'unpaid' | 'pending' | 'paid';

export type RidePaymentSettlement = {
  provider: 'paystack';
  reference: string;
  driverId: string;
  subaccountCode: string;
  subaccountName: string;
  /** Total customer payment in naira. */
  amount: number;
  /** Driver share sent to their Paystack subaccount in naira. */
  driverShare: number;
  /** Platform share kept from the customer payment in naira. */
  platformShare: number;
  /** Promo shortfall credited to the driver wallet by the platform, in naira. */
  promoTopUp: number;
  channel: string | null;
  paystackFee: number | null;
  verifiedAt: number;
  settledAt: number;
};

export type GeoPoint = {
  latitude: number;
  longitude: number;
  at?: number;
  heading?: number;
  accuracyM?: number;
};

export type RideParty = {
  id: string;
  name: string;
  phone: string;
  rating?: number;
  photo?: string;
  vehicle?: string;
  plate?: string;
  colour?: string;
};

export type RideStop = {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
};

export type StatusEvent = {
  status: RideStatus;
  at: number;
  by?: 'customer' | 'driver' | 'system' | 'admin';
  note?: string;
};

export type FareEvent = {
  fare: number;
  quoted: number;
  at: number;
  by: 'customer' | 'driver' | 'system' | 'admin';
  note?: string;
};

export type LocationPing = {
  role: 'driver' | 'customer';
  latitude: number;
  longitude: number;
  at: number;
  heading?: number;
};

export type ChatEvent = {
  id: string;
  from: 'driver' | 'customer' | 'desk';
  kind: 'text' | 'voice';
  text: string;
  audioUrl?: string;
  durationMs?: number;
  at: number;
};

export type RideSession = {
  id: string;
  /** City desk */
  city: string;
  classId: string;
  classLabel: string;
  status: RideStatus;
  payment: PaymentMethod;
  /** Paystack checkout state. Cash and wallet rides stay `unpaid` here. */
  paymentStatus: RidePaymentStatus;
  /** Paystack reference for the active or successful checkout. */
  paymentRef: string | null;
  paidAt: number | null;
  paymentChannel: string | null;
  /** Verified Paystack split details for a paid ride. */
  paymentSettlement: RidePaymentSettlement | null;

  customerId: string;
  customer: RideParty;
  driverId: string | null;
  driver: RideParty | null;

  pickup: RideStop;
  dropoff: RideStop;
  stops: RideStop[];

  /** Planned route metrics at request time */
  plannedKm: number;
  plannedMinutes: number;
  /** Actuals filled as the trip progresses */
  actualKm: number | null;
  actualMinutes: number | null;

  /** Traffic-aware baseline captured at trip start / request. */
  routeBaseline: RouteSnapshot | null;
  /** Passenger-proposed mid-trip stop awaiting fare confirmation. */
  pendingStop: PendingStopProposal | null;
  /** Server-authoritative charge ledger (waiting, detours, etc.). */
  charges: TripCharge[];
  waitingSessions: WaitingSession[];
  trafficObservations: TrafficObservation[];
  compensations: DriverCompensation[];

  quoted: number;
  /** What the customer pays (after promo). */
  fare: number;
  /** Pre-promo fare — driver payout / commission basis. */
  grossFare: number;
  /** Company-funded promo subsidy (grossFare - fare, excluding cancel fees). */
  promoDiscount: number;
  earnings: number;
  commissionPercent: number;
  promoCode: string;

  along: boolean;
  poolId: string;
  seatIndex: number;
  /**
   * Joining an Along cabin that already has riders — driver cannot accept until
   * every listed existing ride has `accepted` in alongApprovals.
   */
  alongJoinPending: boolean;
  alongApprovals: Record<
    string,
    { status: 'pending' | 'accepted' | 'declined'; proposedFare: number }
  >;

  /**
   * Cancelled-trip money hold. Mid-trip dividends stay out of wallets until
   * desk approves (`approved` → ledger settle) or rejects (`rejected` → waive).
   */
  settlementStatus:
    | 'none'
    | 'pending_review'
    | 'approved'
    | 'rejected'
    | 'settled';
  /** Raw cancel reason from the party (before forensic summary). */
  cancelReason: string;
  /**
   * Existing Along rider: a joiner is waiting for this rider to approve the
   * split before the driver may accept them.
   */
  pendingAlongSplit: {
    joiningRideId: string;
    poolId: string;
    proposedFare: number;
    currentFare: number;
    newRiderName: string;
    newRiderKm: number;
    seatIndex: number;
    seatLabel: string;
    seatsTaken: number;
    capacity: number;
    freeSeats: number;
    at: number;
  } | null;

  /** Latest known positions */
  driverLocation: GeoPoint | null;
  customerLocation: GeoPoint | null;

  /** Append-only history */
  statusHistory: StatusEvent[];
  fareHistory: FareEvent[];
  locationTrail: LocationPing[];
  chat: ChatEvent[];

  note: string;
  /** 4-digit code shown to rider + driver at pickup for verbal match. */
  pickupPin: string;
  scheduledAt: number | null;
  startedAt: number;
  assignedAt: number | null;
  arrivedAt: number | null;
  onboardAt: number | null;
  endedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export function makePickupPin() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function emptyParty(id: string, name = '', phone = ''): RideParty {
  return { id, name, phone };
}

export function normalizeRide(
  raw: Partial<RideSession> & {
    pickup?: string | RideStop;
    dropoff?: string | RideStop;
  },
): RideSession {
  const now = Date.now();
  const pickup =
    typeof raw.pickup === 'string'
      ? { id: 'pickup', label: raw.pickup, latitude: 0, longitude: 0 }
      : raw.pickup || { id: 'pickup', label: '', latitude: 0, longitude: 0 };
  const dropoff =
    typeof raw.dropoff === 'string'
      ? { id: 'dropoff', label: raw.dropoff, latitude: 0, longitude: 0 }
      : raw.dropoff || { id: 'dropoff', label: '', latitude: 0, longitude: 0 };

  const legacy = raw as Partial<RideSession> & {
    km?: number;
    minutes?: number;
  };
  return {
    id: raw.id || `ride_${now.toString(36)}`,
    city: raw.city || 'abuja',
    classId: raw.classId || 'ryde',
    classLabel: raw.classLabel || 'Ryde',
    status: (raw.status as RideStatus) || 'searching',
    payment: raw.payment || 'cash',
    paymentStatus: (['unpaid', 'pending', 'paid'] as const).includes(
      raw.paymentStatus as RidePaymentStatus,
    )
      ? (raw.paymentStatus as RidePaymentStatus)
      : 'unpaid',
    paymentRef: raw.paymentRef ?? null,
    paidAt: raw.paidAt ?? null,
    paymentChannel: raw.paymentChannel ?? null,
    paymentSettlement: raw.paymentSettlement ?? null,
    customerId: raw.customerId || '',
    customer: raw.customer || emptyParty(raw.customerId || ''),
    driverId: raw.driverId ?? null,
    driver: raw.driver ?? null,
    pickup,
    dropoff,
    stops: Array.isArray(raw.stops) ? raw.stops : [],
    plannedKm: raw.plannedKm ?? legacy.km ?? 0,
    plannedMinutes: raw.plannedMinutes ?? legacy.minutes ?? 0,
    actualKm: raw.actualKm ?? null,
    actualMinutes: raw.actualMinutes ?? null,
    routeBaseline: raw.routeBaseline ?? null,
    pendingStop: raw.pendingStop ?? null,
    charges: Array.isArray(raw.charges) ? raw.charges : [],
    waitingSessions: Array.isArray(raw.waitingSessions)
      ? raw.waitingSessions
      : [],
    trafficObservations: Array.isArray(raw.trafficObservations)
      ? raw.trafficObservations
      : [],
    compensations: Array.isArray(raw.compensations) ? raw.compensations : [],
    quoted: raw.quoted ?? 0,
    fare: raw.fare ?? 0,
    promoDiscount: Math.max(0, Number(raw.promoDiscount) || 0),
    grossFare:
      Number(raw.grossFare) > 0
        ? Number(raw.grossFare)
        : Math.max(
            0,
            (Number(raw.fare) || 0) + (Number(raw.promoDiscount) || 0),
          ),
    earnings: raw.earnings ?? 0,
    commissionPercent: raw.commissionPercent ?? 10,
    promoCode: raw.promoCode || '',
    along: Boolean(raw.along),
    poolId: raw.poolId || '',
    seatIndex: Number.isFinite(raw.seatIndex) ? Number(raw.seatIndex) : -1,
    alongJoinPending: Boolean(raw.alongJoinPending),
    alongApprovals:
      raw.alongApprovals && typeof raw.alongApprovals === 'object'
        ? (raw.alongApprovals as RideSession['alongApprovals'])
        : {},
    settlementStatus: (['none', 'pending_review', 'approved', 'rejected', 'settled'] as const).includes(
      raw.settlementStatus as RideSession['settlementStatus'],
    )
      ? (raw.settlementStatus as RideSession['settlementStatus'])
      : 'none',
    cancelReason: typeof raw.cancelReason === 'string' ? raw.cancelReason : '',
    pendingAlongSplit:
      raw.pendingAlongSplit &&
      typeof raw.pendingAlongSplit === 'object' &&
      typeof (raw.pendingAlongSplit as { joiningRideId?: string }).joiningRideId ===
        'string'
        ? (raw.pendingAlongSplit as RideSession['pendingAlongSplit'])
        : null,
    driverLocation: raw.driverLocation ?? null,
    customerLocation: raw.customerLocation ?? null,
    statusHistory: Array.isArray(raw.statusHistory)
      ? raw.statusHistory
      : [
          {
            status: (raw.status as RideStatus) || 'searching',
            at: raw.createdAt || now,
            by: 'system',
          },
        ],
    fareHistory: Array.isArray(raw.fareHistory) ? raw.fareHistory : [],
    locationTrail: Array.isArray(raw.locationTrail) ? raw.locationTrail : [],
    chat: Array.isArray(raw.chat) ? raw.chat : [],
    note: raw.note || '',
    pickupPin:
      typeof raw.pickupPin === 'string' && /^\d{4}$/.test(raw.pickupPin)
        ? raw.pickupPin
        : '',
    scheduledAt: raw.scheduledAt ?? null,
    startedAt: raw.startedAt || raw.createdAt || now,
    assignedAt: raw.assignedAt ?? null,
    arrivedAt: raw.arrivedAt ?? null,
    onboardAt: raw.onboardAt ?? null,
    endedAt: raw.endedAt ?? null,
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
  };
}
