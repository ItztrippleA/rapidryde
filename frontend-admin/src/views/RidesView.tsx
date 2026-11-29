"use client";

import RefreshIcon from "@mui/icons-material/Refresh";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useCallback, useEffect, useState } from "react";
import { useSession } from "@/components/access/Gate";
import { PageHeader, Pill } from "@/components/ui/Chrome";
import { adminLogin, api, hasApi } from "@/lib/api";
import { naira, titleCase } from "@/lib/format";

const OPEN_STATUSES = new Set([
  "searching",
  "scheduled",
  "assigned",
  "to_pickup",
  "arrived",
  "on_trip",
]);

export type SessionRow = {
  id: string;
  status: string;
  city?: string;
  classId?: string;
  classLabel?: string;
  /** Along shared seat */
  along?: boolean;
  /** Open Along car this seat belongs to */
  poolId?: string;
  seatIndex?: number;
  pickup: { label: string; latitude: number; longitude: number } | string;
  dropoff: { label: string; latitude: number; longitude: number } | string;
  customer?: { id: string; name: string; phone: string };
  driver?: { id: string; name: string; phone: string } | null;
  customerId?: string;
  driverId?: string | null;
  plannedKm?: number;
  plannedMinutes?: number;
  actualKm?: number | null;
  actualMinutes?: number | null;
  fare: number;
  quoted?: number;
  grossFare?: number;
  promoDiscount?: number;
  promoCode?: string;
  earnings?: number;
  payment?: string;
  note?: string;
  driverLocation?: { latitude: number; longitude: number; at?: number } | null;
  customerLocation?: { latitude: number; longitude: number; at?: number } | null;
  statusHistory?: Array<{
    status: string;
    at: number;
    by?: string;
    note?: string;
  }>;
  locationTrail?: Array<{
    role: string;
    latitude: number;
    longitude: number;
    at: number;
  }>;
  startedAt?: number;
  assignedAt?: number | null;
  arrivedAt?: number | null;
  onboardAt?: number | null;
  endedAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
};

export type PoolInfo = {
  id: string;
  city?: string;
  status?: string;
  capacity?: number;
  seatsTaken?: number;
  pickupLabel?: string;
  dropoffLabel?: string;
  rideIds?: string[];
  driverId?: string | null;
  createdAt?: number;
  updatedAt?: number;
};

/** A ride is shared when it is an Along seat, whatever its class label says. */
export function isAlongRide(ride: Pick<SessionRow, "along" | "poolId" | "classId"> | null | undefined) {
  return Boolean(ride?.along) || Boolean(ride?.poolId) || ride?.classId === "along";
}

export function labelOf(place: SessionRow["pickup"]) {
  return typeof place === "string" ? place : place?.label || "";
}

export function whenOf(ride: Pick<SessionRow, "createdAt" | "startedAt">) {
  const at = ride.createdAt || ride.startedAt;
  if (!at) return "—";
  return new Date(at).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" });
}

export function formatElapsed(ms: number) {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  if (totalMin < 60) return `${totalMin} min`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

export function stamp(at?: number | null) {
  if (!at) return "—";
  return new Date(at).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" });
}

/** Parse cancel forensics for desk / customer history. */
export function cancelForensics(ride: SessionRow) {
  if (ride.status !== "cancelled" && !ride.statusHistory?.some((e) => e.status === "cancelled")) {
    return null;
  }
  const history = ride.statusHistory || [];
  const cancelIndex = [...history].map((e, i) => ({ e, i })).reverse().find(({ e }) => e.status === "cancelled")?.i;
  const cancelEvent = cancelIndex != null ? history[cancelIndex] : undefined;
  const priorEvent = cancelIndex != null && cancelIndex > 0 ? history[cancelIndex - 1] : undefined;
  const endAt = ride.endedAt || cancelEvent?.at || ride.updatedAt || Date.now();
  const intoTripMs = ride.onboardAt ? endAt - ride.onboardAt : null;
  const afterAssignMs = ride.assignedAt ? endAt - ride.assignedAt : null;
  const afterRequestMs = (ride.startedAt || ride.createdAt) ? endAt - (ride.startedAt || ride.createdAt || endAt) : null;
  const lastTrail = ride.locationTrail?.length
    ? ride.locationTrail[ride.locationTrail.length - 1]
    : null;
  const cancelLoc =
    ride.driverLocation ||
    ride.customerLocation ||
    (lastTrail
      ? { latitude: lastTrail.latitude, longitude: lastTrail.longitude, at: lastTrail.at }
      : null);
  return {
    by: cancelEvent?.by || "unknown",
    at: cancelEvent?.at || ride.endedAt || null,
    reason: cancelEvent?.note || ride.note || "No reason recorded",
    afterStatus: priorEvent?.status || "unknown",
    intoTrip: intoTripMs != null && intoTripMs >= 0 ? formatElapsed(intoTripMs) : null,
    afterAssign: afterAssignMs != null && afterAssignMs >= 0 ? formatElapsed(afterAssignMs) : null,
    afterRequest: afterRequestMs != null && afterRequestMs >= 0 ? formatElapsed(afterRequestMs) : null,
    actualKm: ride.actualKm ?? null,
    actualMinutes: ride.actualMinutes ?? null,
    location: cancelLoc,
    pickup: labelOf(ride.pickup),
    dropoff: labelOf(ride.dropoff),
  };
}

function statusTone(status: string): "ok" | "warn" | "hot" | "off" {
  if (status === "cancelled") return "hot";
  if (status === "completed") return "off";
  if (status === "searching") return "warn";
  return "ok";
}

export function RideDetailDialog({
  ride,
  onClose,
  onUpdated,
}: {
  ride: SessionRow | null;
  onClose: () => void;
  /** Called after desk completes or cancels so lists can refresh. */
  onUpdated?: (ride: SessionRow) => void;
}) {
  const { canEdit } = useSession();
  const [busy, setBusy] = useState<"complete" | "cancel" | null>(null);
  const [actionError, setActionError] = useState("");
  const [confirm, setConfirm] = useState<"complete" | "cancel" | null>(null);

  const open = Boolean(ride) && OPEN_STATUSES.has(ride?.status || "");
  const showActions = Boolean(canEdit("rides") && hasApi() && open);
  const poolId = ride?.poolId || "";
  const alongRide = isAlongRide(ride);
  const [pool, setPool] = useState<PoolInfo | null>(null);
  const [poolError, setPoolError] = useState("");

  useEffect(() => {
    setPool(null);
    setPoolError("");
    if (!poolId || !hasApi()) return;
    let alive = true;
    void adminLogin()
      .then(({ token }) => api<PoolInfo>(`/rides/pools/${encodeURIComponent(poolId)}`, { token }))
      .then((row) => {
        if (alive) setPool(row);
      })
      .catch((err) => {
        if (alive) setPoolError(err instanceof Error ? err.message : "Could not load the Along car");
      });
    return () => {
      alive = false;
    };
  }, [poolId, ride?.id]);

  async function applyStage(status: "completed" | "cancelled") {
    if (!ride || busy) return;
    setBusy(status === "completed" ? "complete" : "cancel");
    setActionError("");
    try {
      const { token } = await adminLogin();
      const next = await api<SessionRow>(`/rides/${encodeURIComponent(ride.id)}/stage`, {
        method: "POST",
        token,
        body: JSON.stringify({
          status,
          note: status === "completed" ? "Completed by desk" : "Cancelled by desk",
        }),
      });
      setConfirm(null);
      onUpdated?.(next);
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update ride");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Dialog
        open={Boolean(ride)}
        onClose={() => {
          if (busy) return;
          onClose();
        }}
        fullWidth
        maxWidth="sm"
      >
        {ride ? (
          <>
            <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2, pr: 2 }}>
              <Box>
                <Typography variant="h2" component="span">
                  Ride details
                </Typography>
                <Typography color="text.secondary" sx={{ fontSize: 13, mt: 0.4, fontFamily: "ui-monospace, monospace" }}>
                  {ride.id}
                </Typography>
              </Box>
              <Pill tone={statusTone(ride.status)}>{titleCase(ride.status)}</Pill>
            </DialogTitle>
            <DialogContent dividers sx={{ display: "grid", gap: 1.5 }}>
              {actionError ? (
                <Alert severity="error" onClose={() => setActionError("")}>
                  {actionError}
                </Alert>
              ) : null}
              <Typography color="text.secondary" sx={{ fontSize: 14 }}>
                {whenOf(ride)} · {ride.city || "abuja"} · {ride.classLabel || ride.classId || "—"}
              </Typography>
              <Typography sx={{ fontSize: 14 }}>
                Payment {ride.payment || "cash"} · Quoted {naira(ride.quoted || ride.fare)} · Customer paid{" "}
                {naira(ride.fare)}
                {ride.grossFare != null && ride.grossFare !== ride.fare
                  ? ` · Gross ${naira(ride.grossFare)}`
                  : ""}
                {ride.earnings != null ? ` · Driver earnings ${naira(ride.earnings)}` : ""}
              </Typography>
              {ride.promoCode ? (
                <Typography sx={{ fontSize: 14 }}>
                  Promo <strong>{ride.promoCode}</strong>
                  {ride.promoDiscount
                    ? ` · company subsidy ${naira(ride.promoDiscount)} (driver paid on gross)`
                    : ""}
                </Typography>
              ) : null}
              <Typography sx={{ fontSize: 14 }}>
                Planned {ride.plannedKm ?? 0} km
                {ride.plannedMinutes != null ? ` · ${ride.plannedMinutes} min` : ""}
                {ride.actualKm != null ? ` · Actual ${ride.actualKm} km` : ""}
                {ride.actualMinutes != null ? ` · ${ride.actualMinutes} min on trip` : ""}
              </Typography>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: 13, mb: 0.4 }}>People</Typography>
                <Typography sx={{ fontSize: 14 }}>
                  Customer: {ride.customer?.name || "—"} ({ride.customer?.phone || ride.customerId || "—"})
                </Typography>
                <Typography sx={{ fontSize: 14 }}>
                  Driver: {ride.driver?.name || "Unassigned"}
                  {ride.driver?.phone ? ` (${ride.driver.phone})` : ride.driverId ? ` (${ride.driverId})` : ""}
                </Typography>
              </Box>
              {(() => {
                const cancel = cancelForensics(ride);
                if (!cancel) return null;
                return (
                  <Box
                    sx={{
                      p: 1.4,
                      borderRadius: "10px",
                      border: "1px solid",
                      borderColor: "error.light",
                      bgcolor: "error.50",
                      display: "grid",
                      gap: 0.5,
                    }}
                  >
                    <Typography sx={{ fontWeight: 800, fontSize: 13, color: "error.dark" }}>
                      Cancellation
                    </Typography>
                    <Typography sx={{ fontSize: 14 }}>
                      By {titleCase(cancel.by)} · after {titleCase(cancel.afterStatus)}
                      {cancel.at ? ` · ${stamp(cancel.at)}` : ""}
                    </Typography>
                    {cancel.intoTrip ? (
                      <Typography sx={{ fontSize: 14 }}>{cancel.intoTrip} into the trip</Typography>
                    ) : cancel.afterAssign ? (
                      <Typography sx={{ fontSize: 14 }}>{cancel.afterAssign} after driver assigned</Typography>
                    ) : cancel.afterRequest ? (
                      <Typography sx={{ fontSize: 14 }}>{cancel.afterRequest} after request</Typography>
                    ) : null}
                    <Typography sx={{ fontSize: 14 }}>
                      Distance covered{" "}
                      {cancel.actualKm != null ? `${cancel.actualKm} km` : "not recorded"}
                      {cancel.actualMinutes != null ? ` · ${cancel.actualMinutes} min` : ""}
                    </Typography>
                    <Typography sx={{ fontSize: 14, whiteSpace: "pre-wrap" }}>
                      Reason: {cancel.reason}
                    </Typography>
                    {cancel.location ? (
                      <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                        Last location {cancel.location.latitude.toFixed(5)},{" "}
                        {cancel.location.longitude.toFixed(5)}
                        {cancel.location.at ? ` · ${stamp(cancel.location.at)}` : ""}
                      </Typography>
                    ) : null}
                    <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                      Route {cancel.pickup} → {cancel.dropoff}
                    </Typography>
                  </Box>
                );
              })()}
              {alongRide ? (
                <Box>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.4 }}>
                    <Typography sx={{ fontWeight: 700, fontSize: 13 }}>Shared ride (Along)</Typography>
                    <Pill tone="warn">Pool</Pill>
                  </Box>
                  <Typography sx={{ fontSize: 14 }}>
                    Pool {poolId || "not recorded"}
                    {ride.seatIndex != null && ride.seatIndex >= 0 ? ` · seat ${ride.seatIndex + 1}` : ""}
                    {pool ? ` · ${pool.seatsTaken ?? 0} of ${pool.capacity ?? 3} seats taken` : ""}
                  </Typography>
                  {pool ? (
                    <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                      {titleCase(pool.status || "open")} · {pool.rideIds?.length ?? 0} seat booking(s) · driver{" "}
                      {pool.driverId || "not assigned yet"}
                    </Typography>
                  ) : poolError ? (
                    <Typography color="text.secondary" sx={{ fontSize: 13 }}>{poolError}</Typography>
                  ) : poolId && hasApi() ? (
                    <Typography color="text.secondary" sx={{ fontSize: 13 }}>Loading pool seats…</Typography>
                  ) : null}
                  {pool?.rideIds?.length ? (
                    <Typography color="text.secondary" sx={{ fontSize: 12, fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>
                      Seats: {pool.rideIds.join(", ")}
                    </Typography>
                  ) : null}
                  {pool?.updatedAt ? (
                    <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                      Pool last moved{" "}
                      {new Date(pool.updatedAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}
                    </Typography>
                  ) : null}
                </Box>
              ) : null}
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: 13, mb: 0.4 }}>Route</Typography>
                <Typography sx={{ fontSize: 14 }}>
                  Pickup {labelOf(ride.pickup)}
                  {typeof ride.pickup !== "string" && ride.pickup?.latitude
                    ? ` · ${ride.pickup.latitude.toFixed(4)}, ${ride.pickup.longitude.toFixed(4)}`
                    : ""}
                </Typography>
                <Typography sx={{ fontSize: 14 }}>
                  Dropoff {labelOf(ride.dropoff)}
                  {typeof ride.dropoff !== "string" && ride.dropoff?.latitude
                    ? ` · ${ride.dropoff.latitude.toFixed(4)}, ${ride.dropoff.longitude.toFixed(4)}`
                    : ""}
                </Typography>
              </Box>
              {ride.driverLocation ? (
                <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                  Driver last seen {ride.driverLocation.latitude.toFixed(4)}, {ride.driverLocation.longitude.toFixed(4)}
                  {ride.driverLocation.at ? ` · ${new Date(ride.driverLocation.at).toLocaleTimeString()}` : ""}
                </Typography>
              ) : null}
              {ride.customerLocation ? (
                <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                  Customer last seen {ride.customerLocation.latitude.toFixed(4)},{" "}
                  {ride.customerLocation.longitude.toFixed(4)}
                </Typography>
              ) : null}
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: 13, mb: 0.4 }}>Timeline stamps</Typography>
                <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                  Requested {stamp(ride.startedAt || ride.createdAt)}
                  {ride.assignedAt ? ` · Assigned ${stamp(ride.assignedAt)}` : ""}
                  {ride.arrivedAt ? ` · Arrived ${stamp(ride.arrivedAt)}` : ""}
                  {ride.onboardAt ? ` · On trip ${stamp(ride.onboardAt)}` : ""}
                  {ride.endedAt ? ` · Ended ${stamp(ride.endedAt)}` : ""}
                </Typography>
              </Box>
              {ride.note ? (
                <Box>
                  <Typography sx={{ fontWeight: 700, fontSize: 13, mb: 0.4 }}>Notes</Typography>
                  <Typography sx={{ fontSize: 13, whiteSpace: "pre-wrap" }}>{ride.note}</Typography>
                </Box>
              ) : null}
              {ride.statusHistory?.length ? (
                <Box>
                  <Typography sx={{ fontWeight: 700, fontSize: 13, mb: 0.6 }}>Status history</Typography>
                  <Box sx={{ display: "grid", gap: 0.6 }}>
                    {ride.statusHistory.map((event, index) => (
                      <Box key={`${event.at}-${index}`}>
                        <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                          {stamp(event.at)} · {titleCase(event.status)}
                          {event.by ? ` · by ${titleCase(event.by)}` : ""}
                        </Typography>
                        {event.note ? (
                          <Typography color="text.secondary" sx={{ fontSize: 12, whiteSpace: "pre-wrap" }}>
                            {event.note}
                          </Typography>
                        ) : null}
                      </Box>
                    ))}
                  </Box>
                </Box>
              ) : null}
              {ride.locationTrail?.length ? (
                <Box>
                  <Typography sx={{ fontWeight: 700, fontSize: 13, mb: 0.6 }}>
                    Location trail ({ride.locationTrail.length})
                  </Typography>
                  <Box sx={{ display: "grid", gap: 0.3, maxHeight: 140, overflow: "auto" }}>
                    {ride.locationTrail.slice(-12).map((ping, index) => (
                      <Typography key={`${ping.at}-${index}`} color="text.secondary" sx={{ fontSize: 12 }}>
                        {stamp(ping.at)} · {titleCase(ping.role)} · {ping.latitude.toFixed(5)},{" "}
                        {ping.longitude.toFixed(5)}
                      </Typography>
                    ))}
                  </Box>
                </Box>
              ) : null}
            </DialogContent>
            <DialogActions sx={{ px: 3, py: 1.5, gap: 1, flexWrap: "wrap" }}>
              {showActions ? (
                <>
                  <Button
                    color="error"
                    variant="outlined"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirm("cancel")}
                  >
                    Cancel trip
                  </Button>
                  <Button
                    color="success"
                    variant="contained"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirm("complete")}
                  >
                    Complete trip
                  </Button>
                </>
              ) : null}
              <Box sx={{ flex: 1 }} />
              <Button onClick={onClose} variant={showActions ? "text" : "contained"} disabled={Boolean(busy)}>
                Close
              </Button>
            </DialogActions>
          </>
        ) : null}
      </Dialog>

      <Dialog open={Boolean(confirm)} onClose={() => !busy && setConfirm(null)} fullWidth maxWidth="xs">
        <DialogTitle>{confirm === "complete" ? "Complete this trip?" : "Cancel this trip?"}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {confirm === "complete"
              ? "Marks the ride completed for customer and driver, settles earnings, and clears the active trip."
              : "Cancels the ride for both sides and frees the driver if they were assigned."}
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirm(null)} disabled={Boolean(busy)}>
            Back
          </Button>
          <Button
            color={confirm === "cancel" ? "error" : "success"}
            variant="contained"
            disabled={Boolean(busy)}
            startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
            onClick={() => void applyStage(confirm === "complete" ? "completed" : "cancelled")}
          >
            {busy ? "Saving…" : confirm === "complete" ? "Complete" : "Cancel trip"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

export function RidesView() {
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [selected, setSelected] = useState<SessionRow | null>(null);
  const [loading, setLoading] = useState(hasApi());
  const [error, setError] = useState("");

  const loadSessions = useCallback(async () => {
    if (!hasApi()) {
      setSessions([]);
      setLoading(false);
      setError("API URL is not configured.");
      return;
    }
    setLoading(true);
    try {
      setError("");
      const { token } = await adminLogin();
      const rows = await api<SessionRow[]>("/rides?limit=100", { token });
      setSessions(rows);
    } catch (err) {
      setSessions([]);
      setError(err instanceof Error ? err.message : "Could not load ride sessions");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  return (
    <Box>
      <PageHeader
        kicker="Live"
        title="Rides"
        lede="Live ride sessions from the API — customer, driver, fare, status history, and latest locations."
        action={
          hasApi() ? (
            <Button startIcon={<RefreshIcon />} onClick={() => void loadSessions()} disabled={loading}>
              Refresh
            </Button>
          ) : null
        }
      />
      {error ? (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {error}
        </Alert>
      ) : null}
      {!loading && !error && sessions.length === 0 ? (
        <Alert severity="info" sx={{ mb: 2 }}>
          No ride sessions yet. They appear here when customers book.
        </Alert>
      ) : null}

      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper" }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>When</TableCell>
              <TableCell>Route</TableCell>
              <TableCell>People</TableCell>
              <TableCell>Distance</TableCell>
              <TableCell>Fare / promo</TableCell>
              <TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={6}>Loading sessions…</TableCell>
              </TableRow>
            ) : sessions.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6}>No rides to show.</TableCell>
              </TableRow>
            ) : (
              sessions.map((ride) => (
                <TableRow key={ride.id} hover onClick={() => setSelected(ride)} sx={{ cursor: "pointer" }}>
                  <TableCell>
                    {whenOf(ride)}
                    <Box sx={{ color: "text.secondary", fontSize: 12 }}>
                      {ride.city || "abuja"} · {ride.classLabel || ride.classId}
                    </Box>
                  </TableCell>
                  <TableCell>
                    {labelOf(ride.pickup)} → {labelOf(ride.dropoff)}
                    {isAlongRide(ride) ? (
                      <Box sx={{ mt: 0.5, display: "flex", gap: 0.5, alignItems: "center", flexWrap: "wrap" }}>
                        <Pill tone="warn">Along pool</Pill>
                        {ride.poolId ? (
                          <Typography component="span" sx={{ fontSize: 11, color: "text.secondary", fontFamily: "ui-monospace, monospace" }}>
                            {ride.poolId}
                          </Typography>
                        ) : null}
                      </Box>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {ride.customer?.name || ride.customerId}
                    <Box sx={{ color: "text.secondary", fontSize: 12 }}>{ride.driver?.name || "Unassigned"}</Box>
                  </TableCell>
                  <TableCell>
                    {ride.actualKm != null ? `${ride.actualKm} km` : `${ride.plannedKm ?? 0} km`}
                    {ride.status === "cancelled" && ride.actualKm != null ? (
                      <Box sx={{ color: "text.secondary", fontSize: 11 }}>covered</Box>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {naira(ride.fare)}
                    {ride.promoCode ? (
                      <Box sx={{ color: "text.secondary", fontSize: 11 }}>
                        {ride.promoCode}
                        {ride.promoDiscount ? ` −${naira(ride.promoDiscount)}` : ""}
                      </Box>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Pill tone={statusTone(ride.status)}>{titleCase(ride.status)}</Pill>
                    {ride.status === "cancelled" ? (
                      <Box sx={{ color: "text.secondary", fontSize: 11, mt: 0.3, maxWidth: 160 }}>
                        {(cancelForensics(ride)?.reason || "").slice(0, 72)}
                        {(cancelForensics(ride)?.reason || "").length > 72 ? "…" : ""}
                      </Box>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Box>

      <RideDetailDialog
        ride={selected}
        onClose={() => setSelected(null)}
        onUpdated={(next) => {
          setSessions((rows) => rows.map((row) => (row.id === next.id ? { ...row, ...next } : row)));
          setSelected(null);
        }}
      />
    </Box>
  );
}
