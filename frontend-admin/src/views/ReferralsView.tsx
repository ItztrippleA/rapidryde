"use client";

import RefreshIcon from "@mui/icons-material/Refresh";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader, Pill } from "@/components/ui/Chrome";
import { adminLogin, api, hasApi } from "@/lib/api";

type ReferralReward = {
  id: string;
  driverId: string;
  driverName: string;
  driverCode: string | null;
  customerId: string;
  customerName: string;
  customerCode: string | null;
  rideId: string | null;
  rewardDays: number;
  discountPercent: number;
  discountUntil: number;
  createdAt: number;
};

type ActiveDiscount = {
  driverId: string;
  driverName: string;
  driverCode: string | null;
  discountPercent: number;
  discountUntil: number;
};

type ReferralOverview = {
  rewards: ReferralReward[];
  activeDiscounts: ActiveDiscount[];
  referredCustomers: number;
  now: number;
};

function formatDate(ms: number) {
  return new Date(ms).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function daysLeft(until: number, now: number) {
  const diff = until - now;
  if (diff <= 0) return 0;
  return Math.ceil(diff / (24 * 60 * 60 * 1000));
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <Box sx={{ p: 2, border: "1px solid", borderColor: "divider", borderRadius: "12px", bgcolor: "background.paper" }}>
      <Typography sx={{ fontSize: 12, fontWeight: 600, color: "text.secondary" }}>{label}</Typography>
      <Typography sx={{ fontSize: 26, fontWeight: 700, mt: 0.5 }}>{value}</Typography>
      {hint ? <Typography sx={{ fontSize: 12, color: "text.secondary" }}>{hint}</Typography> : null}
    </Box>
  );
}

export function ReferralsView() {
  const [data, setData] = useState<ReferralOverview | null>(null);
  const [loading, setLoading] = useState(hasApi());
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [loadedAt, setLoadedAt] = useState(Date.now());

  const load = useCallback(async () => {
    if (!hasApi()) {
      setError("API URL is not configured.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const { token } = await adminLogin();
      const remote = await api<ReferralOverview>("/admin/referrals", { token });
      setData(remote);
      setLoadedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load referrals.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const now = Math.max(data?.now || 0, loadedAt);
  const q = query.trim().toLowerCase();
  const rewards = useMemo(() => {
    const rows = data?.rewards || [];
    if (!q) return rows;
    return rows.filter((row) =>
      `${row.driverName} ${row.driverCode || ""} ${row.customerName} ${row.customerCode || ""}`
        .toLowerCase()
        .includes(q),
    );
  }, [data, q]);
  const active = useMemo(() => {
    const rows = data?.activeDiscounts || [];
    if (!q) return rows;
    return rows.filter((row) => `${row.driverName} ${row.driverCode || ""}`.toLowerCase().includes(q));
  }, [data, q]);

  const totalWeeks = (data?.rewards || []).reduce((sum, row) => sum + row.rewardDays, 0) / 7;

  return (
    <>
      <PageHeader
        kicker="Commercial"
        title="Referrals"
        lede="Track driver referral rewards, customer signups and drivers with an active commission discount."
        action={
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={() => void load()} disabled={loading}>
            Refresh
          </Button>
        }
      />

      {error ? <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert> : null}

      {loading && !data ? (
        <Box sx={{ display: "grid", placeItems: "center", py: 6 }}><CircularProgress size={26} /></Box>
      ) : (
        <Box sx={{ display: "grid", gap: 2 }}>
          <Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" } }}>
            <Stat label="Referral rewards" value={data?.rewards.length || 0} hint="Qualified referrals that paid a reward" />
            <Stat label="Active discounts" value={data?.activeDiscounts.length || 0} hint="Drivers with a discount running now" />
            <Stat
              label="Referred customers"
              value={data?.referredCustomers || 0}
              hint={`${totalWeeks.toFixed(totalWeeks % 1 === 0 ? 0 : 1)} reward weeks given in total`}
            />
          </Box>

          <TextField
            size="small"
            placeholder="Search driver or customer"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            sx={{ maxWidth: 340 }}
          />

          <Box>
            <Typography variant="h2" sx={{ mb: 1 }}>Active discount</Typography>
            <Box sx={{ border: "1px solid", borderColor: "divider", borderRadius: "12px", overflow: "auto", bgcolor: "background.paper" }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Driver</TableCell>
                    <TableCell>Code</TableCell>
                    <TableCell>Discount</TableCell>
                    <TableCell>Ends</TableCell>
                    <TableCell>Time left</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {active.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5}>
                        <Typography color="text.secondary" sx={{ py: 1 }}>No driver has an active discount right now.</Typography>
                      </TableCell>
                    </TableRow>
                  ) : (
                    active.map((row) => (
                      <TableRow key={row.driverId}>
                        <TableCell>{row.driverName || "Driver"}</TableCell>
                        <TableCell>{row.driverCode || "—"}</TableCell>
                        <TableCell><Pill tone="ok">{row.discountPercent}% off commission</Pill></TableCell>
                        <TableCell>{formatDate(row.discountUntil)}</TableCell>
                        <TableCell><Pill tone="warn">{daysLeft(row.discountUntil, now)} day(s) left</Pill></TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Box>
          </Box>

          <Box>
            <Typography variant="h2" sx={{ mb: 1 }}>Referral benefits</Typography>
            <Box sx={{ border: "1px solid", borderColor: "divider", borderRadius: "12px", overflow: "auto", bgcolor: "background.paper" }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Driver</TableCell>
                    <TableCell>Code</TableCell>
                    <TableCell>Referred customer</TableCell>
                    <TableCell>Reward</TableCell>
                    <TableCell>Discount ends</TableCell>
                    <TableCell>Qualified</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rewards.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6}>
                        <Typography color="text.secondary" sx={{ py: 1 }}>No referral rewards yet.</Typography>
                      </TableCell>
                    </TableRow>
                  ) : (
                    rewards.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell>{row.driverName || "Driver"}</TableCell>
                        <TableCell>{row.driverCode || "—"}</TableCell>
                        <TableCell>{row.customerName || "Customer"}</TableCell>
                        <TableCell><Pill tone="ok">{row.discountPercent}% off for {row.rewardDays} day(s)</Pill></TableCell>
                        <TableCell>{formatDate(row.discountUntil)}</TableCell>
                        <TableCell>{formatDate(row.createdAt)}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Box>
          </Box>
        </Box>
      )}
    </>
  );
}
