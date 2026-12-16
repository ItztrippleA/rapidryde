import { useEffect } from "react";
import { router, usePathname } from "expo-router";
import {
  isOpenCustomerTrip,
  isOpenTripAllowedPath,
  pathForOpenTrip,
} from "../lib/openTrip";
import { useCustomerStore } from "../store/useCustomerStore";

/**
 * One live trip at a time: while searching / en route / on trip, keep the
 * customer on matching or trip (not home / book).
 */
export function useOpenTripLock(enabled = true) {
  const trip = useCustomerStore((s) => s.trip);
  const pathname = usePathname();

  useEffect(() => {
    if (!enabled || !isOpenCustomerTrip(trip)) return;
    const target = pathForOpenTrip(trip);
    const path = pathname || "";
    // Safety stays reachable; only migrate matching ↔ trip for stage changes.
    if (path.includes("safety")) return;
    if (isOpenTripAllowedPath(path)) {
      if (target === "/matching" && !path.includes("matching")) {
        router.replace("/matching");
      } else if (target === "/trip" && path.includes("matching")) {
        router.replace("/trip");
      }
      return;
    }
    router.replace(target);
  }, [enabled, trip?.id, trip?.stage, pathname]);
}
