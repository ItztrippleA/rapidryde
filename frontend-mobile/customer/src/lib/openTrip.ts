import type { CustomerTrip, TripStage } from "../store/useCustomerStore";

const OPEN_STAGES: ReadonlySet<TripStage> = new Set([
  "searching",
  "assigned",
  "to_pickup",
  "arrived",
  "on_trip",
  "offline",
]);

/** Customer may only have one live ride; these stages block a new booking. */
export function isOpenCustomerTrip(
  trip: CustomerTrip | null | undefined,
): trip is CustomerTrip {
  return Boolean(trip && OPEN_STAGES.has(trip.stage));
}

export function pathForOpenTrip(trip: CustomerTrip): "/matching" | "/trip" {
  return trip.stage === "searching" ? "/matching" : "/trip";
}

/** Screens allowed while a live trip owns the session. */
export function isOpenTripAllowedPath(pathname: string | null | undefined) {
  const path = (pathname || "").replace(/\/$/, "") || "/";
  if (path === "/trip" || path.endsWith("/trip")) return true;
  if (path === "/matching" || path.endsWith("/matching")) return true;
  if (path === "/safety" || path.endsWith("/safety")) return true;
  return false;
}
