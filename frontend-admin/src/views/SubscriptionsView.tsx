"use client";

import AddIcon from "@mui/icons-material/Add";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Confirm, Editor, PageHeader, Pill } from "@/components/ui/Chrome";
import { useEdit } from "@/components/access/Gate";
import { adminLogin, api } from "@/lib/api";
import { naira, titleCase } from "@/lib/format";

type Plan = {
  id: string;
  name: string;
  price: number;
  days: number;
  interval: "day" | "week" | "month" | "quarter" | "year";
  perk: string;
  active: boolean;
};

type Row = {
  id: string;
  driverId: string;
  driverName: string;
  phone: string;
  publicCode: string | null;
  city: string | null;
  planId: string;
  planName: string;
  price: number;
  status: string;
  effectiveStatus: string;
  startedAt: number;
  expiresAt: number;
  daysLeft: number;
  paymentMethod: string;
  paymentRef: string | null;
  note: string | null;
  createdAt: number;
};

type DriverOption = {
  id: string;
  name: string;
  phone: string;
  publicCode: string | null;
  city: string | null;
  status: string;
  payMode?: string;
  commissionPercent?: number | null;
};

type CancelTarget = {
  driverId: string;
  driverName: string;
  commission: boolean;
};

type Summary = {
  active: number;
  expiringSoon: number;
  expired: number;
  cancelled: number;
  commission: number;
  driversWithoutPlan: number;
  collected30d: number;
};

type Payload = {
  summary: Summary;
  plans: Plan[];
  subscriptions: Row[];
  drivers: DriverOption[];
  commissionPercent: number;
};

type GrantDraft = {
  driverId: string;
  planId: string;
  days: string;
  note: string;
  comp: boolean;
};

type Access = {
  label: string;
  note: string;
  tone: "ok" | "hot" | "off";
  live: boolean;
  commission: boolean;
  endsAt: number | null;
};

const statusTone = (status: string) =>
  status === "active" ? "ok" : status === "expired" ? "hot" : "off";

const statusLabel = (status: string) =>
  status === "active"
    ? "Active"
    : status === "expired"
      ? "Expired"
      : status === "cancelled"
        ? "Cancelled"
        : titleCase(status);

const day = (ms: number | null | undefined) =>
  ms
    ? new Date(ms).toLocaleDateString("en-NG", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";

const methodLabel = (method: string) =>
  method === "paystack"
    ? "Paystack"
    : method === "comp"
      ? "Complimentary"
      : "Desk";

export function SubscriptionsView() {
  const edit = useEdit();
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [planDraft, setPlanDraft] = useState<Plan | null>(null);
  const [grant, setGrant] = useState<GrantDraft | null>(null);
  const [cancelTarget, setCancelTarget] = useState<CancelTarget | null>(null);
  const [commissionDraft, setCommissionDraft] = useState<string>("");
  const [commissionTarget, setCommissionTarget] = useState<{
    driverId: string;
    driverName: string;
    value: string;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const { token } = await adminLogin();
      const payload = await api<Payload>("/admin/subscriptions", { token });
      setData(payload);
    } catch (err) {
      setData(null);
      setError(
        err instanceof Error
          ? `Could not load live subscriptions: ${err.message}`
          : "Could not load live subscriptions.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (data?.commissionPercent !== undefined) {
      setCommissionDraft(String(data.commissionPercent));
    }
  }, [data?.commissionPercent]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.subscriptions ?? []).filter((row) => {
      if (statusFilter !== "all" && row.effectiveStatus !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        row.driverName.toLowerCase().includes(q) ||
        row.phone.toLowerCase().includes(q) ||
        (row.publicCode || "").toLowerCase().includes(q)
      );
    });
  }, [data?.subscriptions, query, statusFilter]);

  function openGrant(pick?: {
    driverId?: string;
    planId?: string;
    driverName?: string;
  }) {
    const driverId = pick?.driverId ?? data?.drivers[0]?.id ?? "";
    const planId = pick?.planId ?? data?.plans.find((plan) => plan.active)?.id ?? "p_pro";
    const plan = data?.plans.find((item) => item.id === planId);
    setGrant({
      driverId,
      planId,
      days: String(plan?.days ?? 30),
      note: pick?.driverName ? `Plan for ${pick.driverName}` : "",
      comp: false,
    });
  }

  // Newest row per driver, so the access list shows the live period or the
  // last one that ran out.
  const latestRowByDriver = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of data?.subscriptions ?? []) {
      if (!map.has(row.driverId)) map.set(row.driverId, row);
    }
    return map;
  }, [data?.subscriptions]);

  function accessOf(driver: DriverOption): Access {
    const row = latestRowByDriver.get(driver.id);
    const planLive = row?.effectiveStatus === "active";
    const commission = !planLive && driver.payMode === "commission";
    const commissionPct =
      driver.commissionPercent ?? data?.commissionPercent ?? 10;
    if (planLive) {
      return {
        label: row!.planName,
        note: `${row!.daysLeft} days left`,
        tone: "ok",
        live: true,
        commission: false,
        endsAt: row!.expiresAt,
      };
    }
    if (commission) {
      return {
        label: `${commissionPct}% commission`,
        note: "No upfront payment",
        tone: "ok",
        live: true,
        commission: true,
        endsAt: null,
      };
    }
    if (row) {
      return {
        label: statusLabel(row.effectiveStatus),
        note: row.planName,
        tone: row.effectiveStatus === "expired" ? "hot" : "off",
        live: false,
        commission: false,
        endsAt: row.expiresAt,
      };
    }
    return {
      label: "No plan",
      note: "Cannot go online",
      tone: "off",
      live: false,
      commission: false,
      endsAt: null,
    };
  }

  async function saveGrant() {
    if (!grant?.driverId || !grant.planId) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { token } = await adminLogin();
      const days = Number(grant.days);
      await api(`/admin/subscriptions/${grant.driverId}/grant`, {
        method: "POST",
        token,
        body: JSON.stringify({
          planId: grant.planId,
          ...(Number.isFinite(days) && days > 0 ? { days } : {}),
          ...(grant.note.trim() ? { note: grant.note.trim() } : {}),
          ...(grant.comp ? { comp: true } : {}),
        }),
      });
      setGrant(null);
      setMessage("Plan saved. The driver can go online as soon as it is active.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that plan.");
    } finally {
      setSaving(false);
    }
  }

  async function savePlan() {
    if (!planDraft) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { token } = await adminLogin();
      await api(`/admin/subscriptions/plans/${planDraft.id}`, {
        method: "PUT",
        token,
        body: JSON.stringify({
          name: planDraft.name,
          price: Number(planDraft.price),
          days: Number(planDraft.days),
          perk: planDraft.perk,
          active: planDraft.active,
        }),
      });
      setPlanDraft(null);
      setMessage("Plan card updated for new checkouts. Existing paid periods are untouched.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update that plan.");
    } finally {
      setSaving(false);
    }
  }

  async function cancelPlan() {
    if (!cancelTarget) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { token } = await adminLogin();
      await api(`/admin/subscriptions/${cancelTarget.driverId}/cancel`, {
        method: "POST",
        token,
      });
      const name = cancelTarget.driverName;
      setCancelTarget(null);
      setMessage(
        cancelTarget.commission
          ? `${name} is off commission access and was taken offline.`
          : `${name} is off the plan and was taken offline.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel that plan.");
    } finally {
      setSaving(false);
    }
  }

  async function saveGlobalCommission() {
    const percent = Number(commissionDraft);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      setError("Commission must be between 0 and 100.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { token } = await adminLogin();
      await api(`/admin/subscriptions/commission`, {
        method: "PUT",
        token,
        body: JSON.stringify({ percent }),
      });
      setMessage(`Commission set to ${percent}% for all pay-as-you-go drivers.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set the commission.");
    } finally {
      setSaving(false);
    }
  }

  async function saveDriverCommission() {
    if (!commissionTarget) return;
    const raw = commissionTarget.value.trim();
    const useGlobal = raw === "";
    const percent = useGlobal ? null : Number(raw);
    if (!useGlobal && (!Number.isFinite(percent) || (percent as number) < 0 || (percent as number) > 100)) {
      setError("Commission must be between 0 and 100, or empty to use the global rate.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { token } = await adminLogin();
      await api(`/admin/subscriptions/${commissionTarget.driverId}/commission`, {
        method: "PUT",
        token,
        body: JSON.stringify(percent === null ? {} : { percent }),
      });
      setMessage(
        percent === null
          ? `${commissionTarget.driverName} now uses the global commission rate.`
          : `${commissionTarget.driverName} commission set to ${percent}%.`,
      );
      setCommissionTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set that commission.");
    } finally {
      setSaving(false);
    }
  }

  const summary = data?.summary;

  return (
    <Box>
      <PageHeader
        kicker="Money"
        title="Driver subscriptions"
        lede="Plans are the driver's access to the road. A driver needs a live period to go online; the API closes dispatch when it lapses and the scheduler warns at 3 days, 24 hours and 1 hour."
        action={
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button startIcon={<RefreshIcon />} onClick={() => void load()} disabled={loading}>
              Refresh
            </Button>
            {edit ? (
              <Button
                variant="contained"
                startIcon={<AddIcon />}
                onClick={() => openGrant()}
                disabled={!data?.drivers.length}
              >
                Grant a plan
              </Button>
            ) : null}
          </Box>
        }
      />

      {message ? <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert> : null}
      {error ? <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert> : null}

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr 1fr", md: "repeat(4, minmax(0, 1fr))" },
          gap: 1.5,
          mb: 3,
        }}
      >
        <Stat
          label="Active drivers"
          value={summary?.active ?? "—"}
          note={`${summary?.commission ?? 0} on commission · ${summary?.driversWithoutPlan ?? 0} without access`}
        />
        <Stat label="Expiring in 7 days" value={summary?.expiringSoon ?? "—"} note="Reminder already queued" />
        <Stat label="Lapsed" value={summary?.expired ?? "—"} note="Off the board until renewed" />
        <Stat label="Collected (30 days)" value={summary ? naira(summary.collected30d) : "—"} note="Verified Paystack charges" />
      </Box>

      <Typography variant="h3" sx={{ mb: 1 }}>Commission</Typography>
      <Box sx={{ display: "flex", gap: 1.5, alignItems: "center", flexWrap: "wrap", mb: 3, p: 2, border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper" }}>
        <TextField
          size="small"
          type="number"
          label="Global commission (%)"
          value={commissionDraft}
          onChange={(event) => setCommissionDraft(event.target.value)}
          sx={{ width: 180 }}
          helperText="Used for every pay-as-you-go driver without a personal rate."
        />
        <Button variant="contained" onClick={() => void saveGlobalCommission()} disabled={saving}>
          Save global rate
        </Button>
        <Typography sx={{ color: "text.secondary", fontSize: 12 }}>
          Per-driver overrides are set from the Driver access table below.
        </Typography>
      </Box>

      <Typography variant="h3" sx={{ mb: 1 }}>Plan card</Typography>
      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper", mb: 3 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Plan</TableCell>
              <TableCell>Price</TableCell>
              <TableCell>Length</TableCell>
              <TableCell>What it includes</TableCell>
              <TableCell>State</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {(data?.plans ?? []).map((plan) => (
              <TableRow key={plan.id} hover>
                <TableCell sx={{ fontWeight: 700 }}>{plan.name}</TableCell>
                <TableCell>
                  {naira(plan.price)}
                  <Box sx={{ color: "text.secondary", fontSize: 12 }}>
                    {naira(Math.round(plan.price / Math.max(1, plan.days)))} / day
                  </Box>
                </TableCell>
                <TableCell>{plan.days} days</TableCell>
                <TableCell sx={{ maxWidth: 360 }}>{plan.perk}</TableCell>
                <TableCell>
                  <Pill tone={plan.active ? "ok" : "off"}>{plan.active ? "On sale" : "Hidden"}</Pill>
                </TableCell>
                <TableCell align="right" sx={{ display: edit ? "table-cell" : "none" }}>
                  <IconButton aria-label={`Edit ${plan.name}`} onClick={() => setPlanDraft({ ...plan })}>
                    <EditOutlinedIcon />
                  </IconButton>
                </TableCell>
              </TableRow>
            ))}
            {!data && loading ? (
              <TableRow>
                <TableCell colSpan={6}>Loading the live plan card…</TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Box>

      <Typography variant="h3" sx={{ mb: 0.5 }}>Driver access</Typography>
      <Typography sx={{ color: "text.secondary", fontSize: 13, mb: 1 }}>
        Every driver account. Assign a plan to put a driver on the road, or cancel
        the plan or 10% commission access to take them off it.
      </Typography>
      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper", mb: 3 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Driver</TableCell>
              <TableCell>Account</TableCell>
              <TableCell>Access</TableCell>
              <TableCell>Ends</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {(data?.drivers ?? []).length === 0 ? (
              <TableRow>
                <TableCell colSpan={5}>
                  {loading ? "Loading driver accounts…" : "No driver accounts yet."}
                </TableCell>
              </TableRow>
            ) : null}
            {(data?.drivers ?? []).map((driver) => {
              const access = accessOf(driver);
              return (
                <TableRow key={driver.id} hover>
                  <TableCell sx={{ fontWeight: 700 }}>
                    {driver.name}
                    <Box sx={{ color: "text.secondary", fontSize: 12, fontWeight: 400 }}>
                      {driver.publicCode ? `${driver.publicCode} · ` : ""}
                      {driver.phone}
                    </Box>
                  </TableCell>
                  <TableCell>{titleCase(driver.status)}</TableCell>
                  <TableCell>
                    <Pill tone={access.tone}>{access.label}</Pill>
                    <Box sx={{ color: "text.secondary", fontSize: 12 }}>{access.note}</Box>
                  </TableCell>
                  <TableCell sx={{ whiteSpace: "nowrap" }}>{day(access.endsAt)}</TableCell>
                  <TableCell align="right" sx={{ display: edit ? "table-cell" : "none", whiteSpace: "nowrap" }}>
                    <Button
                      size="small"
                      onClick={() =>
                        openGrant({
                          driverId: driver.id,
                          planId: latestRowByDriver.get(driver.id)?.planId,
                          driverName: driver.name,
                        })
                      }
                    >
                      Assign plan
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        setCommissionTarget({
                          driverId: driver.id,
                          driverName: driver.name,
                          value:
                            driver.commissionPercent === null ||
                            driver.commissionPercent === undefined
                              ? ""
                              : String(driver.commissionPercent),
                        })
                      }
                    >
                      Commission %
                    </Button>
                    {access.live ? (
                      <Button
                        size="small"
                        color="error"
                        onClick={() =>
                          setCancelTarget({
                            driverId: driver.id,
                            driverName: driver.name,
                            commission: access.commission,
                          })
                        }
                      >
                        Cancel
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Box>

      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: { xs: "stretch", sm: "center" }, gap: 1.5, mb: 1, flexWrap: "wrap" }}>
        <Typography variant="h3">Driver periods</Typography>
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <TextField
            size="small"
            label="Search driver"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            sx={{ minWidth: 200 }}
          />
          <TextField
            select
            size="small"
            label="Status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            sx={{ minWidth: 150 }}
          >
            <MenuItem value="all">All</MenuItem>
            <MenuItem value="active">Active</MenuItem>
            <MenuItem value="expired">Expired</MenuItem>
            <MenuItem value="cancelled">Cancelled</MenuItem>
          </TextField>
        </Box>
      </Box>

      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper" }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Driver</TableCell>
              <TableCell>Plan</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Period</TableCell>
              <TableCell>Left</TableCell>
              <TableCell>Paid</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7}>
                  {loading ? "Loading live periods…" : "No periods match this filter yet."}
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((row) => (
              <TableRow key={row.id} hover>
                <TableCell sx={{ fontWeight: 700 }}>
                  {row.driverName}
                  <Box sx={{ color: "text.secondary", fontSize: 12, fontWeight: 400 }}>
                    {row.publicCode ? `${row.publicCode} · ` : ""}
                    {row.phone}
                  </Box>
                </TableCell>
                <TableCell>{row.planName}</TableCell>
                <TableCell>
                  <Pill tone={statusTone(row.effectiveStatus)}>{statusLabel(row.effectiveStatus)}</Pill>
                </TableCell>
                <TableCell sx={{ whiteSpace: "nowrap" }}>
                  {day(row.startedAt)}
                  <Box sx={{ color: "text.secondary", fontSize: 12 }}>to {day(row.expiresAt)}</Box>
                </TableCell>
                <TableCell>
                  {row.effectiveStatus === "active" ? `${row.daysLeft} days` : "—"}
                </TableCell>
                <TableCell>
                  {naira(row.price)}
                  <Box sx={{ color: "text.secondary", fontSize: 12 }}>{methodLabel(row.paymentMethod)}</Box>
                </TableCell>
                <TableCell align="right" sx={{ display: edit ? "table-cell" : "none", whiteSpace: "nowrap" }}>
                  <Button
                    size="small"
                    onClick={() =>
                      openGrant({
                        driverId: row.driverId,
                        planId: row.planId,
                        driverName: row.driverName,
                      })
                    }
                  >
                    Extend
                  </Button>
                  {row.effectiveStatus === "active" ? (
                    <Button
                      size="small"
                      color="error"
                      onClick={() =>
                        setCancelTarget({
                          driverId: row.driverId,
                          driverName: row.driverName,
                          commission: false,
                        })
                      }
                    >
                      Cancel
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>

      <Typography sx={{ mt: 1.5, color: "text.secondary", fontSize: 13 }}>
        A renewal stacks onto the days already paid for. Cancel takes the driver off dispatch immediately unless they are on a live trip.
      </Typography>

      <Editor
        open={Boolean(planDraft)}
        title="Edit plan"
        onClose={() => setPlanDraft(null)}
        onSave={() => void savePlan()}
        saveLabel={saving ? "Saving…" : "Save plan"}
      >
        {planDraft ? (
          <>
            <TextField label="Name" value={planDraft.name} onChange={(event) => setPlanDraft({ ...planDraft, name: event.target.value })} />
            <TextField label="Price (₦)" type="number" value={planDraft.price} onChange={(event) => setPlanDraft({ ...planDraft, price: Number(event.target.value) })} />
            <TextField label="Length (days)" type="number" value={planDraft.days} onChange={(event) => setPlanDraft({ ...planDraft, days: Number(event.target.value) })} />
            <TextField label="What it includes" value={planDraft.perk} onChange={(event) => setPlanDraft({ ...planDraft, perk: event.target.value })} multiline minRows={2} />
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <Box>
                <Typography sx={{ fontWeight: 700 }}>On sale</Typography>
                <Typography sx={{ color: "text.secondary", fontSize: 12 }}>
                  Hidden plans stay readable for paid periods but cannot be bought.
                </Typography>
              </Box>
              <Switch checked={planDraft.active} onChange={(event) => setPlanDraft({ ...planDraft, active: event.target.checked })} />
            </Box>
          </>
        ) : null}
      </Editor>

      <Editor
        open={Boolean(grant)}
        title="Assign or extend a plan"
        onClose={() => setGrant(null)}
        onSave={() => void saveGrant()}
        saveLabel={saving ? "Saving…" : "Save plan"}
      >
        {grant ? (
          <>
            <TextField
              select
              label="Driver"
              value={grant.driverId}
              onChange={(event) => setGrant({ ...grant, driverId: event.target.value })}
            >
              {(data?.drivers ?? []).map((driver) => (
                <MenuItem key={driver.id} value={driver.id}>
                  {driver.name} · {driver.phone}
                  {driver.publicCode ? ` · ${driver.publicCode}` : ""}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              label="Plan"
              value={grant.planId}
              onChange={(event) => {
                const plan = data?.plans.find((item) => item.id === event.target.value);
                setGrant({ ...grant, planId: event.target.value, days: String(plan?.days ?? grant.days) });
              }}
            >
              {(data?.plans ?? []).map((plan) => (
                <MenuItem key={plan.id} value={plan.id}>
                  {plan.name} · {naira(plan.price)} · {plan.days} days
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label="Days to add"
              type="number"
              value={grant.days}
              onChange={(event) => setGrant({ ...grant, days: event.target.value })}
              helperText="Adds onto any unexpired days. Use this for a goodwill extension."
            />
            <TextField
              label="Desk note (optional)"
              value={grant.note}
              onChange={(event) => setGrant({ ...grant, note: event.target.value })}
              multiline
              minRows={2}
            />
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <Box>
                <Typography sx={{ fontWeight: 700 }}>Complimentary</Typography>
                <Typography sx={{ color: "text.secondary", fontSize: 12 }}>
                  Record ₦0 collected. Otherwise the list price is logged as a desk grant.
                </Typography>
              </Box>
              <Switch checked={grant.comp} onChange={(event) => setGrant({ ...grant, comp: event.target.checked })} />
            </Box>
          </>
        ) : null}
      </Editor>

      <Editor
        open={Boolean(commissionTarget)}
        title="Set this driver's commission"
        onClose={() => setCommissionTarget(null)}
        onSave={() => void saveDriverCommission()}
        saveLabel={saving ? "Saving…" : "Save rate"}
      >
        {commissionTarget ? (
          <>
            <Typography sx={{ color: "text.secondary", fontSize: 13 }}>
              {commissionTarget.driverName}. Leave empty to use the global rate
              ({data?.commissionPercent ?? 10}%).
            </Typography>
            <TextField
              label="Commission (%)"
              type="number"
              value={commissionTarget.value}
              onChange={(event) =>
                setCommissionTarget({ ...commissionTarget, value: event.target.value })
              }
              helperText="0 to 100. Empty means use the global rate."
            />
          </>
        ) : null}
      </Editor>

      <Confirm
        open={Boolean(cancelTarget)}
        title="Cancel this driver's access?"
        body={`${cancelTarget?.driverName ?? "This driver"} loses access now and is taken off dispatch unless they are on a live trip. ${cancelTarget?.commission ? "The 10% commission mode stops at once." : "Paid days are not refunded here."}`}
        confirmLabel="Cancel access"
        onClose={() => setCancelTarget(null)}
        onConfirm={() => void cancelPlan()}
      />
    </Box>
  );
}

function Stat({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <Box sx={{ p: 1.75, border: "1px solid", borderColor: "divider", borderRadius: "10px", bgcolor: "background.paper" }}>
      <Typography sx={{ fontSize: 12, color: "text.secondary", fontWeight: 600 }}>{label}</Typography>
      <Typography sx={{ fontSize: 25, fontWeight: 800, lineHeight: 1.25 }}>{value}</Typography>
      {note ? <Typography sx={{ fontSize: 12, color: "text.secondary" }}>{note}</Typography> : null}
    </Box>
  );
}
