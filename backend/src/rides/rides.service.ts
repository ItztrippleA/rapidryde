import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DriversService } from '../drivers/drivers.service';
import { alongSeatFare, alongSeatLabel } from '../lib/along-fare';
import { alongDestination, kmBetween } from '../lib/geo';
import { driverServesClass } from '../lib/vehicle-class';
import { PricingService } from '../pricing/pricing.service';
import { PromosService } from '../promos/promos.service';
import { JobsService } from '../queue/jobs.service';
import { RoutingService } from '../routing/routing.service';
import {
  PAID_OFFER_HEADSTART_MS,
  splitOfferRecipients,
} from './offer-priority';
import { makeCharge } from './trip-charges';
import { WaitingService } from './waiting.service';
import { SchedulerService } from '../scheduler/scheduler.service';
import { PgStore } from '../storage/pg-store';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import {
  hasPaystackSubaccount,
  RidePaymentsService,
} from '../wallet/ride-payments.service';
import { CommissionService } from '../wallet/commission.service';
import { RideBus } from './ride-bus';
import {
  makePickupPin,
  normalizeRide,
  type ChatEvent,
  type FareEvent,
  type LocationPing,
  type PaymentMethod,
  type RideSession,
  type RideStatus,
  type RideStop,
  type StatusEvent,
} from './ride.types';

function paymentLabel(
  payment: PaymentMethod | string | undefined,
): 'Cash' | 'Wallet' | 'Card' | 'Transfer' {
  switch (payment) {
    case 'wallet':
      return 'Wallet';
    case 'card':
      return 'Card';
    case 'transfer':
      return 'Transfer';
    default:
      return 'Cash';
  }
}

function vehicleBits(vehicle: Record<string, unknown> | null | undefined) {
  const make = String(vehicle?.make || '').trim();
  const model = String(vehicle?.model || '').trim();
  const colour = String(vehicle?.colour || vehicle?.color || '').trim();
  const plate = String(vehicle?.plate || '').trim();
  const classId = String(vehicle?.classId || vehicle?.class || 'ryde')
    .trim()
    .toLowerCase();
  const label = [make, model].filter(Boolean).join(' ') || 'Car';
  return { label, colour: colour || 'Car', plate, classId };
}

function formatElapsed(ms: number) {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  if (totalMin < 60) return `${totalMin} min`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

function pointLabel(
  point:
    | { latitude?: number | null; longitude?: number | null }
    | null
    | undefined,
) {
  if (
    !point ||
    point.latitude == null ||
    point.longitude == null ||
    !Number.isFinite(point.latitude) ||
    !Number.isFinite(point.longitude)
  ) {
    return null;
  }
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
}

/** Compact cancel forensics for admin trip history / disputes. */
function buildCancelSummary(input: {
  by?: StatusEvent['by'];
  priorStatus: RideStatus;
  reason?: string;
  now: number;
  startedAt: number;
  assignedAt: number | null;
  onboardAt: number | null;
  actualKm: number | null;
  fare: number;
  driverLocation: { latitude: number; longitude: number } | null;
  customerLocation: { latitude: number; longitude: number } | null;
  pickup: RideStop;
  dropoff: RideStop;
}) {
  const intoTripMs = input.onboardAt ? input.now - input.onboardAt : null;
  const afterAssignMs = input.assignedAt ? input.now - input.assignedAt : null;
  const afterRequestMs = input.now - input.startedAt;
  const elapsed =
    intoTripMs != null
      ? `${formatElapsed(intoTripMs)} into trip`
      : afterAssignMs != null
        ? `${formatElapsed(afterAssignMs)} after assign`
        : `${formatElapsed(afterRequestMs)} after request`;
  const loc =
    pointLabel(input.driverLocation) ||
    pointLabel(input.customerLocation) ||
    pointLabel(input.pickup);
  const reason = (input.reason || '').trim() || 'unspecified';
  return [
    `Cancelled by ${input.by || 'system'}`,
    `after ${input.priorStatus}`,
    elapsed,
    input.actualKm != null ? `${input.actualKm} km covered` : null,
    input.fare > 0 ? `fare ₦${Math.round(input.fare)}` : null,
    `reason: ${reason}`,
    loc ? `at ${loc}` : null,
    `pickup ${input.pickup.label}`,
    `dropoff ${input.dropoff.label}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export type CreateRideInput = {
  customerId: string;
  customerName?: string;
  customerPhone?: string;
  pickup: string;
  dropoff: string;
  pickupLat: number;
  pickupLng: number;
  dropLat: number;
  dropLng: number;
  stops?: RideStop[];
  km: number;
  minutes: number;
  classId?: string;
  /** Pickup is an airport terminal — adds the fixed airport fee. */
  airport?: boolean;
  promoCode?: string;
  fareOverride?: number;
  payment?: PaymentMethod;
  note?: string;
  along?: boolean;
  poolId?: string;
  seatIndex?: number;
  scheduledAt?: number | null;
  city?: string;
  customerLocation?: { latitude: number; longitude: number };
  /** Match radius around pickup — drivers farther than this are not offered. */
  radiusKm?: number;
  /** Skip immediate driver fan-out (Along cabin consent still pending). */
  skipDispatch?: boolean;
  alongJoinPending?: boolean;
  alongApprovals?: Record<
    string,
    { status: 'pending' | 'accepted' | 'declined'; proposedFare: number }
  >;
};

/** Pickup labels that name an airport terminal (not an “Airport Road” address). */
function isAirportPickupLabel(pickup: string) {
  const label = String(pickup || '');
  return (
    /\b(international airport|airport terminal)\b/i.test(label) ||
    /nnamdi azikiwe|murtala muhammed/i.test(label)
  );
}

const TRAIL_CAP = 400;
const CHAT_CAP = 200;
/** Referral reward: 6.5% off driver commission for 7 days per qualified rider. */
const REFERRAL_DISCOUNT_PERCENT = 6.5;

@Injectable()
export class RidesService {
  private readonly log = new Logger(RidesService.name);
  /** driverId → rideIds they declined — skip re-offer until a new ride is placed. */
  private readonly declinedByDriver = new Map<string, Set<string>>();
  /** One delayed second wave per ride, so repeat dispatch calls do not stack. */
  private readonly priorityWindows = new Map<string, ReturnType<typeof setTimeout>>();
  /** One delayed catch-up per driver who comes online inside an offer window. */
  private readonly delayedCatchUps = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly store: PgStore,
    private readonly pricing: PricingService,
    private readonly promos: PromosService,
    private readonly jobs: JobsService,
    private readonly drivers: DriversService,
    private readonly subscriptions: SubscriptionsService,
    private readonly scheduler: SchedulerService,
    private readonly routing: RoutingService,
    private readonly waiting: WaitingService,
    private readonly ridePayments: RidePaymentsService,
    private readonly commission: CommissionService,
    private readonly bus: RideBus,
  ) {}

  /** Record a driver decline so this ride id is not pushed to them again. */
  async noteDriverDecline(driverId: string, rideId: string) {
    const id = rideId.trim();
    const driver = driverId.trim();
    if (!id || !driver) return { ok: false as const };
    let set = this.declinedByDriver.get(driver);
    if (!set) {
      set = new Set();
      this.declinedByDriver.set(driver, set);
    }
    set.add(id);
    await this.store.noteRideDecline(driver, id);
    this.log.debug(`driver ${driver} declined ${id}`);
    return { ok: true as const, rideId: id };
  }

  private async driverDeclined(driverId: string, rideId: string) {
    if (this.declinedByDriver.get(driverId)?.has(rideId)) return true;
    const stored = await this.store.driverDeclinedRide(driverId, rideId);
    if (stored) {
      let set = this.declinedByDriver.get(driverId);
      if (!set) {
        set = new Set();
        this.declinedByDriver.set(driverId, set);
      }
      set.add(rideId);
    }
    return stored;
  }

  async create(input: CreateRideInput) {
    const waypoints = (input.stops || []).map((stop) => ({
      latitude: stop.latitude,
      longitude: stop.longitude,
    }));
    const routed = await this.routing.route(
      { latitude: input.pickupLat, longitude: input.pickupLng },
      { latitude: input.dropLat, longitude: input.dropLng },
      waypoints,
      'TRAFFIC_AWARE',
    );
    const km = routed.km || input.km;
    const minutes = routed.minutes || input.minutes;

    const factors = await this.pricing.getFactors();
    const promoCode = (input.promoCode || '').trim().toUpperCase();
    if (promoCode) {
      await this.promos.assertCustomerEligible(promoCode, input.customerId);
    }
    const quote = await this.pricing.quote({
      km,
      minutes,
      classId: input.classId,
      airport: input.airport === true || isAirportPickupLabel(input.pickup),
      promoCode: promoCode || undefined,
      customerId: input.customerId,
      pickup: { latitude: input.pickupLat, longitude: input.pickupLng },
      dropoff: { latitude: input.dropLat, longitude: input.dropLng },
      // Confirmed request: remember this price for the same-route rule.
      remember: km <= RidesService.DRIVER_BID_KM,
    });
    /** Long trips: no customer estimate — drivers set the fare as a bid. */
    const openBid = Number(km) > RidesService.DRIVER_BID_KM;
    const promoDiscount = openBid
      ? 0
      : Math.max(0, Math.round(Number(quote.discount) || 0));
    const grossBeforeOverride =
      Number(quote.grossFare) > 0
        ? Math.round(quote.grossFare)
        : Math.round(quote.fare + promoDiscount);
    // fareOverride replaces the customer-facing quote (rare desk path).
    // Open-bid trips ignore client fareOverride so an estimate never leaks in.
    const customerBase = openBid
      ? 0
      : input.fareOverride && input.fareOverride > 0
        ? input.fareOverride
        : quote.fare;
    const grossFare = openBid
      ? 0
      : input.fareOverride && input.fareOverride > 0
        ? input.fareOverride
        : grossBeforeOverride;
    const pendingCancel = await this.store.consumePendingCancelFee(
      input.customerId,
    );
    const cancelFee = Math.max(0, Math.round(pendingCancel.amount));
    const fare = customerBase + cancelFee;
    const commissionPercent = factors.commissionPercent;
    // Driver is paid on gross (pre-promo); company funds the discount.
    const earnings = openBid
      ? 0
      : Math.round((grossFare + cancelFee) * (1 - commissionPercent / 100));
    const classId = input.classId || 'ryde';
    const classLabel =
      factors.classes.find((item) => item.id === classId)?.label || classId;
    const now = Date.now();
    const user = await this.store.findUserById(input.customerId);
    const charges = openBid
      ? []
      : [
          makeCharge({
            kind: 'base',
            amount: customerBase,
            idempotencyKey: `base_${now.toString(36)}`,
            note: promoDiscount
              ? `Initial quote after ${promoCode} (−₦${promoDiscount})`
              : 'Initial quote',
            at: now,
          }),
        ];
    if (!openBid && promoDiscount > 0) {
      charges.push(
        makeCharge({
          kind: 'promo',
          amount: -promoDiscount,
          idempotencyKey: `promo_${now.toString(36)}`,
          note: `Company-funded promo ${promoCode}`,
          at: now,
          meta: { promoCode, grossFare: String(grossFare) },
        }),
      );
    }
    if (cancelFee > 0) {
      charges.push(
        makeCharge({
          kind: 'cancellation',
          amount: cancelFee,
          idempotencyKey: `cancel_fee_${now.toString(36)}`,
          note: 'Prior cancellation fee',
          at: now,
          meta: {
            priorRides: pendingCancel.items.map((item) => item.rideId).join(','),
          },
        }),
      );
    }

    const ride = normalizeRide({
      id: `ride_${now.toString(36)}`,
      city: input.city || 'abuja',
      classId,
      classLabel,
      status: 'searching',
      payment: input.payment || 'cash',
      customerId: input.customerId,
      customer: {
        id: input.customerId,
        name: input.customerName || user?.name || 'Rider',
        phone: input.customerPhone || user?.phone || '',
      },
      driverId: null,
      driver: null,
      pickup: {
        id: 'pickup',
        label: input.pickup,
        latitude: input.pickupLat,
        longitude: input.pickupLng,
      },
      dropoff: {
        id: 'dropoff',
        label: input.dropoff,
        latitude: input.dropLat,
        longitude: input.dropLng,
      },
      stops: input.stops || [],
      plannedKm: km,
      plannedMinutes: minutes,
      routeBaseline: {
        km: routed.km,
        staticMinutes: routed.staticMinutes,
        trafficMinutes: routed.trafficMinutes,
        trafficDelaySec: routed.trafficDelaySec,
        delayPercentage: routed.delayPercentage,
        isTrafficHeavy: routed.isTrafficHeavy,
        source: routed.source,
        computedAt: routed.computedAt,
      },
      charges,
      quoted: openBid ? 0 : quote.fare,
      fare,
      grossFare: grossFare + cancelFee,
      promoDiscount,
      earnings,
      commissionPercent,
      promoCode: openBid ? '' : promoCode || '',
      along: Boolean(input.along) || classId === 'along',
      poolId: input.poolId || '',
      seatIndex: input.seatIndex ?? -1,
      alongJoinPending: Boolean(input.alongJoinPending),
      alongApprovals: input.alongApprovals || {},
      settlementStatus: 'none' as const,
      cancelReason: '',
      pendingAlongSplit: null,
      customerLocation: input.customerLocation
        ? { ...input.customerLocation, at: now }
        : { latitude: input.pickupLat, longitude: input.pickupLng, at: now },
      statusHistory: [
        {
          status: 'searching',
          at: now,
          by: 'customer',
          note: input.alongJoinPending
            ? 'Along join · waiting for cabin rider approval'
            : openBid
              ? `Ride requested · open bid (>${RidesService.DRIVER_BID_KM} km)`
              : 'Ride requested',
        },
      ],
      fareHistory: openBid
        ? [
            {
              fare,
              quoted: 0,
              at: now,
              by: 'customer',
              note:
                cancelFee > 0
                  ? 'Open bid · prior cancel fee only'
                  : 'Open bid · awaiting driver price',
            },
          ]
        : [
            {
              fare,
              quoted: quote.fare,
              at: now,
              by: 'customer',
              note:
                cancelFee > 0
                  ? `Initial quote + ₦${cancelFee} prior cancel fee`
                  : 'Initial quote',
            },
          ],
      note: input.note || '',
      pickupPin: makePickupPin(),
      scheduledAt: input.scheduledAt ?? null,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await this.store.upsertRide(ride);

    if (ride.scheduledAt && ride.scheduledAt > Date.now()) {
      void this.scheduler.scheduleRideReminders(ride.id, ride.scheduledAt, [
        ride.customerId,
      ]);
    } else if (!input.skipDispatch && !ride.alongJoinPending) {
      const radiusKm = Math.max(1, Math.min(40, Number(input.radiusKm) || 6));
      void this.jobs.enqueue('dispatch.match', {
        rideId: ride.id,
        pickupLat: input.pickupLat,
        pickupLng: input.pickupLng,
        radiusKm,
      });
      // Fan out immediately — memory/redis jobs can lag a few seconds.
      void this.dispatchOffers(ride.id, { radiusKm });
    } else if (ride.alongJoinPending) {
      this.bus.toUser(ride.customerId, 'along:join:waiting', {
        rideId: ride.id,
        poolId: ride.poolId,
      });
      this.bus.toRide(ride.id, 'along:join:waiting', {
        rideId: ride.id,
        poolId: ride.poolId,
      });
    }
    void this.jobs.enqueue('analytics.track', {
      name: 'ride_requested',
      props: { rideId: ride.id, fare, classId, customerId: input.customerId },
    });

    return { ride, quote, traffic: routed };
  }

  /**
   * Drivers already on a trip only see another offer when:
   * - Along is on and the new drop is the same / around / along the way to their
   *   current trip destination, or
   * - they are within 1 km of their current trip dropoff (about to finish).
   */
  private async onTripOfferAllowed(
    driver: {
      status?: string;
      alongEnabled?: boolean;
      latitude?: number | null;
      longitude?: number | null;
      activeRideId?: string | null;
    },
    candidateDrop: { latitude: number; longitude: number },
  ): Promise<boolean> {
    const status = String(driver.status || '');
    if (status === 'available') return true;
    if (status !== 'on_trip' && status !== 'busy') return false;
    if (
      driver.latitude == null ||
      driver.longitude == null ||
      !Number.isFinite(driver.latitude) ||
      !Number.isFinite(driver.longitude)
    ) {
      return false;
    }
    const activeId = String(driver.activeRideId || '').trim();
    if (!activeId) return false;
    let active: Awaited<ReturnType<RidesService['get']>>;
    try {
      active = await this.get(activeId);
    } catch {
      return false;
    }
    if (!active?.dropoff) return false;
    const here = {
      latitude: driver.latitude,
      longitude: driver.longitude,
    };
    const currentDrop = {
      latitude: active.dropoff.latitude,
      longitude: active.dropoff.longitude,
    };
    if (kmBetween(here, currentDrop) <= 1) return true;
    if (!driver.alongEnabled) return false;
    return alongDestination(here, candidateDrop, currentDrop, {
      nearKm: 3,
      corridorKm: 3,
    });
  }

  /**
   * Match available online drivers near pickup and emit `ride:offer` / `ride:driver`.
   */
  async dispatchOffers(
    rideId: string,
    opts?: { radiusKm?: number; driverPriced?: boolean },
  ) {
    const ride = await this.get(rideId);
    if (ride.status !== 'searching') {
      return { offered: 0, reason: 'not_searching' as const };
    }
    if (ride.alongJoinPending) {
      return { offered: 0, reason: 'cabin_pending' as const };
    }
    const radiusKm = Math.max(1, Number(opts?.radiusKm) || 6);
    const pickup = {
      latitude: ride.pickup.latitude,
      longitude: ride.pickup.longitude,
    };
    const drop = {
      latitude: ride.dropoff.latitude,
      longitude: ride.dropoff.longitude,
    };

    let live = await this.store.listLiveDrivers({
      city: ride.city || undefined,
      onlineOnly: true,
    });
    if (live.length === 0 && ride.city) {
      live = await this.store.listLiveDrivers({ onlineOnly: true });
    }

    const available = live.filter(
      (driver) =>
        (driver.status === 'available' ||
          driver.status === 'on_trip' ||
          driver.status === 'busy') &&
        driver.latitude != null &&
        driver.longitude != null &&
        Number.isFinite(driver.latitude) &&
        Number.isFinite(driver.longitude),
    );

    type Match = {
      driverId: string;
      name: string;
      phone: string;
      latitude: number;
      longitude: number;
      km: number;
      onWay: boolean;
      vehicleLabel: string;
      colour: string;
      plate: string;
      photo?: string;
    };

    const isAlong = Boolean(ride.along) || ride.classId === 'along';
    const matches: Match[] = [];
    let nearestKm: number | null = null;
    let nearestId: string | null = null;
    for (const driver of available) {
      if (await this.driverDeclined(driver.driverId, rideId)) continue;
      // Along shared rides only go to drivers who opted into Along.
      // Along-on drivers still receive normal private Rydes.
      if (isAlong && !driver.alongEnabled) continue;
      if (!(await this.onTripOfferAllowed(driver, drop))) continue;
      const km = kmBetween(
        { latitude: driver.latitude!, longitude: driver.longitude! },
        pickup,
      );
      if (nearestKm == null || km < nearestKm) {
        nearestKm = km;
        nearestId = driver.driverId;
      }
      const driverRadius = Number(
        driver.effectiveRadiusKm ?? driver.maxDispatchRadiusKm ?? 10,
      );
      if (km > radiusKm + 0.05) continue;
      if (km > driverRadius + 0.05) continue;

      // Destination is a preference, not a hard gate — normal Rydes still match.
      const destOn = Boolean(driver.destinationEnabled);
      const destReady =
        destOn &&
        driver.destinationLat != null &&
        driver.destinationLng != null &&
        Number.isFinite(driver.destinationLat) &&
        Number.isFinite(driver.destinationLng);
      const onWay = destReady
        ? alongDestination(
            {
              latitude: driver.latitude!,
              longitude: driver.longitude!,
            },
            drop,
            {
              latitude: driver.destinationLat!,
              longitude: driver.destinationLng!,
            },
            { nearKm: Number(driver.destinationRadiusKm ?? 8) },
          )
        : true;

      // Destination is a gate: a trip heading away from the driver's destination
      // is never offered, even when it is inside their range.
      if (destReady && !onWay) continue;

      const app = await this.store.getDriverApplication(driver.driverId);
      if (
        (ride.payment === 'card' || ride.payment === 'transfer') &&
        !hasPaystackSubaccount(app?.bank)
      ) {
        continue;
      }
      const bits = vehicleBits(app?.vehicle);
      if (!driverServesClass(bits.classId, ride.classId)) continue;
      const photo = String(
        (app?.profile as { photoUrl?: string } | undefined)?.photoUrl || '',
      ).trim();
      matches.push({
        driverId: driver.driverId,
        name: driver.name || 'Driver',
        phone: driver.phone || '',
        latitude: driver.latitude!,
        longitude: driver.longitude!,
        km: Math.round(km * 10) / 10,
        onWay,
        vehicleLabel: bits.label,
        colour: bits.colour,
        plate: bits.plate,
        photo: photo || undefined,
      });
    }

    // Prefer drivers whose destination aligns with the drop, then nearest.
    matches.sort((a, b) => {
      if (a.onWay !== b.onWay) return a.onWay ? -1 : 1;
      return a.km - b.km;
    });
    const top = matches.slice(0, 12);

    if (top.length === 0) {
      this.log.debug(
        `dispatch ${rideId}: no drivers within ${radiusKm}km (live=${live.length} available=${available.length} nearest=${
          nearestKm != null ? `${nearestKm.toFixed(1)}km` : 'n/a'
        }${nearestId ? ` ${nearestId}` : ''} pickup=${pickup.latitude.toFixed(5)},${pickup.longitude.toFixed(5)})`,
      );
      this.bus.toRide(rideId, 'ride:none', { id: rideId });
      this.bus.toUser(ride.customerId, 'ride:none', { id: rideId });
      return { offered: 0, reason: 'none_nearby' as const };
    }

    const pay = paymentLabel(ride.payment);
    const paid = await this.subscriptions.paidDriverIds(
      top.map((match) => match.driverId),
    );
    const { priority, standard } = splitOfferRecipients(top, paid);

    const sendOffer = (match: Match, expiresAt: number) => {
      const pickupMin = Math.max(1, Math.round((match.km / 25) * 60));
      this.bus.toDriver(match.driverId, 'ride:offer', {
        id: ride.id,
        passenger: ride.customer.name || 'Rider',
        rating: 4.9,
        pickup: ride.pickup.label,
        dropoff: ride.dropoff.label,
        pickupLat: ride.pickup.latitude,
        pickupLng: ride.pickup.longitude,
        dropLat: ride.dropoff.latitude,
        dropLng: ride.dropoff.longitude,
        pickupKm: match.km,
        pickupMin,
        tripKm: ride.plannedKm,
        tripMin: ride.plannedMinutes,
        fare: ride.fare,
        earnings: ride.earnings,
        quotedFare: ride.quoted,
        payment: pay,
        note: ride.note || '',
        expiresAt,
        fareTalk: opts?.driverPriced || this.requiresDriverBid(ride)
          ? 'waiting'
          : 'agreed',
        needsDriverBid: this.requiresDriverBid(ride),
        classId: ride.classId || 'ryde',
        classLabel: ride.classLabel || 'Ryde',
        along: Boolean(ride.along) || ride.classId === 'along',
      });
      // Do not emit ride:driver yet — customer only sees a bid after the driver
      // adjusts fare (ride:bid) or accepts (assign → ride:driver).
    };

    for (const match of priority) {
      sendOffer(match, Date.now() + 45_000);
    }

    if (standard.length > 0) {
      if (priority.length === 0) {
        const expiresAt = Date.now() + 45_000;
        for (const match of standard) sendOffer(match, expiresAt);
      } else {
        // Paid plans get a clean five-second window. The ride is re-read before
        // the second wave, so an accepted or cancelled trip is never re-offered.
        this.scheduleStandardOffers(ride.id, () => {
          const expiresAt = Date.now() + 45_000;
          for (const match of standard) sendOffer(match, expiresAt);
        });
      }
    }

    this.log.log(
      `dispatch ${rideId}: paid=${priority.length} standard=${standard.length}` +
        (priority.length && standard.length
          ? ` standard in ${PAID_OFFER_HEADSTART_MS / 1000}s`
          : '') +
        ` within ${radiusKm}km class=${ride.classId || 'ryde'}`,
    );
    return { offered: top.length, reason: 'ok' as const };
  }

  private scheduleStandardOffers(rideId: string, send: () => void) {
    if (this.priorityWindows.has(rideId)) return;
    const timer = setTimeout(() => {
      this.priorityWindows.delete(rideId);
      void this.get(rideId)
        .then((current) => {
          if (
            current.status === 'searching' &&
            !current.driverId &&
            !current.alongJoinPending
          ) {
            send();
          }
        })
        .catch(() => undefined);
    }, PAID_OFFER_HEADSTART_MS);
    timer.unref?.();
    this.priorityWindows.set(rideId, timer);
  }

  private scheduleCommissionCatchUp(
    driverId: string,
    opts?: { radiusKm?: number },
  ) {
    if (this.delayedCatchUps.has(driverId)) return;
    const timer = setTimeout(() => {
      this.delayedCatchUps.delete(driverId);
      void this.offerOpenRidesToDriver(driverId, opts);
    }, PAID_OFFER_HEADSTART_MS);
    timer.unref?.();
    this.delayedCatchUps.set(driverId, timer);
  }

  /**
   * When a driver connects / goes online after dispatch already ran into an empty
   * socket room, push any searching rides near them as ride:offer.
   */
  async offerOpenRidesToDriver(
    driverId: string,
    opts?: { radiusKm?: number },
  ) {
    const presence = await this.drivers.me(driverId);
    if (
      !presence.online ||
      presence.latitude == null ||
      presence.longitude == null ||
      !Number.isFinite(presence.latitude) ||
      !Number.isFinite(presence.longitude)
    ) {
      return { offered: 0, reason: 'offline_or_no_coords' as const };
    }
    const here = {
      latitude: presence.latitude,
      longitude: presence.longitude,
    };
    const driverRadius = Number(
      presence.effectiveRadiusKm ?? presence.maxDispatchRadiusKm ?? 10,
    );
    const radiusKm = Math.max(
      1,
      Math.min(40, Number(opts?.radiusKm) || Math.max(driverRadius, 6)),
    );
    const rides = await this.store.listRides({
      status: 'searching',
      limit: 40,
    });
    // A pay-as-you-go driver who comes online during the paid window waits for
    // it to close instead of jumping the queue through the catch-up path.
    const paid = (await this.subscriptions.paidDriverIds([driverId])).has(
      driverId,
    );
    if (!paid) {
      const now = Date.now();
      const inWindow = rides.some(
        (ride) =>
          now - Number(ride.createdAt || 0) <
          PAID_OFFER_HEADSTART_MS,
      );
      if (inWindow) {
        this.scheduleCommissionCatchUp(driverId, opts);
        return { offered: 0, reason: 'priority_window' as const };
      }
    }
    let offered = 0;
    const expiresAt = Date.now() + 45_000;
    const declinedIds = new Set(await this.store.declinedRideIdsForDriver(driverId));
    for (const id of declinedIds) {
      let set = this.declinedByDriver.get(driverId);
      if (!set) {
        set = new Set();
        this.declinedByDriver.set(driverId, set);
      }
      set.add(id);
    }
    const alongOn = Boolean(presence.alongEnabled);
    const driverApp = await this.store.getDriverApplication(driverId);
    const driverClassId = vehicleBits(driverApp?.vehicle).classId;
    const driverHasPayout = hasPaystackSubaccount(driverApp?.bank);
    type CatchUp = {
      ride: (typeof rides)[number];
      rideAlong: boolean;
      km: number;
      onWay: boolean;
      pickupMin: number;
    };
    const catchUps: CatchUp[] = [];
    for (const ride of rides) {
      if (declinedIds.has(ride.id) || this.declinedByDriver.get(driverId)?.has(ride.id)) continue;
      if (ride.alongJoinPending) continue;
      const rideAlong = Boolean(ride.along) || ride.classId === 'along';
      // Along-on still receives normal private Rydes; only Along rides need the opt-in.
      if (rideAlong && !alongOn) continue;
      if (
        (ride.payment === 'card' || ride.payment === 'transfer') &&
        !driverHasPayout
      ) {
        continue;
      }
      if (!driverServesClass(driverClassId, ride.classId)) continue;
      const pickup = {
        latitude: ride.pickup.latitude,
        longitude: ride.pickup.longitude,
      };
      const km = kmBetween(here, pickup);
      if (km > radiusKm + 0.05) continue;
      if (km > driverRadius + 0.05) continue;

      const destOn = Boolean(presence.destinationEnabled);
      const destReady =
        destOn &&
        presence.destinationLat != null &&
        presence.destinationLng != null &&
        Number.isFinite(presence.destinationLat) &&
        Number.isFinite(presence.destinationLng);
      const drop = {
        latitude: ride.dropoff.latitude,
        longitude: ride.dropoff.longitude,
      };
      if (!(await this.onTripOfferAllowed(presence, drop))) continue;
      const onWay = destReady
        ? alongDestination(
            here,
            drop,
            {
              latitude: presence.destinationLat!,
              longitude: presence.destinationLng!,
            },
            { nearKm: Number(presence.destinationRadiusKm ?? 8) },
          )
        : true;

      if (destReady && !onWay) continue;

      catchUps.push({
        ride,
        rideAlong,
        km,
        onWay,
        pickupMin: Math.max(1, Math.round((km / 25) * 60)),
      });
    }
    catchUps.sort((a, b) => {
      if (a.onWay !== b.onWay) return a.onWay ? -1 : 1;
      return a.km - b.km;
    });

    for (const row of catchUps) {
      const { ride, rideAlong, km, pickupMin } = row;
      this.bus.toDriver(driverId, 'ride:offer', {
        id: ride.id,
        passenger: ride.customer.name || 'Rider',
        rating: 4.9,
        pickup: ride.pickup.label,
        dropoff: ride.dropoff.label,
        pickupLat: ride.pickup.latitude,
        pickupLng: ride.pickup.longitude,
        dropLat: ride.dropoff.latitude,
        dropLng: ride.dropoff.longitude,
        pickupKm: Math.round(km * 10) / 10,
        pickupMin,
        tripKm: ride.plannedKm,
        tripMin: ride.plannedMinutes,
        fare: ride.fare,
        earnings: ride.earnings,
        quotedFare: ride.quoted,
        payment: paymentLabel(ride.payment),
        note: ride.note || '',
        expiresAt,
        fareTalk: this.requiresDriverBid(ride) ? ('waiting' as const) : ('agreed' as const),
        needsDriverBid: this.requiresDriverBid(ride),
        classId: ride.classId || 'ryde',
        classLabel: ride.classLabel || 'Ryde',
        along: rideAlong,
      });

      // Offer to driver only — customer waits for accept or fare bid.
      offered += 1;
    }
    if (offered > 0) {
      this.log.log(
        `catch-up ${driverId}: offered ${offered} open ride(s) within ${radiusKm}km`,
      );
    }
    return { offered, reason: offered ? ('ok' as const) : ('none_nearby' as const) };
  }

  /** HTTP poll mirror of open offers near this driver (socket-miss fallback). */
  async pendingOffersForDriver(driverId: string) {
    const presence = await this.drivers.me(driverId);
    if (
      presence.latitude == null ||
      presence.longitude == null ||
      !Number.isFinite(presence.latitude) ||
      !Number.isFinite(presence.longitude)
    ) {
      return [] as const;
    }
    const here = {
      latitude: presence.latitude,
      longitude: presence.longitude,
    };
    const driverRadius = Number(
      presence.effectiveRadiusKm ?? presence.maxDispatchRadiusKm ?? 10,
    );
    const radiusKm = Math.max(driverRadius, 6);
    const rides = await this.store.listRides({
      status: 'searching',
      limit: 40,
    });
    const paid = (await this.subscriptions.paidDriverIds([driverId])).has(
      driverId,
    );
    const expiresAt = Date.now() + 45_000;
    const declinedIds = new Set(await this.store.declinedRideIdsForDriver(driverId));
    for (const id of declinedIds) {
      let set = this.declinedByDriver.get(driverId);
      if (!set) {
        set = new Set();
        this.declinedByDriver.set(driverId, set);
      }
      set.add(id);
    }
    const alongOn = Boolean(presence.alongEnabled);
    const destOn = Boolean(presence.destinationEnabled);
    const destReady =
      destOn &&
      presence.destinationLat != null &&
      presence.destinationLng != null &&
      Number.isFinite(presence.destinationLat) &&
      Number.isFinite(presence.destinationLng);
    const driverApp = await this.store.getDriverApplication(driverId);
    const driverClassId = vehicleBits(driverApp?.vehicle).classId;
    const driverHasPayout = hasPaystackSubaccount(driverApp?.bank);
    const rows: Array<{
      id: string;
      passenger: string;
      rating: number;
      pickup: string;
      dropoff: string;
      pickupLat: number;
      pickupLng: number;
      dropLat: number;
      dropLng: number;
      pickupKm: number;
      pickupMin: number;
      tripKm: number;
      tripMin: number;
      fare: number;
      earnings: number;
      quotedFare: number;
      payment: string;
      note: string;
      expiresAt: number;
      fareTalk: 'waiting' | 'agreed';
      needsDriverBid: boolean;
      classId: string;
      classLabel: string;
      along: boolean;
      onWay: boolean;
    }> = [];
    for (const ride of rides) {
      if (declinedIds.has(ride.id)) continue;
      if (ride.alongJoinPending) continue;
      // The socket fan-out holds this ride for the paid head start; the poll
      // fallback must not leak it early either.
      if (
        !paid &&
        Date.now() - Number(ride.createdAt || 0) <
          PAID_OFFER_HEADSTART_MS
      ) {
        continue;
      }
      const rideAlong = Boolean(ride.along) || ride.classId === 'along';
      // Along-on still receives normal private Rydes.
      if (rideAlong && !alongOn) continue;
      if (
        (ride.payment === 'card' || ride.payment === 'transfer') &&
        !driverHasPayout
      ) {
        continue;
      }
      if (!driverServesClass(driverClassId, ride.classId)) continue;
      const km = kmBetween(here, {
        latitude: ride.pickup.latitude,
        longitude: ride.pickup.longitude,
      });
      if (km > radiusKm + 0.05) continue;
      const drop = {
        latitude: ride.dropoff.latitude,
        longitude: ride.dropoff.longitude,
      };
      if (!(await this.onTripOfferAllowed(presence, drop))) continue;
      const onWay = destReady
        ? alongDestination(
            here,
            drop,
            {
              latitude: presence.destinationLat!,
              longitude: presence.destinationLng!,
            },
            { nearKm: Number(presence.destinationRadiusKm ?? 8) },
          )
        : true;
      if (destReady && !onWay) continue;
      const pickupMin = Math.max(1, Math.round((km / 25) * 60));
      rows.push({
        id: ride.id,
        passenger: ride.customer.name || 'Rider',
        rating: 4.9,
        pickup: ride.pickup.label,
        dropoff: ride.dropoff.label,
        pickupLat: ride.pickup.latitude,
        pickupLng: ride.pickup.longitude,
        dropLat: ride.dropoff.latitude,
        dropLng: ride.dropoff.longitude,
        pickupKm: Math.round(km * 10) / 10,
        pickupMin,
        tripKm: ride.plannedKm,
        tripMin: ride.plannedMinutes,
        fare: ride.fare,
        earnings: ride.earnings,
        quotedFare: ride.quoted,
        payment: paymentLabel(ride.payment),
        note: ride.note || '',
        expiresAt,
        fareTalk: this.requiresDriverBid(ride) ? 'waiting' : 'agreed',
        needsDriverBid: this.requiresDriverBid(ride),
        classId: ride.classId || 'ryde',
        classLabel: ride.classLabel || 'Ryde',
        along: rideAlong,
        onWay,
      });
    }
    return rows
      .sort((a, b) => {
        if (a.onWay !== b.onWay) return a.onWay ? -1 : 1;
        return a.pickupKm - b.pickupKm;
      })
      .slice(0, 7)
      .map(({ onWay: _onWay, ...offer }) => offer);
  }

  /** Open or join an Along / batch pool */
  async createOrJoinPool(
    input: CreateRideInput & { customerId: string; joinPoolId?: string },
  ) {
    const prefs = await this.store.getCustomerRidePrefs(input.customerId);
    if (!prefs.alongEnabled) {
      throw new BadRequestException(
        'Turn on Along in the app to share a ride with others.',
      );
    }
    // An explicit poolId / joinPoolId means "join this open car"; neither means
    // "open a new Along cabin".
    const wantedPoolId = input.joinPoolId || input.poolId;
    let pool = wantedPoolId ? await this.store.getPool(wantedPoolId) : null;
    if (wantedPoolId && !pool) {
      throw new BadRequestException('Pool not available');
    }
    if (pool && pool.status !== 'open') {
      throw new BadRequestException('Pool not available');
    }
    if (!pool) {
      const now = Date.now();
      pool = await this.store.upsertPool({
        id: `pool_${now.toString(36)}`,
        city: input.city || 'abuja',
        classId: input.classId || 'along',
        status: 'open',
        capacity: 3,
        seatsTaken: 0,
        pickupLabel: input.pickup,
        dropoffLabel: input.dropoff,
        pickupLat: input.pickupLat,
        pickupLng: input.pickupLng,
        dropLat: input.dropLat,
        dropLng: input.dropLng,
        rideIds: [],
        scheduledAt: input.scheduledAt ?? undefined,
        createdAt: now,
        updatedAt: now,
      });
    }
    const openPool = pool;
    if (!openPool) throw new BadRequestException('Pool not available');

    const openStatuses = new Set([
      'searching',
      'assigned',
      'to_pickup',
      'arrived',
      'on_trip',
    ]);
    const existingRides = (
      await Promise.all(
        (openPool.rideIds || []).map((id) =>
          this.store.getRide(id).catch(() => null),
        ),
      )
    ).filter(
      (row): row is NonNullable<Awaited<ReturnType<PgStore['getRide']>>> =>
        Boolean(row && openStatuses.has(String(row.status))),
    );
    // Another rider is already in the cabin — they must approve the split before
    // this join is offered to a driver.
    const needsCabinOk = existingRides.length > 0;

    // Claim the seat before creating the ride, so the last seat cannot be sold twice.
    const seat = await this.store.claimPoolSeat(openPool.id);
    if (!seat) throw new BadRequestException('Pool is full');

    // Honour the rider's pick only when that seat is actually free — after a
    // cancellation the seat count no longer maps 1:1 to indices.
    const capacity = Math.max(1, Number(openPool.capacity) || 3);
    const usedIndices = new Set(
      existingRides
        .map((row) => Number(row.seatIndex))
        .filter((index) => Number.isInteger(index) && index >= 0),
    );
    const requested = Number(input.seatIndex);
    const fallbackSeat = Array.from({ length: capacity }, (_, index) => index).find(
      (index) => !usedIndices.has(index),
    );
    const seatIndex =
      Number.isInteger(requested) &&
      requested >= 0 &&
      requested < capacity &&
      !usedIndices.has(requested)
        ? requested
        : (fallbackSeat ?? Math.max(0, Number(seat.seatsTaken) - 1));

    const alongApprovals = needsCabinOk
      ? Object.fromEntries(
          existingRides.map((row) => [
            row.id,
            { status: 'pending' as const, proposedFare: 0 },
          ]),
        )
      : undefined;

    let created;
    try {
      created = await this.create({
        ...input,
        along: true,
        poolId: openPool.id,
        classId: input.classId || 'along',
        seatIndex,
        skipDispatch: needsCabinOk,
        alongJoinPending: needsCabinOk,
        alongApprovals,
      });
    } catch (error) {
      await this.store.releasePoolSeat(openPool.id);
      throw error;
    }
    await this.store.appendRideToPool(openPool.id, created.ride.id);
    // Keep the cabin tied to the driver already running this Along.
    const poolDriverId =
      openPool.driverId ||
      existingRides.find((row) => row.driverId)?.driverId ||
      null;
    if (poolDriverId && poolDriverId !== openPool.driverId) {
      const fresh = await this.store.getPool(openPool.id);
      if (fresh) {
        await this.store.upsertPool({
          id: fresh.id,
          city: fresh.city,
          classId: fresh.classId,
          status: fresh.status,
          driverId: poolDriverId,
          capacity: fresh.capacity,
          seatsTaken: fresh.seatsTaken,
          pickupLabel: fresh.pickupLabel,
          dropoffLabel: fresh.dropoffLabel,
          pickupLat: fresh.pickupLat ?? undefined,
          pickupLng: fresh.pickupLng ?? undefined,
          dropLat: fresh.dropLat ?? undefined,
          dropLng: fresh.dropLng ?? undefined,
          rideIds: fresh.rideIds,
          scheduledAt: fresh.scheduledAt,
          createdAt: fresh.createdAt,
          updatedAt: Date.now(),
        });
      }
    }
    const updatedPool = await this.store.getPool(openPool.id);
    if (needsCabinOk) {
      // Tell riders already on this Along car about the new seat + proposed split.
      await this.notifyPoolSplitOffers(openPool.id, created.ride.id);
    }
    return {
      ...created,
      pool: updatedPool,
      seatIndex,
      alongJoinPending: needsCabinOk,
    };
  }

  /** Open Along cars with seat occupancy + live flag for the booker UI. */
  async listPools(city?: string) {
    const pools = await this.store.listOpenPools(city);
    const openStatuses = new Set([
      'searching',
      'assigned',
      'to_pickup',
      'arrived',
      'on_trip',
    ]);
    return Promise.all(
      pools.map(async (pool) => {
        const rides = (
          await Promise.all(
            (pool.rideIds || []).map((id) =>
              this.store.getRide(id).catch(() => null),
            ),
          )
        ).filter(Boolean) as Array<Awaited<ReturnType<PgStore['getRide']>>>;
        // Only active cabin mates take seats — cancelled/completed free them.
        const active = rides.filter((ride) =>
          openStatuses.has(String(ride?.status)),
        );
        const used = new Set<number>();
        const occupiedSeats = active.map((ride, index) => {
          let seatIndex =
            ride && Number.isFinite(ride.seatIndex) && ride.seatIndex >= 0
              ? ride.seatIndex
              : -1;
          if (seatIndex < 0 || used.has(seatIndex)) {
            seatIndex = [0, 1, 2].find((slot) => !used.has(slot)) ?? index;
          }
          used.add(seatIndex);
          return {
            seatIndex,
            seatLabel: alongSeatLabel(seatIndex),
            name: ride?.customer?.name || 'Rider',
            plannedKm: ride?.plannedKm ?? 0,
            fare: ride?.fare ?? 0,
            status: ride?.status || 'searching',
          };
        });
        const capacity = Math.max(1, Number(pool.capacity) || 3);
        const freeSeatIndices = [0, 1, 2]
          .slice(0, capacity)
          .filter((index) => !used.has(index));
        let pickupLat = pool.pickupLat;
        let pickupLng = pool.pickupLng;
        if (pool.driverId) {
          const presence = await this.store.getPresence(pool.driverId);
          if (
            presence?.latitude != null &&
            presence?.longitude != null &&
            Number.isFinite(presence.latitude) &&
            Number.isFinite(presence.longitude)
          ) {
            pickupLat = presence.latitude;
            pickupLng = presence.longitude;
          }
        }
        const live = active.length > 0;
        const inProgress = active.some((ride) => ride?.status === 'on_trip');
        const driverId =
          pool.driverId ||
          active.find((row) => Boolean(row?.driverId))?.driverId ||
          null;
        return {
          ...pool,
          driverId,
          pickupLat,
          pickupLng,
          seatsTaken: occupiedSeats.length,
          freeSeats: freeSeatIndices.length,
          freeSeatIndices,
          freeSeatLabels: freeSeatIndices.map((index) => alongSeatLabel(index)),
          occupiedSeats,
          live,
          inProgress,
        };
      }),
    );
  }

  /** Existing Along riders: show seat + offer to split when a new seat joins. */
  private async notifyPoolSplitOffers(poolId: string, newRideId: string) {
    const pool = await this.store.getPool(poolId);
    if (!pool) return;
    const newRide = await this.store.getRide(newRideId);
    if (!newRide) return;
    const openStatuses = new Set([
      'searching',
      'assigned',
      'to_pickup',
      'arrived',
      'on_trip',
    ]);
    const approvals = { ...(newRide.alongApprovals || {}) };
    let approvalsChanged = false;
    for (const id of pool.rideIds || []) {
      if (id === newRideId) continue;
      const ride = await this.store.getRide(id);
      if (!ride || !openStatuses.has(ride.status)) continue;
      const others = (pool.rideIds || [])
        .filter((rideId) => rideId !== ride.id)
        .map((rideId) => this.store.getRide(rideId));
      const siblingRows = (await Promise.all(others)).filter(Boolean) as Array<
        NonNullable<Awaited<ReturnType<PgStore['getRide']>>>
      >;
      const otherKm = siblingRows.map((row) => Number(row.plannedKm) || 1);
      const corridor = Math.max(
        Number(ride.quoted) || Number(ride.fare) || 0,
        Number(newRide.quoted) || Number(newRide.fare) || 0,
        400,
      );
      const proposedFare = alongSeatFare(
        corridor,
        otherKm,
        Number(ride.plannedKm) || 1,
      );
      if (!approvals[ride.id] || approvals[ride.id].proposedFare !== proposedFare) {
        approvals[ride.id] = {
          status: approvals[ride.id]?.status || 'pending',
          proposedFare,
        };
        approvalsChanged = true;
      }
      const seatIndex =
        Number.isFinite(ride.seatIndex) && ride.seatIndex >= 0
          ? ride.seatIndex
          : 0;
      const payload = {
        rideId: ride.id,
        joiningRideId: newRideId,
        poolId,
        seatIndex,
        seatLabel: alongSeatLabel(seatIndex),
        currentFare: ride.fare,
        proposedFare,
        newRiderName: newRide.customer?.name || 'Another rider',
        newRiderKm: newRide.plannedKm,
        seatsTaken: pool.seatsTaken,
        capacity: pool.capacity,
        freeSeats: Math.max(0, pool.capacity - pool.seatsTaken),
        requiresAccept: true,
      };
      // Persist so the trip screen can poll if the socket was missed.
      ride.pendingAlongSplit = {
        joiningRideId: newRideId,
        poolId,
        proposedFare,
        currentFare: ride.fare,
        newRiderName: newRide.customer?.name || 'Another rider',
        newRiderKm: Number(newRide.plannedKm) || 0,
        seatIndex,
        seatLabel: alongSeatLabel(seatIndex),
        seatsTaken: pool.seatsTaken,
        capacity: pool.capacity,
        freeSeats: Math.max(0, pool.capacity - pool.seatsTaken),
        at: Date.now(),
      };
      ride.updatedAt = Date.now();
      await this.store.upsertRide(ride);
      this.bus.toUser(ride.customerId, 'along:split:offer', payload);
      this.bus.toRide(ride.id, 'along:split:offer', payload);
    }
    if (approvalsChanged) {
      newRide.alongApprovals = approvals;
      newRide.updatedAt = Date.now();
      await this.store.upsertRide(newRide);
    }
  }

  /** Current Along rider accepts or declines a proposed bill split. */
  async replyAlongSplit(
    rideId: string,
    customerId: string,
    body: { accept: boolean; proposedFare?: number; joiningRideId?: string },
  ) {
    const ride = await this.get(rideId);
    if (ride.customerId !== customerId) {
      throw new ForbiddenException('Not your ride');
    }
    if (!ride.along && ride.classId !== 'along') {
      throw new BadRequestException('Not an Along ride');
    }

    const joining = await this.findPendingAlongJoin(
      ride.poolId,
      rideId,
      body.joiningRideId,
    );
    if (!joining) {
      // The join is gone (rejected elsewhere or already settled). Never reprice
      // a sheet that outlived it, and never take the price from the client.
      const pending = ride.pendingAlongSplit;
      ride.pendingAlongSplit = null;
      await this.store.upsertRide(ride);
      const staleFare = Number(pending?.proposedFare) || 0;
      const sameJoin =
        !body.joiningRideId ||
        pending?.joiningRideId === body.joiningRideId;
      if (!body.accept || !pending || staleFare <= 0 || !sameJoin) {
        this.bus.toRide(rideId, 'along:split:reply', {
          rideId,
          accept: false,
        });
        return { ok: true, accept: false, fare: ride.fare };
      }
      return this.updateFare(
        rideId,
        staleFare,
        'customer',
        'Along split accepted',
      );
    }

    if (!body.accept) {
      ride.pendingAlongSplit = null;
      ride.updatedAt = Date.now();
      await this.store.upsertRide(ride);
      await this.rejectAlongJoin(
        joining.id,
        rideId,
        'Cabin rider declined the share',
      );
      this.bus.toRide(rideId, 'along:split:reply', {
        rideId,
        joiningRideId: joining.id,
        accept: false,
      });
      return { ok: true, accept: false, fare: ride.fare, joiningCancelled: true };
    }

    // The stored split is the price. A client-sent fare is only a legacy
    // fallback, so a patched app cannot approve itself a cheaper share.
    const stored = Number(joining.alongApprovals?.[rideId]?.proposedFare) || 0;
    const proposed =
      stored > 0 ? stored : Number(body.proposedFare) || 0;
    if (!(proposed > 0)) {
      throw new BadRequestException('Split not ready — try again');
    }

    joining.alongApprovals = {
      ...(joining.alongApprovals || {}),
      [rideId]: { status: 'accepted', proposedFare: proposed },
    };
    joining.updatedAt = Date.now();
    await this.store.upsertRide(joining);

    const approvals = Object.values(joining.alongApprovals || {});
    const allAccepted =
      approvals.length > 0 &&
      approvals.every((row) => row.status === 'accepted');

    this.bus.toRide(rideId, 'along:split:reply', {
      rideId,
      joiningRideId: joining.id,
      accept: true,
      pending: !allAccepted,
    });

    if (!allAccepted) {
      return {
        ok: true,
        accept: true,
        pending: true,
        fare: ride.fare,
        joiningRideId: joining.id,
      };
    }

    // Apply every cabin rider's new distance share, then unlock driver accept.
    for (const [existingId, row] of Object.entries(joining.alongApprovals || {})) {
      if (row.status !== 'accepted' || !(row.proposedFare > 0)) continue;
      const existing = await this.store.getRide(existingId);
      if (existing) {
        existing.pendingAlongSplit = null;
        existing.updatedAt = Date.now();
        await this.store.upsertRide(existing);
      }
      const updated = await this.updateFare(
        existingId,
        row.proposedFare,
        'customer',
        'Along split accepted',
      );
      // A rider who accepted first waited on the others — push their new share
      // so the trip screen matches what was applied.
      const farePayload = {
        id: updated.id,
        fare: updated.fare,
        quoted: updated.quoted,
      };
      this.bus.toUser(updated.customerId, 'ride:fare', farePayload);
      this.bus.toRide(updated.id, 'ride:fare', farePayload);
    }
    await this.unlockAlongJoin(joining.id);
    const refreshed = await this.get(rideId);
    return {
      ok: true,
      accept: true,
      pending: false,
      fare: refreshed.fare,
      joiningRideId: joining.id,
    };
  }

  private async findPendingAlongJoin(
    poolId: string,
    existingRideId: string,
    joiningRideId?: string,
  ) {
    if (joiningRideId) {
      const row = await this.store.getRide(joiningRideId);
      if (
        row &&
        row.alongJoinPending &&
        row.status === 'searching' &&
        row.alongApprovals?.[existingRideId]
      ) {
        return row;
      }
    }
    if (!poolId) return null;
    const pool = await this.store.getPool(poolId);
    if (!pool) return null;
    for (const id of pool.rideIds || []) {
      if (id === existingRideId) continue;
      const row = await this.store.getRide(id);
      if (
        row &&
        row.alongJoinPending &&
        row.status === 'searching' &&
        row.alongApprovals?.[existingRideId]
      ) {
        return row;
      }
    }
    return null;
  }

  private async rejectAlongJoin(
    joiningRideId: string,
    byRideId: string,
    note: string,
  ) {
    const joining = await this.store.getRide(joiningRideId);
    if (!joining || joining.status !== 'searching') return;
    if (joining.alongApprovals?.[byRideId]) {
      joining.alongApprovals = {
        ...joining.alongApprovals,
        [byRideId]: {
          ...joining.alongApprovals[byRideId],
          status: 'declined',
        },
      };
    }
    joining.alongJoinPending = false;
    await this.store.upsertRide(joining);
    // stage() frees the seat this join claimed.
    await this.stage(joiningRideId, 'cancelled', 'customer', note);
    this.bus.toUser(joining.customerId, 'along:join:rejected', {
      rideId: joiningRideId,
      reason: note,
    });
    this.bus.toRide(joiningRideId, 'along:join:rejected', {
      rideId: joiningRideId,
      reason: note,
    });
    // Cabin riders still holding the approve sheet for this dead join must not
    // keep it — accepting it later would reprice a ride nobody joined.
    if (joining.poolId) {
      const pool = await this.store.getPool(joining.poolId);
      for (const id of pool?.rideIds || []) {
        if (id === joiningRideId) continue;
        const mate = await this.store.getRide(id).catch(() => null);
        if (mate?.pendingAlongSplit?.joiningRideId !== joiningRideId) continue;
        mate.pendingAlongSplit = null;
        mate.updatedAt = Date.now();
        await this.store.upsertRide(mate);
        const reply = { rideId: mate.id, joiningRideId, accept: false as const };
        this.bus.toUser(mate.customerId, 'along:split:reply', reply);
        this.bus.toRide(mate.id, 'along:split:reply', reply);
      }
    }
  }

  /**
   * Terminal Along ride: give the seat back (claimPoolSeat reads the stored
   * counter, not the active-ride count listPools derives) and cancel joins
   * still waiting on this rider's approval.
   */
  private async settleAlongSeat(ride: RideSession, priorStatus: RideStatus) {
    const openStatuses = new Set<RideStatus>([
      'searching',
      'assigned',
      'to_pickup',
      'arrived',
      'on_trip',
    ]);
    if (!ride.poolId) return;
    if (!ride.along && ride.classId !== 'along') return;
    if (!openStatuses.has(priorStatus)) return;
    await this.store.releasePoolSeat(ride.poolId);
    const pool = await this.store.getPool(ride.poolId);
    for (const id of pool?.rideIds || []) {
      if (id === ride.id) continue;
      const join = await this.store.getRide(id).catch(() => null);
      if (
        !join ||
        join.status !== 'searching' ||
        !join.alongJoinPending ||
        join.alongApprovals?.[ride.id]?.status !== 'pending'
      ) {
        continue;
      }
      await this.rejectAlongJoin(
        join.id,
        ride.id,
        'Cabin rider left the Along — start a new search',
      );
    }
  }

  /** Cabin approved — offer this join to the pool driver (or nearby Along drivers). */
  private async unlockAlongJoin(joiningRideId: string) {
    const joining = await this.get(joiningRideId);
    if (!joining.alongJoinPending || joining.status !== 'searching') return;
    joining.alongJoinPending = false;
    joining.updatedAt = Date.now();
    joining.statusHistory.push({
      status: 'searching',
      at: joining.updatedAt,
      by: 'customer',
      note: 'Along cabin approved · offering to driver',
    });
    await this.store.upsertRide(joining);
    this.bus.toUser(joining.customerId, 'along:join:ready', {
      rideId: joining.id,
      poolId: joining.poolId,
    });
    this.bus.toRide(joining.id, 'along:join:ready', {
      rideId: joining.id,
      poolId: joining.poolId,
    });
    const pool = joining.poolId
      ? await this.store.getPool(joining.poolId)
      : null;
    if (pool?.driverId) {
      // Prefer the driver already running this Along car.
      void this.offerOpenRidesToDriver(pool.driverId, { radiusKm: 40 });
    }
    void this.dispatchOffers(joining.id, { radiusKm: 8 });
  }

  /**
   * Desk resolves a cancelled-trip money hold.
   * - approve → post ledger (driver earnings / customer charge) so withdraw works
   * - reject → waive dividend; wallet customers are not charged (refund path)
   */
  async resolveSettlement(
    rideId: string,
    decision: 'approve' | 'reject',
    opts?: { note?: string; by?: string },
  ) {
    const ride = await this.get(rideId);
    if (ride.status !== 'cancelled') {
      throw new BadRequestException('Only cancelled rides need settlement review');
    }
    if (
      ride.settlementStatus !== 'pending_review' &&
      ride.settlementStatus !== 'approved'
    ) {
      throw new BadRequestException(
        ride.settlementStatus === 'settled'
          ? 'Settlement already posted'
          : ride.settlementStatus === 'rejected'
            ? 'Settlement already waived'
            : 'No pending settlement on this ride',
      );
    }
    const now = Date.now();
    const note = (opts?.note || '').trim();

    if (decision === 'reject') {
      const priorFare = ride.fare;
      const priorEarnings = ride.earnings;
      ride.settlementStatus = 'rejected';
      ride.fareHistory.push({
        fare: 0,
        quoted: ride.quoted,
        at: now,
        by: 'admin',
        note:
          note ||
          `Desk waived cancel dividend (was ₦${priorFare} / driver ₦${priorEarnings})`,
      });
      // Waive — no charge / no driver credit. Customer keeps funds (refund equivalent).
      ride.fare = 0;
      ride.earnings = 0;
      ride.updatedAt = now;
      await this.store.upsertRide(ride);
      this.bus.toDesk('ride:settlement', {
        id: ride.id,
        decision: 'reject',
        settlementStatus: 'rejected',
      });
      if (ride.customerId) {
        this.bus.toUser(ride.customerId, 'ride:settlement', {
          id: ride.id,
          decision: 'reject',
          settlementStatus: 'rejected',
          fare: 0,
        });
      }
      if (ride.driverId) {
        this.bus.toDriver(ride.driverId, 'ride:settlement', {
          id: ride.id,
          decision: 'reject',
          settlementStatus: 'rejected',
          earnings: 0,
        });
      }
      return ride;
    }

    ride.settlementStatus = 'approved';
    ride.fareHistory.push({
      fare: ride.fare,
      quoted: ride.quoted,
      at: now,
      by: 'admin',
      note: note || 'Desk approved cancel dividend · posting to wallets',
    });
    ride.updatedAt = now;
    await this.store.upsertRide(ride);
    await this.jobs.enqueue('ledger.settle', { rideId: ride.id });
    ride.settlementStatus = 'settled';
    ride.updatedAt = Date.now();
    await this.store.upsertRide(ride);
    this.bus.toDesk('ride:settlement', {
      id: ride.id,
      decision: 'approve',
      settlementStatus: 'settled',
      fare: ride.fare,
      earnings: ride.earnings,
    });
    if (ride.customerId) {
      this.bus.toUser(ride.customerId, 'ride:settlement', {
        id: ride.id,
        decision: 'approve',
        settlementStatus: 'settled',
        fare: ride.fare,
      });
    }
    if (ride.driverId) {
      this.bus.toDriver(ride.driverId, 'ride:settlement', {
        id: ride.id,
        decision: 'approve',
        settlementStatus: 'settled',
        earnings: ride.earnings,
      });
    }
    return ride;
  }

  /** One Along car (open or full) so the desk can read its seats. */
  async pool(id: string) {
    const pool = await this.store.getPool(id);
    if (!pool) throw new NotFoundException('Pool not found');
    return pool;
  }

  list(filter?: {
    status?: string;
    customerId?: string;
    driverId?: string;
    limit?: number;
  }) {
    return this.store.listRides(filter);
  }

  async get(id: string) {
    const ride = await this.store.getRide(id);
    if (!ride) throw new NotFoundException('Ride not found');
    return this.ensurePickupPin(ride);
  }

  /** Persist a 4-digit pickup code if the ride was created before this field existed. */
  private async ensurePickupPin<T extends { pickupPin?: string; id: string }>(
    ride: T,
  ): Promise<T> {
    if (/^\d{4}$/.test(ride.pickupPin || '')) return ride;
    const next = { ...ride, pickupPin: makePickupPin() };
    await this.store.upsertRide(normalizeRide(next as never));
    return next;
  }

  async activeFor(userId: string, role: 'customer' | 'driver' | 'admin') {
    const open = new Set([
      'searching',
      'assigned',
      'to_pickup',
      'arrived',
      'on_trip',
    ]);
    const rows = await this.list(
      role === 'customer'
        ? { customerId: userId, limit: 50 }
        : role === 'driver'
          ? { driverId: userId, limit: 50 }
          : { limit: 50 },
    );
    return rows.find((ride) => open.has(ride.status)) ?? null;
  }

  async assign(
    id: string,
    driverId: string,
    opts?: {
      fare?: number;
      driverName?: string;
      driverPhone?: string;
      rating?: number;
      vehicle?: string;
      plate?: string;
      colour?: string;
      photo?: string;
      latitude?: number;
      longitude?: number;
      /** Desk / admin forced match */
      byAdmin?: boolean;
    },
  ) {
    const now = Date.now();
    const user = await this.store.findUserById(driverId);
    const app = await this.store.getDriverApplication(driverId);
    const bits = vehicleBits(app?.vehicle);
    const photoFromApp = String(
      (app?.profile as { photoUrl?: string } | undefined)?.photoUrl || '',
    ).trim();
    const next = await this.get(id);
    if (next.status !== 'searching' && next.driverId && next.driverId !== driverId) {
      throw new BadRequestException('Ride already assigned');
    }
    if (next.payment === 'card' || next.payment === 'transfer') {
      await this.ridePayments.assertDriverPayoutReady(driverId);
    }
    await this.commission.assertCanTakeRide(driverId);
    if (next.alongJoinPending && !opts?.byAdmin) {
      throw new BadRequestException(
        'Waiting for the other passenger to approve the Along share',
      );
    }
    next.driverId = driverId;
    // Paid-plan drivers keep the whole fare; pay-as-you-go keeps the 10% rate.
    const access = await this.subscriptions.me(driverId);
    if (access.active) {
      let pct = Math.max(0, Math.min(100, access.commissionPercent || 0));
      // Active referral reward: 6.5% off the driver's commission for each new rider.
      if (user?.referralDiscountUntil && user.referralDiscountUntil > now) {
        pct = Math.max(0, pct - REFERRAL_DISCOUNT_PERCENT);
      }
      next.commissionPercent = pct;
      next.earnings = Math.round(
        (next.grossFare > 0 ? next.grossFare : next.fare) * (1 - pct / 100),
      );
    }
    next.driver = {
      id: driverId,
      name: opts?.driverName || user?.name || 'Driver',
      phone: opts?.driverPhone || user?.phone || '',
      rating: opts?.rating,
      vehicle: opts?.vehicle || bits.label,
      plate: opts?.plate || bits.plate || undefined,
      colour: opts?.colour || bits.colour || undefined,
      photo: opts?.photo || photoFromApp || undefined,
    };
    next.status = 'assigned';
    next.assignedAt = now;
    if (opts?.fare && opts.fare > 0) {
      next.fare = opts.fare;
      next.earnings = Math.round(
        opts.fare * (1 - next.commissionPercent / 100),
      );
      next.fareHistory.push({
        fare: next.fare,
        quoted: next.quoted,
        at: now,
        by: opts?.byAdmin ? 'admin' : 'driver',
        note: opts?.byAdmin ? 'Assigned by desk' : 'Accepted offer',
      });
    }
    if (opts?.latitude != null && opts?.longitude != null) {
      next.driverLocation = {
        latitude: opts.latitude,
        longitude: opts.longitude,
        at: now,
      };
      next.locationTrail.push({
        role: 'driver',
        latitude: opts.latitude,
        longitude: opts.longitude,
        at: now,
      });
    }
    next.statusHistory.push({
      status: 'assigned',
      at: now,
      by: opts?.byAdmin ? 'admin' : 'driver',
      note: opts?.byAdmin ? 'Assigned by desk' : 'Driver accepted',
    });
    next.updatedAt = now;
    await this.store.upsertRide(next);
    await this.drivers.setDuty(driverId, 'busy', {
      rideId: next.id,
      poolId: next.poolId || null,
    });
    // Keep the Along cabin tied to this driver so joiners see the live car.
    if (next.poolId) {
      const pool = await this.store.getPool(next.poolId);
      if (pool) {
        await this.store.upsertPool({
          id: pool.id,
          city: pool.city,
          classId: pool.classId,
          status: pool.status,
          driverId,
          capacity: pool.capacity,
          seatsTaken: pool.seatsTaken,
          pickupLabel: pool.pickupLabel,
          dropoffLabel: pool.dropoffLabel,
          pickupLat: pool.pickupLat ?? undefined,
          pickupLng: pool.pickupLng ?? undefined,
          dropLat: pool.dropLat ?? undefined,
          dropLng: pool.dropLng ?? undefined,
          rideIds: pool.rideIds,
          scheduledAt: pool.scheduledAt,
          createdAt: pool.createdAt,
          updatedAt: now,
        });
      }
    }

    if (next.scheduledAt && next.scheduledAt > Date.now()) {
      void this.scheduler.scheduleRideReminders(next.id, next.scheduledAt, [
        next.customerId,
        driverId,
      ]);
    }

    void this.jobs.enqueue('notify.push', {
      userIds: [next.customerId, driverId],
      title: 'Driver assigned',
      body: `${next.pickup.label} → ${next.dropoff.label}`,
      data: { rideId: next.id },
    });
    return next;
  }

  async stage(
    id: string,
    status: RideStatus,
    by: StatusEvent['by'] = 'system',
    note?: string,
  ) {
    const now = Date.now();
    const next = await this.get(id);
    const priorStatus = next.status;
    next.status = status;
    next.statusHistory.push({ status, at: now, by, note });
    if (status === 'arrived') next.arrivedAt = now;
    if (status === 'on_trip') next.onboardAt = now;
    if (status === 'to_pickup' && !next.assignedAt) next.assignedAt = now;
    // Always keep a pickup code once a driver is involved (arrive UI + verbal match).
    if (
      (status === 'assigned' ||
        status === 'to_pickup' ||
        status === 'arrived') &&
      !/^\d{4}$/.test(next.pickupPin || '')
    ) {
      next.pickupPin = makePickupPin();
    }
    if (
      status === 'completed' ||
      status === 'cancelled' ||
      status === 'timeout' ||
      status === 'no_drivers'
    ) {
      next.endedAt = now;
      if (next.onboardAt) {
        next.actualMinutes = Math.max(
          1,
          Math.round((now - next.onboardAt) / 60_000),
        );
      }
    }
    if (
      status === 'completed' &&
      String(next.promoCode || '').trim()
    ) {
      void this.store.bumpPromoUses(String(next.promoCode).trim());
    }

    /** Mid-trip cancel (rider or driver) → bill distance so far; driver keeps earnings. */
    let midTripSettlement: {
      fare: number;
      earnings: number;
      actualKm: number;
    } | null = null;
    if (
      status === 'cancelled' &&
      priorStatus === 'on_trip' &&
      (by === 'customer' || by === 'driver')
    ) {
      midTripSettlement = await this.settleMidTripCancel(next, note, by);
    }

    // Desk / disputes: persist who cancelled, after which stage, elapsed time,
    // distance, reason, and last known coordinates on the cancel history row.
    if (status === 'cancelled') {
      next.cancelReason = (note || '').trim();
      // Any cancel with a computed fare/earnings waits for desk before wallets move.
      if (midTripSettlement || next.fare > 0) {
        next.settlementStatus = 'pending_review';
      }
      const cancelSummary = buildCancelSummary({
        by,
        priorStatus,
        reason: note,
        now,
        startedAt: next.startedAt,
        assignedAt: next.assignedAt,
        onboardAt: next.onboardAt,
        actualKm: midTripSettlement?.actualKm ?? next.actualKm,
        fare: midTripSettlement?.fare ?? next.fare,
        driverLocation: next.driverLocation,
        customerLocation: next.customerLocation,
        pickup: next.pickup,
        dropoff: next.dropoff,
      });
      const hist = next.statusHistory[next.statusHistory.length - 1];
      if (hist?.status === 'cancelled') {
        hist.by = by;
        hist.note = cancelSummary;
      }
      next.note = next.note?.trim()
        ? `${next.note.trim()}\n${cancelSummary}`
        : cancelSummary;
      if (next.actualMinutes == null) {
        const anchor = next.onboardAt || next.assignedAt || next.startedAt;
        if (anchor) {
          next.actualMinutes = Math.max(1, Math.round((now - anchor) / 60_000));
        }
      }
    }

    next.updatedAt = now;
    await this.store.upsertRide(next);
    // Along: a terminal ride frees its seat and unblocks anyone waiting on it.
    if (
      status === 'cancelled' ||
      status === 'timeout' ||
      status === 'no_drivers' ||
      status === 'completed'
    ) {
      try {
        await this.settleAlongSeat(next, priorStatus);
      } catch {
        /* seat cleanup is best effort — the stage must still land */
      }
    }
    const stagePayload = {
      stage: status,
      id,
      ...(next.pickupPin && /^\d{4}$/.test(next.pickupPin)
        ? { pickupPin: next.pickupPin }
        : {}),
      ...(midTripSettlement
        ? {
            fare: midTripSettlement.fare,
            earnings: midTripSettlement.earnings,
            actualKm: midTripSettlement.actualKm,
            midTripCancel: true,
          }
        : {}),
    };
    this.bus.toRide(id, 'ride:stage', stagePayload);
    // Always mirror stage to the rider's user room — they may not be in ride:{id}
    // (matching → trip handoff, backgrounded, or reconnect before ride:join).
    this.bus.toUser(next.customerId, 'ride:stage', stagePayload);
    // Drivers listen on ride:cancelled (HTTP stage alone was only ride:stage).
    if (status === 'cancelled') {
      const cancelPayload = {
        id,
        by,
        note: next.cancelReason || note || undefined,
        settlementStatus: next.settlementStatus,
        fare: next.fare,
        earnings: next.earnings,
        actualKm: next.actualKm,
        midTripCancel: Boolean(midTripSettlement),
        priorStatus,
        customerId: next.customerId,
        customerName: next.customer?.name,
        driverId: next.driverId,
        driverName: next.driver?.name,
        pickup: next.pickup?.label,
        dropoff: next.dropoff?.label,
        payment: next.payment,
        compensationDue: by === 'customer',
      };
      this.bus.toRide(id, 'ride:cancelled', cancelPayload);
      this.bus.toUser(next.customerId, 'ride:cancelled', cancelPayload);
      if (next.driverId) {
        this.bus.toDriver(next.driverId, 'ride:cancelled', cancelPayload);
      }
      // Desk popup for dispute review (reason + pending dividend hold).
      this.bus.toDesk('ride:cancelled', cancelPayload);
      // Pre-trip cancel after assign → flat fee on next ride (still recorded).
      // Mid-trip money stays pending until desk approves settlement.
      if (by === 'customer' && !midTripSettlement) {
        void this.recordCustomerCancelFee(next, priorStatus, note);
      }
    }

    if (next.driverId) {
      if (status === 'on_trip') {
        await this.drivers.setDuty(next.driverId, 'on_trip', {
          rideId: next.id,
          poolId: next.poolId || null,
        });
      } else if (
        status === 'completed' ||
        status === 'cancelled' ||
        status === 'timeout' ||
        status === 'no_drivers'
      ) {
        const presence = await this.store.getPresence(next.driverId);
        if (presence?.online) {
          await this.drivers.setDuty(next.driverId, 'available', {
            rideId: null,
          });
        } else {
          await this.drivers.setDuty(next.driverId, 'offline', {
            rideId: null,
          });
        }
      } else if (
        status === 'assigned' ||
        status === 'to_pickup' ||
        status === 'arrived'
      ) {
        await this.drivers.setDuty(next.driverId, 'busy', {
          rideId: next.id,
          poolId: next.poolId || null,
        });
      }
    }

    if (status === 'arrived') {
      try {
        const started = await this.waiting.start(id, 'pickup', {
          latitude: next.driverLocation?.latitude,
          longitude: next.driverLocation?.longitude,
          silent: true,
        });
        next.waitingSessions = started.ride.waitingSessions;
      } catch {
        /* geofence / policy — stage still succeeds */
      }
    }
    if (status === 'on_trip') {
      try {
        // Close pickup wait without sending "free waiting ended" mail/push —
        // the trip has started; cancel pending wait reminders too.
        const ended = await this.waiting.end(id, undefined, {
          reason: 'trip_started',
          silent: true,
        });
        next.fare = ended.ride.fare;
        next.earnings = ended.ride.earnings;
        next.charges = ended.ride.charges;
        next.waitingSessions = ended.ride.waitingSessions;
        next.fareHistory = ended.ride.fareHistory;
      } catch {
        /* no active session */
      }
    }
    if (
      status === 'cancelled' ||
      status === 'timeout' ||
      status === 'no_drivers'
    ) {
      try {
        const cancelled = await this.waiting.cancelOpen(id);
        next.waitingSessions = cancelled.waitingSessions;
      } catch {
        /* ignore */
      }
    }

    if (status === 'completed') {
      void this.jobs.enqueue('ledger.settle', { rideId: id });
      const customer = await this.store.findUserById(next.customerId);
      if (customer?.referredByDriverId) {
        try {
          const reward = await this.store.qualifyReferral(next.customerId, id);
          if (reward) {
            this.bus.toDriver(reward.driverId, 'referral:reward', {
              customerId: next.customerId,
              discountPercent: REFERRAL_DISCOUNT_PERCENT,
              until: reward.until,
            });
            void this.jobs.enqueue('notify.push', {
              userIds: [reward.driverId],
              title: 'Referral reward active',
              body: `You get ${REFERRAL_DISCOUNT_PERCENT}% off commission for 1 week. A rider you referred completed a trip.`,
              data: { kind: 'referral_reward' },
            });
          }
        } catch (error) {
          this.log.warn(
            `referral reward failed for ${next.customerId}: ${
              error instanceof Error ? error.message : 'unknown'
            }`,
          );
        }
      }
      if (customer?.email) {
        void this.jobs.enqueue('mail.send', {
          to: customer.email,
          template: 'receipt',
          vars: { rideId: id, fare: next.fare, email: customer.email },
        });
      }
    }
    const factors = await this.pricing.getFactors();
    const freeWait = factors.ops.freeWaitMinutes;
    const embarking = status === 'to_pickup';
    void this.jobs.enqueue('notify.push', {
      userIds: [next.customerId, ...(next.driverId ? [next.driverId] : [])],
      title: embarking
        ? 'Driver on the way'
        : status === 'arrived'
          ? 'Driver has arrived'
          : status === 'on_trip'
            ? 'Trip started'
            : status === 'completed'
              ? 'Trip completed'
              : status === 'cancelled'
                ? 'Trip cancelled'
                : 'Trip update',
      body: embarking
        ? 'Your driver is heading to pickup.'
        : status === 'arrived'
          ? `Your driver has arrived. You have ${freeWait} minutes of free waiting time before additional charges apply.`
          : status === 'on_trip'
            ? 'You are on the trip.'
            : status === 'completed'
              ? 'This trip was marked complete.'
              : status === 'cancelled'
                ? midTripSettlement
                  ? `Trip ended early · ${midTripSettlement.actualKm.toFixed(1)} km · ₦${midTripSettlement.fare}`
                  : by === 'driver'
                    ? 'Your driver cancelled this trip.'
                    : by === 'customer'
                      ? 'You cancelled this trip.'
                      : 'This trip was cancelled.'
                : status,
      data: { rideId: id, stage: status },
    });
    return next;
  }

  async updateFare(
    id: string,
    fare: number,
    by: FareEvent['by'],
    note?: string,
  ) {
    const now = Date.now();
    const next = await this.get(id);
    next.fare = Math.max(0, Math.round(fare));
    next.earnings = Math.round(next.fare * (1 - next.commissionPercent / 100));
    next.fareHistory.push({
      fare: next.fare,
      quoted: next.quoted,
      at: now,
      by,
      note,
    });
    next.updatedAt = now;
    await this.store.upsertRide(next);
    return next;
  }

  /** Trips beyond this distance require a driver bid the rider accepts. */
  static readonly DRIVER_BID_KM = 20;

  requiresDriverBid(ride: { plannedKm?: number }) {
    return Number(ride.plannedKm) > RidesService.DRIVER_BID_KM;
  }

  /**
   * Rider picks a driver bid — assigns that driver and starts the trip.
   */
  async chooseDriver(
    rideId: string,
    customerId: string,
    driverId: string,
    fare?: number,
  ) {
    const ride = await this.get(rideId);
    if (ride.customerId !== customerId) {
      throw new ForbiddenException('Not your ride');
    }
    if (ride.status !== 'searching') {
      throw new BadRequestException('Ride is not open for bidding');
    }
    const bidFare =
      Number.isFinite(fare) && Number(fare) > 0 ? Number(fare) : undefined;
    return this.assign(rideId, driverId, {
      fare: bidFare,
    });
  }

  /** Driver fare adjust while searching — notify customer as a bid card. */
  async publishDriverBid(
    rideId: string,
    driverId: string,
    fare: number,
    opts?: { quoted?: number },
  ) {
    const ride = await this.get(rideId);
    if (ride.status !== 'searching' && ride.status !== 'assigned') {
      throw new BadRequestException('Ride not open for bidding');
    }
    if (ride.alongJoinPending) {
      throw new BadRequestException(
        'Waiting for the other passenger to approve the Along share',
      );
    }
    if (await this.driverDeclined(driverId, rideId)) {
      throw new BadRequestException('You declined this ride');
    }
    const quoted = Number(opts?.quoted);
    const next = await this.updateFare(
      rideId,
      fare,
      'driver',
      Number.isFinite(quoted) && fare > quoted ? 'Driver bid' : 'Driver fare',
    );
    const user = await this.store.findUserById(driverId);
    const presence = await this.drivers.me(driverId);
    const app = await this.store.getDriverApplication(driverId);
    const bits = vehicleBits(app?.vehicle);
    const photo = String(
      (app?.profile as { photoUrl?: string } | undefined)?.photoUrl || '',
    ).trim();
    const raised =
      Number.isFinite(quoted) && quoted > 0
        ? fare > quoted
        : fare > next.quoted;
    const card = {
      id: driverId,
      name: user?.name || 'Driver',
      rating: 4.9,
      vehicle: bits.label,
      colour: bits.colour,
      plate: bits.plate,
      fare: next.fare,
      sample: false,
      latitude: presence.latitude ?? 0,
      longitude: presence.longitude ?? 0,
      phone: user?.phone || '',
      photo: photo || undefined,
      classId: next.classId || 'ryde',
      classLabel: next.classLabel || 'Ryde',
      bid: true,
      fareTalk: raised ? ('waiting' as const) : ('agreed' as const),
    };
    // One discrete bid card per driver — do not also push ride:fare or the
    // customer board will look like a single fare climbing in realtime.
    this.bus.toRide(rideId, 'ride:bid', card);
    this.bus.toUser(ride.customerId, 'ride:bid', card);
    return { ok: true as const, fare: next.fare, quoted: next.quoted };
  }

  async pingLocation(
    id: string,
    role: 'driver' | 'customer',
    actorId: string,
    point: { latitude: number; longitude: number; heading?: number },
  ) {
    const now = Date.now();
    const next = await this.get(id);
    if (role === 'driver' && next.driverId && next.driverId !== actorId) {
      throw new ForbiddenException('Not your ride');
    }
    if (role === 'customer' && next.customerId !== actorId) {
      throw new ForbiddenException('Not your ride');
    }
    const ping: LocationPing = {
      role,
      latitude: point.latitude,
      longitude: point.longitude,
      heading: point.heading,
      at: now,
    };
    if (role === 'driver') next.driverLocation = { ...ping };
    else next.customerLocation = { ...ping };
    next.locationTrail = [...next.locationTrail, ping].slice(-TRAIL_CAP);
    next.updatedAt = now;
    await this.store.upsertRide(next);
    if (role === 'driver') {
      this.bus.toRide(id, 'ride:location', {
        latitude: point.latitude,
        longitude: point.longitude,
        heading: point.heading,
        at: now,
        rideId: id,
      });
    } else {
      this.bus.toRide(id, 'passenger:location', {
        latitude: point.latitude,
        longitude: point.longitude,
        heading: point.heading,
        at: now,
        rideId: id,
      });
    }
    return {
      id: next.id,
      status: next.status,
      driverLocation: next.driverLocation,
      customerLocation: next.customerLocation,
      updatedAt: next.updatedAt,
    };
  }

  async addChat(
    id: string,
    from: ChatEvent['from'],
    actorId: string,
    payload: {
      text?: string;
      kind?: 'text' | 'voice';
      audioUrl?: string;
      durationMs?: number;
    },
  ) {
    const now = Date.now();
    const next = await this.get(id);
    if (from === 'driver' && next.driverId !== actorId)
      throw new ForbiddenException('Not your ride');
    if (from === 'customer' && next.customerId !== actorId)
      throw new ForbiddenException('Not your ride');
    const event: ChatEvent = {
      id: `msg_${now.toString(36)}`,
      from,
      kind: payload.kind || (payload.audioUrl ? 'voice' : 'text'),
      text: (payload.text || (payload.audioUrl ? 'Voice note' : '')).trim(),
      audioUrl: payload.audioUrl,
      durationMs: payload.durationMs,
      at: now,
    };
    next.chat = [...next.chat, event].slice(-CHAT_CAP);
    next.updatedAt = now;
    await this.store.upsertRide(next);
    return next.chat[next.chat.length - 1];
  }

  async summary(id: string) {
    const ride = await this.get(id);
    return {
      id: ride.id,
      status: ride.status,
      customer: ride.customer,
      driver: ride.driver,
      pickup: ride.pickup,
      dropoff: ride.dropoff,
      stops: ride.stops,
      fare: ride.fare,
      quoted: ride.quoted,
      earnings: ride.earnings,
      payment: ride.payment,
      paymentStatus: ride.paymentStatus,
      paidAt: ride.paidAt,
      paymentSettlement: ride.paymentSettlement,
      classId: ride.classId,
      plannedKm: ride.plannedKm,
      plannedMinutes: ride.plannedMinutes,
      actualKm: ride.actualKm,
      actualMinutes: ride.actualMinutes,
      driverLocation: ride.driverLocation,
      customerLocation: ride.customerLocation,
      statusHistory: ride.statusHistory,
      fareHistory: ride.fareHistory,
      chat: ride.chat,
      createdAt: ride.createdAt,
      assignedAt: ride.assignedAt,
      arrivedAt: ride.arrivedAt,
      onboardAt: ride.onboardAt,
      endedAt: ride.endedAt,
      updatedAt: ride.updatedAt,
      pickupPin: ride.pickupPin || null,
    };
  }

  /**
   * Trip ends after boarding: bill for distance already covered
   * (pickup → current point). Customer pays that fare; driver keeps earnings.
   */
  private async settleMidTripCancel(
    ride: Awaited<ReturnType<RidesService['get']>>,
    reason?: string,
    by: StatusEvent['by'] = 'customer',
  ) {
    const here =
      (ride.driverLocation &&
      Number.isFinite(ride.driverLocation.latitude) &&
      Number.isFinite(ride.driverLocation.longitude)
        ? ride.driverLocation
        : null) ||
      (ride.customerLocation &&
      Number.isFinite(ride.customerLocation.latitude) &&
      Number.isFinite(ride.customerLocation.longitude)
        ? ride.customerLocation
        : null) ||
      ride.pickup;

    let traveledKm = kmBetween(
      { latitude: ride.pickup.latitude, longitude: ride.pickup.longitude },
      { latitude: here.latitude, longitude: here.longitude },
    );
    try {
      const routed = await this.routing.route(
        {
          latitude: ride.pickup.latitude,
          longitude: ride.pickup.longitude,
        },
        { latitude: here.latitude, longitude: here.longitude },
        [],
      );
      if (routed?.km && routed.km > 0) traveledKm = routed.km;
    } catch {
      /* haversine fallback */
    }

    const minutes = Math.max(
      1,
      ride.actualMinutes ||
        (ride.onboardAt
          ? Math.round((Date.now() - ride.onboardAt) / 60_000)
          : 1),
    );
    const quote = await this.pricing.quote({
      km: Math.max(0.2, traveledKm),
      minutes,
      classId: ride.classId || 'ryde',
      promoCode: ride.promoCode || undefined,
    });
    // Never exceed the original agreed fare for an early end.
    const fare = Math.min(
      Math.max(0, Math.round(ride.fare || ride.quoted || quote.fare)),
      Math.max(0, Math.round(quote.fare)),
    );
    const earnings = Math.round(fare * (1 - (ride.commissionPercent || 0) / 100));
    const actualKm = Math.round(Math.max(0.1, traveledKm) * 10) / 10;

    ride.actualKm = actualKm;
    ride.actualMinutes = minutes;
    ride.fare = fare;
    ride.earnings = earnings;
    ride.fareHistory.push({
      fare,
      quoted: ride.quoted,
      at: Date.now(),
      by: 'system',
      note: `Mid-trip cancel · ${actualKm} km · ${by} · ${(reason || '').trim() || 'unspecified'}`,
    });

    return { fare, earnings, actualKm };
  }

  /** Queue cancellationFee for the next ride when the rider cancels after assign. */
  private async recordCustomerCancelFee(
    ride: Awaited<ReturnType<RidesService['get']>>,
    priorStatus: RideStatus,
    reason?: string,
  ) {
    const chargedStages = new Set([
      'assigned',
      'to_pickup',
      'arrived',
    ]);
    if (!ride.driverId && !chargedStages.has(priorStatus)) return;
    if (!chargedStages.has(priorStatus) && !ride.assignedAt) return;
    try {
      const factors = await this.pricing.getFactors();
      const amount = Math.max(0, Math.round(Number(factors.cancellationFee) || 0));
      if (!amount) return;
      await this.store.addPendingCancelFee(ride.customerId, {
        rideId: ride.id,
        amount,
        reason: (reason || '').trim() || 'Cancelled by customer',
      });
    } catch (error) {
      this.log.warn(
        `cancel fee not recorded for ${ride.id}: ${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
  }
}
