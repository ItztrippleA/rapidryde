"use client";

import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Pill } from "@/components/ui/Chrome";
import { adminLogin, api, hasApi } from "@/lib/api";
import { connectDeskSocket, type DeskCancelAlert } from "@/lib/deskSocket";
import { naira, titleCase } from "@/lib/format";

/**
 * Desk-wide popup when a trip is cancelled — show reason and resolve the
 * pending dividend (release to driver / waive as customer refund).
 */
export function CancelDisputeAlert() {
  const router = useRouter();
  const [queue, setQueue] = useState<DeskCancelAlert[]>([]);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState("");
  const open = queue[0] ?? null;

  useEffect(() => {
    if (!hasApi()) return;
    let dispose: (() => void) | undefined;
    let alive = true;
    void connectDeskSocket({
      onCancel: (payload) => {
        if (!alive) return;
        setQueue((rows) => {
          if (rows.some((row) => row.id === payload.id)) return rows;
          return [...rows, payload];
        });
      },
    }).then((close) => {
      if (!alive) {
        close();
        return;
      }
      dispose = close;
    });
    return () => {
      alive = false;
      dispose?.();
    };
  }, []);

  function dismiss() {
    setError("");
    setBusy(null);
    setQueue((rows) => rows.slice(1));
  }

  async function resolve(decision: "approve" | "reject") {
    if (!open || busy) return;
    setBusy(decision);
    setError("");
    try {
      const { token } = await adminLogin();
      await api(`/rides/${encodeURIComponent(open.id)}/settlement`, {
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
      dismiss();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resolve settlement");
      setBusy(null);
    }
  }

  if (!open) return null;

  const pendingMoney = open.settlementStatus === "pending_review" && (Number(open.fare) > 0 || Number(open.earnings) > 0);

  return (
    <Dialog open fullWidth maxWidth="sm" onClose={() => !busy && dismiss()}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
        <Typography variant="h2" component="span" sx={{ fontWeight: 800, fontSize: 20 }}>
          Trip cancelled — review
        </Typography>
        <Pill tone="hot">Cancelled</Pill>
      </DialogTitle>
      <DialogContent sx={{ display: "grid", gap: 1.5 }}>
        {error ? (
          <Alert severity="error" onClose={() => setError("")}>
            {error}
          </Alert>
        ) : null}
        <Typography color="text.secondary" sx={{ fontSize: 12, fontFamily: "ui-monospace, monospace" }}>
          {open.id}
        </Typography>
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
          <Pill tone="off">By {titleCase(open.by || "unknown")}</Pill>
          {open.priorStatus ? <Pill tone="off">After {titleCase(open.priorStatus)}</Pill> : null}
          {open.midTripCancel ? <Pill tone="warn">Mid-trip</Pill> : null}
          {pendingMoney ? <Pill tone="warn">Dividend pending</Pill> : null}
        </Box>
        <Box>
          <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase" }}>
            Route
          </Typography>
          <Typography sx={{ fontWeight: 700 }}>
            {(open.pickup || "Pickup").split(",")[0]} → {(open.dropoff || "Dropoff").split(",")[0]}
          </Typography>
        </Box>
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
          <Box>
            <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase" }}>
              Customer
            </Typography>
            <Typography sx={{ fontWeight: 700 }}>{open.customerName || "—"}</Typography>
          </Box>
          <Box>
            <Typography sx={{ fontSize: 11, fontWeight: 700, color: "text.secondary", textTransform: "uppercase" }}>
              Driver
            </Typography>
            <Typography sx={{ fontWeight: 700 }}>{open.driverName || "—"}</Typography>
          </Box>
        </Box>
        <Box sx={{ p: 1.25, borderRadius: "12px", bgcolor: "rgba(180,35,24,0.06)" }}>
          <Typography sx={{ fontSize: 11, fontWeight: 700, color: "#B42318", textTransform: "uppercase", mb: 0.5 }}>
            Cancel reason
          </Typography>
          <Typography sx={{ fontWeight: 600, whiteSpace: "pre-wrap" }}>
            {open.note?.trim() || "No reason recorded"}
          </Typography>
        </Box>
        {pendingMoney ? (
          <Alert severity="warning">
            Hold {naira(Number(open.fare) || 0)} fare / driver {naira(Number(open.earnings) || 0)}
            {open.actualKm != null ? ` · ${open.actualKm} km covered` : ""}. Approve to release the
            driver payout (withdrawable). Reject to waive — customer is not charged / keeps a refund.
          </Alert>
        ) : (
          <Alert severity="info">No trip dividend on this cancel. Review the reason for disputes.</Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1, flexWrap: "wrap" }}>
        <Button
          onClick={() => {
            dismiss();
            router.push("/rides");
          }}
          disabled={Boolean(busy)}
        >
          Open rides
        </Button>
        <Box sx={{ flex: 1 }} />
        <Button onClick={dismiss} disabled={Boolean(busy)}>
          Later
        </Button>
        {pendingMoney ? (
          <>
            <Button color="inherit" disabled={Boolean(busy)} onClick={() => void resolve("reject")}>
              {busy === "reject" ? "…" : "Waive / refund"}
            </Button>
            <Button variant="contained" disabled={Boolean(busy)} onClick={() => void resolve("approve")}>
              {busy === "approve" ? "…" : "Approve payout"}
            </Button>
          </>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}
