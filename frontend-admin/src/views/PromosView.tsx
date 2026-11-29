"use client";

import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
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
import { useCallback, useEffect, useState } from "react";
import { Confirm, Editor, PageHeader, Pill } from "@/components/ui/Chrome";
import { useEdit } from "@/components/access/Gate";
import { adminLogin, api, hasApi } from "@/lib/api";
import { naira, titleCase, uid } from "@/lib/format";
import type { Audience, Promo, PromoKind, PromoRules } from "@/lib/types";

function emptyRules(): PromoRules {
  return {
    minTrips: null,
    maxTrips: null,
    minRating: null,
    maxRating: null,
    minDaysSinceLastTrip: null,
    maxDaysSinceLastTrip: null,
    minAccountAgeDays: null,
    maxAccountAgeDays: null,
    minDaysSinceLastPromoUse: null,
    maxUsesPerUser: null,
    birthdayWithinDays: null,
    firstTripOnly: false,
    cities: [],
  };
}

function blankPromo(): Promo {
  return {
    id: uid("promo"),
    code: "",
    name: "",
    kind: "percent",
    value: 10,
    cap: 2000,
    minFare: 1500,
    audience: "customers",
    active: true,
    uses: 0,
    maxUses: 1000,
    expires: "",
    rules: emptyRules(),
  };
}

function discount(promo: Promo) {
  if (promo.kind === "percent") return `${promo.value}%${promo.cap ? `, cap ${naira(promo.cap)}` : ""}`;
  return naira(promo.value);
}

function rulesSummary(rules?: PromoRules) {
  if (!rules) return "Everyone";
  const bits: string[] = [];
  if (rules.minTrips != null) bits.push(`≥${rules.minTrips} trips`);
  if (rules.maxTrips != null) bits.push(`≤${rules.maxTrips} trips`);
  if (rules.minRating != null) bits.push(`rating ≥${rules.minRating}`);
  if (rules.maxRating != null) bits.push(`rating ≤${rules.maxRating}`);
  if (rules.minDaysSinceLastTrip != null) bits.push(`${rules.minDaysSinceLastTrip}+d since trip`);
  if (rules.maxDaysSinceLastTrip != null) bits.push(`trip within ${rules.maxDaysSinceLastTrip}d`);
  if (rules.minAccountAgeDays != null) bits.push(`account ≥${rules.minAccountAgeDays}d`);
  if (rules.maxAccountAgeDays != null) bits.push(`account ≤${rules.maxAccountAgeDays}d`);
  if (rules.minDaysSinceLastPromoUse != null) bits.push(`${rules.minDaysSinceLastPromoUse}d between promos`);
  if (rules.maxUsesPerUser != null) bits.push(`${rules.maxUsesPerUser}× / user`);
  if (rules.birthdayWithinDays != null) bits.push(`bday ≤${rules.birthdayWithinDays}d`);
  if (rules.firstTripOnly) bits.push("first trip only");
  if (rules.cities?.length) bits.push(rules.cities.join("/"));
  return bits.length ? bits.join(" · ") : "Everyone";
}

function numOrNull(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

type PreviewResult = {
  matched: number;
  sample: Array<{
    id: string;
    name: string;
    phone: string;
    city: string;
    trips: number;
    accountAgeDays: number;
    daysSinceLastTrip: number | null;
    daysSinceLastSeen: number | null;
  }>;
};

export function PromosView() {
  const edit = useEdit();
  const [promos, setPromos] = useState<Promo[]>([]);
  const [loading, setLoading] = useState(hasApi());
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Promo | null>(null);
  const [creating, setCreating] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [birthdays, setBirthdays] = useState<{
    withinDays: number;
    count: number;
    people: Array<{
      id: string;
      role: string;
      name: string;
      phone: string;
      city: string;
      dob: string;
      daysUntilBirthday: number;
    }>;
  } | null>(null);
  const [ledger, setLedger] = useState<{
    totals: {
      trips: number;
      customerPaid: number;
      gross: number;
      subsidy: number;
      driverEarnings: number;
      netAfterPromo: number;
    };
    byCode: Array<{
      code: string;
      trips: number;
      uniqueUsers: number;
      customerPaid: number;
      gross: number;
      subsidy: number;
      driverEarnings: number;
      netAfterPromo: number;
    }>;
    users: Array<{
      customerId: string;
      name: string;
      phone: string;
      trips: number;
      codes: string[];
      customerPaid: number;
      subsidy: number;
    }>;
  } | null>(null);

  const load = useCallback(async () => {
    if (!hasApi()) {
      setPromos([]);
      setLoading(false);
      setError("API URL is not configured — promos are stored on the backend.");
      return;
    }
    setLoading(true);
    try {
      setError("");
      const { token } = await adminLogin();
      const [rows, bday, sheet] = await Promise.all([
        api<Promo[]>("/admin/promos", { token }),
        api<{
          withinDays: number;
          count: number;
          people: Array<{
            id: string;
            role: string;
            name: string;
            phone: string;
            city: string;
            dob: string;
            daysUntilBirthday: number;
          }>;
        }>("/admin/promos/birthdays?withinDays=30&role=both", { token }).catch(() => null),
        api<{
          totals: {
            trips: number;
            customerPaid: number;
            gross: number;
            subsidy: number;
            driverEarnings: number;
            netAfterPromo: number;
          };
          byCode: Array<{
            code: string;
            trips: number;
            uniqueUsers: number;
            customerPaid: number;
            gross: number;
            subsidy: number;
            driverEarnings: number;
            netAfterPromo: number;
          }>;
          users: Array<{
            customerId: string;
            name: string;
            phone: string;
            trips: number;
            codes: string[];
            customerPaid: number;
            subsidy: number;
          }>;
        }>("/admin/promos/ledger", { token }).catch(() => null),
      ]);
      setPromos(rows);
      setBirthdays(bday);
      setLedger(sheet);
    } catch (err) {
      setPromos([]);
      setError(err instanceof Error ? err.message : "Could not load promos");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = (partial: Partial<Promo>) =>
    setDraft((current) => (current ? { ...current, ...partial } : current));

  const patchRules = (partial: Partial<PromoRules>) =>
    setDraft((current) =>
      current
        ? { ...current, rules: { ...emptyRules(), ...(current.rules || {}), ...partial } }
        : current,
    );

  async function saveDraft() {
    if (!draft || !draft.code.trim() || !hasApi()) return;
    setSaving(true);
    setError("");
    try {
      const { token } = await adminLogin();
      const payload = {
        ...draft,
        code: draft.code.trim().toUpperCase(),
        value: Number(draft.value) || 0,
        cap: draft.kind === "percent" ? Number(draft.cap) || 0 : null,
        minFare: Number(draft.minFare) || 0,
        uses: Number(draft.uses) || 0,
        maxUses: Number(draft.maxUses) || 0,
        rules: { ...emptyRules(), ...(draft.rules || {}) },
      };
      if (creating) {
        await api("/admin/promos", { method: "POST", token, body: JSON.stringify(payload) });
      } else {
        await api(`/admin/promos/${draft.id}`, {
          method: "PUT",
          token,
          body: JSON.stringify(payload),
        });
      }
      setDraft(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save promo");
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemove() {
    if (!removeId || !hasApi()) return;
    try {
      const { token } = await adminLogin();
      await api(`/admin/promos/${removeId}`, { method: "DELETE", token });
      setRemoveId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove promo");
      setRemoveId(null);
    }
  }

  async function runPreview() {
    if (!draft || !hasApi()) return;
    setPreviewing(true);
    try {
      const { token } = await adminLogin();
      const result = await api<PreviewResult>("/admin/promos/preview", {
        method: "POST",
        token,
        body: JSON.stringify({
          rules: draft.rules || emptyRules(),
          audience: draft.audience || "customers",
        }),
      });
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not preview audience");
    } finally {
      setPreviewing(false);
    }
  }

  const rules = draft?.rules || emptyRules();

  return (
    <Box>
      <PageHeader
        kicker="Money"
        title="Promos"
        lede="Segment codes by trips, birthdays, inactivity, and first ride. Promo discount is company-funded — driver payout stays on the pre-promo fare."
        action={
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
            {hasApi() ? (
              <Button startIcon={<RefreshIcon />} onClick={() => void load()} disabled={loading}>
                Refresh
              </Button>
            ) : null}
            {edit ? (
              <>
                <Button
                  variant="outlined"
                  onClick={() => {
                    setCreating(true);
                    setPreview(null);
                    setDraft({
                      ...blankPromo(),
                      code: "FIRST50",
                      name: "First trip 50% off",
                      kind: "percent",
                      value: 50,
                      cap: 5000,
                      minFare: 0,
                      maxUses: 0,
                      rules: {
                        ...emptyRules(),
                        firstTripOnly: true,
                        maxTrips: 0,
                        maxUsesPerUser: 1,
                      },
                    });
                  }}
                >
                  First trip 50%
                </Button>
                <Button
                  variant="contained"
                  onClick={() => {
                    setCreating(true);
                    setPreview(null);
                    setDraft(blankPromo());
                  }}
                >
                  Add promo
                </Button>
              </>
            ) : null}
          </Box>
        }
      />
      {error ? (
        <Alert severity="warning" sx={{ mb: 2 }} onClose={() => setError("")}>
          {error}
        </Alert>
      ) : null}

      {ledger ? (
        <Box
          sx={{
            mb: 2,
            p: 1.5,
            borderRadius: "8px",
            border: "1px solid",
            borderColor: "divider",
            bgcolor: "background.paper",
            display: "grid",
            gap: 1,
          }}
        >
          <Typography sx={{ fontWeight: 800, fontSize: 14 }}>Promo balance sheet</Typography>
          <Typography color="text.secondary" sx={{ fontSize: 13 }}>
            Customer paid {naira(ledger.totals.customerPaid)} · Gross {naira(ledger.totals.gross)} · Company
            subsidy {naira(ledger.totals.subsidy)} · Driver earnings {naira(ledger.totals.driverEarnings)} · Net{" "}
            {naira(ledger.totals.netAfterPromo)} · {ledger.totals.trips} promo trip
            {ledger.totals.trips === 1 ? "" : "s"}
          </Typography>
          {ledger.byCode.length ? (
            <Box sx={{ display: "grid", gap: 0.4 }}>
              {ledger.byCode.map((row) => (
                <Typography key={row.code} sx={{ fontSize: 12 }}>
                  <strong>{row.code}</strong> · {row.trips} trips · {row.uniqueUsers} users · subsidy{" "}
                  {naira(row.subsidy)} · drivers {naira(row.driverEarnings)}
                </Typography>
              ))}
            </Box>
          ) : (
            <Typography color="text.secondary" sx={{ fontSize: 12 }}>
              No redeemed promo trips yet.
            </Typography>
          )}
          {ledger.users.length ? (
            <Box sx={{ mt: 0.5 }}>
              <Typography sx={{ fontWeight: 700, fontSize: 12, mb: 0.4 }}>Customers who used promos</Typography>
              <Box sx={{ display: "grid", gap: 0.3, maxHeight: 140, overflow: "auto" }}>
                {ledger.users.slice(0, 40).map((user) => (
                  <Typography key={user.customerId} color="text.secondary" sx={{ fontSize: 12 }}>
                    {user.name} · {user.phone || user.customerId} · {user.codes.join(", ")} ·{" "}
                    {user.trips} trip{user.trips === 1 ? "" : "s"} · subsidy {naira(user.subsidy)}
                  </Typography>
                ))}
              </Box>
            </Box>
          ) : null}
        </Box>
      ) : null}

      {birthdays ? (
        <Box
          sx={{
            mb: 2,
            p: 1.5,
            borderRadius: "8px",
            border: "1px solid",
            borderColor: "divider",
            bgcolor: "background.paper",
            display: "grid",
            gap: 0.6,
          }}
        >
          <Typography sx={{ fontWeight: 800, fontSize: 14 }}>
            Upcoming birthdays ({birthdays.count} in {birthdays.withinDays}d)
          </Typography>
          {birthdays.people.length === 0 ? (
            <Typography color="text.secondary" sx={{ fontSize: 12 }}>
              No DOBs on file in this window. Add birthday rules when creating a promo (e.g. within 7 days).
            </Typography>
          ) : (
            <Box sx={{ display: "grid", gap: 0.3, maxHeight: 160, overflow: "auto" }}>
              {birthdays.people.map((person) => (
                <Typography key={`${person.role}-${person.id}`} color="text.secondary" sx={{ fontSize: 12 }}>
                  {person.daysUntilBirthday === 0 ? "Today" : `In ${person.daysUntilBirthday}d`} ·{" "}
                  {person.name} · {titleCase(person.role)} · {person.phone} · {person.dob}
                </Typography>
              ))}
            </Box>
          )}
        </Box>
      ) : null}

      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper" }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Code</TableCell>
              <TableCell>Offer</TableCell>
              <TableCell>Audience rules</TableCell>
              <TableCell>Uses</TableCell>
              <TableCell>State</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={6}>Loading promos…</TableCell>
              </TableRow>
            ) : promos.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6}>No promos yet. Add one to target a segment of customers.</TableCell>
              </TableRow>
            ) : (
              promos.map((promo) => (
                <TableRow key={promo.id} hover>
                  <TableCell>
                    <Box sx={{ fontWeight: 700 }}>{promo.code}</Box>
                    <Box sx={{ color: "text.secondary", fontSize: 12 }}>{promo.name}</Box>
                  </TableCell>
                  <TableCell>
                    {discount(promo)}
                    <Box sx={{ color: "text.secondary", fontSize: 12 }}>Min fare {naira(promo.minFare)}</Box>
                  </TableCell>
                  <TableCell>
                    <Box sx={{ fontSize: 13 }}>{titleCase(promo.audience)}</Box>
                    <Box sx={{ color: "text.secondary", fontSize: 12, maxWidth: 280 }}>{rulesSummary(promo.rules)}</Box>
                  </TableCell>
                  <TableCell>
                    {promo.uses} / {promo.maxUses || "∞"}
                  </TableCell>
                  <TableCell>
                    <Pill tone={promo.active ? "ok" : "off"}>{promo.active ? "Live" : "Paused"}</Pill>
                  </TableCell>
                  <TableCell align="right" sx={{ display: edit ? "table-cell" : "none" }}>
                    <IconButton
                      aria-label={`Edit ${promo.code}`}
                      onClick={() => {
                        setCreating(false);
                        setPreview(null);
                        setDraft({ ...promo, rules: { ...emptyRules(), ...(promo.rules || {}) } });
                      }}
                    >
                      <EditOutlinedIcon />
                    </IconButton>
                    <IconButton aria-label={`Delete ${promo.code}`} onClick={() => setRemoveId(promo.id)}>
                      <DeleteOutlinedIcon />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Box>

      <Editor
        open={Boolean(draft)}
        title={creating ? "New promo" : "Edit promo"}
        saveLabel={saving ? "Saving…" : "Save promo"}
        onClose={() => {
          if (saving) return;
          setDraft(null);
          setPreview(null);
        }}
        onSave={() => void saveDraft()}
      >
        {draft ? (
          <>
            <TextField label="Code" value={draft.code} onChange={(event) => patch({ code: event.target.value })} />
            <TextField label="Name" value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
            <TextField select label="Kind" value={draft.kind} onChange={(event) => patch({ kind: event.target.value as PromoKind })}>
              <MenuItem value="percent">Percentage</MenuItem>
              <MenuItem value="amount">Fixed amount (₦)</MenuItem>
            </TextField>
            <TextField
              label={draft.kind === "percent" ? "Percent" : "Amount (₦)"}
              type="number"
              value={draft.value}
              onChange={(event) => patch({ value: Number(event.target.value) })}
            />
            {draft.kind === "percent" ? (
              <TextField label="Cap (₦)" type="number" value={draft.cap ?? 0} onChange={(event) => patch({ cap: Number(event.target.value) })} />
            ) : null}
            <TextField label="Minimum fare (₦)" type="number" value={draft.minFare} onChange={(event) => patch({ minFare: Number(event.target.value) })} />
            <TextField select label="Audience" value={draft.audience} onChange={(event) => patch({ audience: event.target.value as Audience })}>
              <MenuItem value="customers">Customers</MenuItem>
              <MenuItem value="drivers">Drivers</MenuItem>
              <MenuItem value="both">Both</MenuItem>
            </TextField>
            <TextField label="Max global uses (0 = unlimited)" type="number" value={draft.maxUses} onChange={(event) => patch({ maxUses: Number(event.target.value) })} />
            <TextField label="Expires (YYYY-MM-DD)" value={draft.expires} onChange={(event) => patch({ expires: event.target.value })} placeholder="2026-12-31" />
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <Box sx={{ fontWeight: 700 }}>Live</Box>
              <Switch checked={draft.active} onChange={(event) => patch({ active: event.target.checked })} />
            </Box>

            <Typography sx={{ fontWeight: 800, fontSize: 13, mt: 1 }}>Who can redeem</Typography>
            <Typography color="text.secondary" sx={{ fontSize: 12, mb: 0.5 }}>
              Leave a field blank to skip that condition. Preview counts matching customers before you publish.
            </Typography>
            <TextField
              label="Min completed trips"
              value={rules.minTrips ?? ""}
              onChange={(event) => patchRules({ minTrips: numOrNull(event.target.value) })}
            />
            <TextField
              label="Max completed trips"
              value={rules.maxTrips ?? ""}
              onChange={(event) => patchRules({ maxTrips: numOrNull(event.target.value) })}
              helperText="e.g. 0–2 for new riders"
            />
            <TextField
              label="Min rating"
              value={rules.minRating ?? ""}
              onChange={(event) => patchRules({ minRating: numOrNull(event.target.value) })}
            />
            <TextField
              label="Max rating"
              value={rules.maxRating ?? ""}
              onChange={(event) => patchRules({ maxRating: numOrNull(event.target.value) })}
            />
            <TextField
              label="Min days since last trip"
              value={rules.minDaysSinceLastTrip ?? ""}
              onChange={(event) => patchRules({ minDaysSinceLastTrip: numOrNull(event.target.value) })}
              helperText="Win-back: e.g. 30 for dormant riders"
            />
            <TextField
              label="Max days since last trip"
              value={rules.maxDaysSinceLastTrip ?? ""}
              onChange={(event) => patchRules({ maxDaysSinceLastTrip: numOrNull(event.target.value) })}
              helperText="Active riders only"
            />
            <TextField
              label="Min account age (days)"
              value={rules.minAccountAgeDays ?? ""}
              onChange={(event) => patchRules({ minAccountAgeDays: numOrNull(event.target.value) })}
            />
            <TextField
              label="Max account age (days)"
              value={rules.maxAccountAgeDays ?? ""}
              onChange={(event) => patchRules({ maxAccountAgeDays: numOrNull(event.target.value) })}
            />
            <TextField
              label="Min days since last promo use"
              value={rules.minDaysSinceLastPromoUse ?? ""}
              onChange={(event) => patchRules({ minDaysSinceLastPromoUse: numOrNull(event.target.value) })}
            />
            <TextField
              label="Max uses per user"
              value={rules.maxUsesPerUser ?? ""}
              onChange={(event) => patchRules({ maxUsesPerUser: numOrNull(event.target.value) })}
            />
            <TextField
              label="Birthday within days (0 = today)"
              value={rules.birthdayWithinDays ?? ""}
              onChange={(event) => patchRules({ birthdayWithinDays: numOrNull(event.target.value) })}
              helperText="Requires DOB on the profile"
            />
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <Box>
                <Box sx={{ fontWeight: 700 }}>First trip only</Box>
                <Typography color="text.secondary" sx={{ fontSize: 12 }}>
                  Once · company funds discount · driver paid on full fare
                </Typography>
              </Box>
              <Switch
                checked={Boolean(rules.firstTripOnly)}
                onChange={(event) =>
                  patchRules({
                    firstTripOnly: event.target.checked,
                    maxTrips: event.target.checked ? 0 : rules.maxTrips,
                    maxUsesPerUser: event.target.checked ? 1 : rules.maxUsesPerUser,
                  })
                }
              />
            </Box>
            <TextField
              label="Cities (comma-separated)"
              value={(rules.cities || []).join(", ")}
              onChange={(event) =>
                patchRules({
                  cities: event.target.value
                    .split(",")
                    .map((part) => part.trim().toLowerCase())
                    .filter(Boolean),
                })
              }
              helperText="Blank = all cities"
            />

            <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
              <Button variant="outlined" onClick={() => void runPreview()} disabled={previewing || !hasApi()}>
                {previewing ? "Counting…" : "Preview matching customers"}
              </Button>
              {previewing ? <CircularProgress size={18} /> : null}
              {preview ? (
                <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                  {preview.matched} customer{preview.matched === 1 ? "" : "s"} match
                </Typography>
              ) : null}
            </Box>
            {preview?.sample?.length ? (
              <Box sx={{ display: "grid", gap: 0.4 }}>
                {preview.sample.map((row) => (
                  <Typography key={row.id} color="text.secondary" sx={{ fontSize: 12 }}>
                    {row.name} · {row.phone} · {row.city} · {row.trips} trips
                    {row.daysSinceLastTrip != null ? ` · last trip ${row.daysSinceLastTrip}d ago` : " · no trips"}
                    {row.daysSinceLastSeen != null ? ` · seen ${row.daysSinceLastSeen}d ago` : ""}
                  </Typography>
                ))}
              </Box>
            ) : null}
          </>
        ) : null}
      </Editor>

      <Confirm
        open={Boolean(removeId)}
        title="Remove this promo?"
        body="The code stops being offered. Past rides keep the discount they already took."
        onClose={() => setRemoveId(null)}
        onConfirm={() => void confirmRemove()}
      />
    </Box>
  );
}
