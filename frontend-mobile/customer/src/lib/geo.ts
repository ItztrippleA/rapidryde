export type Pin = { latitude: number; longitude: number; heading?: number | null };

export function kmBetween(a: Pin, b: Pin) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Where a pin projects onto the segment a→b (km plane): `t` runs 0..1 along it.
 * Used to keep Along car pooling on the same corridor as the rider.
 */
export function segmentProjection(pin: Pin, a: Pin, b: Pin) {
  const latKm = 111.32;
  const lngKm = 111.32 * Math.max(0.2, Math.cos((a.latitude * Math.PI) / 180));
  const ax = a.longitude * lngKm;
  const ay = a.latitude * latKm;
  const bx = b.longitude * lngKm;
  const by = b.latitude * latKm;
  const px = pin.longitude * lngKm;
  const py = pin.latitude * latKm;
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq > 0 ? ((px - ax) * abx + (py - ay) * aby) / lenSq : 0;
  const clamped = Math.max(0, Math.min(1, t));
  return {
    t,
    distanceKm: Math.hypot(px - (ax + clamped * abx), py - (ay + clamped * aby)),
  };
}

/** Degrees clockwise from north. */
export function bearing(from: Pin, to: Pin) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const toDeg = (value: number) => (value * 180) / Math.PI;
  const φ1 = toRad(from.latitude);
  const φ2 = toRad(to.latitude);
  const Δλ = toRad(to.longitude - from.longitude);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Prefer device heading; otherwise infer from movement. */
export function resolveHeading(
  pin: Pin | null | undefined,
  previous: Pin | null | undefined,
  fallback = 0,
) {
  if (pin?.heading != null && Number.isFinite(pin.heading) && pin.heading >= 0) {
    return pin.heading;
  }
  if (pin && previous && kmBetween(previous, pin) > 0.008) {
    return bearing(previous, pin);
  }
  return fallback;
}

/**
 * Point slightly ahead of the vehicle so a pitched camera reads as 3rd-person
 * chase (car lower on screen, road ahead).
 */
export function chaseFocus(pin: Pin, headingDeg: number, aheadMeters = 70): Pin {
  const rad = ((headingDeg % 360) * Math.PI) / 180;
  const metersPerDegLat = 111_320;
  const metersPerDegLng = 111_320 * Math.max(0.2, Math.cos((pin.latitude * Math.PI) / 180));
  return {
    latitude: pin.latitude + (Math.cos(rad) * aheadMeters) / metersPerDegLat,
    longitude: pin.longitude + (Math.sin(rad) * aheadMeters) / metersPerDegLng,
    heading: headingDeg,
  };
}

/**
 * Heading that keeps the car nose along the road polyline (look-ahead), not raw
 * compass wobble. Falls back when the path is too short or far away.
 */
export function headingAlongPath(
  pin: Pin | null | undefined,
  path: Pin[] | null | undefined,
  fallback = 0,
  lookAheadMeters = 40,
): number {
  if (!pin || !path || path.length < 2) return fallback;
  let bestIndex = 0;
  let bestKm = Number.POSITIVE_INFINITY;
  for (let i = 0; i < path.length; i += 1) {
    const d = kmBetween(pin, path[i]);
    if (d < bestKm) {
      bestKm = d;
      bestIndex = i;
    }
  }
  if (bestKm > 0.35) return fallback;

  let traveled = 0;
  let target = path[Math.min(bestIndex + 1, path.length - 1)];
  for (let i = bestIndex; i < path.length - 1; i += 1) {
    const next = path[i + 1];
    const stepM = kmBetween(path[i], next) * 1000;
    traveled += stepM;
    target = next;
    if (traveled >= lookAheadMeters) break;
  }
  if (kmBetween(pin, target) < 0.003 && bestIndex + 1 < path.length) {
    target = path[bestIndex + 1];
  }
  return bearing(pin, target);
}

export function pathKm(points: Pin[]) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += kmBetween(points[i - 1], points[i]);
  return total;
}

/** Closest polyline vertex to a pin (km). */
export function nearestPathIndex(pin: Pin, path: Pin[]): { index: number; km: number } {
  let index = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < path.length; i += 1) {
    const d = kmBetween(pin, path[i]);
    if (d < best) {
      best = d;
      index = i;
    }
  }
  return { index, km: best };
}

/** How far the pin sits from the road polyline (km). */
export function distanceToPathKm(pin: Pin, path: Pin[] | null | undefined): number {
  if (!path || path.length < 2) return Number.POSITIVE_INFINITY;
  return nearestPathIndex(pin, path).km;
}

/**
 * Remaining road ahead of the vehicle — drops vertices already passed so the
 * drawn polyline shrinks like Google Maps as you drive.
 */
export function trimPathAhead(pin: Pin, path: Pin[]): Pin[] {
  if (path.length < 2) return path;
  const { index, km } = nearestPathIndex(pin, path);
  if (km > 0.25) return path;
  const start = Math.min(index, path.length - 2);
  const rest = path.slice(start);
  if (!rest.length) return path;
  if (kmBetween(pin, rest[0]) > 0.01) return [pin, ...rest];
  return rest.length >= 2 ? rest : path;
}

/** Drop waypoints the vehicle has already reached (~60 m). */
export function remainingStops(origin: Pin, stops: Pin[], passKm = 0.06): Pin[] {
  return stops.filter((stop) => kmBetween(origin, stop) > passKm);
}

export function lerpPin(from: Pin, to: Pin, t: number): Pin {
  const amount = Math.min(1, Math.max(0, t));
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * amount,
    longitude: from.longitude + (to.longitude - from.longitude) * amount,
  };
}
