import { useEffect, useState } from "react";
import { api, hasApi } from "../lib/api";
import { useCustomerStore } from "../store/useCustomerStore";

const FALLBACK_FREE_MIN = 10;

function formatClock(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

type WaitingStatus = {
  active?: {
    freeUntilAt?: number;
    arrivedAt?: number;
    chargeStartsAt?: number;
  } | null;
  freeWaitMinutes?: number;
  waitPerMinute?: number;
  /** Present on newer API responses — used to drop the timer after Start trip. */
  rideStatus?: string | null;
};

/** Free-wait countdown while the driver is at pickup (before the trip starts). */
export function useArrivalWaitCountdown(rideId: string | undefined, active: boolean) {
  const [freeUntilAt, setFreeUntilAt] = useState<number | null>(null);
  const [waitPerMinute, setWaitPerMinute] = useState(40);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!active || !rideId || rideId.startsWith("sample")) {
      setFreeUntilAt(null);
      return;
    }

    let cancelled = false;
    setFreeUntilAt(Date.now() + FALLBACK_FREE_MIN * 60_000);

    const sync = () => {
      if (!hasApi()) return;
      void api<WaitingStatus>(`/rides/${encodeURIComponent(rideId)}/waiting`)
        .then((body) => {
          if (cancelled) return;
          if (body.waitPerMinute != null) setWaitPerMinute(body.waitPerMinute);

          const rideStatus = String(body.rideStatus || "").toLowerCase();
          // Trip already started (or left arrived) — hide timer and advance local stage.
          if (rideStatus === "on_trip" || rideStatus === "completed" || rideStatus === "cancelled") {
            setFreeUntilAt(null);
            const trip = useCustomerStore.getState().trip;
            if (trip?.id === rideId && trip.stage === "arrived" && rideStatus === "on_trip") {
              useCustomerStore.getState().patchTrip({ stage: "on_trip" });
            }
            return;
          }

          if (body.active?.freeUntilAt) {
            setFreeUntilAt(body.active.freeUntilAt);
            return;
          }
          if (body.active?.arrivedAt) {
            const minutes = body.freeWaitMinutes ?? FALLBACK_FREE_MIN;
            setFreeUntilAt(body.active.arrivedAt + minutes * 60_000);
            return;
          }

          // No open waiting session (driver started trip / session ended) — stop the clock.
          setFreeUntilAt(null);
          const trip = useCustomerStore.getState().trip;
          if (trip?.id === rideId && trip.stage === "arrived") {
            // Waiting closed while we still show arrived → trip likely started; confirm via ride.
            void api<{ status?: string }>(`/rides/${encodeURIComponent(rideId)}`)
              .then((ride) => {
                if (cancelled) return;
                if (String(ride?.status || "").toLowerCase() === "on_trip") {
                  useCustomerStore.getState().patchTrip({ stage: "on_trip" });
                }
              })
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    };

    sync();
    const retry = setTimeout(sync, 1_200);
    // Poll often while waiting at pickup so Start trip clears the timer quickly.
    const poll = setInterval(sync, 5_000);
    const tick = setInterval(() => setNow(Date.now()), 1_000);

    return () => {
      cancelled = true;
      clearTimeout(retry);
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [active, rideId]);

  if (!active || freeUntilAt == null) {
    return { active: false as const, clock: "", expired: false, waitPerMinute };
  }

  const remainingMs = Math.max(0, freeUntilAt - now);
  return {
    active: true as const,
    clock: formatClock(remainingMs),
    expired: remainingMs <= 0,
    waitPerMinute,
    remainingMs,
  };
}
