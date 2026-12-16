import { ALONG_MATCH_KM, ALONG_SEATS, alongSeatFare, estimateFare, routeKm } from "./fare";
import { kmBetween, segmentProjection, type Pin } from "./geo";
import type { Place } from "./places";
import { hasApi } from "./api";

export type PoolRider = {
  id: string;
  name: string;
  pickup: Place;
  dropoff: Place;
  km: number;
  fare: number;
};

export type PoolCar = {
  id: string;
  name: string;
  rating: number;
  vehicle: string;
  colour: string;
  plate: string;
  latitude: number;
  longitude: number;
  heading: number;
  seats: number;
  taken: number;
  /** Exact passenger seat indices already filled. */
  occupiedIndices?: number[];
  routePickup: Place;
  routeDropoff: Place;
  stops: Place[];
  riders: PoolRider[];
  routeQuote: number;
  area: string;
  etaMin: number;
  /** Real open pool that can be joined via joinPoolId. */
  joinable?: boolean;
  /** Driver already has at least one rider on trip. */
  inProgress?: boolean;
  /** Solo corridor fare before this seat’s distance share. */
  aloneFare?: number;
  /** Free passenger seat indices the booker can still pick. */
  freeSeatIndices?: number[];
  freeSeatLabels?: string[];
};

export type PricedPool = PoolCar & { yourFare: number; yourKm: number };

export type AlongDriverPin = Pin & {
  id: string;
  heading: number;
  name?: string;
  km?: number;
  alongEnabled?: boolean;
};

export type OpenPoolOccupiedSeat = {
  seatIndex: number;
  seatLabel?: string;
  name?: string;
  plannedKm?: number;
  fare?: number;
  status?: string;
};

export type OpenPoolRow = {
  id: string;
  city?: string;
  capacity?: number;
  seatsTaken?: number;
  freeSeats?: number;
  freeSeatIndices?: number[];
  freeSeatLabels?: string[];
  pickupLabel?: string;
  dropoffLabel?: string;
  pickupLat?: number | null;
  pickupLng?: number | null;
  dropLat?: number | null;
  dropLng?: number | null;
  driverId?: string | null;
  occupiedSeats?: OpenPoolOccupiedSeat[];
  live?: boolean;
  inProgress?: boolean;
};

function spot(id: string, label: string, latitude: number, longitude: number): Place {
  return { id, label, latitude, longitude };
}

/** Offline-only demo fleet — never used when the API is configured. */
const demoFleet: PoolCar[] = [];

/** Cars already on a corridor near this pickup (offline demo only). */
export function availablePools(pickup: Place | null, dropoff: Place | null): PricedPool[] {
  if (hasApi()) return [];
  if (!pickup || !dropoff) return [];
  return demoFleet
    .filter((car) => car.taken < car.seats)
    .filter((car) => kmBetween(pickup, { latitude: car.latitude, longitude: car.longitude }) <= ALONG_MATCH_KM)
    .map((car) => {
      const yourKm = Number(routeKm(pickup, dropoff, []).toFixed(1));
      const yourFare = alongSeatFare(car.routeQuote, car.riders.map((row) => row.km), yourKm);
      return { ...car, yourFare, yourKm };
    })
    .sort((a, b) => kmBetween(pickup, a) - kmBetween(pickup, b));
}

export function poolById(id: string) {
  return demoFleet.find((car) => car.id === id) ?? null;
}

export function seatsLeft(car: Pick<PoolCar, "seats" | "taken">) {
  return Math.max(0, car.seats - car.taken);
}

export function poolStops(car: PoolCar, youPickup?: Place | null, youDrop?: Place | null): Place[] {
  const rows = [car.routePickup, ...car.stops, ...car.riders.flatMap((row) => [row.pickup, row.dropoff])];
  if (youPickup) rows.push(youPickup);
  if (youDrop) rows.push(youDrop);
  rows.push(car.routeDropoff);
  const seen = new Set<string>();
  return rows.filter((item) => {
    const key = `${item.latitude.toFixed(4)},${item.longitude.toFixed(4)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function poolCarsOnMap(cars: PoolCar[]): Array<Pin & { id: string; heading: number }> {
  return cars.map((car) => ({
    id: car.id,
    latitude: car.latitude,
    longitude: car.longitude,
    heading: car.heading,
  }));
}

/** Map live Along-enabled drivers into priced empty cabins (not joinable pools). */
export function pricedPoolsFromAlongDrivers(
  drivers: AlongDriverPin[],
  pickup: Place | null,
  dropoff: Place | null,
  aloneFare: number,
): PricedPool[] {
  if (!pickup || !dropoff) return [];
  const yourKm = Number(routeKm(pickup, dropoff, []).toFixed(1));
  return drivers
    .filter((driver) => driver.alongEnabled !== false)
    .map((driver) => {
      const etaMin = Math.max(1, Math.round(((driver.km ?? kmBetween(pickup, driver)) / 25) * 60));
      return {
        id: `along_drv_${driver.id}`,
        name: driver.name || "Along driver",
        rating: 4.9,
        vehicle: "Along car",
        colour: "Shared",
        plate: "",
        latitude: driver.latitude,
        longitude: driver.longitude,
        heading: driver.heading ?? 0,
        seats: ALONG_SEATS,
        taken: 0,
        routePickup: pickup,
        routeDropoff: dropoff,
        stops: [],
        riders: [],
        routeQuote: aloneFare,
        area: `${pickup.label.split(",")[0]} → ${dropoff.label.split(",")[0]}`,
        etaMin,
        joinable: false,
        yourFare: aloneFare,
        yourKm,
      } satisfies PricedPool;
    })
    .sort((a, b) => kmBetween(pickup, a) - kmBetween(pickup, b));
}

/**
 * Booker only sees an Along car when they are close by, on that trip’s path,
 * and going the same way (pickup before drop along the corridor).
 */
export function bookerFitsAlongTrip(
  bookerPickup: Pin,
  bookerDropoff: Pin,
  car: Pin,
  corridorFrom: Pin,
  corridorTo: Pin,
  nearKm = ALONG_MATCH_KM,
) {
  // 1) Close by the car (live position for mid-trip).
  if (kmBetween(bookerPickup, car) > nearKm) return false;
  // 2) On the path + 3) same direction along the corridor.
  const youPick = segmentProjection(bookerPickup, corridorFrom, corridorTo);
  const youDrop = segmentProjection(bookerDropoff, corridorFrom, corridorTo);
  const onPath =
    youPick.distanceKm <= nearKm &&
    youDrop.distanceKm <= nearKm &&
    youPick.t >= -0.05 &&
    youDrop.t <= 1.15;
  const sameWay = youDrop.t >= youPick.t + 0.02;
  return onPath && sameWay;
}

/** Map open ride_pools rows into joinable priced pools near the rider. */
export function pricedPoolsFromOpenRows(
  rows: OpenPoolRow[],
  pickup: Place | null,
  dropoff: Place | null,
  aloneFare: number,
): PricedPool[] {
  if (!pickup || !dropoff) return [];
  const yourKm = Number(routeKm(pickup, dropoff, []).toFixed(1));
  return rows
    .map((row) => {
      const capacity = Math.max(1, Number(row.capacity) || ALONG_SEATS);
      const taken = Math.max(0, Number(row.seatsTaken) || 0);
      if (taken >= capacity) return null;
      const lat = Number(row.pickupLat);
      const lng = Number(row.pickupLng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      const carPin = { latitude: lat, longitude: lng };
      const dropLat = Number(row.dropLat);
      const dropLng = Number(row.dropLng);
      const routeDrop =
        Number.isFinite(dropLat) && Number.isFinite(dropLng)
          ? spot("pool-drop", row.dropoffLabel || "Dropoff", dropLat, dropLng)
          : dropoff;
      // Live car → trip drop is the remaining corridor for mid-trip joins.
      const routePick = spot("pool-pick", row.pickupLabel || "Pickup", lat, lng);
      const inProgress = Boolean(row.inProgress);
      if (!bookerFitsAlongTrip(pickup, dropoff, carPin, routePick, routeDrop)) {
        return null;
      }
      const corridorKm = Number(routeKm(routePick, routeDrop, []).toFixed(1)) || yourKm || 1;
      const routeQuote = estimateFare(corridorKm, "along", "").quote || aloneFare;
      const occupied = Array.isArray(row.occupiedSeats) ? row.occupiedSeats : [];
      const occupiedIndices = occupied
        .map((seat) => Number(seat.seatIndex))
        .filter((index) => Number.isFinite(index) && index >= 0);
      const resolvedOccupied =
        occupiedIndices.length > 0
          ? occupiedIndices
          : Array.from({ length: taken }, (_, index) => index);
      const otherKm = occupied.map((seat) => Math.max(0.3, Number(seat.plannedKm) || yourKm));
      // Fall back to equal shares when the API only sent a seat count.
      const riderKm =
        otherKm.length > 0
          ? otherKm
          : Array.from({ length: taken }, () => yourKm);
      const yourFare = alongSeatFare(routeQuote, riderKm, yourKm);
      const etaMin = Math.max(1, Math.round((kmBetween(pickup, carPin) / 25) * 60));
      const riders: PoolRider[] = occupied.map((seat, index) => ({
        id: `occ_${row.id}_${seat.seatIndex ?? index}`,
        name: seat.name || "Rider",
        pickup: routePick,
        dropoff: routeDrop,
        km: Number(seat.plannedKm) || yourKm,
        fare: Number(seat.fare) || 0,
      }));
      const freeFromApi =
        row.freeSeats != null
          ? Math.max(0, Number(row.freeSeats))
          : Math.max(0, capacity - taken);
      const freeIndices =
        Array.isArray(row.freeSeatIndices) && row.freeSeatIndices.length
          ? row.freeSeatIndices.filter((index) => Number.isFinite(index) && index >= 0)
          : [0, 1, 2]
              .slice(0, capacity)
              .filter((index) => !resolvedOccupied.includes(index));
      const freeLabels =
        Array.isArray(row.freeSeatLabels) && row.freeSeatLabels.length
          ? row.freeSeatLabels
          : freeIndices.map((index) => {
              const names = ["Front seat", "Rear left seat", "Rear right seat"];
              return names[index] || `Seat ${index + 1}`;
            });
      const takenNow = Math.max(taken, resolvedOccupied.length, capacity - freeFromApi);
      if (freeIndices.length <= 0 && takenNow >= capacity) return null;
      return {
        id: row.id,
        name: row.pickupLabel?.split(",")[0] || "Open Along",
        rating: 4.9,
        vehicle: "Along car",
        colour: "Shared",
        plate: "",
        latitude: lat,
        longitude: lng,
        heading: 0,
        seats: capacity,
        taken: takenNow,
        occupiedIndices: resolvedOccupied,
        freeSeatIndices: freeIndices,
        freeSeatLabels: freeLabels,
        routePickup: routePick,
        routeDropoff: routeDrop,
        stops: [],
        riders,
        routeQuote,
        area: `${(row.pickupLabel || "Pickup").split(",")[0]} → ${(row.dropoffLabel || "Dropoff").split(",")[0]}`,
        etaMin,
        joinable: true,
        inProgress,
        aloneFare,
        yourFare,
        yourKm,
      } satisfies PricedPool;
    })
    .filter((row): row is PricedPool => Boolean(row))
    .sort((a, b) => {
      // Ongoing cars with open seats first — booker should see what's free.
      if (Boolean(a.inProgress) !== Boolean(b.inProgress)) return a.inProgress ? -1 : 1;
      if (a.taken !== b.taken) return b.taken - a.taken;
      return kmBetween(pickup, a) - kmBetween(pickup, b);
    });
}

export function isJoinablePoolId(id?: string | null) {
  if (!id) return false;
  if (id.startsWith("along_drv_")) return false;
  if (id.startsWith("pool_wuse") || id.startsWith("pool_garki") || id.startsWith("pool_maitama") || id.startsWith("pool_airport")) {
    return false;
  }
  return id.startsWith("pool_");
}
