import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import { Ionicons } from "@expo/vector-icons";
import Svg, { Ellipse, Path, Rect } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePalette } from "../../theme/Theme";
import { brand } from "../../theme/tokens";
import {
  chaseFocus,
  distanceToPathKm,
  headingAlongPath,
  kmBetween,
  remainingStops,
  resolveHeading,
  trimPathAhead,
  type Pin,
} from "../../lib/geo";
import type { NearbyCar } from "../../lib/dummy";
import { fetchRoutePath, isRoadPath } from "../../lib/routing";
import { Text } from "../ui/Typography";

export type CityMapHandle = {
  recenter: () => void;
};

const ABUJA = { latitude: 9.0765, longitude: 7.3986 };

/**
 * Google Maps on iOS + Android when a Maps key is present (EAS production embeds it).
 * Without a key, fall back to the platform default so MapView still mounts.
 */
const mapsKey = (
  process.env.EXPO_PUBLIC_GOOGLE_MAPS_KEY ||
  process.env.EXPO_PUBLIC_GOOGLE_PLACES_KEY ||
  ""
).trim();
const mapProvider = mapsKey ? PROVIDER_GOOGLE : undefined;

/** ~street-block zoom so pin adjustments are easy to judge. */
const STREET_DELTA = 0.0026;
/** Slightly wider when opening pick mode without an explicit street zoom. */
const PICK_DELTA = 0.008;

export const CityMap = forwardRef<
  CityMapHandle,
  {
    coords?: Pin | null;
    pickup?: (Pin & { label?: string }) | null;
    dropoff?: (Pin & { label?: string }) | null;
    stops?: Pin[];
    driver?: Pin | null;
    cars?: NearbyCar[];
    searching?: boolean;
    /** Fixed-pin pick mode: parent draws the pin; map pans underneath. */
    pickCenter?: boolean;
    pickPoint?: { x: number; y: number } | null;
    /** Extra bottom padding so the sheet does not cover the focus area. */
    pickBottomPad?: number;
    contentBottomPad?: number;
    streetZoom?: boolean;
    pickupEta?: string | null;
    dropoffEta?: string | null;
    approachLeg?: boolean;
    navigationFollow?: boolean;
    followTarget?: "driver" | "self";
    chase?: boolean;
    followNonce?: string | number;
    /** Hide the built-in FAB when the parent renders recenter above chat. */
    showRecenterFab?: boolean;
    onMarkerPress?: (kind: "pickup" | "drop") => void;
    onDrag?: (pin: Pin) => void;
    onDragStart?: () => void;
  }
>(function CityMap(
  {
    coords,
    pickup,
    dropoff,
    stops,
    driver,
    cars,
    onDrag,
    onDragStart,
    pickCenter,
    /** Screen point of the fixed pin tip. Defaults to top-center of the map. */
    pickPoint,
    pickBottomPad = 0,
    /** Keep route markers in the visible top half above a bottom sheet. */
    contentBottomPad = 0,
    /** Force street-block camera when adjusting a pin. */
    streetZoom = false,
    /** Closest car minutes to pickup, e.g. "3 min". */
    pickupEta,
    /** Arrival clock / trip time on dropoff, e.g. "4:52 PM". */
    dropoffEta,
    /** When set with a driver pin, draw the approach route driver → pickup. */
    approachLeg = false,
    /** Trip mode: keep the camera on the moving car (Google Maps–style follow). */
    navigationFollow = false,
    /** Who the follow camera tracks. Defaults to the driver pin on trips. */
    followTarget = "driver" as "driver" | "self",
    /** 3rd-person chase (pitched, looking ahead). */
    chase = false,
    /** Bump when trip stage changes so follow re-locks. */
    followNonce,
    showRecenterFab = true,
    onMarkerPress,
  },
  ref,
) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapView>(null);
  const lastPinNav = useRef(0);
  const [following, setFollowing] = useState(navigationFollow);
  const window = useWindowDimensions();
  const [layout, setLayout] = useState({ width: window.width, height: window.height });
  const width = layout.width || window.width;
  const height = layout.height || window.height;
  const safeStops = (stops ?? []).filter((pin): pin is Pin => Boolean(pin && Number.isFinite(pin.latitude) && Number.isFinite(pin.longitude)));
  const [drivePath, setDrivePath] = useState<Pin[]>([]);
  const [rerouteNonce, setRerouteNonce] = useState(0);
  const [shimmerAt, setShimmerAt] = useState(0);
  const focus = pickCenter ? pickup || dropoff || coords || ABUJA : null;
  /** After trip starts: thicker path + larger car. */
  const tripUnderway = Boolean(navigationFollow && !approachLeg && driver);
  /** Live nav: approach OR on-trip follow — always route from the moving car. */
  const liveNav = Boolean(
    !pickCenter && driver && ((approachLeg && pickup) || (navigationFollow && dropoff)),
  );
  const routeCoords = useMemo(() => {
    if (pickCenter) return [] as Pin[];
    if (drivePath.length >= 2) {
      return liveNav && driver ? trimPathAhead(driver, drivePath) : drivePath;
    }
    // Approach: path between the moving driver and the rider / pickup.
    if (approachLeg && driver && pickup) return [driver, pickup];
    if (approachLeg && driver && coords) return [driver, coords];
    if (liveNav && driver && dropoff) return [driver, ...remainingStops(driver, safeStops), dropoff];
    if (!pickup || !dropoff) return [] as Pin[];
    return [pickup, ...safeStops, dropoff];
  }, [
    pickCenter,
    liveNav,
    approachLeg,
    driver?.latitude,
    driver?.longitude,
    coords?.latitude,
    coords?.longitude,
    pickup?.latitude,
    pickup?.longitude,
    dropoff?.latitude,
    dropoff?.longitude,
    drivePath,
    safeStops,
  ]);
  const shimmerPath = useMemo(() => densifyPath(routeCoords, 48), [routeCoords]);
  const shimmerSegment = useMemo(
    () => sliceLoop(shimmerPath, shimmerAt, Math.max(6, Math.round(shimmerPath.length * 0.14))),
    [shimmerAt, shimmerPath],
  );
  const pickDelta = streetZoom || pickCenter ? STREET_DELTA : PICK_DELTA;
  /** Idle home: stay on the rider. Only frame a route once pickup+dropoff exist. */
  const rideRequested = Boolean(pickup && dropoff);
  const points = pickCenter
    ? [focus].filter((pin): pin is Pin => Boolean(pin))
    : rideRequested
      ? [coords, pickup, ...safeStops, dropoff, driver, ...(cars ?? [])].filter(
          (pin): pin is Pin => Boolean(pin),
        )
      : [coords].filter((pin): pin is Pin => Boolean(pin));
  const base = frame(points.length ? points : [ABUJA], pickCenter ? pickDelta : rideRequested ? undefined : 0.02);
  const anchor = pickPoint || { x: width / 2, y: Math.max(120, height * 0.22) };
  /** Shift region so the focus lat/lng sits under the top pin, not the screen middle. */
  const region = pickCenter
    ? streetRegion(focus || ABUJA, height, anchor.y, pickDelta)
    : base;
  const motionDriverHeading = useResolvedHeading(driver);
  const selfHeading = useResolvedHeading(coords);
  // Prefer the road polyline direction so the car always faces forward on the path.
  const driverHeading = useMemo(
    () => headingAlongPath(driver, routeCoords, motionDriverHeading),
    [
      driver?.latitude,
      driver?.longitude,
      motionDriverHeading,
      routeCoords.length > 1
        ? `${routeCoords[0].latitude.toFixed(4)},${routeCoords[routeCoords.length - 1].latitude.toFixed(4)},${routeCoords.length}`
        : "",
    ],
  );
  const followPin = followTarget === "self" ? coords : driver;
  const followHeading = followTarget === "self" ? selfHeading : driverHeading;
  const bottomPad = pickCenter ? pickBottomPad : contentBottomPad;
  /** Keep the car in the open top band — above the trip details card, below the status chip. */
  const navTopPad = navigationFollow ? Math.max(insets.top + 64, 80) : 0;
  // Keep enough room for the trip sheet without squeezing the car into a tiny band.
  const navBottomPad = navigationFollow
    ? Math.max(bottomPad, Math.round(height * 0.38), 220)
    : 0;
  const [followKick, setFollowKick] = useState(0);
  const followPinRef = useRef(followPin);
  const followHeadingRef = useRef(followHeading);
  followPinRef.current = followPin;
  followHeadingRef.current = followHeading;

  // Re-lock follow only when nav mode or trip stage changes — never on every GPS tick.
  useEffect(() => {
    if (navigationFollow) setFollowing(true);
  }, [navigationFollow, followNonce]);

  function frameFollowCamera(duration = 280) {
    const pin = followPinRef.current;
    if (!navigationFollow || !pin || !mapRef.current) return;
    const focus = chase ? chaseFocus(pin, followHeadingRef.current, 48) : pin;
    mapRef.current.animateCamera(
      {
        center: { latitude: focus.latitude, longitude: focus.longitude },
        heading: followHeadingRef.current,
        pitch: chase ? 52 : 38,
        zoom: chase ? 17.4 : 16.2,
      },
      { duration },
    );
  }

  function recenter() {
    setFollowing(true);
    setFollowKick((n) => n + 1);
    // Animate immediately — don't wait for the next follow effect tick.
    requestAnimationFrame(() => frameFollowCamera(320));
  }

  useImperativeHandle(ref, () => ({ recenter }), [navigationFollow, chase]);

  /**
   * Fetch a road path once per leg (approach / on-trip / pre-trip).
   * Mid-leg progress is local via trimPathAhead — do not re-hit the backend
   * every time the car moves.
   */
  const routeToKey = approachLeg && pickup
    ? `${pickup.latitude.toFixed(4)},${pickup.longitude.toFixed(4)}`
    : dropoff
      ? `${dropoff.latitude.toFixed(4)},${dropoff.longitude.toFixed(4)}`
      : "";
  const stopsKey = safeStops.map((stop) => `${stop.latitude.toFixed(4)},${stop.longitude.toFixed(4)}`).join("|");
  const routeLegKey = `${approachLeg ? "approach" : liveNav ? "live" : "trip"}:${routeToKey}:${stopsKey}`;

  useEffect(() => {
    if (pickCenter) {
      setDrivePath([]);
      return;
    }
    let alive = true;
    // Seed once from the current car position, then let trimPathAhead manage progress.
    if (liveNav && driver && approachLeg && pickup) {
      void fetchRoutePath(driver, pickup, []).then((path) => {
        if (!alive) return;
        if (isRoadPath(path) || path.length >= 2) setDrivePath(path);
      });
      return () => {
        alive = false;
      };
    }
    if (liveNav && driver && dropoff) {
      void fetchRoutePath(driver, dropoff, safeStops).then((path) => {
        if (!alive) return;
        if (isRoadPath(path) || path.length >= 2) setDrivePath(path);
      });
      return () => {
        alive = false;
      };
    }
    if (!pickup || !dropoff) {
      setDrivePath([]);
      return;
    }
    void fetchRoutePath(pickup, dropoff, safeStops).then((path) => {
      if (!alive) return;
      if (isRoadPath(path) || path.length >= 2) setDrivePath(path);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- leg identity only; not live GPS
  }, [pickCenter, routeLegKey, rerouteNonce]);

  // Drop stale geometry when the leg identity changes; keep prior path until the new fetch lands.
  const prevLegKey = useRef(routeLegKey);
  useEffect(() => {
    if (prevLegKey.current === routeLegKey) return;
    prevLegKey.current = routeLegKey;
    setDrivePath([]);
  }, [routeLegKey]);

  // Rare hard off-route only (e.g. wrong corridor) — not every GPS wobble.
  const lastRerouteAt = useRef(0);
  useEffect(() => {
    if (!liveNav || !driver || !isRoadPath(drivePath)) return;
    const away = distanceToPathKm(driver, drivePath);
    if (away < 0.25) return;
    const now = Date.now();
    if (now - lastRerouteAt.current < 45_000) return;
    lastRerouteAt.current = now;
    setRerouteNonce((n) => n + 1);
  }, [liveNav, driver?.latitude, driver?.longitude, drivePath]);

  /** Silver highlight — paused during live follow to avoid map thrash. */
  useEffect(() => {
    if (navigationFollow || shimmerPath.length < 4) {
      setShimmerAt(0);
      return;
    }
    const timer = setInterval(() => {
      setShimmerAt((index) => (index + 1) % shimmerPath.length);
    }, 80);
    return () => clearInterval(timer);
  }, [shimmerPath, navigationFollow]);

  /** Pick / adjust mode: zoom once to street level under the fixed pin tip (not on every drag). */
  useEffect(() => {
    if (!pickCenter || !focus) return;
    const next = streetRegion(focus, height, anchor.y, pickDelta);
    const timer = setTimeout(() => {
      mapRef.current?.animateToRegion(next, 420);
    }, 80);
    return () => clearTimeout(timer);
    // Remount via parent `key` when the seed pin changes; ignore live drag updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional one-shot street zoom
  }, [pickCenter, streetZoom, pickDelta, height, anchor.y]);

  /** Follow the rider on home until a ride (pickup + dropoff) is set. */
  useEffect(() => {
    if (navigationFollow || pickCenter || !mapRef.current || !coords) return;
    if (pickup && dropoff) return;
    const next = {
      latitude: coords.latitude,
      longitude: coords.longitude,
      latitudeDelta: 0.02,
      longitudeDelta: 0.02,
    };
    const timer = setTimeout(() => {
      mapRef.current?.animateToRegion(next, 350);
    }, 120);
    return () => clearTimeout(timer);
  }, [
    navigationFollow,
    pickCenter,
    pickup?.latitude,
    pickup?.longitude,
    dropoff?.latitude,
    dropoff?.longitude,
    // ~30 m buckets so GPS jitter does not constantly re-center.
    coords ? `${coords.latitude.toFixed(3)},${coords.longitude.toFixed(3)}` : "",
  ]);

  /**
   * Google-style navigation follow. Bucket coords (~11 m) so tiny GPS jitter
   * does not restart camera animations every tick (that felt like a map refresh).
   */
  const followBucket = followPin
    ? `${followPin.latitude.toFixed(4)},${followPin.longitude.toFixed(4)},${Math.round(followHeading / 8) * 8}`
    : "";
  useEffect(() => {
    if (!navigationFollow || !following || pickCenter || !followPin) return;
    frameFollowCamera(followKick > 0 ? 320 : 220);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    navigationFollow,
    following,
    chase,
    followNonce,
    followKick,
    pickCenter,
    followBucket,
  ]);

  useEffect(() => {
    if (navigationFollow || pickCenter || !mapRef.current) return;
    if (!pickup || !dropoff) return;
    /** Always include both ends so neither pin is dropped from the camera. */
    const routePoints =
      drivePath.length >= 2 ? drivePath : [pickup, ...safeStops, dropoff];
    const fitPoints = [pickup, dropoff, ...routePoints];
    /** Overlay sheet on full-screen maps; 0 = map band (book/fares) uses the whole view. */
    const sheetRatio = bottomPad > 0 ? Math.min(0.58, bottomPad / Math.max(height, 1)) : 0;
    const next = topHalfRegion(fitPoints, sheetRatio, width, height);
    const timer = setTimeout(() => {
      mapRef.current?.animateToRegion(next, 350);
    }, 200);
    return () => clearTimeout(timer);
  }, [
    navigationFollow,
    bottomPad,
    drivePath,
    dropoff?.latitude,
    dropoff?.longitude,
    height,
    width,
    pickCenter,
    pickup?.latitude,
    pickup?.longitude,
    safeStops.length,
  ]);

  async function reportPin(fallback: Pin) {
    if (!onDrag) return;
    if (pickCenter && mapRef.current) {
      try {
        const coord = await mapRef.current.coordinateForPoint(anchor);
        if (coord && Number.isFinite(coord.latitude) && Number.isFinite(coord.longitude)) {
          onDrag({ latitude: coord.latitude, longitude: coord.longitude });
          return;
        }
      } catch {
        /* fall back to region centre */
      }
    }
    onDrag(fallback);
  }

  function openPin(kind: "pickup" | "drop") {
    const now = Date.now();
    if (now - lastPinNav.current < 450) return;
    lastPinNav.current = now;
    onMarkerPress?.(kind);
  }

  /**
   * Custom marker hit-testing is unreliable on Apple Maps (label works, pin body often
   * misses). Resolve taps in screen space against the pin tip + head + label.
   */
  async function hitTestPinPress(position?: { x: number; y: number } | null) {
    if (!onMarkerPress || !mapRef.current || !position) return;
    const candidates: { kind: "pickup" | "drop"; pin: Pin }[] = [];
    if (pickup) candidates.push({ kind: "pickup", pin: pickup });
    if (dropoff) candidates.push({ kind: "drop", pin: dropoff });
    let best: { kind: "pickup" | "drop"; dist: number } | null = null;
    for (const candidate of candidates) {
      try {
        const tip = await mapRef.current.pointForCoordinate(candidate.pin);
        /** Tip is the anchor; head and label sit above it in the custom marker. */
        const spots = [
          tip,
          { x: tip.x, y: tip.y - 28 },
          { x: tip.x, y: tip.y - 52 },
          { x: tip.x, y: tip.y - 72 },
          { x: tip.x, y: tip.y - 96 },
        ];
        const dist = Math.min(...spots.map((spot) => Math.hypot(spot.x - position.x, spot.y - position.y)));
        if (dist <= 52 && (!best || dist < best.dist)) best = { kind: candidate.kind, dist };
      } catch {
        /* ignore projection failures */
      }
    }
    if (best) openPin(best.kind);
  }

  return (
    <View style={styles.fill} collapsable={false}>
    <MapView
      ref={mapRef}
      style={styles.fill}
      provider={mapProvider}
      userInterfaceStyle={palette.mode === "dark" ? "dark" : "light"}
      mapType="standard"
      loadingEnabled
      loadingBackgroundColor={palette.mode === "dark" ? "#1C1915" : palette.map}
      rotateEnabled
      scrollEnabled
      zoomEnabled
      pitchEnabled={Boolean(navigationFollow && following)}
      mapPadding={
        navigationFollow
          ? { top: navTopPad, right: 16, bottom: navBottomPad, left: 16 }
          : { top: 0, right: 0, bottom: Math.max(0, bottomPad), left: 0 }
      }
      initialRegion={
        navigationFollow && followPin
          ? {
              latitude: followPin.latitude,
              longitude: followPin.longitude,
              latitudeDelta: chase ? 0.006 : 0.012,
              longitudeDelta: chase ? 0.006 : 0.012,
            }
          : !pickCenter && pickup && dropoff
            ? topHalfRegion(
                [pickup, dropoff, ...safeStops],
                bottomPad > 0 ? Math.min(0.58, bottomPad / Math.max(height, 1)) : 0,
                width,
                height,
              )
            : region
      }
      onLayout={(event) => {
        const next = event.nativeEvent.layout;
        if (next.width > 0 && next.height > 0) {
          setLayout((prev) =>
            Math.abs(prev.width - next.width) < 1 && Math.abs(prev.height - next.height) < 1
              ? prev
              : { width: next.width, height: next.height },
          );
        }
      }}
      showsUserLocation={Boolean(pickCenter && coords)}
      showsMyLocationButton={false}
      onMapReady={() => {
        if (!navigationFollow) return;
        setFollowing(true);
        frameFollowCamera(0);
      }}
      onPanDrag={
        navigationFollow
          ? () => {
              // Free exploration until the user taps recenter.
              setFollowing(false);
            }
          : undefined
      }
      onPress={(event) => {
        if (pickCenter || !onMarkerPress) return;
        void hitTestPinPress(event.nativeEvent.position);
      }}
      onRegionChange={onDrag ? () => onDragStart?.() : undefined}
      onRegionChangeComplete={
        onDrag
          ? (next) => {
              void reportPin({ latitude: next.latitude, longitude: next.longitude });
            }
          : undefined
      }
    >
      {routeCoords.length >= 2 ? (
        <>
          {/* Match driver map: soft shadow → white casing → brand core. */}
          <Polyline
            coordinates={routeCoords}
            strokeColor="rgba(0, 0, 0, 0.18)"
            strokeWidth={tripUnderway ? 18 : 10}
            lineCap="round"
            lineJoin="round"
            tappable={false}
          />
          <Polyline
            coordinates={routeCoords}
            strokeColor="#FFFFFF"
            strokeWidth={tripUnderway ? 14 : 8}
            lineCap="round"
            lineJoin="round"
            tappable={false}
          />
          <Polyline
            coordinates={routeCoords}
            strokeColor={brand.route}
            strokeWidth={tripUnderway ? 10 : 5}
            lineCap="round"
            lineJoin="round"
            tappable={false}
          />
          {shimmerSegment.length >= 2 ? (
            <Polyline
              coordinates={shimmerSegment}
              strokeColor="#F2F5F8"
              strokeWidth={tripUnderway ? 4 : 2.5}
              lineCap="round"
              lineJoin="round"
              tappable={false}
            />
          ) : null}
        </>
      ) : null}
      {/* On trip the rider is in the car — hide the separate “you” dot. */}
      {!pickCenter && coords && !tripUnderway ? (
        <Marker coordinate={coords} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
          <YouMark />
        </Marker>
      ) : null}
      {!tripUnderway
        ? (cars ?? []).map((car) => (
            <Marker
              key={car.id}
              coordinate={car}
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges={false}
              flat
              rotation={Number.isFinite(car.heading) ? car.heading : 0}
              zIndex={12}
            >
              <Vehicle />
            </Marker>
          ))
        : null}
      {!pickCenter && pickup && !tripUnderway ? (
        <>
          <Marker coordinate={pickup} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false} zIndex={18} tappable={false}>
            <PinFoot color={brand.lemonDeep} />
          </Marker>
          <Marker
            coordinate={pickup}
            anchor={{ x: 0.5, y: 1 }}
            centerOffset={pinCenterOffset(Boolean(pickupEta))}
            tracksViewChanges
            zIndex={20}
            tappable
            onPress={(event) => {
              event.stopPropagation?.();
              openPin("pickup");
            }}
          >
            <PinMark kind="pickup" label={shortPinLabel(pickup.label, "Pickup")} eta={pickupEta} />
          </Marker>
        </>
      ) : null}
      {!pickCenter && dropoff ? (
        <>
          <Marker coordinate={dropoff} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false} zIndex={18} tappable={false}>
            <PinFoot color={brand.orange} />
          </Marker>
          <Marker
            coordinate={dropoff}
            anchor={{ x: 0.5, y: 1 }}
            centerOffset={pinCenterOffset(Boolean(dropoffEta))}
            tracksViewChanges
            zIndex={21}
            tappable={!tripUnderway}
            onPress={(event) => {
              if (tripUnderway) return;
              event.stopPropagation?.();
              openPin("drop");
            }}
          >
            <PinMark kind="drop" label={shortPinLabel(dropoff.label, "Dropoff")} eta={dropoffEta} />
          </Marker>
        </>
      ) : null}
      {!pickCenter && !tripUnderway
        ? safeStops.map((stop, index) => (
            <Marker
              key={`${stop.latitude}-${index}`}
              coordinate={stop}
              anchor={{ x: 0.5, y: 1 }}
              centerOffset={pinCenterOffset(false)}
              tracksViewChanges={false}
              zIndex={19}
            >
              <PinMark kind="stop" label={shortPinLabel((stop as Pin & { label?: string }).label, "Stop")} />
            </Marker>
          ))
        : null}
      {!pickCenter && driver ? (
        <Marker
          coordinate={driver}
          anchor={{ x: 0.5, y: 0.5 }}
          tracksViewChanges={false}
          flat
          rotation={driverHeading}
          zIndex={30}
          title={tripUnderway ? "Your ride" : "Driver"}
        >
          <Vehicle large={tripUnderway} />
        </Marker>
      ) : null}
    </MapView>
    {showRecenterFab && navigationFollow && !following ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Recenter map"
        onPress={recenter}
        style={{
          position: "absolute",
          right: 16,
          bottom: Math.max(insets.bottom, 12) + Math.max(bottomPad * 0.15, 96),
          width: 48,
          height: 48,
          borderRadius: 24,
          backgroundColor: palette.paper,
          borderWidth: 1,
          borderColor: palette.line,
          alignItems: "center",
          justifyContent: "center",
          shadowColor: "#000",
          shadowOpacity: 0.18,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 3 },
          elevation: 4,
        }}
      >
        <Ionicons name="navigate" size={22} color={palette.accent} />
      </Pressable>
    ) : null}
    </View>
  );
});

function YouMark() {
  return (
    <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: "#1A73E8", borderWidth: 3, borderColor: "#FFFFFF" }} />
  );
}

/** Top-down orange car; Marker `rotation` turns it with heading (0° = north). */
function Vehicle({ large }: { large?: boolean }) {
  const width = large ? 28 : 22;
  const height = large ? 48 : 38;
  return (
    <View
      style={{
        width,
        height,
        alignItems: "center",
        justifyContent: "center",
        shadowColor: "#000",
        shadowOpacity: 0.35,
        shadowRadius: 3,
        shadowOffset: { width: 0, height: 1 },
        elevation: 4,
      }}
    >
      <Svg width={width} height={height} viewBox="0 0 40 68">
        {/* shadow */}
        <Ellipse cx="20" cy="64" rx="12" ry="3" fill="rgba(0,0,0,0.22)" />
        {/* body — nose toward top so map heading rotates correctly */}
        <Path
          d="M12 10 C12 5, 15 2, 20 2 C25 2, 28 5, 28 10 L30 22 C31 28, 31 40, 30 46 L28 58 C28 63, 25 66, 20 66 C15 66, 12 63, 12 58 L10 46 C9 40, 9 28, 10 22 Z"
          fill={brand.route}
          stroke="#FFFFFF"
          strokeWidth="2.5"
        />
        {/* windshield */}
        <Path d="M14 16 C15 12, 17 10, 20 10 C23 10, 25 12, 26 16 L25 24 L15 24 Z" fill="#1A140C" opacity={0.55} />
        {/* roof */}
        <Rect x="14.5" y="26" width="11" height="16" rx="2.5" fill="#FF8A33" />
        {/* rear window */}
        <Path d="M15 44 L25 44 L26 52 C25 55, 15 55, 14 52 Z" fill="#1A140C" opacity={0.45} />
        {/* headlights */}
        <Rect x="13" y="7" width="5" height="2.5" rx="1" fill="#FFF6D6" />
        <Rect x="22" y="7" width="5" height="2.5" rx="1" fill="#FFF6D6" />
        {/* taillights */}
        <Rect x="13.5" y="60" width="4.5" height="2" rx="1" fill="#FFD0C0" />
        <Rect x="22" y="60" width="4.5" height="2" rx="1" fill="#FFD0C0" />
      </Svg>
    </View>
  );
}

function useResolvedHeading(pin?: Pin | null) {
  const previous = useRef<Pin | null>(null);
  const headingRef = useRef(0);
  const [heading, setHeading] = useState(0);
  useEffect(() => {
    if (!pin) return;
    const next = resolveHeading(pin, previous.current, headingRef.current);
    headingRef.current = next;
    previous.current = pin;
    setHeading(next);
  }, [pin?.latitude, pin?.longitude, pin?.heading]);
  return heading;
}

function shortPinLabel(label: string | undefined, fallback: string) {
  const text = (label || "").trim();
  if (!text || /^pinned on the map$/i.test(text) || /^current location$/i.test(text)) return fallback;
  return text.split(",")[0]?.trim() || fallback;
}

const PIN_H = 64;
const PIN_H_ETA = 78;

/** Apple Maps often ignores `anchor` on custom views and centers them — shift so the tip sits on the lat/lng. */
function pinCenterOffset(hasEta: boolean) {
  if (Platform.OS !== "ios") return undefined;
  const height = hasEta ? PIN_H_ETA : PIN_H;
  return { x: 0, y: -height / 2 };
}

/** Dot on the true coordinate so the path clearly meets the pin tip, not the head. */
function PinFoot({ color }: { color: string }) {
  return (
    <View
      collapsable={false}
      style={{
        width: 10,
        height: 10,
        borderRadius: 5,
        backgroundColor: color,
        borderWidth: 2,
        borderColor: "#FFFFFF",
      }}
    />
  );
}

function PinMark({
  kind,
  label,
  eta,
}: {
  kind: "pickup" | "drop" | "stop" | "driver";
  label: string;
  eta?: string | null;
}) {
  const color = kind === "pickup" ? brand.lemonDeep : kind === "stop" ? brand.gold : brand.orange;
  const ink = kind === "pickup" || kind === "stop" ? "#1A140C" : "#FFFFFF";
  const icon = kind === "pickup" ? "navigate" : kind === "drop" ? "flag" : kind === "stop" ? "ellipsis-horizontal" : "car";
  const etaText = (eta || "").trim();
  const height = etaText ? PIN_H_ETA : PIN_H;
  return (
    /**
     * Tip is flush with the bottom edge so the route meets the pin foot
     * (same lat/lng as the polyline endpoint), not the circle centre.
     */
    <View
      collapsable={false}
      style={{
        width: 84,
        height,
        alignItems: "center",
        justifyContent: "flex-end",
        backgroundColor: "rgba(255,255,255,0.02)",
      }}
    >
      <View
        style={{
          maxWidth: 80,
          paddingHorizontal: 6,
          paddingVertical: 2,
          borderRadius: 7,
          backgroundColor: "#FFFFFF",
          marginBottom: 3,
          alignItems: "center",
          gap: 0,
        }}
      >
        {etaText ? (
          <Text numberOfLines={1} style={{ color: color, fontSize: 10, fontWeight: "900" }}>
            {etaText}
          </Text>
        ) : null}
        <Text numberOfLines={1} style={{ color: "#1A140C", fontSize: 8, fontWeight: "800" }}>
          {label}
        </Text>
      </View>
      <View style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: color, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: "#FFFFFF" }}>
        <Ionicons name={icon} size={13} color={ink} />
      </View>
      <View style={{ width: 2, height: 8, backgroundColor: color }} />
    </View>
  );
}

function frame(points: Pin[], minDelta = 0.04) {
  const box = bounds(points);
  const latitudeDelta = Math.max(minDelta, box.latSpan * 1.8 || minDelta);
  const longitudeDelta = Math.max(minDelta, box.lngSpan * 1.8 || minDelta);
  return {
    latitude: box.latitude,
    longitude: box.longitude,
    latitudeDelta,
    longitudeDelta,
  };
}

function bounds(points: Pin[]) {
  const first = points[0] ?? ABUJA;
  let minLat = first.latitude;
  let maxLat = first.latitude;
  let minLng = first.longitude;
  let maxLng = first.longitude;
  for (const point of points) {
    if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) continue;
    minLat = Math.min(minLat, point.latitude);
    maxLat = Math.max(maxLat, point.latitude);
    minLng = Math.min(minLng, point.longitude);
    maxLng = Math.max(maxLng, point.longitude);
  }
  return {
    minLat,
    maxLat,
    minLng,
    maxLng,
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    latSpan: Math.max(maxLat - minLat, 0.0015),
    lngSpan: Math.max(maxLng - minLng, 0.0015),
  };
}

/**
 * Frame the route in the top half, stretching pins nearly edge-to-edge horizontally
 * so pickup/dropoff read clearly above the sheet.
 */
function topHalfRegion(points: Pin[], sheetRatio = 0.5, screenWidth = 390, screenHeight = 844) {
  const visible = Math.max(0.42, 1 - Math.max(0, Math.min(0.7, sheetRatio)));
  const box = bounds(points);
  /** Leave clear side inset so pin chips aren’t flush against the screen edge. */
  const horizontalFill = 0.78;
  /** Use most of the visible band for the route height. */
  const verticalFill = sheetRatio > 0 ? 0.78 : 0.86;

  let longitudeDelta = Math.max(box.lngSpan / horizontalFill, 0.012);
  let latitudeDelta = Math.max(box.latSpan / (verticalFill * visible), 0.012);

  /** Keep region aspect close to the map view so edge-to-edge width holds. */
  const aspect = Math.max(0.55, screenWidth / Math.max(1, screenHeight));
  const aspectLng = latitudeDelta * aspect;
  if (aspectLng > longitudeDelta) {
    longitudeDelta = aspectLng;
  } else {
    const matchedLat = longitudeDelta / aspect;
    if (matchedLat >= box.latSpan / (verticalFill * visible)) {
      latitudeDelta = matchedLat;
    } else {
      latitudeDelta = Math.max(latitudeDelta, box.latSpan / (verticalFill * visible));
      longitudeDelta = Math.max(longitudeDelta, latitudeDelta * aspect);
    }
  }

  /** When a bottom sheet covers the map, shift content into the upper band. */
  const shift = sheetRatio > 0 ? latitudeDelta * ((1 - visible) / 2) : 0;
  return {
    latitude: box.latitude - shift,
    longitude: box.longitude,
    latitudeDelta,
    longitudeDelta,
  };
}

/** Street-level camera with the pin lat/lng under a fixed screen Y (tip of the overlay pin). */
function streetRegion(pin: Pin, screenHeight: number, tipY: number, delta = STREET_DELTA) {
  const latitudeDelta = delta;
  const longitudeDelta = delta;
  return {
    latitude: pin.latitude - latitudeDelta * ((screenHeight / 2 - tipY) / screenHeight),
    longitude: pin.longitude,
    latitudeDelta,
    longitudeDelta,
  };
}

/** Evenly sample a route so the silver lining can glide smoothly. */
function densifyPath(points: Pin[], target = 48): Pin[] {
  if (points.length < 2) return points;
  let total = 0;
  const seg: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const d = Math.hypot(points[i].latitude - points[i - 1].latitude, points[i].longitude - points[i - 1].longitude);
    seg.push(d);
    total += d;
  }
  if (total <= 0) return points;
  const out: Pin[] = [points[0]];
  const step = total / Math.max(2, target - 1);
  let walked = 0;
  let cursor = 0;
  for (let i = 1; i < target - 1; i += 1) {
    const want = i * step;
    while (cursor < seg.length && walked + seg[cursor] < want) {
      walked += seg[cursor];
      cursor += 1;
    }
    if (cursor >= seg.length) break;
    const t = seg[cursor] <= 0 ? 0 : (want - walked) / seg[cursor];
    const a = points[cursor];
    const b = points[cursor + 1];
    out.push({
      latitude: a.latitude + (b.latitude - a.latitude) * t,
      longitude: a.longitude + (b.longitude - a.longitude) * t,
    });
  }
  out.push(points[points.length - 1]);
  return out;
}

function sliceLoop(points: Pin[], start: number, length: number): Pin[] {
  if (points.length < 2 || length < 2) return [];
  const out: Pin[] = [];
  for (let i = 0; i < length; i += 1) out.push(points[(start + i) % points.length]);
  return out;
}

const styles = StyleSheet.create({
  // absoluteFill is a registered style *number* — spreading it yields {} and the map collapses.
  fill: { flex: 1, ...StyleSheet.absoluteFillObject },
});
