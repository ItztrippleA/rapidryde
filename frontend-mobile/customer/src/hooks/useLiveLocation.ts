import { useEffect, useRef } from "react";
import * as Location from "expo-location";
import { DEV_FALLBACK_PIN, onSimulator } from "../lib/devicePosition";
import { resolveHeading, type Pin } from "../lib/geo";
import { applyGpsPickup, pickupFollowsGps } from "../lib/seedPickup";
import { useCustomerStore } from "../store/useCustomerStore";

/**
 * Keep customer coords (+ heading) fresh while the signed-in app shell is open
 * so the live board and trip maps can rotate / follow correctly.
 * Also seeds / updates booking pickup from GPS when it still tracks "here".
 */
export function useLiveLocation(active: boolean) {
  const hasSession = useCustomerStore((s) => s.hasSession);
  const setCoords = useCustomerStore((s) => s.setCoords);
  const lastPin = useRef<Pin | null>(null);
  const lastHeading = useRef(0);

  useEffect(() => {
    if (!active || !hasSession) return;
    let cancelled = false;
    let watch: Location.LocationSubscription | null = null;

    const apply = (next: Pin) => {
      const heading = resolveHeading(next, lastPin.current, lastHeading.current);
      lastHeading.current = heading;
      lastPin.current = next;
      const pin = { ...next, heading };
      setCoords(pin);
      const pickup = useCustomerStore.getState().booking.pickup;
      if (pickupFollowsGps(pickup)) {
        applyGpsPickup(pin, pickup?.label || "Current location");
      }
    };

    void (async () => {
      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;
        if (permission.status !== "granted") {
          if (onSimulator()) {
            apply(useCustomerStore.getState().coords ?? DEV_FALLBACK_PIN);
          }
          return;
        }

        // 1. OS-cached fix first — the map must never sit on the fallback pin
        // while a cold GPS fix warms up.
        const cached = await Location.getLastKnownPositionAsync({
          maxAge: 15 * 60_000,
        }).catch(() => null);
        if (cancelled) return;
        if (cached?.coords) {
          apply({
            latitude: cached.coords.latitude,
            longitude: cached.coords.longitude,
            heading:
              cached.coords.heading != null && cached.coords.heading >= 0
                ? cached.coords.heading
                : null,
          });
        }

        // 2. Fresh fix, generous timeout. A failed fix must not skip the watch.
        const current = await Promise.race([
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
        ]).catch(() => null);
        if (cancelled) return;
        if (current?.coords) {
          apply({
            latitude: current.coords.latitude,
            longitude: current.coords.longitude,
            heading:
              current.coords.heading != null && current.coords.heading >= 0
                ? current.coords.heading
                : null,
          });
        } else if (onSimulator() && !useCustomerStore.getState().coords) {
          apply(DEV_FALLBACK_PIN);
        }

        // 3. Always watch, so movement keeps the pin current.
        watch = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            distanceInterval: 8,
            timeInterval: 2_000,
          },
          (position) => {
            apply({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              heading:
                position.coords.heading != null && position.coords.heading >= 0
                  ? position.coords.heading
                  : null,
            });
          },
        );
      } catch {
        /* seedPickup / one-shot paths still fill coords when possible */
      }
    })();

    return () => {
      cancelled = true;
      watch?.remove();
    };
  }, [active, hasSession, setCoords]);
}
