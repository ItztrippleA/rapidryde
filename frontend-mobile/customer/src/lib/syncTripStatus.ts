import { api, hasApi } from "./api";
import { useCustomerStore, type TripStage } from "../store/useCustomerStore";

type RideSnapshot = {
  id?: string;
  status?: string;
};

const OPEN = new Set([
  "searching",
  "scheduled",
  "assigned",
  "to_pickup",
  "arrived",
  "on_trip",
]);

/** Avoid double finish/navigate when socket + poll both see the same close. */
let lastClosedId = "";

function mapStage(status: string): TripStage | null {
  const value = status.toLowerCase();
  if (value === "searching") return "searching";
  if (value === "scheduled") return "scheduled";
  if (value === "assigned" || value === "to_pickup") return "to_pickup";
  if (value === "arrived") return "arrived";
  if (value === "on_trip") return "on_trip";
  if (value === "completed") return "completed";
  if (value === "cancelled") return "cancelled";
  if (value === "timeout") return "timeout";
  if (value === "no_drivers") return "no_drivers";
  return null;
}

function closeLocally(
  tripId: string,
  stage: "completed" | "cancelled" | "timeout" | "no_drivers",
): TripPollResult {
  if (lastClosedId === tripId) return { kind: "skip" };
  lastClosedId = tripId;
  useCustomerStore.getState().finishTrip(stage);
  if (stage === "completed") return { kind: "completed", tripId };
  return { kind: "closed", tripId, stage };
}

export type TripPollResult =
  | { kind: "skip" }
  | { kind: "open"; stage: TripStage }
  | { kind: "completed"; tripId: string }
  | { kind: "closed"; tripId: string; stage: "cancelled" | "timeout" | "no_drivers" };

/**
 * HTTP poll for the live trip when sockets are down / app resumed.
 * Only closes locally when the server ride itself reports a terminal status —
 * never because `/rides/active/current` was empty (that caused false "trip ended"
 * on the customer while the driver stayed live).
 */
export async function syncActiveTripStatus(): Promise<TripPollResult> {
  if (!hasApi()) return { kind: "skip" };
  const trip = useCustomerStore.getState().trip;
  if (!trip || trip.sample) return { kind: "skip" };
  if (
    trip.stage === "completed" ||
    trip.stage === "cancelled" ||
    trip.stage === "timeout" ||
    trip.stage === "no_drivers"
  ) {
    return { kind: "skip" };
  }

  try {
    const ride = await api<RideSnapshot>(`/rides/${encodeURIComponent(trip.id)}`);
    const raw = String(ride?.status || "").toLowerCase();
    const stage = mapStage(raw);
    if (!stage) return { kind: "skip" };

    if (stage === "completed") {
      return closeLocally(trip.id, "completed");
    }

    if (stage === "cancelled" || stage === "timeout" || stage === "no_drivers") {
      return closeLocally(trip.id, stage);
    }

    if (OPEN.has(stage) && stage !== trip.stage) {
      useCustomerStore.getState().patchTrip({ stage });
    }
    return { kind: "open", stage };
  } catch {
    // Network / auth blip — keep the local trip open. Optionally refresh stage from
    // active/current only when it is clearly the same open ride.
    try {
      const current = await api<RideSnapshot | null>("/rides/active/current");
      if (current?.id && current.id === trip.id) {
        const stage = mapStage(String(current.status || ""));
        if (stage === "completed") {
          return closeLocally(trip.id, "completed");
        }
        if (stage === "cancelled" || stage === "timeout" || stage === "no_drivers") {
          return closeLocally(trip.id, stage);
        }
        if (stage && OPEN.has(stage) && stage !== trip.stage) {
          useCustomerStore.getState().patchTrip({ stage });
        }
        return { kind: "open", stage: (stage as TripStage) || trip.stage };
      }
    } catch {
      /* stay quiet while offline */
    }
    return { kind: "skip" };
  }
}
