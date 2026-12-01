"use client";

import RefreshIcon from "@mui/icons-material/Refresh";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import MenuItem from "@mui/material/MenuItem";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DriverPeek, type PeekDriver, type PeekRide } from "@/components/map/DriverPeek";
import { FleetMap, type MapTripRoute } from "@/components/map/FleetMap";
import { PageHeader, Pill } from "@/components/ui/Chrome";
import { adminLogin, api, hasApi } from "@/lib/api";
import { inside, ring, toGrid } from "@/lib/geo";
import { cityLabel, naira, titleCase } from "@/lib/format";
import type { CityId } from "@/lib/types";
import { useAdminStore } from "@/store/useAdminStore";

type LiveDriver = {
  driverId: string;
  name: string;
  phone: string;
  status: "offline" | "available" | "on_trip" | "busy";
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  heading: number | null;
  online: boolean;
  activeRideId: string | null;
  poolId: string | null;
  lastSeenAt: number;
  accountStatus?: string;
  maxDispatchRadiusKm?: number;
  effectiveRadiusKm?: number;
  destinationEnabled?: boolean;
  destinationLabel?: string | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
  destinationRadiusKm?: number | null;
  destinationExpiresAt?: number | null;
};

type LookingDriver = {
  driverId: string;
  name: string;
  phone: string;
  km: number;
  latitude?: number | null;
  longitude?: number | null;
  maxDispatchRadiusKm: number;
  effectiveRadiusKm: number;
  canSee: boolean;
  blockedBy?: "range" | "destination" | "along" | null;
  destinationEnabled?: boolean;
  destinationLabel?: string | null;
  shortfallKm: number;
};

type LookingRide = {
  rideId: string;
  city: string;
  customer: { id?: string; name?: string; phone?: string };
  pickup: { label: string; latitude: number; longitude: number };
  position?: {
    latitude: number;
    longitude: number;
    at?: number;
    source?: "live" | "pickup";
  };
  dropoff: { label: string };
  classLabel?: string;
  fare: number;
  createdAt: number;
  waitingMs: number;
  closest: LookingDriver | null;
  nearby: LookingDriver[];
};

type ApiRide = {
  id: string;
  status: string;
  city?: string;
  classId?: string;
  classLabel?: string;
  payment?: string;
  fare?: number;
  quoted?: number;
  earnings?: number;
  plannedKm?: number;
  plannedMinutes?: number;
  note?: string;
  startedAt?: number | null;
  assignedAt?: number | null;
  pickup?: { label?: string; latitude?: number; longitude?: number } | string;
  dropoff?: { label?: string; latitude?: number; longitude?: number } | string;
  stops?: Array<{ label?: string; latitude?: number; longitude?: number }>;
  driverId?: string | null;
  driverLocation?: { latitude: number; longitude: number; at?: number } | null;
  customerLocation?: { latitude: number; longitude: number; at?: number } | null;
  customer?: { name?: string; phone?: string };
};

const OPEN_TRIP = new Set(["assigned", "to_pickup", "arrived", "on_trip"]);

function rideLocKey(loc?: { latitude?: number; longitude?: number } | null) {
  if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) return "";
  return `${Number(loc.latitude).toFixed(5)},${Number(loc.longitude).toFixed(5)}`;
}

/** Skip state churn when the open-trip set is unchanged (stops route remount flicker). */
function sameOpenTrips(a: ApiRide[], b: ApiRide[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left.id !== right.id) return false;
    if (String(left.status) !== String(right.status)) return false;
    if (left.driverId !== right.driverId) return false;
    if (rideLocKey(left.customerLocation) !== rideLocKey(right.customerLocation)) return false;
    if (rideLocKey(left.pickup as { latitude?: number; longitude?: number } | null) !== rideLocKey(right.pickup as { latitude?: number; longitude?: number } | null))
      return false;
    if (rideLocKey(left.dropoff as { latitude?: number; longitude?: number } | null) !== rideLocKey(right.dropoff as { latitude?: number; longitude?: number } | null))
      return false;
  }
  return true;
}

function stopCoords(value: ApiRide["pickup"]): { lat: number; lng: number; label: string } | null {
  if (!value || typeof value === "string") return null;
  if (!Number.isFinite(value.latitude) || !Number.isFinite(value.longitude)) return null;
  if (value.latitude === 0 && value.longitude === 0) return null;
  return {
    lat: Number(value.latitude),
    lng: Number(value.longitude),
    label: value.label || "",
  };
}

/** Stable demo heading from an id when GPS heading is missing. */
function seedHeading(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) % 360;
  return hash;
}

function formatBearing(heading: number | null | undefined) {
  if (heading == null || !Number.isFinite(heading)) return null;
  const deg = ((heading % 360) + 360) % 360;
  const labels = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const index = Math.round(deg / 45) % 8;
  return `${Math.round(deg)}° ${labels[index]}`;
}

function statusTone(status: LiveDriver["status"]) {
  if (status === "on_trip") return "ok" as const;
  if (status === "busy") return "warn" as const;
  if (status === "available") return "ok" as const;
  return "off" as const;
}

function stopLabel(value: ApiRide["pickup"]) {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value.label || "";
}

function mapApiRide(ride: ApiRide): PeekRide {
  return {
    id: ride.id,
    status: ride.status,
    classId: ride.classId,
    classLabel: ride.classLabel,
    payment: ride.payment,
    fare: ride.fare,
    quoted: ride.quoted,
    earnings: ride.earnings,
    plannedKm: ride.plannedKm,
    plannedMinutes: ride.plannedMinutes,
    pickup: stopLabel(ride.pickup),
    dropoff: stopLabel(ride.dropoff),
    customerName: ride.customer?.name,
    customerPhone: ride.customer?.phone,
    note: ride.note,
    startedAt: ride.startedAt,
    assignedAt: ride.assignedAt,
  };
}

export function MapView() {
  const rideZones = useAdminStore((state) => state.rideZones);
  const deliveryZones = useAdminStore((state) => state.deliveryZones);
  const [city, setCity] = useState<CityId>("abuja");
  const [onlineOnly, setOnlineOnly] = useState(true);
  const [mapLayer, setMapLayer] = useState<"both" | "customers" | "drivers">("both");
  const [showDeliveryZones, setShowDeliveryZones] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedSearcher, setSelectedSearcher] = useState<string | null>(null);
  const [peekOpen, setPeekOpen] = useState(false);
  const [live, setLive] = useState<LiveDriver[]>([]);
  const [looking, setLooking] = useState<LookingRide[]>([]);
  const [activeRides, setActiveRides] = useState<ApiRide[]>([]);
  const [source, setSource] = useState<"api" | "offline">("offline");
  const [error, setError] = useState("");
  const [actionNote, setActionNote] = useState("");
  const [extending, setExtending] = useState<string | null>(null);
  const [assignRow, setAssignRow] = useState<LookingRide | null>(null);
  const [assignDriverId, setAssignDriverId] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [tick, setTick] = useState(0);
  const [ride, setRide] = useState<PeekRide | null>(null);
  const [rideLoading, setRideLoading] = useState(false);

  const loadLive = useCallback(async () => {
    if (!hasApi()) {
      setSource("offline");
      setLive([]);
      setLooking([]);
      setActiveRides([]);
      return;
    }
    try {
      setError("");
      const { token } = await adminLogin();
      const [rows, demand, rides] = await Promise.all([
        api<LiveDriver[]>(
          `/admin/drivers/live?city=${city}&onlineOnly=${onlineOnly ? "true" : "false"}`,
          { token },
        ),
        api<LookingRide[]>(`/admin/rides/looking?city=${city}`, { token }).catch(() => [] as LookingRide[]),
        api<ApiRide[]>(`/rides?limit=80`, { token }).catch(() => [] as ApiRide[]),
      ]);
      setLive(rows);
      setLooking(demand);
      const open = Array.isArray(rides)
        ? rides.filter((item) => OPEN_TRIP.has(String(item.status || "").toLowerCase()))
        : [];
      setActiveRides((prev) => (sameOpenTrips(prev, open) ? prev : open));
      setSource("api");
    } catch (err) {
      setSource("offline");
      setLive([]);
      setLooking([]);
      setActiveRides([]);
      setError(err instanceof Error ? err.message : "Live fleet unavailable");
    }
  }, [city, onlineOnly]);

  useEffect(() => {
    void loadLive();
  }, [loadLive, tick]);

  async function extendClosest(row: LookingRide) {
    if (!row.closest || !hasApi()) return;
    setExtending(row.rideId);
    setActionNote("");
    try {
      const { token } = await adminLogin();
      const updated = await api<{ effectiveRadiusKm: number; maxDispatchRadiusKm: number }>(
        `/admin/drivers/${row.closest.driverId}/extend-range`,
        {
          method: "POST",
          token,
          body: JSON.stringify({ rideId: row.rideId }),
        },
      );
      setActionNote(
        `${row.closest.name} can now see pickups within ${updated.effectiveRadiusKm} km (was ${row.closest.effectiveRadiusKm} km).`,
      );
      setTick((n) => n + 1);
    } catch (err) {
      setActionNote(err instanceof Error ? err.message : "Could not extend range");
    } finally {
      setExtending(null);
    }
  }

  function openAssign(row: LookingRide, preferredDriverId?: string) {
    const fallback =
      preferredDriverId ||
      row.closest?.driverId ||
      row.nearby.find((d) => d.canSee)?.driverId ||
      live.find((d) => d.online && d.status === "available")?.driverId ||
      "";
    setAssignDriverId(fallback);
    setAssignRow(row);
  }

  async function confirmAssign() {
    if (!assignRow || !assignDriverId || !hasApi()) return;
    setAssigning(true);
    setActionNote("");
    try {
      const { token } = await adminLogin();
      const driver =
        live.find((d) => d.driverId === assignDriverId) ||
        (assignRow.closest?.driverId === assignDriverId ? assignRow.closest : null) ||
        assignRow.nearby.find((d) => d.driverId === assignDriverId);
      await api(`/rides/${assignRow.rideId}/assign`, {
        method: "POST",
        token,
        body: JSON.stringify({
          driverId: assignDriverId,
          driverName: driver && "name" in driver ? driver.name : undefined,
          driverPhone: driver && "phone" in driver ? driver.phone : undefined,
          latitude: driver && "latitude" in driver ? driver.latitude ?? undefined : undefined,
          longitude: driver && "longitude" in driver ? driver.longitude ?? undefined : undefined,
          fare: assignRow.fare,
        }),
      });
      const name = driver && "name" in driver ? driver.name : "Driver";
      setActionNote(`Assigned ${assignRow.customer?.name || "customer"} to ${name}.`);
      setAssignRow(null);
      setTick((n) => n + 1);
    } catch (err) {
      setActionNote(err instanceof Error ? err.message : "Could not assign driver");
    } finally {
      setAssigning(false);
    }
  }

  const assignChoices = useMemo(() => {
    if (!assignRow) return [] as Array<{ id: string; label: string }>;
    const seen = new Set<string>();
    const rows: Array<{ id: string; label: string }> = [];
    const push = (id: string, label: string) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      rows.push({ id, label });
    };
    for (const nearby of assignRow.nearby) {
      push(nearby.driverId, `${nearby.name} · ${nearby.km.toFixed(1)} km${nearby.canSee ? "" : " · out of range"}`);
    }
    if (assignRow.closest) {
      push(
        assignRow.closest.driverId,
        `${assignRow.closest.name} · ${assignRow.closest.km.toFixed(1)} km (closest)`,
      );
    }
    for (const driver of live.filter((d) => d.online && (!d.city || d.city === city))) {
      push(
        driver.driverId,
        `${driver.name} · ${titleCase(driver.status)}${driver.status === "available" ? "" : " · busy"}`,
      );
    }
    return rows;
  }, [assignRow, live, city]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((n) => n + 1), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const markers = useMemo(() => {
    return live
      .filter((driver) => !onlineOnly || driver.online)
      .filter((driver) => !driver.city || driver.city === city)
      .map((driver) => {
        const point =
          driver.latitude != null && driver.longitude != null
            ? toGrid(city, driver.latitude, driver.longitude)
            : { x: 50, y: 50 };
        return {
          id: driver.driverId,
          name: driver.name,
          x: point.x,
          y: point.y,
          lat: driver.latitude,
          lng: driver.longitude,
          online: driver.online,
          status: driver.status,
          heading: driver.heading ?? seedHeading(driver.driverId),
          along: Boolean(driver.poolId),
          poolTaken: driver.poolId ? 1 : 0,
          poolTotal: 3,
        };
      });
  }, [live, city, onlineOnly]);

  const searcherOverlays = useMemo(() => {
    const rows = looking;

    const searchers = rows
      .map((row) => {
        const lat = row.position?.latitude ?? row.pickup.latitude;
        const lng = row.position?.longitude ?? row.pickup.longitude;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          return null;
        }
        const point = toGrid(city, lat, lng);
        return {
          id: row.rideId,
          name: row.customer?.name || "Customer",
          x: point.x,
          y: point.y,
          lat,
          lng,
          live: row.position?.source === "live",
          label: row.position?.source === "live" ? "Live" : "Pickup",
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row));

    const driverPoints = new Map(markers.map((m) => [m.id, m]));
    const links = rows
      .map((row) => {
        const from = searchers.find((s) => s.id === row.rideId);
        const closest = row.closest;
        if (!from || !closest) return null;
        const to = driverPoints.get(closest.driverId);
        if (!to) {
          if (closest.latitude != null && closest.longitude != null) {
            const point = toGrid(city, closest.latitude, closest.longitude);
            return {
              id: row.rideId,
              fromX: from.x,
              fromY: from.y,
              toX: point.x,
              toY: point.y,
              fromLat: from.lat,
              fromLng: from.lng,
              toLat: closest.latitude,
              toLng: closest.longitude,
              ok: closest.canSee,
              label: `${closest.km.toFixed(1)} km`,
            };
          }
          return null;
        }
        return {
          id: row.rideId,
          fromX: from.x,
          fromY: from.y,
          toX: to.x,
          toY: to.y,
          fromLat: from.lat,
          fromLng: from.lng,
          toLat: to.lat,
          toLng: to.lng,
          ok: closest.canSee,
          label: `${closest.km.toFixed(1)} km`,
        };
      })
      .filter((link): link is NonNullable<typeof link> => Boolean(link));

    return { searchers, links, rows };
  }, [looking, city, markers]);

  const tripRoutes = useMemo(() => {
    const presenceByDriver = new Map(live.map((driver) => [driver.driverId, driver]));
    const routes: MapTripRoute[] = [];
    for (const ride of activeRides) {
      if (ride.city && ride.city.toLowerCase() !== city) continue;
      const pickup = stopCoords(ride.pickup);
      const dropoff = stopCoords(ride.dropoff);
      if (!pickup || !dropoff) continue;
      const stops = (ride.stops ?? [])
        .map((stop) => stopCoords(stop))
        .filter((stop): stop is NonNullable<typeof stop> => Boolean(stop))
        .map((stop) => ({ lat: stop.lat, lng: stop.lng }));
      const presence = ride.driverId ? presenceByDriver.get(ride.driverId) : undefined;
      const driverLat = presence?.latitude ?? ride.driverLocation?.latitude;
      const driverLng = presence?.longitude ?? ride.driverLocation?.longitude;
      const driver =
        driverLat != null &&
        driverLng != null &&
        Number.isFinite(driverLat) &&
        Number.isFinite(driverLng)
          ? { lat: Number(driverLat), lng: Number(driverLng) }
          : null;
      const cust = ride.customerLocation;
      const customer =
        cust && Number.isFinite(cust.latitude) && Number.isFinite(cust.longitude)
          ? { lat: cust.latitude, lng: cust.longitude }
          : null;
      routes.push({
        id: ride.id,
        status: String(ride.status || "").toLowerCase(),
        label: ride.customer?.name || ride.classLabel || ride.id,
        pickup: { lat: pickup.lat, lng: pickup.lng },
        dropoff: { lat: dropoff.lat, lng: dropoff.lng },
        stops,
        driver,
        customer,
      });
    }
    return routes;
  }, [activeRides, live, city]);

  const peekDriver: PeekDriver | null = useMemo(() => {
    if (!selected) return null;
    const liveMatch = live.find((d) => d.driverId === selected);
    if (!liveMatch) return null;
    return {
      id: liveMatch.driverId,
      name: liveMatch.name,
      phone: liveMatch.phone,
      status: liveMatch.status,
      online: liveMatch.online,
      city: liveMatch.city,
      latitude: liveMatch.latitude,
      longitude: liveMatch.longitude,
      heading: liveMatch.heading ?? seedHeading(liveMatch.driverId),
      activeRideId: liveMatch.activeRideId,
      poolId: liveMatch.poolId,
      lastSeenAt: liveMatch.lastSeenAt,
      accountStatus: liveMatch.accountStatus,
      destinationEnabled: liveMatch.destinationEnabled,
      destinationLabel: liveMatch.destinationLabel,
      destinationLat: liveMatch.destinationLat,
      destinationLng: liveMatch.destinationLng,
      destinationRadiusKm: liveMatch.destinationRadiusKm,
      destinationExpiresAt: liveMatch.destinationExpiresAt,
    };
  }, [selected, live]);

  useEffect(() => {
    if (!peekOpen || !peekDriver) {
      setRide(null);
      setRideLoading(false);
      return;
    }

    const rideId = peekDriver.activeRideId || null;
    if (!rideId || !hasApi()) {
      setRide(null);
      setRideLoading(false);
      return;
    }

    let cancelled = false;
    setRideLoading(true);
    void (async () => {
      try {
        const { token } = await adminLogin();
        const remote = await api<ApiRide>(`/rides/${rideId}`, { token });
        if (!cancelled) setRide(mapApiRide(remote));
      } catch {
        if (!cancelled) setRide(null);
      } finally {
        if (!cancelled) setRideLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [peekOpen, peekDriver]);

  function selectDriver(id: string) {
    setSelected(id);
    setSelectedSearcher(null);
    setPeekOpen(true);
  }

  function selectSearcher(id: string) {
    setSelectedSearcher(id);
    const row = searcherOverlays.rows.find((item) => item.rideId === id);
    if (row?.closest?.driverId) setSelected(row.closest.driverId);
  }

  function closePeek() {
    setPeekOpen(false);
  }

  return (
    <Box>
      <PageHeader
        kicker="Operations"
        title="Fleet map"
        lede="Live online and on-trip drivers, searching customers, and orange corridors for active trip routes (P → D)."
        action={
          <Button startIcon={<RefreshIcon />} onClick={() => setTick((n) => n + 1)}>
            Refresh
          </Button>
        }
      />
      {error ? (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {error}
        </Alert>
      ) : null}
      {actionNote ? (
        <Alert severity="success" sx={{ mb: 2 }} onClose={() => setActionNote("")}>
          {actionNote}
        </Alert>
      ) : null}
      {source === "api" ? (
        <Alert severity="info" sx={{ mb: 2 }}>
          Live · {markers.filter((d) => d.online).length} online ·{" "}
          {markers.filter((d) => d.status === "on_trip").length} on trip · {tripRoutes.length} active route
          {tripRoutes.length === 1 ? "" : "s"} · {searcherOverlays.searchers.length} looking
        </Alert>
      ) : (
        <Alert severity="info" sx={{ mb: 2 }}>
          Connect the API and wait for drivers to go online. The map stays empty until then.
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 1, mb: 2, flexWrap: "wrap" }}>
        {(["abuja", "lagos"] as const).map((id) => (
          <Button key={id} variant={city === id ? "contained" : "outlined"} onClick={() => setCity(id)}>
            {cityLabel(id)}
          </Button>
        ))}
        <Button variant={onlineOnly ? "contained" : "outlined"} onClick={() => setOnlineOnly((value) => !value)}>
          {onlineOnly ? "Online only" : "All drivers"}
        </Button>
        {([
          { id: "both" as const, label: "Both" },
          { id: "customers" as const, label: "Customers only" },
          { id: "drivers" as const, label: "Drivers only" },
        ]).map((layer) => (
          <Button key={layer.id} variant={mapLayer === layer.id ? "contained" : "outlined"} onClick={() => setMapLayer(layer.id)}>
            {layer.label}
          </Button>
        ))}
        <Button
          variant={showDeliveryZones ? "contained" : "outlined"}
          onClick={() => setShowDeliveryZones((value) => !value)}
        >
          {showDeliveryZones ? "Delivery zones on" : "Delivery zones off"}
        </Button>
      </Box>
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1.4fr) minmax(280px, 0.7fr)" }, gap: 2 }}>
        <FleetMap
          city={city}
          selected={selected}
          selectedSearcher={selectedSearcher}
          onSelect={selectDriver}
          onSelectSearcher={selectSearcher}
          regions={[
            ...rideZones.filter((zone) => zone.city === city).map((zone) => ({ ...zone, kind: "ride" as const })),
            ...(showDeliveryZones
              ? deliveryZones.filter((zone) => zone.city === city).map((zone) => ({ ...zone, kind: "delivery" as const }))
              : []),
          ]}
          markers={
            mapLayer === "customers"
              ? []
              : markers.map((m) => ({
                  id: m.id,
                  name: m.name,
                  x: m.x,
                  y: m.y,
                  lat: m.lat,
                  lng: m.lng,
                  online: m.online,
                  status: m.status,
                  heading: m.heading,
                  along: m.along,
                  poolTaken: m.poolTaken,
                  poolTotal: m.poolTotal,
                }))
          }
          searchers={mapLayer === "drivers" ? [] : searcherOverlays.searchers}
          links={mapLayer === "both" ? searcherOverlays.links : []}
          trips={mapLayer === "customers" ? [] : tripRoutes}
          selectedTripId={
            selectedSearcher ||
            (selected ? live.find((driver) => driver.driverId === selected)?.activeRideId ?? null : null)
          }
        />
        <Box sx={{ border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper", overflow: "auto", maxHeight: { lg: 560 } }}>
          <Typography sx={{ px: 2, pt: 2, fontWeight: 700 }}>Current locations</Typography>
          <Typography color="text.secondary" sx={{ px: 2, pb: 1, fontSize: 13 }}>
            Showing {mapLayer === "both" ? "drivers and customers" : mapLayer === "customers" ? "customers only" : "drivers only"} · {markers.filter((d) => d.online).length} online · {markers.filter((d) => d.status === "on_trip").length} on trip · {tripRoutes.length} routes · {searcherOverlays.searchers.length} searching
          </Typography>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Driver</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Zone</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {markers.map((driver) => {
                const zone = [...rideZones, ...deliveryZones].find(
                  (item) =>
                    item.city === city &&
                    item.active &&
                    inside({ x: driver.x, y: driver.y }, ring(item.cx, item.cy, item.rx, item.ry)),
                );
                return (
                  <TableRow key={driver.id} hover selected={selected === driver.id} onClick={() => selectDriver(driver.id)} sx={{ cursor: "pointer" }}>
                    <TableCell>
                      {driver.name}
                      {driver.along && (driver.poolTaken ?? 0) > 0 ? (
                        <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                          Along · {driver.poolTaken}/{driver.poolTotal ?? 3} riders
                        </Typography>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Pill tone={statusTone(driver.status)}>{titleCase(driver.status)}</Pill>
                    </TableCell>
                    <TableCell>{zone?.name ?? "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {peekDriver && !peekOpen ? (
            <Box sx={{ p: 2, borderTop: "1px solid", borderColor: "divider" }}>
              <Typography sx={{ fontWeight: 700 }}>{peekDriver.name}</Typography>
              <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                {peekDriver.phone} · {peekDriver.status}
                {formatBearing(peekDriver.heading) ? ` · ${formatBearing(peekDriver.heading)}` : ""}
              </Typography>
              {peekDriver.destinationEnabled && peekDriver.destinationLabel ? (
                <Typography sx={{ fontSize: 12, fontWeight: 700, color: "primary.main", mt: 0.75 }}>
                  Toward {peekDriver.destinationLabel.split(",")[0]}
                  {peekDriver.destinationExpiresAt
                    ? ` · until ${new Date(peekDriver.destinationExpiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                    : ""}
                </Typography>
              ) : null}
              <Button size="small" sx={{ mt: 1 }} onClick={() => setPeekOpen(true)}>
                Open details
              </Button>
            </Box>
          ) : null}
        </Box>
      </Box>

      <Box sx={{ mt: 2, border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper", overflow: "hidden" }}>
        <Box sx={{ px: 2, pt: 2, pb: 1 }}>
          <Typography sx={{ fontWeight: 700 }}>Looking for a ride</Typography>
          <Typography color="text.secondary" sx={{ fontSize: 13 }}>
            Searchers in {cityLabel(city)}. If the closest driver is outside their trip range, extend it so the offer can reach them.
          </Typography>
        </Box>
        {looking.length === 0 ? (
          <Typography color="text.secondary" sx={{ px: 2, pb: 2, fontSize: 13 }}>
            {hasApi() ? "No customers are searching right now." : "Connect the API to see live searchers."}
          </Typography>
        ) : (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Customer</TableCell>
                <TableCell>Pickup</TableCell>
                <TableCell>Waiting</TableCell>
                <TableCell>Closest driver</TableCell>
                <TableCell>Range</TableCell>
                <TableCell align="right">Help</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {(looking.length ? looking : searcherOverlays.rows).map((row) => {
                const closest = row.closest;
                const blocked = closest && !closest.canSee;
                return (
                  <TableRow
                    key={row.rideId}
                    hover
                    selected={selectedSearcher === row.rideId}
                    onClick={() => selectSearcher(row.rideId)}
                    sx={{ cursor: "pointer" }}
                  >
                    <TableCell>
                      <Typography sx={{ fontWeight: 600 }}>{row.customer?.name || "Customer"}</Typography>
                      <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                        {row.customer?.phone || "—"} · {naira(row.fare)}
                        {row.position?.source === "live" ? " · live pin" : ""}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Typography sx={{ fontSize: 13 }}>{row.pickup.label || "Pickup"}</Typography>
                      <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                        → {row.dropoff.label || "Dropoff"}
                      </Typography>
                    </TableCell>
                    <TableCell>{formatWait(row.waitingMs)}</TableCell>
                    <TableCell>
                      {closest ? (
                        <>
                          <Typography sx={{ fontSize: 13 }}>{closest.name}</Typography>
                          <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                            {closest.km.toFixed(1)} km away
                          </Typography>
                        </>
                      ) : (
                        <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                          No available driver
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell>
                      {closest ? (
                        <Pill tone={closest.canSee ? "ok" : "warn"}>
                          {closest.canSee
                            ? `Sees · ${closest.effectiveRadiusKm} km`
                            : closest.blockedBy === "destination"
                              ? `Blocked · toward ${(closest.destinationLabel || "their destination").split(",")[0]}`
                              : closest.blockedBy === "along"
                                ? "Blocked · Along only"
                                : `Blocked · needs ${closest.shortfallKm + closest.effectiveRadiusKm} km`}
                        </Pill>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell align="right" onClick={(event) => event.stopPropagation()}>
                      <Box sx={{ display: "flex", gap: 0.75, justifyContent: "flex-end", flexWrap: "wrap" }}>
                        {blocked && closest && closest.blockedBy !== "destination" ? (
                          <Button
                            size="small"
                            variant="outlined"
                            disabled={extending === row.rideId}
                            onClick={() => void extendClosest(row)}
                          >
                            {extending === row.rideId ? "Extending…" : `Extend range`}
                          </Button>
                        ) : null}
                        {hasApi() ? (
                          <Button size="small" variant="contained" onClick={() => openAssign(row, closest?.driverId)}>
                            Assign driver
                          </Button>
                        ) : null}
                        {closest?.canSee ? (
                          <Button size="small" onClick={() => selectDriver(closest.driverId)}>
                            View
                          </Button>
                        ) : null}
                      </Box>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Box>

      <DriverPeek open={peekOpen} driver={peekDriver} ride={ride} rideLoading={rideLoading} onClose={closePeek} />

      <Dialog open={Boolean(assignRow)} onClose={() => !assigning && setAssignRow(null)} fullWidth maxWidth="xs">
        <DialogTitle>Assign to a driver</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: 1 }}>
          <Typography color="text.secondary" sx={{ fontSize: 13 }}>
            {assignRow?.customer?.name || "Customer"} · {assignRow?.pickup.label || "Pickup"} → {assignRow?.dropoff.label || "Dropoff"}
          </Typography>
          <TextField
            select
            label="Driver"
            value={assignDriverId}
            onChange={(event) => setAssignDriverId(event.target.value)}
            fullWidth
          >
            {assignChoices.length === 0 ? (
              <MenuItem value="" disabled>
                No online drivers in {cityLabel(city)}
              </MenuItem>
            ) : (
              assignChoices.map((choice) => (
                <MenuItem key={choice.id} value={choice.id}>
                  {choice.label}
                </MenuItem>
              ))
            )}
          </TextField>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setAssignRow(null)} disabled={assigning}>
            Cancel
          </Button>
          <Button variant="contained" onClick={() => void confirmAssign()} disabled={!assignDriverId || assigning}>
            {assigning ? "Assigning…" : "Assign"}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

function formatWait(ms: number) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem ? `${hours}h ${rem}m` : `${hours}h`;
}
