import { useEffect, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../components/ui/Button";
import { CityMap } from "../components/map/CityMap";
import { usePalette } from "../theme/Theme";
import { blankTrip, useCustomerStore } from "../store/useCustomerStore";
import { ALONG_SEATS, classById, needsDriverBid, routeKm, SEARCH_RADIUS_KM } from "../lib/fare";
import { naira, uid, whenLabel } from "../lib/format";
import { api, ApiError, hasApi, hasRideService } from "../lib/api";
import { availablePools, isJoinablePoolId, poolById, poolStops, seatsLeft } from "../lib/pool";
import { firstOpenSeat, freeSeatLabels, seatLabel } from "../lib/seats";
import { isAirportPickup } from "../lib/places";
import { remindPickup } from "../services/device";
import { CabinPicker, cabinColour } from "../components/ride/CabinPicker";
import { ClassCarArt, classVehicleLabel } from "../components/ride/ClassCarArt";
import { estimateRoute, etaLabel, type RouteEstimate } from "../lib/routing";
import { useNearbyDrivers } from "../hooks/useNearbyDrivers";
import { useOpenPools } from "../hooks/useOpenPools";
import { isOpenCustomerTrip, pathForOpenTrip } from "../lib/openTrip";
import { Text } from "../components/ui/Typography";

export default function Confirm() {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const { height: screenH } = useWindowDimensions();
  const mapBand = Math.max(260, Math.round(screenH * 0.34));
  const liveTrip = useCustomerStore((s) => s.trip);
  const booking = useCustomerStore((s) => s.booking);
  const coords = useCustomerStore((s) => s.coords);
  const wallet = useCustomerStore((s) => s.wallet);
  const hub = booking.pickup || coords || { latitude: 9.0765, longitude: 7.3986 };
  const cars = useNearbyDrivers(hub);
  const confirming = useCustomerStore((s) => s.confirming);
  const beginConfirm = useCustomerStore((s) => s.beginConfirm);
  const endConfirm = useCustomerStore((s) => s.endConfirm);
  const openTrip = useCustomerStore((s) => s.openTrip);
  const saveScheduled = useCustomerStore((s) => s.saveScheduled);
  const setSchedule = useCustomerStore((s) => s.setSchedule);
  const setPayment = useCustomerStore((s) => s.setPayment);
  const setPool = useCustomerStore((s) => s.setPool);
  const setSeat = useCustomerStore((s) => s.setSeat);
  const addNotice = useCustomerStore((s) => s.addNotice);
  const ride = classById(booking.classId);
  const along = booking.classId === "along";
  const { pools: openPools, loaded: poolsLoaded } = useOpenPools(
    booking.pickup,
    booking.dropoff,
    booking.quote || booking.fare,
  );
  const pools = hasApi() ? openPools : availablePools(booking.pickup, booking.dropoff);
  /** Id of a real open car being joined — "" means start a new Along. */
  const joinPoolId = along && isJoinablePoolId(booking.poolId) ? booking.poolId : "";
  const selectedPool =
    pools.find((car) => car.id === booking.poolId) ??
    (joinPoolId ? null : booking.poolId ? poolById(booking.poolId) : null);
  const poolPending = Boolean(joinPoolId) && !poolsLoaded;
  const poolGone = Boolean(joinPoolId) && poolsLoaded && !selectedPool;
  /** Demo cabins assign instantly; a real open car is dispatched like any Along ride. */
  const joining = along && Boolean(booking.poolId) && Boolean(selectedPool) && !selectedPool?.joinable;
  const stops = booking.stops ?? [];
  const mapStops = selectedPool ? poolStops(selectedPool, booking.pickup, booking.dropoff) : stops;
  const fallbackKm = booking.pickup && booking.dropoff ? routeKm(booking.pickup, booking.dropoff, stops) : 0;
  const [route, setRoute] = useState<RouteEstimate | null>(null);
  const km = route?.km || fallbackKm;
  const minutes = route?.minutes || Math.max(5, Math.round((km / 25) * 60));
  const bidTrip = needsDriverBid(km) || (!(booking.fare > 0) && !(booking.quote > 0));
  const short = (label?: string) => (label || "Not set").split(",")[0];
  const taken = selectedPool?.taken ?? 0;
  const seats = selectedPool?.seats ?? ALONG_SEATS;
  const occupiedIndices = selectedPool?.occupiedIndices;
  const seatIndex =
    booking.seatIndex >= 0 ? booking.seatIndex : firstOpenSeat(taken, occupiedIndices);
  const freeBeforeYou = seatsLeft({ seats, taken });

  /** Card is gone — a booking saved before that falls back to cash. */
  useEffect(() => {
    if (booking.payment !== "cash" && booking.payment !== "wallet") setPayment("cash");
  }, [booking.payment, setPayment]);

  useEffect(() => {
    if (!booking.pickup || !booking.dropoff) return;
    let alive = true;
    void estimateRoute(booking.pickup, booking.dropoff, stops).then((estimate) => {
      if (alive) setRoute(estimate);
    });
    return () => {
      alive = false;
    };
  }, [booking.dropoff, booking.pickup, stops]);

  useEffect(() => {
    if (isOpenCustomerTrip(liveTrip)) {
      router.replace(pathForOpenTrip(liveTrip));
    }
  }, [liveTrip?.id, liveTrip?.stage]);

  async function confirm() {
    if (confirming || !booking.pickup || !booking.dropoff) return;
    if (isOpenCustomerTrip(useCustomerStore.getState().trip)) {
      const live = useCustomerStore.getState().trip!;
      router.replace(pathForOpenTrip(live));
      return;
    }
    beginConfirm();
    let rideId = uid("ride");
    let sample = !hasApi();
    // Joining an open cabin always waits for the rider already on board.
    let cabinPending = Boolean(joinPoolId);
    if (hasApi() && !booking.scheduledAt) {
      try {
        const body = await api<{
          ride: { id: string; alongJoinPending?: boolean };
          alongJoinPending?: boolean;
        }>("/rides", {
          method: "POST",
          body: JSON.stringify({
            pickup: booking.pickup.label,
            dropoff: booking.dropoff.label,
            pickupLat: booking.pickup.latitude,
            pickupLng: booking.pickup.longitude,
            dropLat: booking.dropoff.latitude,
            dropLng: booking.dropoff.longitude,
            stops: stops.map((stop) => ({
              id: stop.id,
              label: stop.label,
              latitude: stop.latitude,
              longitude: stop.longitude,
            })),
            km,
            minutes,
            classId: booking.classId,
            fareOverride: bidTrip ? 0 : booking.fare,
            airport: isAirportPickup(booking.pickup),
            payment: booking.payment,
            along,
            poolId: joinPoolId || undefined,
            joinPoolId: joinPoolId || undefined,
            seatIndex: along ? seatIndex : undefined,
            city: "abuja",
            radiusKm: SEARCH_RADIUS_KM,
          }),
        });
        if (body?.ride?.id) {
          rideId = body.ride.id;
          sample = false;
        }
        cabinPending = Boolean(body?.alongJoinPending || body?.ride?.alongJoinPending);
      } catch (error) {
        endConfirm();
        const message =
          error instanceof ApiError ? error.message : "Check your connection and try again.";
        if (error instanceof ApiError && error.status === 400 && /pool/i.test(message)) {
          setPool("", booking.fare, booking.quote);
          setSeat(firstOpenSeat(0));
          addNotice("Along car unavailable", `${message}. Pick another car or start a new Along.`);
          return;
        }
        addNotice("Could not start ride", message);
        return;
      }
    }
    /** Demo cabin we already hold — real open cars are dispatched like any Along ride. */
    const cabin = joining && selectedPool ? selectedPool : null;
    const trip = blankTrip({
      id: rideId,
      pickup: booking.pickup,
      dropoff: booking.dropoff,
      stops: cabin ? poolStops(cabin, booking.pickup, booking.dropoff) : stops,
      classId: booking.classId,
      classLabel: ride.label,
      fare: bidTrip ? 0 : booking.fare,
      quote: bidTrip ? 0 : booking.quote,
      payment: booking.payment,
      stage: booking.scheduledAt ? "scheduled" : cabin ? "assigned" : "searching",
      driver: cabin
        ? {
            id: cabin.id,
            name: cabin.name,
            rating: cabin.rating,
            vehicle: cabin.vehicle,
            colour: cabin.colour,
            plate: cabin.plate,
            fare: booking.fare,
            sample: !hasRideService(),
            latitude: cabin.latitude,
            longitude: cabin.longitude,
          }
        : null,
      sample,
      scheduledAt: booking.scheduledAt,
      km,
      minutes: cabin ? cabin.etaMin : minutes,
      along,
      poolId: booking.poolId || undefined,
      seatIndex: along ? seatIndex : undefined,
      seatsTaken: along ? taken + 1 : undefined,
      seatsTotal: along ? seats : undefined,
      alongJoinPending: along ? cabinPending : undefined,
      fareTalk: joining || joinPoolId ? "agreed" : bidTrip ? "waiting" : undefined,
    });
    if (booking.scheduledAt) {
      saveScheduled({ ...trip, stage: "scheduled" });
      addNotice("Ride scheduled", `${whenLabel(booking.scheduledAt)} · ${booking.pickup.label}.`);
      void remindPickup(booking.scheduledAt, `${booking.pickup.label} to ${booking.dropoff.label}`);
      setSchedule(null);
      router.replace("/trips");
      return;
    }
    openTrip(trip);
    if (cabin) {
      addNotice("Along seat booked", `${cabin.name} · ${short(booking.pickup.label)} to ${short(booking.dropoff.label)}.`);
      router.replace("/trip");
      return;
    }
    addNotice(along ? "Finding an Along car" : "Finding a driver", `${booking.pickup.label} to ${booking.dropoff.label}`);
    router.replace("/matching");
  }

  /** Drop a car that filled up and fall back to opening a new cabin. */
  function startOwnAlong() {
    setPool("", booking.fare, booking.quote);
    setSeat(firstOpenSeat(0));
  }

  return (
    <View style={{ flex: 1, backgroundColor: palette.bg }}>
      <View style={{ height: mapBand }}>
        <CityMap pickup={booking.pickup} dropoff={booking.dropoff} stops={mapStops} cars={cars} contentBottomPad={0} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => { endConfirm(); router.back(); }}
          style={{ position: "absolute", top: insets.top + 8, left: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: palette.paper, alignItems: "center", justifyContent: "center" }}
        >
          <Ionicons name="chevron-back" size={22} color={palette.ink} />
        </Pressable>
      </View>

      <Animated.View entering={FadeInDown.duration(420)} style={{ flex: 1, marginTop: -28, backgroundColor: palette.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: "hidden" }}>
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 4, backgroundColor: palette.line, marginTop: 10 }} />
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 12, gap: 14 }}>
          <View>
            <Text style={{ color: palette.muted, fontSize: 12, fontWeight: "800" }}>REVIEW RIDE</Text>
            <Text style={{ color: palette.ink, fontSize: 28, fontWeight: "800" }}>{km ? `${km.toFixed(1)} km` : "Your ride"}</Text>
          </View>

          <View style={{ backgroundColor: palette.paper, borderRadius: 20, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 14 }}>
            <Stop kind="pickup" hint="Pickup" label={short(booking.pickup?.label)} />
            {stops.map((stop, index) => (
              <Stop key={stop.id || `stop-${index}`} kind="stop" hint={`Stop ${index + 1}`} label={short(stop.label)} />
            ))}
            <Stop kind="drop" hint="Destination" label={short(booking.dropoff?.label)} />
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 18, backgroundColor: palette.accentSoft, borderWidth: 1.5, borderColor: palette.accent }}>
            <ClassCarArt classId={booking.classId} selected width={78} height={48} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: palette.ink, fontWeight: "800", fontSize: 17 }}>{ride.label}</Text>
              <Text style={{ color: palette.muted }}>{classVehicleLabel(booking.classId)}</Text>
              <Text style={{ color: palette.muted }}>{booking.scheduledAt ? whenLabel(booking.scheduledAt) : along ? seatLabel(seatIndex) : "Pickup now"}</Text>
            </View>
            <Text style={{ color: palette.ink, fontWeight: "800", fontSize: 22 }}>
              {bidTrip ? "Bid" : naira(booking.fare)}
            </Text>
          </View>
          {bidTrip ? (
            <Text style={{ color: palette.muted, lineHeight: 20 }}>
              No fixed price for trips over 20 km. Drivers set their fare when they accept — you’ll choose a bid on the next screen.
            </Text>
          ) : null}

          {along ? (
            <View style={{ backgroundColor: palette.paper, borderRadius: 18, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 10, alignItems: "center" }}>
              <Text style={{ color: palette.ink, fontWeight: "800", alignSelf: "stretch" }}>
                {selectedPool
                  ? `${selectedPool.name} · ${freeBeforeYou} of ${selectedPool.seats} seats open`
                  : poolPending
                    ? "Along car · checking open seats"
                    : "New Along"}
              </Text>
              <CabinPicker
                compact
                taken={taken}
                occupiedIndices={occupiedIndices}
                selectedIndex={seatIndex}
                colour={cabinColour(selectedPool?.colour)}
              />
              {taken > 0 ? (
                <View style={{ gap: 6, alignSelf: "stretch" }}>
                  <Text style={{ color: palette.ink, fontWeight: "800" }}>
                    {seatLabel(seatIndex)} · your split {naira(booking.fare || booking.quote)}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {(
                      selectedPool?.freeSeatLabels?.length
                        ? selectedPool.freeSeatLabels
                        : freeSeatLabels(taken, occupiedIndices)
                    ).map((label) => (
                      <View
                        key={label}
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
                  <Text style={{ color: palette.muted, lineHeight: 20 }}>
                    {taken} rider{taken === 1 ? "" : "s"} already on this Along
                    {selectedPool?.inProgress ? " (trip underway)" : ""}. {freeBeforeYou} seat
                    {freeBeforeYou === 1 ? "" : "s"} left · after you,{" "}
                    {Math.max(0, freeBeforeYou - 1)} remain.
                  </Text>
                  <Text style={{ color: palette.ink, lineHeight: 20 }}>
                    Your {km.toFixed(1)} km share of the corridor sets this fare. The rider already
                    on board must accept the split before a driver can take your seat.
                  </Text>
                </View>
              ) : (
                <>
                  <Text style={{ color: palette.muted, alignSelf: "stretch" }}>
                    {seatLabel(seatIndex)} · {taken}/{seats} seated now ·{" "}
                    {Math.max(0, freeBeforeYou - 1)} left after you
                  </Text>
                  <Text style={{ color: palette.ink, lineHeight: 20, alignSelf: "stretch" }}>
                    Your {km.toFixed(1)} km sets your share of the corridor. More riders on the path
                    lower what everyone pays.
                  </Text>
                </>
              )}
              {selectedPool?.riders.map((rider, index) => (
                <Text key={rider.id} style={{ color: palette.muted, alignSelf: "stretch" }}>
                  {seatLabel(occupiedIndices?.[index] ?? index)} · {rider.name}
                  {rider.km ? ` · ${rider.km.toFixed(1)} km` : ""}
                  {rider.fare ? ` · ${naira(rider.fare)}` : ""}
                </Text>
              ))}
            </View>
          ) : null}

          {poolGone ? (
            <View style={{ backgroundColor: palette.paper, borderRadius: 18, borderWidth: 1, borderColor: "#C4482D", padding: 14, gap: 6 }}>
              <Text style={{ color: "#C4482D", fontWeight: "800" }}>This Along car is no longer open.</Text>
              <Text style={{ color: palette.muted }}>
                It filled up or the driver stopped sharing. Start a new Along instead, or go back and pick another car.
              </Text>
              <Pressable onPress={startOwnAlong} hitSlop={8}>
                <Text style={{ color: palette.accent, fontWeight: "800" }}>Start a new Along instead</Text>
              </Pressable>
            </View>
          ) : null}

          <View style={{ backgroundColor: palette.paper, borderRadius: 20, borderWidth: 1, borderColor: palette.line, padding: 14, gap: 10 }}>
            <Text style={{ color: palette.ink, fontWeight: "800" }}>Pay with</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {(["cash", "wallet"] as const).map((method) => {
                const selected = booking.payment === method;
                return (
                  <Pressable
                    key={method}
                    accessibilityRole="button"
                    accessibilityLabel={method === "cash" ? "Pay with cash" : "Pay with wallet"}
                    accessibilityState={{ selected }}
                    onPress={() => setPayment(method)}
                    style={{
                      flex: 1,
                      minHeight: 66,
                      borderRadius: 16,
                      borderWidth: selected ? 1.5 : 1,
                      borderColor: selected ? palette.accent : palette.line,
                      backgroundColor: selected ? palette.accentSoft : palette.raised,
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                    }}
                  >
                    <Ionicons name={method === "cash" ? "cash-outline" : "wallet-outline"} size={18} color={selected ? palette.accent : palette.ink} />
                    <Text style={{ color: palette.ink, fontWeight: "800" }}>{method === "cash" ? "Cash" : "Wallet"}</Text>
                    {method === "wallet" ? <Text style={{ color: palette.muted, fontSize: 11 }}>{naira(wallet)}</Text> : null}
                  </Pressable>
                );
              })}
            </View>
            {booking.payment === "wallet" && !bidTrip && wallet < booking.fare ? (
              <Text style={{ color: "#C4482D", fontWeight: "700" }}>Wallet balance is below this fare. Pay cash or fund your wallet.</Text>
            ) : null}
          </View>

          <View style={{ flexDirection: "row", gap: 10 }}>
            <Fact
              icon="pricetag-outline"
              label={bidTrip ? "Price" : along ? "Your seat" : "Quote"}
              value={bidTrip ? "Driver bid" : naira(booking.fare || booking.quote)}
            />
            <Fact icon="time-outline" label="ETA" value={etaLabel(route) || `${minutes} min`} />
          </View>
          {route?.isTrafficHeavy ? (
            <Text style={{ color: "#C4482D", fontWeight: "700" }}>
              Heavy traffic · +{Math.max(1, Math.round(route.trafficDelaySec / 60))} min over normal
            </Text>
          ) : null}
        </ScrollView>
        <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 12 }}>
          <Button
            label={
              booking.scheduledAt
                ? "Confirm scheduled ride"
                : !along
                  ? "Confirm ride"
                  : joinPoolId && selectedPool
                    ? "Book this Along seat"
                    : "Start Along"
            }
            onPress={confirm}
            loading={confirming}
          />
        </View>
      </Animated.View>
    </View>
  );
}

function Stop({ kind, hint, label }: { kind: "pickup" | "stop" | "drop"; hint: string; label: string }) {
  const palette = usePalette();
  const color = kind === "pickup" ? "#8FB800" : kind === "stop" ? "#E2B657" : palette.accent;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View style={{ width: 12, height: 12, borderRadius: kind === "drop" ? 2 : 6, backgroundColor: color }} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: palette.muted, fontSize: 11, fontWeight: "800" }}>{hint.toUpperCase()}</Text>
        <Text style={{ color: palette.ink, fontWeight: "800", fontSize: 16 }} numberOfLines={1}>{label}</Text>
      </View>
    </View>
  );
}

function Fact({ icon, label, value }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string }) {
  const palette = usePalette();
  return (
    <View style={{ flex: 1, minHeight: 78, borderRadius: 16, padding: 12, backgroundColor: palette.paper, borderWidth: 1, borderColor: palette.line, justifyContent: "center", gap: 4 }}>
      <Ionicons name={icon} size={16} color={palette.accent} />
      <Text style={{ color: palette.muted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color: palette.ink, fontWeight: "800" }} numberOfLines={1}>{value}</Text>
    </View>
  );
}
