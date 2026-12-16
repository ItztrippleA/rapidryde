import { apiBase, hasApi, placesKey } from "./api";
import { kmBetween, type Pin } from "./geo";

export type RouteEstimate = {
  km: number;
  minutes: number;
  staticMinutes: number;
  trafficMinutes: number;
  trafficDelaySec: number;
  delayPercentage: number;
  isTrafficHeavy: boolean;
  source: "google" | "estimate" | "osrm";
  routingPreference?: string;
  computedAt: number;
  polyline?: string;
};

/** Decode a Google / OSRM encoded polyline into lat/lng points. */
export function decodePolyline(encoded: string): Pin[] {
  if (!encoded) return [];
  const points: Pin[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    points.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return points;
}

function haversineEstimate(from: Pin, to: Pin, stops: Pin[] = []): RouteEstimate {
  const points = [from, ...stops, to];
  let km = 0;
  for (let i = 1; i < points.length; i += 1) km += kmBetween(points[i - 1], points[i]);
  const roadKm = Math.max(0.3, Number((km * 1.25).toFixed(1)));
  const minutes = Math.max(2, Math.round((roadKm / 25) * 60));
  return {
    km: roadKm,
    minutes,
    staticMinutes: minutes,
    trafficMinutes: minutes,
    trafficDelaySec: 0,
    delayPercentage: 0,
    isTrafficHeavy: false,
    source: "estimate",
    computedAt: Date.now(),
  };
}

function parseDurationSec(value?: string) {
  if (!value) return 0;
  const match = /^([\d.]+)s$/i.exec(value.trim());
  return match ? Number(match[1]) : 0;
}

function pack(
  km: number,
  staticSec: number,
  trafficSec: number,
  source: "google" | "estimate" | "osrm",
): RouteEstimate {
  const base = Math.max(1, staticSec);
  const traffic = Math.max(base, trafficSec);
  const trafficDelaySec = Math.max(0, Math.round(traffic - base));
  const delayPercentage = Number(((trafficDelaySec / base) * 100).toFixed(1));
  return {
    km,
    minutes: Math.max(1, Math.round(traffic / 60)),
    staticMinutes: Math.max(1, Math.round(base / 60)),
    trafficMinutes: Math.max(1, Math.round(traffic / 60)),
    trafficDelaySec,
    delayPercentage,
    isTrafficHeavy: delayPercentage >= 30 && trafficDelaySec >= 5 * 60,
    source,
    computedAt: Date.now(),
  };
}

async function googleRoute(
  from: Pin,
  to: Pin,
  stops: Pin[] = [],
  preference: "TRAFFIC_UNAWARE" | "TRAFFIC_AWARE" | "TRAFFIC_AWARE_OPTIMAL" = "TRAFFIC_AWARE",
): Promise<RouteEstimate | null> {
  if (!placesKey) return null;
  try {
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": placesKey,
        "X-Goog-FieldMask":
          "routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: from.latitude, longitude: from.longitude } } },
        destination: { location: { latLng: { latitude: to.latitude, longitude: to.longitude } } },
        intermediates: stops.map((stop) => ({
          location: { latLng: { latitude: stop.latitude, longitude: stop.longitude } },
        })),
        travelMode: "DRIVE",
        routingPreference: preference,
        languageCode: "en-NG",
        regionCode: "NG",
      }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      routes?: {
        duration?: string;
        staticDuration?: string;
        distanceMeters?: number;
        polyline?: { encodedPolyline?: string };
      }[];
    };
    const route = payload.routes?.[0];
    if (!route?.distanceMeters) return null;
    const trafficSec = parseDurationSec(route.duration);
    const staticSec = parseDurationSec(route.staticDuration) || trafficSec;
    return {
      ...pack(
        Math.max(0.1, Number((route.distanceMeters / 1000).toFixed(1))),
        staticSec,
        trafficSec,
        "google",
      ),
      polyline: route.polyline?.encodedPolyline,
    };
  } catch {
    return null;
  }
}

async function osrmRoute(from: Pin, to: Pin, stops: Pin[] = []): Promise<RouteEstimate | null> {
  try {
    const coords = [from, ...stops, to]
      .map((point) => `${point.longitude},${point.latitude}`)
      .join(";");
    const response = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=polyline`,
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      code?: string;
      routes?: { distance?: number; duration?: number; geometry?: string }[];
    };
    if (payload.code && payload.code !== "Ok") return null;
    const route = payload.routes?.[0];
    if (!route?.geometry || !route.distance) return null;
    const minutes = Math.max(1, Math.round((route.duration || 0) / 60));
    return {
      km: Math.max(0.1, Number((route.distance / 1000).toFixed(1))),
      minutes,
      staticMinutes: minutes,
      trafficMinutes: minutes,
      trafficDelaySec: 0,
      delayPercentage: 0,
      isTrafficHeavy: false,
      source: "osrm",
      computedAt: Date.now(),
      polyline: route.geometry,
    };
  } catch {
    return null;
  }
}

/** Attach road geometry when an ETA came back without a polyline. */
async function withPolyline(
  base: RouteEstimate,
  from: Pin,
  to: Pin,
  stops: Pin[],
  preference: "TRAFFIC_UNAWARE" | "TRAFFIC_AWARE" | "TRAFFIC_AWARE_OPTIMAL",
): Promise<RouteEstimate> {
  if (base.polyline && decodePolyline(base.polyline).length >= 2) return base;
  const google = await googleRoute(from, to, stops, preference);
  if (google?.polyline) {
    return {
      ...base,
      polyline: google.polyline,
      source: base.source === "estimate" ? "google" : base.source,
      km: google.km || base.km,
      minutes: google.minutes || base.minutes,
    };
  }
  const osrm = await osrmRoute(from, to, stops);
  if (osrm?.polyline) {
    return {
      ...base,
      polyline: osrm.polyline,
      km: base.source === "estimate" ? osrm.km : base.km,
      minutes: base.source === "estimate" ? osrm.minutes : base.minutes,
      source: base.source === "estimate" ? "osrm" : base.source,
    };
  }
  return base;
}

/** Prefer backend `/routes/estimate`; always fill polyline via Google/OSRM when missing. */
export async function estimateRoute(
  from: Pin,
  to: Pin,
  stops: Pin[] = [],
  preference: "TRAFFIC_UNAWARE" | "TRAFFIC_AWARE" | "TRAFFIC_AWARE_OPTIMAL" = "TRAFFIC_AWARE",
): Promise<RouteEstimate> {
  const fallback = haversineEstimate(from, to, stops);

  if (hasApi()) {
    try {
      const via = stops.map((stop) => `${stop.latitude},${stop.longitude}`).join("|");
      const params = new URLSearchParams({
        fromLat: String(from.latitude),
        fromLng: String(from.longitude),
        toLat: String(to.latitude),
        toLng: String(to.longitude),
        preference,
      });
      if (via) params.set("via", via);
      const response = await fetch(`${apiBase}/routes/estimate?${params.toString()}`);
      if (response.ok) {
        const body = (await response.json()) as RouteEstimate;
        if (body?.km > 0 && body?.minutes > 0) {
          return withPolyline(
            { ...body, computedAt: body.computedAt || Date.now() },
            from,
            to,
            stops,
            preference,
          );
        }
      }
    } catch {
      /* try client routers */
    }
  }

  const google = await googleRoute(from, to, stops, preference);
  if (google) return google;

  const osrm = await osrmRoute(from, to, stops);
  if (osrm) return osrm;

  return fallback;
}

/** True when the path looks like decoded road geometry (not a 2-point stub). */
export function isRoadPath(path: Pin[] | null | undefined): path is Pin[] {
  return Boolean(path && path.length > 2);
}

/** Driving path coordinates for map polylines (not a straight line). */
export async function fetchRoutePath(from: Pin, to: Pin, stops: Pin[] = []): Promise<Pin[]> {
  // Geometry first — OSRM is reliable when Google/Railway return ETA-only estimates.
  const osrm = await osrmRoute(from, to, stops);
  if (osrm?.polyline) {
    const decoded = decodePolyline(osrm.polyline);
    if (decoded.length >= 2) return decoded;
  }
  const google = await googleRoute(from, to, stops);
  if (google?.polyline) {
    const decoded = decodePolyline(google.polyline);
    if (decoded.length >= 2) return decoded;
  }
  const estimate = await estimateRoute(from, to, stops);
  if (estimate.polyline) {
    const decoded = decodePolyline(estimate.polyline);
    if (decoded.length >= 2) return decoded;
  }
  return [from, ...stops, to];
}

export function etaLabel(estimate: RouteEstimate | null | undefined) {
  if (!estimate) return "";
  if (estimate.isTrafficHeavy) {
    const delayMin = Math.max(1, Math.round(estimate.trafficDelaySec / 60));
    return `${estimate.minutes} min · +${delayMin} min traffic`;
  }
  return `${estimate.minutes} min`;
}
