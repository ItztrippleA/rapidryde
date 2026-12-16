/** Prefer server pin; otherwise a stable 4-digit code from the ride id (both apps match). */
export function resolvePickupPin(rideId: string, serverPin?: string | null) {
  if (serverPin && /^\d{4}$/.test(serverPin)) return serverPin;
  return pinFromRideId(rideId);
}

export function pinFromRideId(rideId: string) {
  const seed = rideId.trim() || "ride";
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String(1000 + (hash >>> 0) % 9000);
}
