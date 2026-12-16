import { useEffect, useRef } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { router } from "expo-router";
import { hasApi } from "../lib/api";
import { syncActiveTripStatus } from "../lib/syncTripStatus";
import { useCustomerStore } from "../store/useCustomerStore";

const FOREGROUND_MS = 8_000;
/** Keep trying while backgrounded — OS may throttle; resume still force-polls. */
const BACKGROUND_MS = 20_000;

/**
 * Poll the live ride over HTTP so a socket drop (or backgrounding) still
 * completes the trip and opens the rating screen when the driver finishes.
 */
export function useTripStatusPoll(active: boolean) {
  const tripId = useCustomerStore((s) => s.trip?.id);
  const tripStage = useCustomerStore((s) => s.trip?.stage);
  const sample = useCustomerStore((s) => s.trip?.sample);
  const appState = useRef(AppState.currentState);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!active || !hasApi() || !tripId || sample) return;
    if (
      tripStage === "completed" ||
      tripStage === "cancelled" ||
      tripStage === "timeout" ||
      tripStage === "no_drivers"
    ) {
      return;
    }

    let cancelled = false;

    const apply = async () => {
      if (cancelled || inFlight.current) return;
      inFlight.current = true;
      try {
        const result = await syncActiveTripStatus();
        if (cancelled) return;
        if (result.kind === "completed") {
          router.replace("/summary");
          return;
        }
        if (result.kind === "closed") {
          if (result.stage === "cancelled") {
            useCustomerStore.getState().addNotice(
              "Trip cancelled",
              "This trip was cancelled.",
            );
          }
          router.replace("/home");
        }
      } finally {
        inFlight.current = false;
      }
    };

    const arm = (state: AppStateStatus) => {
      if (timer.current) clearInterval(timer.current);
      const ms = state === "active" ? FOREGROUND_MS : BACKGROUND_MS;
      timer.current = setInterval(() => {
        void apply();
      }, ms);
    };

    void apply();
    arm(appState.current);

    const sub = AppState.addEventListener("change", (next) => {
      const prev = appState.current;
      appState.current = next;
      if (next === "active" && prev !== "active") {
        void apply();
      }
      // One last check when leaving the foreground (best-effort before suspend).
      if (next !== "active" && prev === "active") {
        void apply();
      }
      arm(next);
    });

    return () => {
      cancelled = true;
      if (timer.current) clearInterval(timer.current);
      sub.remove();
    };
  }, [active, tripId, tripStage, sample]);
}
