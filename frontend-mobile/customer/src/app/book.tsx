import { useEffect, useMemo, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../components/ui/Button";
import { usePalette } from "../theme/Theme";
import { useCustomerStore } from "../store/useCustomerStore";
import { estimateFare, needsDriverBid, pricing, quoteFromApi, routeKm, type ClassId, type RemoteQuote } from "../lib/fare";
import { naira, whenLabel } from "../lib/format";
import { isAirportPickup, type Place } from "../lib/places";
import { availablePools, poolCarsOnMap, poolStops, seatsLeft, type PricedPool } from "../lib/pool";
import { firstOpenSeat, freeSeatLabels, seatLabel } from "../lib/seats";
import { CityMap } from "../components/map/CityMap";
import { CabinPicker, CabinSeatSummary, cabinColour } from "../components/ride/CabinPicker";
import { PromoCard } from "../components/ride/PromoCard";
import { PickupConfirmSheet } from "../components/ride/PickupConfirmSheet";
import { ClassCarArt, classVehicleLabel } from "../components/ride/ClassCarArt";
import { estimateRoute, etaLabel, type RouteEstimate } from "../lib/routing";
import { useNearbyDrivers } from "../hooks/useNearbyDrivers";
import { useOpenPools } from "../hooks/useOpenPools";
import { hasApi } from "../lib/api";
import { Text } from "../components/ui/Typography";

function validStops(value: Place[] | null | undefined): Place[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (stop): stop is Place =>
      Boolean(stop && typeof stop.id === "string" && stop.id && typeof stop.label === "string" && stop.label && Number.isFinite(stop.latitude) && Number.isFinite(stop.longitude)),
  );
}

const blurbs: Record<string, string> = {
  ryde: "Everyday car",
  along: "Coming soon",
  comfort: "Newer car, more room",
  xl: "Room for a group",
  executive: "Quiet cabin",
  green: "Lower emissions",
  keke: "Neighbourhood keke",
};

export default function Book() {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const { height: screenH } = useWindowDimensions();
  /** Top map band — pins frame edge-to-edge inside this strip. */
  const mapBand = Math.max(260, Math.round(screenH * 0.34));
  const params = useLocalSearchParams<{ pickupCheck?: string }>();
  const booking = useCustomerStore((s) => s.booking);
  const coords = useCustomerStore((s) => s.coords);
  const swapEnds = useCustomerStore((s) => s.swapEnds);
  const setClass = useCustomerStore((s) => s.setClass);
  const setPool = useCustomerStore((s) => s.setPool);
  const setSeat = useCustomerStore((s) => s.setSeat);
  const setPromo = useCustomerStore((s) => s.setPromo);
  const alongEnabled = useCustomerStore((s) => s.alongEnabled);
  const setAlongEnabled = useCustomerStore((s) => s.setAlongEnabled);
  const removeStop = useCustomerStore((s) => s.removeStop);
  const moveStop = useCustomerStore((s) => s.moveStop);
  const setSchedule = useCustomerStore((s) => s.setSchedule);
  /** Opened from search right after a destination pick (or a destination change). */
  const [pickupCheck, setPickupCheck] = useState(params.pickupCheck === "1");
  const [promo, setPromoText] = useState(booking.promo);
  const [details, setDetails] = useState(false);
  const [alongOpen, setAlongOpen] = useState(false);
  const [route, setRoute] = useState<RouteEstimate | null>(null);
  const hub = booking.pickup || coords || { latitude: 9.0765, longitude: 7.3986 };
  const liveCars = useNearbyDrivers(hub);
  /** Cars other riders already share on this corridor (real API only). */
  const { pools: openPools } = useOpenPools(
    booking.pickup,
    booking.dropoff,
    booking.quote || booking.fare,
  );

  const along = booking.classId === "along";
  const stops = useMemo(() => validStops(booking.stops), [booking.stops]);

  useEffect(() => {
    const raw = booking.stops;
    if (Array.isArray(raw) && raw.length === stops.length) return;
    const current = useCustomerStore.getState().booking;
    useCustomerStore.setState({ booking: { ...current, stops } });
  }, [booking.stops, stops]);

  useEffect(() => {
    if (!booking.pickup || !booking.dropoff) {
      setRoute(null);
      return;
    }
    let alive = true;
    const load = () => {
      void estimateRoute(booking.pickup!, booking.dropoff!, stops).then((estimate) => {
        if (alive) setRoute(estimate);
      });
    };
    load();
    const timer = setInterval(load, 75_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [booking.dropoff, booking.pickup, stops]);

  const km = useMemo(() => {
    if (route?.km) return route.km;
    if (!booking.pickup || !booking.dropoff) return 0;
    return routeKm(booking.pickup, booking.dropoff, stops);
  }, [booking.dropoff, booking.pickup, route?.km, stops]);
  const trafficMinutes = route?.minutes;
  /** Trips over 20 km: no estimate — drivers bid after they see the request. */
  const bidTrip = needsDriverBid(km);
  /** Airport terminal pickup carries the fixed add-on (shared Along seats do not). */
  const airportPickup = isAirportPickup(booking.pickup);
  const demoPools = useMemo(() => availablePools(booking.pickup, booking.dropoff), [booking.dropoff, booking.pickup]);
  const pools = hasApi() ? openPools : demoPools;
  const selectedPool = pools.find((car) => car.id === booking.poolId) ?? null;
  const liveAlongCars = pools.filter((car) => car.joinable && car.taken > 0);
  const promptedLiveAlong = useRef(false);

  // When a real Along trip nearby has open seats, select it and open the cabin sheet.
  useEffect(() => {
    if (!along || liveAlongCars.length === 0 || promptedLiveAlong.current) return;
    promptedLiveAlong.current = true;
    const currentId = useCustomerStore.getState().booking.poolId;
    const already = liveAlongCars.some((car) => car.id === currentId);
    if (!already) {
      const car = liveAlongCars[0];
      if (bidTrip) setPool(car.id, 0, 0);
      else setPool(car.id, car.yourFare, car.routeQuote);
      setSeat(firstOpenSeat(car.taken, car.occupiedIndices));
    }
    setAlongOpen(true);
  }, [along, liveAlongCars, bidTrip, setPool, setSeat]);

  useEffect(() => {
    if (!along) promptedLiveAlong.current = false;
  }, [along]);
  const mapStops = selectedPool ? poolStops(selectedPool, booking.pickup, booking.dropoff) : stops;
  const mapCars = along ? poolCarsOnMap(pools) : liveCars;
  const localParts = useMemo(
    () => estimateFare(km || 1, booking.classId, promo, trafficMinutes, {
      airport: airportPickup && booking.classId !== "along",
    }),
    [airportPickup, booking.classId, km, promo, trafficMinutes],
  );
  const aloneAlong = useMemo(
    () => estimateFare(km || 1, "along", promo, trafficMinutes).quote,
    [km, promo, trafficMinutes],
  );
  /**
   * Server quote holds the same pickup → same destination price steady.
   * Local maths stays the fallback when the API is off or slow.
   */
  const [remoteQuote, setRemoteQuote] = useState<RemoteQuote | null>(null);
  useEffect(() => {
    if (!hasApi() || !booking.pickup || !booking.dropoff || bidTrip || booking.classId === "along") {
      setRemoteQuote(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void quoteFromApi({
        km: km || 1,
        minutes: localParts.minutes,
        classId: booking.classId,
        promoCode: promo || undefined,
        pickup: booking.pickup,
        dropoff: booking.dropoff,
        flags: { airport: airportPickup },
      }).then((quote) => {
        if (alive) setRemoteQuote(quote && quote.classId === booking.classId ? quote : null);
      });
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [airportPickup, bidTrip, booking.classId, booking.dropoff, booking.pickup, km, localParts.minutes, promo]);
  const parts = !along && remoteQuote && remoteQuote.classId === booking.classId ? remoteQuote : localParts;
  const fare = bidTrip ? 0 : selectedPool ? selectedPool.yourFare : parts.quote;
  const short = (label?: string) => (label || "").split(",")[0] || "Choose";

  function chooseClass(rideId: ClassId, quote: number) {
    const nextQuote = bidTrip ? 0 : quote;
    if (rideId === "along") {
      if (!alongEnabled) {
        setAlongEnabled(true);
      }
      const alongQuote = bidTrip ? 0 : aloneAlong;
      setClass("along", alongQuote);
      // Start a new cabin; the seat sheet lists open cars to join instead.
      if (!booking.poolId) {
        setPool("", alongQuote, alongQuote);
        setSeat(firstOpenSeat(0));
      } else if (booking.seatIndex < 0) {
        setSeat(firstOpenSeat(selectedPool?.taken ?? 0, selectedPool?.occupiedIndices));
      }
      setAlongOpen(true);
      return;
    }
    setAlongOpen(false);
    setPool("");
    setClass(rideId, nextQuote);
  }

  function choosePool(car: PricedPool) {
    if (bidTrip) {
      setPool(car.id, 0, 0);
    } else {
      setPool(car.id, car.yourFare, car.routeQuote);
    }
    setSeat(firstOpenSeat(car.taken, car.occupiedIndices));
  }

  function chooseNewAlong() {
    const alongQuote = bidTrip ? 0 : aloneAlong;
    setPool("", alongQuote, alongQuote);
    setSeat(firstOpenSeat(0));
  }

  const seatIndex =
    booking.seatIndex >= 0
      ? booking.seatIndex
      : firstOpenSeat(selectedPool?.taken ?? 0, selectedPool?.occupiedIndices);

  return (
    <View style={{ flex: 1, backgroundColor: palette.bg }}>
      <View style={{ height: mapBand }}>
        <CityMap
          pickup={booking.pickup}
          dropoff={booking.dropoff}
          stops={mapStops}
          cars={mapCars}
          contentBottomPad={0}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => router.back()}
          style={{ position: "absolute", top: insets.top + 8, left: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: palette.paper, alignItems: "center", justifyContent: "center" }}
        >
          <Ionicons name="chevron-back" size={22} color={palette.ink} />
        </Pressable>
      </View>

      <Animated.View entering={FadeInDown.duration(420)} style={{ flex: 1, marginTop: -28, backgroundColor: palette.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: "hidden" }}>
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 4, backgroundColor: palette.line, marginTop: 10 }} />
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 12, gap: 14 }}>
          <View>
            <Text style={{ color: palette.muted, fontSize: 12, fontWeight: "800" }}>YOUR RIDE</Text>
            <Text style={{ color: palette.ink, fontSize: 26, fontWeight: "800" }}>
              {km ? `${km.toFixed(1)} km` : "Set the route"}
              {route ? ` · ${etaLabel(route)}` : trafficMinutes ? ` · ${trafficMinutes} min` : ""}
            </Text>
            {booking.scheduledAt ? (
              <Text style={{ color: palette.accent, fontWeight: "700", marginTop: 4 }}>{whenLabel(booking.scheduledAt)}</Text>
            ) : null}
          </View>

          <View style={{ backgroundColor: palette.paper, borderRadius: 20, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 12 }}>
            <StopRow kind="pickup" label={short(booking.pickup?.label)} hint={booking.pickup ? "Pickup" : "Choose pickup"} onPress={() => router.push("/search?target=pickup")} />
            {stops.map((stop, index) => (
              <View key={stop.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <StopRow kind="stop" label={short(stop.label)} hint={`Stop ${index + 1}`} />
                </View>
                <Pressable onPress={() => moveStop(stop.id, -1)} hitSlop={8}><Ionicons name="chevron-up" size={18} color={palette.muted} /></Pressable>
                <Pressable onPress={() => moveStop(stop.id, 1)} hitSlop={8}><Ionicons name="chevron-down" size={18} color={palette.muted} /></Pressable>
                <Pressable onPress={() => removeStop(stop.id)} hitSlop={8}><Ionicons name="close" size={18} color="#C4482D" /></Pressable>
              </View>
            ))}
            <StopRow kind="drop" label={short(booking.dropoff?.label)} hint={booking.dropoff ? "Destination" : "Choose destination"} onPress={() => router.push("/search?target=dropoff")} />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Pressable onPress={swapEnds} style={[pill(palette.raised, palette.line), { flex: 1, justifyContent: "center" }]}>
                <Ionicons name="swap-vertical" size={16} color={palette.ink} />
                <Text style={{ color: palette.ink, fontWeight: "700" }}>Swap</Text>
              </Pressable>
              <Pressable disabled={stops.length >= 2} onPress={() => router.push("/search?target=stop")} style={[pill(palette.raised, palette.line), { flex: 1, justifyContent: "center", opacity: stops.length >= 2 ? 0.45 : 1 }]}>
                <Ionicons name="add" size={16} color={palette.ink} />
                <Text style={{ color: palette.ink, fontWeight: "700" }}>Stop {stops.length}/2</Text>
              </Pressable>
            </View>
            {booking.scheduledAt ? (
              <Pressable onPress={() => setSchedule(null)}>
                <Text style={{ color: palette.accent, fontWeight: "700" }}>Send this ride now instead</Text>
              </Pressable>
            ) : null}
          </View>

          <View style={{ gap: 8 }}>
            {route?.isTrafficHeavy ? (
              <Text style={{ color: "#C4482D", fontWeight: "700" }}>Heavy traffic on this route</Text>
            ) : null}

            {bidTrip ? (
              <View
                style={{
                  backgroundColor: palette.accentSoft,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: palette.accent,
                  padding: 12,
                  gap: 4,
                }}
              >
                <Text style={{ color: palette.ink, fontWeight: "800" }}>Drivers will bid on this trip</Text>
                <Text style={{ color: palette.muted, lineHeight: 20 }}>
                  Trips over 20 km have no fixed estimate. Request the ride, then pick a driver’s price when bids arrive.
                </Text>
              </View>
            ) : null}

            {pricing.classes.map((ride) => {
              const row = estimateFare(km || 1, ride.id, promo, trafficMinutes, {
                airport: airportPickup && ride.id !== "along",
              });
              const selected = booking.classId === ride.id;
              const price = ride.id === "along" ? (selectedPool?.yourFare || aloneAlong) : row.quote;
              const alongLocked = ride.id === "along";
              return (
                <Pressable
                  key={ride.id}
                  onPress={() => {
                    if (ride.id === "along") return;
                    chooseClass(ride.id as ClassId, row.quote);
                  }}
                  style={{
                    padding: 12,
                    borderRadius: 18,
                    borderWidth: selected ? 1.5 : 1,
                    borderColor: selected ? palette.accent : palette.line,
                    backgroundColor: selected ? palette.accentSoft : palette.paper,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    opacity: alongLocked ? 0.72 : 1,
                  }}
                >
                  <ClassCarArt classId={ride.id} selected={selected} width={78} height={48} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: palette.ink, fontWeight: "800", fontSize: 16 }}>{ride.label}</Text>
                    <Text style={{ color: palette.muted }}>{classVehicleLabel(ride.id)} · {etaLabel(route) || `${row.minutes} min`}</Text>
                    <Text style={{ color: palette.muted, fontSize: 12 }}>
                      {alongLocked
                        ? "Coming soon"
                        : bidTrip
                          ? "Price set by driver bid"
                          : blurbs[ride.id] || "Ride"}
                    </Text>
                  </View>
                  <Text style={{ color: palette.ink, fontWeight: "800", fontSize: 16 }}>
                    {bidTrip ? "Bid" : naira(price)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {along ? (
            <Pressable
              onPress={() => setAlongOpen(true)}
              style={{ backgroundColor: palette.paper, borderRadius: 20, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 10 }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ color: palette.ink, fontWeight: "800" }}>Your Along seat</Text>
                <Text style={{ color: palette.accent, fontWeight: "700" }}>Change</Text>
              </View>
              <CabinPicker
                compact
                taken={selectedPool?.taken ?? 0}
                occupiedIndices={selectedPool?.occupiedIndices}
                selectedIndex={seatIndex}
                colour={cabinColour(selectedPool?.colour)}
              />
              <CabinSeatSummary
                taken={selectedPool?.taken ?? 0}
                occupiedIndices={selectedPool?.occupiedIndices}
                selectedIndex={seatIndex}
              />
              {selectedPool && selectedPool.taken > 0 ? (
                <View style={{ gap: 6, alignSelf: "stretch" }}>
                  <Text style={{ color: palette.ink, fontWeight: "800" }}>
                    {(selectedPool.freeSeatLabels?.length
                      ? selectedPool.freeSeatLabels
                      : freeSeatLabels(selectedPool.taken, selectedPool.occupiedIndices)
                    ).join(" · ") || `${seatsLeft(selectedPool)} open`}{" "}
                    · split {naira(selectedPool.yourFare)}
                  </Text>
                  <SeatAvailabilityRow
                    taken={selectedPool.taken}
                    occupied={selectedPool.occupiedIndices}
                    freeLabels={selectedPool.freeSeatLabels}
                  />
                  <Text style={{ color: palette.muted }}>
                    {selectedPool.taken} rider{selectedPool.taken === 1 ? "" : "s"} already on this Along
                    {selectedPool.inProgress ? " (trip in progress)" : ""}. Pick a free seat on the cabin.
                  </Text>
                </View>
              ) : (
                <Text style={{ color: palette.muted }}>
                  {selectedPool
                    ? `${selectedPool.name} · ${selectedPool.colour} ${selectedPool.vehicle} · ${naira(selectedPool.yourFare)}`
                    : `New Along · ${seatLabel(seatIndex)} · ${naira(aloneAlong)}`}
                </Text>
              )}
            </Pressable>
          ) : bidTrip ? (
            <View style={{ backgroundColor: palette.paper, borderRadius: 20, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 8 }}>
              <Text style={{ color: palette.ink, fontWeight: "800" }}>No estimate yet</Text>
              <Text style={{ color: palette.ink, fontSize: 28, fontWeight: "800", textAlign: "center" }}>Driver bid</Text>
              <Text style={{ color: palette.muted, textAlign: "center", lineHeight: 20 }}>
                Because this trip is over 20 km, you’ll see prices only after drivers accept and set their fare.
              </Text>
            </View>
          ) : (
            <View style={{ backgroundColor: palette.paper, borderRadius: 20, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ color: palette.ink, fontWeight: "800" }}>Fare</Text>
                <Pressable onPress={() => setDetails((value) => !value)}>
                  <Text style={{ color: palette.accent, fontWeight: "700" }}>{details ? "Hide breakdown" : "Breakdown"}</Text>
                </Pressable>
              </View>
              <Text style={{ color: palette.ink, fontSize: 32, fontWeight: "800", textAlign: "center" }}>{naira(fare)}</Text>
              {parts.adjustments.some((item) => item.kind !== "minimum") ? (
                <Text style={{ color: palette.accent, textAlign: "center", fontWeight: "700" }}>
                  {parts.adjustments.filter((item) => item.kind !== "minimum").map((item) => item.label).join(" · ")}
                </Text>
              ) : null}
              <Text style={{ color: palette.muted, textAlign: "center" }}>Set by the quote. Drivers may send a new price after they offer.</Text>
              {details ? (
                <View style={{ gap: 6, paddingTop: 4 }}>
                  <Line label="Base fare" value={naira(parts.base)} />
                  <Line label="Distance" value={naira(parts.distance)} />
                  <Line label="Time" value={naira(parts.time)} />
                  {parts.booking ? <Line label="Booking fee" value={naira(parts.booking)} /> : null}
                  {parts.adjustments.map((item, index) => (
                    <Line
                      key={`${item.kind}-${index}`}
                      label={item.label}
                      value={item.amount != null ? naira(item.amount) : item.multiplier ? `×${item.multiplier.toFixed(2)}` : ""}
                    />
                  ))}
                  <Line label="Discount" value={parts.discount ? `−${naira(parts.discount)}` : naira(0)} />
                  <Line label="Quote" value={naira(parts.quote)} />
                </View>
              ) : null}
            </View>
          )}

          {!bidTrip ? (
            <PromoCard
              code={promo}
              discount={parts.discount}
              onApply={(next) => {
                setPromoText(next);
                setPromo(next);
              }}
              onRemove={() => {
                setPromoText("");
                setPromo("");
              }}
            />
          ) : null}
        </ScrollView>
        <View
          style={{
            paddingHorizontal: 16,
            paddingTop: 8,
            paddingBottom: insets.bottom + 12,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
          }}
        >
          <View style={{ flex: 1 }}>
            <Button
              label="Review ride"
              disabled={!booking.pickup || !booking.dropoff}
              onPress={() => {
                const current = useCustomerStore.getState().booking;
                const quote = bidTrip
                  ? 0
                  : along
                    ? selectedPool?.routeQuote || aloneAlong
                    : parts.quote;
                const lockedFare = bidTrip
                  ? 0
                  : along
                    ? selectedPool?.yourFare || aloneAlong
                    : quote;
                useCustomerStore.setState({
                  booking: {
                    ...current,
                    quote,
                    fare: lockedFare,
                    promo: bidTrip ? "" : promo.trim().toUpperCase(),
                    poolId: along ? current.poolId : "",
                  },
                });
                router.push("/confirm");
              }}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={booking.scheduledAt ? `Scheduled ${whenLabel(booking.scheduledAt)}` : "Schedule for later"}
            onPress={() => router.push("/schedule")}
            style={{
              width: 48,
              height: 48,
              borderRadius: 14,
              backgroundColor: palette.paper,
              borderWidth: 1,
              borderColor: booking.scheduledAt ? palette.accent : palette.line,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons name="calendar-outline" size={20} color={booking.scheduledAt ? palette.accent : palette.ink} />
          </Pressable>
        </View>
      </Animated.View>

      <PickupConfirmSheet
        open={pickupCheck && Boolean(booking.pickup)}
        label={booking.pickup?.label || ""}
        onConfirm={() => setPickupCheck(false)}
        onChange={() => {
          setPickupCheck(false);
          router.push("/search?target=pickup&zoom=street");
        }}
      />

      <Modal visible={alongOpen} transparent animationType="slide" onRequestClose={() => setAlongOpen(false)}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close Along" onPress={() => setAlongOpen(false)} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" }}>
          <Pressable onPress={() => undefined} style={{ maxHeight: "86%", backgroundColor: palette.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: 10, paddingHorizontal: 16, paddingBottom: insets.bottom + 16, gap: 12 }}>
            <View style={{ alignSelf: "center", width: 42, height: 5, borderRadius: 3, backgroundColor: palette.line }} />
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: palette.ink, fontSize: 22, fontWeight: "800" }}>Choose a seat</Text>
                <Text style={{ color: palette.muted }}>
                  {liveAlongCars.length
                    ? `${liveAlongCars.length} Along trip${liveAlongCars.length === 1 ? "" : "s"} with open seats`
                    : `${pools.length} open Along cars nearby`}
                </Text>
              </View>
              <Pressable onPress={() => setAlongOpen(false)} hitSlop={10} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: palette.raised, alignItems: "center", justifyContent: "center" }}>
                <Ionicons name="close" size={20} color={palette.ink} />
              </Pressable>
            </View>
            <Text style={{ color: palette.muted, lineHeight: 20 }}>
              {liveAlongCars.length
                ? "Only trips near you on the same path and direction show here. Taken seats are marked — tap an open one to join and split."
                : "Share a car on a similar path. You only see ongoing trips when you are close by and going the same way."}
            </Text>
            <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 8 }} showsVerticalScrollIndicator={false}>
              <View style={{ backgroundColor: palette.paper, borderRadius: 18, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 10, alignItems: "center" }}>
                <Text style={{ color: palette.ink, fontWeight: "800", alignSelf: "stretch" }}>
                  {selectedPool
                    ? selectedPool.taken > 0
                      ? `${selectedPool.inProgress ? "On trip · " : ""}${seatsLeft(selectedPool)} seat${seatsLeft(selectedPool) === 1 ? "" : "s"} free`
                      : `${selectedPool.colour} ${selectedPool.vehicle}`
                    : "New Along cabin"}
                </Text>
                {selectedPool && selectedPool.taken > 0 ? (
                  <SeatAvailabilityRow
                    taken={selectedPool.taken}
                    occupied={selectedPool.occupiedIndices}
                    freeLabels={selectedPool.freeSeatLabels}
                  />
                ) : null}
                <CabinPicker
                  taken={selectedPool?.taken ?? 0}
                  occupiedIndices={selectedPool?.occupiedIndices}
                  selectedIndex={seatIndex}
                  colour={cabinColour(selectedPool?.colour)}
                  onSelect={setSeat}
                />
                <CabinSeatSummary
                  taken={selectedPool?.taken ?? 0}
                  occupiedIndices={selectedPool?.occupiedIndices}
                  selectedIndex={seatIndex}
                />
              </View>
              {pools.length === 0 ? (
                <View style={{ backgroundColor: palette.paper, borderRadius: 18, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 6 }}>
                  <Text style={{ color: palette.ink, fontWeight: "700" }}>No open car on this corridor yet.</Text>
                  <Text style={{ color: palette.muted }}>Start an Along. Tap a free seat on the cabin above.</Text>
                  <Text style={{ color: palette.ink, fontWeight: "800" }}>{seatLabel(seatIndex)} · {naira(aloneAlong)}</Text>
                </View>
              ) : (
                pools.map((car) => {
                  const selected = booking.poolId === car.id;
                  const free = seatsLeft(car);
                  const save =
                    car.aloneFare && car.aloneFare > car.yourFare
                      ? car.aloneFare - car.yourFare
                      : 0;
                  return (
                    <Pressable
                      key={car.id}
                      onPress={() => choosePool(car)}
                      style={{
                        padding: 12,
                        borderRadius: 16,
                        borderWidth: selected ? 1.5 : 1,
                        borderColor: selected ? palette.accent : palette.line,
                        backgroundColor: selected ? palette.accentSoft : palette.paper,
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <ClassCarArt classId="along" selected={selected} width={70} height={44} />
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={{ color: palette.ink, fontWeight: "800" }}>{car.name}</Text>
                          <Text style={{ color: palette.muted }}>
                            {car.joinable
                              ? `${free} of ${car.seats} seats open${car.inProgress ? " · on trip" : ""}`
                              : `${car.colour} ${car.vehicle}`} · {car.etaMin} min
                          </Text>
                        </View>
                        <View style={{ alignItems: "flex-end" }}>
                          <Text style={{ color: palette.ink, fontWeight: "800", fontSize: 18 }}>{naira(car.yourFare)}</Text>
                          {car.taken > 0 ? (
                            <Text style={{ color: palette.muted, fontSize: 11, fontWeight: "700" }}>your split</Text>
                          ) : null}
                        </View>
                      </View>
                      <CabinPicker
                        compact
                        taken={car.taken}
                        occupiedIndices={car.occupiedIndices}
                        selectedIndex={selected ? seatIndex : firstOpenSeat(car.taken, car.occupiedIndices)}
                        colour={cabinColour(car.colour)}
                        onSelect={selected ? setSeat : undefined}
                      />
                      <Text style={{ color: palette.muted }}>
                        {car.taken} seated · {free} open · your {car.yourKm.toFixed(1)} km of{" "}
                        {routeKm(car.routePickup, car.routeDropoff, car.stops).toFixed(1)} km
                      </Text>
                      {car.taken > 0 ? (
                        <View style={{ gap: 6 }}>
                          <SeatAvailabilityRow
                            taken={car.taken}
                            occupied={car.occupiedIndices}
                            freeLabels={car.freeSeatLabels}
                          />
                          <Text style={{ color: palette.ink, fontWeight: "700" }}>
                            Available:{" "}
                            {(car.freeSeatLabels?.length
                              ? car.freeSeatLabels
                              : freeSeatLabels(car.taken, car.occupiedIndices)
                            ).join(", ") || `${free} open`}
                            {save > 0 ? ` · save about ${naira(save)} vs alone` : ""}
                          </Text>
                          {car.riders.length ? (
                            <View style={{ gap: 4 }}>
                              {car.riders.map((rider, index) => (
                                <Text key={rider.id} style={{ color: palette.muted }}>
                                  Taken · {seatLabel(car.occupiedIndices?.[index] ?? index)} · {rider.name}
                                  {rider.km ? ` · ${rider.km.toFixed(1)} km` : ""}
                                </Text>
                              ))}
                            </View>
                          ) : (
                            <Text style={{ color: palette.muted }}>
                              {car.taken} seat{car.taken === 1 ? "" : "s"} already taken · pick a free one on the cabin
                            </Text>
                          )}
                          <Text style={{ color: palette.muted, fontSize: 12 }}>
                            Rider on board must approve the split before a driver can accept you.
                          </Text>
                        </View>
                      ) : (
                        <Text style={{ color: palette.muted }}>Empty Along · pick any seat on the cabin.</Text>
                      )}
                      {selected ? (
                        <Text style={{ color: palette.accent, fontWeight: "700" }}>
                          {seatLabel(seatIndex)} · {naira(car.yourFare)}. Corridor quote {naira(car.routeQuote)}, split by distance.
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })
              )}
              <Pressable
                onPress={chooseNewAlong}
                style={{ minHeight: 48, borderRadius: 14, borderWidth: 1, borderColor: booking.poolId ? palette.line : palette.accent, alignItems: "center", justifyContent: "center", backgroundColor: booking.poolId ? palette.raised : palette.accentSoft }}
              >
                <Text style={{ color: palette.ink, fontWeight: "800" }}>{booking.poolId ? "Start a new Along instead" : "Starting a new Along"}</Text>
              </Pressable>
            </ScrollView>
            <Button label={seatIndex >= 0 ? `Use ${seatLabel(seatIndex).toLowerCase()}` : "Pick a seat"} onPress={() => setAlongOpen(false)} />
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function SeatAvailabilityRow({
  taken,
  occupied,
  freeLabels,
}: {
  taken: number;
  occupied?: number[];
  freeLabels?: string[];
}) {
  const palette = usePalette();
  const free =
    freeLabels?.length
      ? freeLabels
      : freeSeatLabels(taken, occupied);
  if (!taken && !free.length) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignSelf: "stretch" }}>
      {(occupied?.length
        ? occupied
        : Array.from({ length: taken }, (_, index) => index)
      ).map((index) => (
        <View
          key={`taken-${index}`}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 10,
            backgroundColor: "rgba(26,20,12,0.08)",
            borderWidth: 1,
            borderColor: palette.line,
          }}
        >
          <Text style={{ color: palette.muted, fontWeight: "700", fontSize: 12 }}>
            Taken · {seatLabel(index).replace(" seat", "")}
          </Text>
        </View>
      ))}
      {free.map((label) => (
        <View
          key={`free-${label}`}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 10,
            backgroundColor: palette.accentSoft,
            borderWidth: 1,
            borderColor: palette.accent,
          }}
        >
          <Text style={{ color: palette.accent, fontWeight: "800", fontSize: 12 }}>
            Open · {label.replace(" seat", "")}
          </Text>
        </View>
      ))}
    </View>
  );
}

function StopRow({ kind, label, hint, onPress }: { kind: "pickup" | "stop" | "drop"; label: string; hint: string; onPress?: () => void }) {
  const palette = usePalette();
  const color = kind === "pickup" ? "#8FB800" : kind === "stop" ? "#E2B657" : palette.accent;
  return (
    <Pressable onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View style={{ width: 12, height: 12, borderRadius: kind === "drop" ? 2 : 6, backgroundColor: color }} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: palette.muted, fontSize: 11, fontWeight: "800" }}>{hint.toUpperCase()}</Text>
        <Text style={{ color: palette.ink, fontWeight: "800", fontSize: 16 }} numberOfLines={1}>{label}</Text>
      </View>
      {onPress ? <Ionicons name="chevron-forward" size={16} color={palette.muted} /> : null}
    </Pressable>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  const palette = usePalette();
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
      <Text style={{ color: palette.muted }}>{label}</Text>
      <Text style={{ color: palette.ink, fontWeight: "700" }}>{value}</Text>
    </View>
  );
}

function pill(backgroundColor: string, borderColor: string) {
  return { flexDirection: "row" as const, alignItems: "center" as const, gap: 6, paddingHorizontal: 12, minHeight: 40, borderRadius: 999, backgroundColor, borderWidth: 1, borderColor };
}
