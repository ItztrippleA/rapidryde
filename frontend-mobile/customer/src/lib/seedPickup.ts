import { readDevicePosition } from "./devicePosition";
import type { Pin } from "./geo";
import { isGenericPlaceLabel, reverseGeocodeLabel, type Place } from "./places";
import { useCustomerStore } from "../store/useCustomerStore";

/** True when pickup should track GPS (missing or auto "here" pin). */
export function pickupFollowsGps(pickup: Place | null | undefined) {
  return !pickup || pickup.id === "here" || isGenericPlaceLabel(pickup.label);
}

/** Apply a known GPS pin as booking pickup when appropriate. */
export function applyGpsPickup(pin: Pin, label = "Current location", force = false): Place {
  const place: Place = { id: "here", label, ...pin };
  const store = useCustomerStore.getState();
  store.setCoords(pin);
  if (force || pickupFollowsGps(store.booking.pickup)) {
    store.setPickup(place);
  }
  return place;
}

/**
 * Read GPS, store coords, and set booking pickup when missing or still the
 * auto "current location" pin. Pass `force` after sign-in / sign-up / home mount.
 */
export async function seedPickupFromGps(options?: { force?: boolean }): Promise<Place | null> {
  try {
    const store = useCustomerStore.getState();
    // Paint the pin we already have before waiting on a cold GPS fix.
    if (store.coords) {
      applyGpsPickup(store.coords, "Current location", options?.force === true);
    }
    const fix = await readDevicePosition(6_000, useCustomerStore.getState().coords);
    if (!fix.ok) {
      // Still seed from last known / store coords so home never starts with empty pickup.
      if (store.coords && (options?.force || pickupFollowsGps(store.booking.pickup))) {
        return applyGpsPickup(store.coords, "Current location", options?.force === true);
      }
      return null;
    }

    const pin = fix.pin;
    const label =
      (await reverseGeocodeLabel(pin)) ||
      (fix.source === "simulator" ? "Current location (simulator)" : "Current location");
    return applyGpsPickup(pin, label, options?.force === true);
  } catch {
    return null;
  }
}
