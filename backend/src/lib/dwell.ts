import { kmBetween, type LatLng } from './geo';

export type DwellSample = LatLng & { at: number };

export type DwellVerdict = {
  dwell: boolean;
  /** Metres from the window centroid to the farthest sample. */
  radiusM: number;
  /** Average speed along the path in the window. */
  avgSpeedKmh: number;
  /** How long the window spans. */
  windowMs: number;
  sampleCount: number;
  reason: 'area' | 'slow' | 'area_and_slow' | 'none';
};

/** How long a trip must already be on_trip before we start watching. */
export const DWELL_GRACE_MS = 2 * 60_000;
/** Rolling GPS window used to judge “stuck in one area”. */
export const DWELL_WINDOW_MS = 5 * 60_000;
/** Minimum window length before a verdict can fire. */
export const DWELL_MIN_WINDOW_MS = 4 * 60_000;
/** Confined to roughly this radius ⇒ same area. */
export const DWELL_RADIUS_M = 100;
/** Path average below this ⇒ crawling / stop-start in place. */
export const DWELL_SLOW_KMH = 6;
/** Do not re-prompt the same ride more often than this. */
export const DWELL_COOLDOWN_MS = 12 * 60_000;

/**
 * True when recent samples stay inside a small area and/or crawl slowly
 * for longer than normal — not only a perfect zero-speed pin.
 */
export function evaluateDwell(
  samples: DwellSample[],
  now = Date.now(),
): DwellVerdict {
  const window = samples
    .filter(
      (point) =>
        Number.isFinite(point.latitude) &&
        Number.isFinite(point.longitude) &&
        point.at >= now - DWELL_WINDOW_MS,
    )
    .sort((a, b) => a.at - b.at);

  if (window.length < 4) {
    return {
      dwell: false,
      radiusM: 0,
      avgSpeedKmh: 0,
      windowMs: 0,
      sampleCount: window.length,
      reason: 'none',
    };
  }

  const first = window[0]!;
  const last = window[window.length - 1]!;
  const windowMs = Math.max(0, last.at - first.at);
  if (windowMs < DWELL_MIN_WINDOW_MS) {
    return {
      dwell: false,
      radiusM: 0,
      avgSpeedKmh: 0,
      windowMs,
      sampleCount: window.length,
      reason: 'none',
    };
  }

  const centroid = {
    latitude:
      window.reduce((sum, point) => sum + point.latitude, 0) / window.length,
    longitude:
      window.reduce((sum, point) => sum + point.longitude, 0) / window.length,
  };

  let radiusKm = 0;
  let pathKm = 0;
  for (let i = 0; i < window.length; i += 1) {
    const point = window[i]!;
    radiusKm = Math.max(radiusKm, kmBetween(centroid, point));
    if (i > 0) pathKm += kmBetween(window[i - 1]!, point);
  }

  const hours = windowMs / 3_600_000;
  const avgSpeedKmh = hours > 0 ? pathKm / hours : 0;
  const radiusM = radiusKm * 1000;
  const confined = radiusM <= DWELL_RADIUS_M;
  const slow = avgSpeedKmh <= DWELL_SLOW_KMH;
  const dwell = confined || slow;

  return {
    dwell,
    radiusM: Math.round(radiusM),
    avgSpeedKmh: Math.round(avgSpeedKmh * 10) / 10,
    windowMs,
    sampleCount: window.length,
    reason: dwell
      ? confined && slow
        ? 'area_and_slow'
        : confined
          ? 'area'
          : 'slow'
      : 'none',
  };
}
