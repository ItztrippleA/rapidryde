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
  paymentStatus?: "unpaid" | "pending" | "paid";
  paymentRef?: string | null;
  paidAt?: number | null;
  paymentChannel?: string | null;
  paymentSettlement?: {
    provider: string;
    reference: string;
    subaccountCode: string;
    subaccountName?: string;
    amount: number;
    driverShare: number;
    platformShare: number;
    promoTopUp?: number;
    paystackFee?: number | null;
    settledAt?: number;
  } | null;
  note?: string;
  /** Cancelled-trip money hold until desk approves/rejects. */
  settlementStatus?: "none" | "pending_review" | "approved" | "rejected" | "settled";
  cancelReason?: string;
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
  if (status === "completed") return "ok";
  if (status === "searching") return "warn";
  return "ok";
}

function DetailSection({
  title,
  accent = "default",
  children,
  action,
}: {
  title: string;
  accent?: "default" | "money" | "route" | "people" | "warn" | "hot";
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  const accents = {
    default: { bar: "primary.main", bg: "action.hover" },
    money: { bar: "#067647", bg: "rgba(6,118,71,0.06)" },
    route: { bar: "#FF6A00", bg: "rgba(255,106,0,0.06)" },
    people: { bar: "#175CD3", bg: "rgba(23,92,211,0.06)" },
    warn: { bar: "#B54708", bg: "rgba(181,71,8,0.06)" },
    hot: { bar: "#B42318", bg: "rgba(180,35,24,0.06)" },
  } as const;
  const look = accents[accent];
  return (
    <Box
      sx={{
        borderRadius: "14px",
        border: "1px solid",
        borderColor: "divider",
        overflow: "hidden",
        bgcolor: "background.paper",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          px: 1.5,
          py: 1,
          bgcolor: look.bg,
          borderLeft: "4px solid",
          borderLeftColor: look.bar,
        }}
      >
        <Typography sx={{ fontWeight: 800, fontSize: 12, letterSpacing: 0.6, textTransform: "uppercase", color: look.bar }}>
          {title}
        </Typography>
        {action}
      </Box>
      <Box sx={{ px: 1.5, py: 1.25, display: "grid", gap: 1 }}>{children}</Box>
    </Box>
  );
}

function Fact({
  label,
  value,
  emphasize,
  color,
}: {
  label: string;
  value: React.ReactNode;
  emphasize?: boolean;
  color?: string;
}) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", letterSpacing: 0.4, textTransform: "uppercase", mb: 0.25 }}>
        {label}
      </Typography>
      <Typography
        sx={{
          fontSize: emphasize ? 20 : 14,
          fontWeight: emphasize ? 800 : 600,
          color: color || "text.primary",
          lineHeight: 1.25,
          wordBreak: "break-word",
        }}
      >
        {value}
      </Typography>
    </Box>
  );
}

function FactGrid({ children }: { children: React.ReactNode }) {
  return (
    <Box
      sx={{
        display: "grid",
        gap: 1.25,
        gridTemplateColumns: { xs: "1fr 1fr", sm: "1fr 1fr" },
      }}
    >
      {children}
    </Box>
  );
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
  const [busy, setBusy] = useState<"complete" | "cancel" | "approve" | "reject" | null>(null);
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

  async function resolveSettlement(decision: "approve" | "reject") {
    if (!ride || busy) return;
    setBusy(decision === "approve" ? "approve" : "reject");
    setActionError("");
    try {
      const { token } = await adminLogin();
      const next = await api<SessionRow>(`/rides/${encodeURIComponent(ride.id)}/settlement`, {
        method: "POST",
        token,
        body: JSON.stringify({
          decision,
          note:
            decision === "approve"
              ? "Desk approved cancel dividend"
              : "Desk waived cancel dividend · customer refund / no charge",
        }),
      });
      onUpdated?.(next);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not resolve settlement");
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
            <DialogTitle sx={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 2, pr: 2, pb: 1.5 }}>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="h2" component="span" sx={{ fontWeight: 800 }}>
                  Ride details
                </Typography>
                <Typography color="text.secondary" sx={{ fontSize: 12, mt: 0.5, fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>
                  {ride.id}
                </Typography>
              </Box>
              <Pill tone={statusTone(ride.status)}>{titleCase(ride.status)}</Pill>
            </DialogTitle>
            <DialogContent dividers sx={{ display: "grid", gap: 1.5, bgcolor: (theme) => (theme.palette.mode === "dark" ? "rgba(0,0,0,0.2)" : "#F7F6F2") }}>
              {actionError ? (
                <Alert severity="error" onClose={() => setActionError("")}>
                  {actionError}
                </Alert>
              ) : null}

              <Box
                sx={{
                  borderRadius: "14px",
                  p: 1.75,
                  background: "linear-gradient(135deg, rgba(255,106,0,0.12) 0%, rgba(6,118,71,0.1) 100%)",
                  border: "1px solid",
                  borderColor: "divider",
                  display: "grid",
                  gap: 1.25,
                }}
              >
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, alignItems: "center" }}>
                  <Pill tone="off">{whenOf(ride)}</Pill>
                  <Pill tone="off">{titleCase(ride.city || "abuja")}</Pill>
                  <Pill tone="warn">{ride.classLabel || ride.classId || "Class"}</Pill>
                  {alongRide ? <Pill tone="warn">Along</Pill> : null}
                </Box>
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2.5, alignItems: "flex-end" }}>
                  <Box>
                    <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase", letterSpacing: 0.5 }}>
                      Customer paid
                    </Typography>
                    <Typography sx={{ fontSize: 28, fontWeight: 800, color: "#067647", lineHeight: 1.1 }}>
                      {naira(ride.fare)}
                    </Typography>
                  </Box>
                  {ride.earnings != null ? (
                    <Box>
                      <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase", letterSpacing: 0.5 }}>
                        Driver earns
                      </Typography>
                      <Typography sx={{ fontSize: 20, fontWeight: 800, color: "#B54708" }}>
                        {naira(ride.earnings)}
                      </Typography>
                    </Box>
                  ) : null}
                  <Box sx={{ ml: "auto" }}>
                    <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase", letterSpacing: 0.5 }}>
                      Payment
                    </Typography>
                    <Typography sx={{ fontSize: 16, fontWeight: 800 }}>{titleCase(ride.payment || "cash")}</Typography>
                  </Box>
                </Box>
              </Box>

              <DetailSection title="Money" accent="money">
                <FactGrid>
                  <Fact label="Quoted" value={naira(ride.quoted || ride.fare)} />
                  <Fact label="Customer paid" value={naira(ride.fare)} emphasize color="#067647" />
                  {ride.grossFare != null && ride.grossFare !== ride.fare ? (
                    <Fact label="Gross" value={naira(ride.grossFare)} />
                  ) : null}
                  {ride.earnings != null ? (
                    <Fact label="Driver earnings" value={naira(ride.earnings)} color="#B54708" />
                  ) : null}
                  {ride.promoCode ? (
                    <Fact
                      label="Promo"
                      value={`${ride.promoCode}${ride.promoDiscount ? ` · −${naira(ride.promoDiscount)}` : ""}`}
                      color="#175CD3"
                    />
                  ) : null}
                  <Fact
                    label="Payment status"
                    value={
                      (ride.payment === "card" || ride.payment === "transfer")
                        ? ride.paymentStatus === "paid"
                          ? "Paid · Paystack split"
                          : ride.paymentStatus === "pending"
                            ? "Awaiting card payment"
                            : "Unpaid"
                        : "Settled by ledger"
                    }
                    color={ride.paymentStatus === "paid" ? "#067647" : "#B54708"}
                  />
                  {ride.paymentRef ? (
                    <Fact label="Payment reference" value={ride.paymentRef} />
                  ) : null}
                  {ride.paymentSettlement ? (
                    <>
                      <Fact
                        label="Driver split"
                        value={naira(ride.paymentSettlement.driverShare)}
                        color="#067647"
                      />
                      <Fact
                        label="Platform share"
                        value={naira(ride.paymentSettlement.platformShare)}
                        color="#B54708"
                      />
                      {ride.paymentSettlement.promoTopUp ? (
                        <Fact
                          label="Promo top-up to driver"
                          value={naira(ride.paymentSettlement.promoTopUp)}
                          color="#175CD3"
                        />
                      ) : null}
                      {ride.paymentSettlement.paystackFee != null ? (
                        <Fact
                          label="Paystack fee"
                          value={naira(ride.paymentSettlement.paystackFee)}
                        />
                      ) : null}
                      <Fact
                        label="Driver account"
                        value={`${ride.paymentSettlement.subaccountName || "Driver"} · ${ride.paymentSettlement.subaccountCode}`}
                      />
                      <Fact
                        label="Paid at"
                        value={
                          ride.paidAt
                            ? new Date(ride.paidAt).toLocaleString()
                            : "—"
                        }
                      />
                    </>
                  ) : null}
                </FactGrid>
              </DetailSection>

              <DetailSection title="Route" accent="route">
                <Box sx={{ display: "grid", gap: 1.1 }}>
                  <Box sx={{ display: "grid", gridTemplateColumns: "18px 1fr", gap: 1, alignItems: "start" }}>
                    <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: "#175CD3", mt: 0.6 }} />
                    <Box>
                      <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase" }}>Pickup</Typography>
                      <Typography sx={{ fontSize: 15, fontWeight: 800 }}>{labelOf(ride.pickup)}</Typography>
                      {typeof ride.pickup !== "string" && ride.pickup?.latitude ? (
                        <Typography color="text.secondary" sx={{ fontSize: 12, fontFamily: "ui-monospace, monospace" }}>
                          {ride.pickup.latitude.toFixed(4)}, {ride.pickup.longitude.toFixed(4)}
                        </Typography>
                      ) : null}
                    </Box>
                  </Box>
                  <Box sx={{ display: "grid", gridTemplateColumns: "18px 1fr", gap: 1, alignItems: "start" }}>
                    <Box sx={{ width: 10, height: 10, borderRadius: "3px", bgcolor: "#FF6A00", mt: 0.6 }} />
                    <Box>
                      <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase" }}>Dropoff</Typography>
                      <Typography sx={{ fontSize: 15, fontWeight: 800 }}>{labelOf(ride.dropoff)}</Typography>
                      {typeof ride.dropoff !== "string" && ride.dropoff?.latitude ? (
                        <Typography color="text.secondary" sx={{ fontSize: 12, fontFamily: "ui-monospace, monospace" }}>
                          {ride.dropoff.latitude.toFixed(4)}, {ride.dropoff.longitude.toFixed(4)}
                        </Typography>
                      ) : null}
                    </Box>
                  </Box>
                </Box>
                <FactGrid>
                  <Fact label="Planned" value={`${ride.plannedKm ?? 0} km${ride.plannedMinutes != null ? ` · ${ride.plannedMinutes} min` : ""}`} />
                  <Fact
                    label="Actual"
                    value={
                      ride.actualKm != null || ride.actualMinutes != null
                        ? `${ride.actualKm != null ? `${ride.actualKm} km` : "—"}${ride.actualMinutes != null ? ` · ${ride.actualMinutes} min` : ""}`
                        : "Not recorded"
                    }
                  />
                </FactGrid>
              </DetailSection>

              <DetailSection title="People" accent="people">
                <FactGrid>
                  <Fact
                    label="Customer"
                    value={
                      <>
                        {ride.customer?.name || "—"}
                        <Typography component="span" sx={{ display: "block", fontSize: 13, fontWeight: 600, color: "text.secondary" }}>
                          {ride.customer?.phone || ride.customerId || "—"}
                        </Typography>
                      </>
                    }
                  />
                  <Fact
                    label="Driver"
                    value={
                      <>
                        {ride.driver?.name || "Unassigned"}
                        <Typography component="span" sx={{ display: "block", fontSize: 13, fontWeight: 600, color: "text.secondary" }}>
                          {ride.driver?.phone || ride.driverId || "—"}
                        </Typography>
                      </>
                    }
                  />
                </FactGrid>
                {(ride.driverLocation || ride.customerLocation) ? (
                  <Box sx={{ display: "grid", gap: 0.5, pt: 0.5, borderTop: "1px solid", borderColor: "divider" }}>
                    {ride.driverLocation ? (
                      <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                        Driver last seen{" "}
                        <Box component="span" sx={{ fontWeight: 700, color: "text.primary" }}>
                          {ride.driverLocation.latitude.toFixed(4)}, {ride.driverLocation.longitude.toFixed(4)}
                        </Box>
                        {ride.driverLocation.at ? ` · ${new Date(ride.driverLocation.at).toLocaleTimeString()}` : ""}
                      </Typography>
                    ) : null}
                    {ride.customerLocation ? (
                      <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                        Customer last seen{" "}
                        <Box component="span" sx={{ fontWeight: 700, color: "text.primary" }}>
                          {ride.customerLocation.latitude.toFixed(4)}, {ride.customerLocation.longitude.toFixed(4)}
                        </Box>
                      </Typography>
                    ) : null}
                  </Box>
                ) : null}
              </DetailSection>

              {(() => {
                const cancel = cancelForensics(ride);
                if (!cancel) return null;
                const pending = ride.settlementStatus === "pending_review";
                return (
                  <DetailSection
                    title="Cancellation"
                    accent="hot"
                    action={
                      ride.settlementStatus && ride.settlementStatus !== "none" ? (
                        <Pill tone={pending ? "warn" : ride.settlementStatus === "rejected" ? "hot" : "ok"}>
                          {titleCase(ride.settlementStatus.replace(/_/g, " "))}
                        </Pill>
                      ) : undefined
                    }
                  >
                    <FactGrid>
                      <Fact label="By" value={titleCase(cancel.by)} color="#B42318" />
                      <Fact label="After" value={titleCase(cancel.afterStatus)} />
                      <Fact label="When" value={cancel.at ? stamp(cancel.at) : "—"} />
                      <Fact
                        label="Distance covered"
                        value={
                          cancel.actualKm != null
                            ? `${cancel.actualKm} km${cancel.actualMinutes != null ? ` · ${cancel.actualMinutes} min` : ""}`
                            : "Not recorded"
                        }
                      />
                    </FactGrid>
                    {cancel.intoTrip ? (
                      <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{cancel.intoTrip} into the trip</Typography>
                    ) : cancel.afterAssign ? (
                      <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{cancel.afterAssign} after driver assigned</Typography>
                    ) : cancel.afterRequest ? (
                      <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{cancel.afterRequest} after request</Typography>
                    ) : null}
                    <Box sx={{ p: 1.1, borderRadius: "10px", bgcolor: "rgba(180,35,24,0.06)" }}>
                      <Typography sx={{ fontSize: 11, fontWeight: 700, color: "#B42318", textTransform: "uppercase", mb: 0.35 }}>
                        Reason
                      </Typography>
                      <Typography sx={{ fontSize: 14, fontWeight: 600, whiteSpace: "pre-wrap" }}>
                        {ride.cancelReason?.trim() || cancel.reason}
                      </Typography>
                    </Box>
                    {pending ? (
                      <Alert severity="warning">
                        Trip dividend is on hold. Approve to credit the driver (withdrawable) and charge the customer if
                        needed. Waive to refund / leave the customer uncharged.
                      </Alert>
                    ) : null}
                    {pending && canEdit("rides") && hasApi() ? (
                      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                        <Button
                          size="small"
                          color="inherit"
                          disabled={Boolean(busy)}
                          onClick={() => void resolveSettlement("reject")}
                        >
                          {busy === "reject" ? "…" : "Waive / refund"}
                        </Button>
                        <Button
                          size="small"
                          variant="contained"
                          disabled={Boolean(busy)}
                          onClick={() => void resolveSettlement("approve")}
                        >
                          {busy === "approve" ? "…" : "Approve payout"}
                        </Button>
                      </Box>
                    ) : null}
                    {cancel.location ? (
                      <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                        Last location {cancel.location.latitude.toFixed(5)}, {cancel.location.longitude.toFixed(5)}
                        {cancel.location.at ? ` · ${stamp(cancel.location.at)}` : ""}
                      </Typography>
                    ) : null}
                    <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                      Route {cancel.pickup} → {cancel.dropoff}
                    </Typography>
                  </DetailSection>
                );
              })()}

              {alongRide ? (
                <DetailSection title="Shared ride (Along)" accent="warn" action={<Pill tone="warn">Pool</Pill>}>
                  <FactGrid>
                    <Fact label="Pool" value={poolId || "Not recorded"} />
                    <Fact
                      label="Seat"
                      value={ride.seatIndex != null && ride.seatIndex >= 0 ? `Seat ${ride.seatIndex + 1}` : "—"}
                    />
                    <Fact
                      label="Occupancy"
                      value={pool ? `${pool.seatsTaken ?? 0} of ${pool.capacity ?? 3}` : "—"}
                    />
                    <Fact label="Status" value={pool ? titleCase(pool.status || "open") : poolError || "Loading…"} />
                  </FactGrid>
                  {pool ? (
                    <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                      {pool.rideIds?.length ?? 0} seat booking(s) · driver {pool.driverId || "not assigned yet"}
                    </Typography>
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
                </DetailSection>
              ) : null}

              <DetailSection title="Timeline">
                <Box sx={{ display: "grid", gap: 0.85 }}>
                  {[
                    { label: "Requested", at: ride.startedAt || ride.createdAt },
                    { label: "Assigned", at: ride.assignedAt },
                    { label: "Arrived", at: ride.arrivedAt },
                    { label: "On trip", at: ride.onboardAt },
                    { label: "Ended", at: ride.endedAt },
                  ]
                    .filter((row) => row.at)
                    .map((row) => (
                      <Box key={row.label} sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}>
                        <Typography sx={{ fontSize: 13, fontWeight: 700 }}>{row.label}</Typography>
                        <Typography color="text.secondary" sx={{ fontSize: 13, fontWeight: 600 }}>
                          {stamp(row.at)}
                        </Typography>
                      </Box>
                    ))}
                </Box>
              </DetailSection>

              {ride.note ? (
                <DetailSection title="Notes">
                  <Typography sx={{ fontSize: 14, fontWeight: 600, whiteSpace: "pre-wrap" }}>{ride.note}</Typography>
                </DetailSection>
              ) : null}

              {ride.statusHistory?.length ? (
                <DetailSection title="Status history">
                  <Box sx={{ display: "grid", gap: 0.85 }}>
                    {ride.statusHistory.map((event, index) => (
                      <Box
                        key={`${event.at}-${index}`}
                        sx={{
                          display: "grid",
                          gap: 0.25,
                          pb: index < (ride.statusHistory?.length || 0) - 1 ? 0.85 : 0,
                          borderBottom: index < (ride.statusHistory?.length || 0) - 1 ? "1px solid" : "none",
                          borderColor: "divider",
                        }}
                      >
                        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, alignItems: "center" }}>
                          <Typography sx={{ fontSize: 13, fontWeight: 800 }}>{titleCase(event.status)}</Typography>
                          <Pill tone={statusTone(event.status)}>{stamp(event.at)}</Pill>
                          {event.by ? <Pill tone="off">by {titleCase(event.by)}</Pill> : null}
                        </Box>
                        {event.note ? (
                          <Typography color="text.secondary" sx={{ fontSize: 12, whiteSpace: "pre-wrap" }}>
                            {event.note}
                          </Typography>
                        ) : null}
                      </Box>
                    ))}
                  </Box>
                </DetailSection>
              ) : null}

              {ride.locationTrail?.length ? (
                <DetailSection title={`Location trail (${ride.locationTrail.length})`}>
                  <Box sx={{ display: "grid", gap: 0.45, maxHeight: 160, overflow: "auto" }}>
                    {ride.locationTrail.slice(-12).map((ping, index) => (
                      <Typography key={`${ping.at}-${index}`} color="text.secondary" sx={{ fontSize: 12 }}>
                        <Box component="span" sx={{ fontWeight: 700, color: "text.primary" }}>
                          {stamp(ping.at)} · {titleCase(ping.role)}
                        </Box>
                        {" · "}
                        {ping.latitude.toFixed(5)}, {ping.longitude.toFixed(5)}
                      </Typography>
                    ))}
                  </Box>
                </DetailSection>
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
                    <Box sx={{ display: "flex", flexDirection: "column", gap: 0.4, alignItems: "flex-start" }}>
                      <Pill tone={statusTone(ride.status)}>{titleCase(ride.status)}</Pill>
                      {ride.settlementStatus === "pending_review" ? (
                        <Pill tone="warn">Dividend pending</Pill>
                      ) : null}
                      {ride.status === "cancelled" ? (
                        <Box sx={{ color: "text.secondary", fontSize: 11, maxWidth: 160 }}>
                          {(ride.cancelReason || cancelForensics(ride)?.reason || "").slice(0, 72)}
                          {(ride.cancelReason || cancelForensics(ride)?.reason || "").length > 72 ? "…" : ""}
                        </Box>
                      ) : null}
                    </Box>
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
