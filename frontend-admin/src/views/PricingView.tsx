"use client";

import AddIcon from "@mui/icons-material/Add";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/ui/Chrome";
import { useEdit } from "@/components/access/Gate";
import { adminLogin, api, hasApi } from "@/lib/api";
import { naira, uid } from "@/lib/format";
import { fareQuote } from "@/lib/pricing";
import type { ConsistencyPolicy, OpsPolicy, Pricing, SurgePolicy } from "@/lib/types";
import { useAdminStore } from "@/store/useAdminStore";

const defaultOps: OpsPolicy = {
  maxStops: 2,
  minorDetourMeters: 500,
  moderateDetourMeters: 1000,
  freeWaitMinutes: 10,
  waitWarningMinutes: 8,
  waitGraceMinutes: 0,
  waitAppliesToPickup: true,
  waitAppliesToStops: true,
  arrivalGeofenceMeters: 120,
  trafficCompMinDelayMinutes: 10,
  trafficCompPerMinute: 20,
  trafficCompMaxPerTrip: 2000,
  trafficCompClassIds: [],
  trafficCompCities: [],
  chargePassengerForTraffic: false,
};

const defaultSurge: SurgePolicy = {
  enabled: true,
  levelId: "normal",
  max: 1.3,
  levels: [
    { id: "normal", label: "Normal", multiplier: 1 },
    { id: "moderate", label: "Slightly higher demand", multiplier: 1.1 },
    { id: "busy", label: "Higher demand", multiplier: 1.2 },
    { id: "very_busy", label: "High demand", multiplier: 1.3 },
  ],
};

const defaultConsistency: ConsistencyPolicy = {
  enabled: true,
  windowMinutes: 15,
  windowMaxDifference: 0.1,
  extendedWindowMinutes: 30,
  extendedMaxDifference: 0.12,
};

function withDefaults(pricing: Pricing): Pricing {
  return {
    ...pricing,
    perKm: pricing.perKm ?? 250,
    bookingFee: pricing.bookingFee ?? 0,
    nightStartHour: pricing.nightStartHour ?? 22,
    nightEndHour: pricing.nightEndHour ?? 5,
    holidayMultiplier: pricing.holidayMultiplier ?? 1.15,
    holidayActive: pricing.holidayActive ?? false,
    rainMultiplier: pricing.rainMultiplier ?? 1.1,
    airportAddOn: pricing.airportAddOn ?? 750,
    maxTotalMultiplier: pricing.maxTotalMultiplier ?? 1.5,
    roundingStep: pricing.roundingStep ?? 1,
    surge: {
      ...defaultSurge,
      ...(pricing.surge || {}),
      levels: pricing.surge?.levels?.length ? pricing.surge.levels : defaultSurge.levels,
    },
    consistency: { ...defaultConsistency, ...(pricing.consistency || {}) },
    ops: { ...defaultOps, ...(pricing.ops || {}) },
    distanceMode: pricing.distanceMode ?? "flat",
  };
}

export function PricingView() {
  const edit = useEdit();
  const saved = useAdminStore((state) => state.pricing);
  const hydrated = useAdminStore((state) => state.hasHydrated);
  const setPricing = useAdminStore((state) => state.setPricing);
  const [draft, setDraft] = useState<Pricing>(() => withDefaults(saved));
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const ops = draft.ops || defaultOps;
  const surge = draft.surge || defaultSurge;
  const consistency = draft.consistency || defaultConsistency;

  useEffect(() => {
    if (hydrated && !copied) {
      setDraft(withDefaults(saved));
      setCopied(true);
    }
  }, [hydrated, copied, saved]);

  useEffect(() => {
    if (!hasApi()) return;
    void api<Pricing>("/pricing")
      .then((remote) => {
        const next = withDefaults(remote);
        setDraft(next);
        setPricing(next);
      })
      .catch(() => undefined);
  }, [setPricing]);

  function patchOps(patch: Partial<OpsPolicy>) {
    setDraft({ ...draft, ops: { ...ops, ...patch } });
  }

  function patchSurge(patch: Partial<SurgePolicy>) {
    setDraft({ ...draft, surge: { ...surge, ...patch } });
  }

  function patchConsistency(patch: Partial<ConsistencyPolicy>) {
    setDraft({ ...draft, consistency: { ...consistency, ...patch } });
  }

  const [km, setKm] = useState(8);
  const [minutes, setMinutes] = useState(20);
  const [classId, setClassId] = useState(saved.classes[0]?.id ?? "ryde");
  const [night, setNight] = useState(false);
  const [airport, setAirport] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const multiplier = draft.classes.find((item) => item.id === classId)?.multiplier ?? 1;
  const quote = useMemo(
    () => fareQuote(draft, km, minutes, multiplier, { night, holiday: Boolean(draft.holidayActive), airport }),
    [draft, km, minutes, multiplier, night, airport],
  );
  const fare = quote.fare;
  const takeHome = Math.round(fare * (1 - draft.commissionPercent / 100));

  const money = (key: keyof Pricing, label: string) => (
    <TextField
      key={String(key)}
      label={label}
      type="number"
      value={Number(draft[key] ?? 0)}
      onChange={(event) => setDraft({ ...draft, [key]: Number(event.target.value) })}
    />
  );

  async function save() {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      setPricing(draft);
      if (hasApi()) {
        const { token } = await adminLogin();
        const remote = await api<Pricing>("/admin/pricing", {
          method: "PUT",
          token,
          body: JSON.stringify(draft),
        });
        setPricing(remote);
        setDraft(remote);
        setMessage("Saved to API. Customer and driver quotes will use these factors.");
      } else {
        setMessage("Saved on this desk only. Set NEXT_PUBLIC_API_URL to push to NestJS.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Box>
      <PageHeader
        kicker="Money"
        title="Pricing"
        lede="Abuja launch card: base ₦1,400, ₦250/km, ₦35/min, minimum ₦2,200. Night, holiday and demand stack but never pass the total cap. Every factor is pushed to the NestJS API for both apps."
        action={edit ? <Button variant="contained" disabled={!dirty || saving} onClick={() => void save()}>{saving ? "Saving…" : "Save pricing"}</Button> : null}
      />
      {message ? <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert> : null}
      {error ? <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert> : null}
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1.2fr) minmax(280px, 0.7fr)" }, gap: 2, alignItems: "start" }}>
        <Box component="fieldset" disabled={!edit} sx={{ display: "grid", gap: 2, border: 0, p: 0, m: 0, minWidth: 0 }}>
          <Panel title="Base rate card">
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>
              Standard fare = B + (D × Rd) + (T × Rt). E stays for a booking fee and waiting charges.
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
              {money("baseFare", "B · Base / start fee (₦)")}
              {money("perKm", "Rd · Per km (₦)")}
              {money("perMinute", "Rt · Per minute (₦)")}
              {money("minimumFare", "Minimum fare (₦)")}
              {money("bookingFee", "E · Booking fee (₦)")}
              {money("cancellationFee", "Cancellation fee (₦)")}
              {money("waitPerMinute", "Wait, per minute (₦)")}
              {money("commissionPercent", "Commission (%)")}
              {money("intercityPerKm", "Intercity per km (₦)")}
              <TextField
                select
                label="Distance mode (Rd)"
                value={draft.distanceMode ?? "flat"}
                onChange={(event) => setDraft({ ...draft, distanceMode: event.target.value as Pricing["distanceMode"] })}
              >
                <MenuItem value="flat">Flat · D × Rd</MenuItem>
                <MenuItem value="banded">Banded · sum of km bands</MenuItem>
              </TextField>
              <TextField
                select
                label="Round final fare to"
                value={draft.roundingStep ?? 1}
                onChange={(event) => setDraft({ ...draft, roundingStep: Number(event.target.value) })}
              >
                <MenuItem value={1}>₦1 · exact rate-card figures</MenuItem>
                <MenuItem value={50}>Nearest ₦50</MenuItem>
                <MenuItem value={100}>Nearest ₦100</MenuItem>
              </TextField>
            </Box>
          </Panel>

          <Panel title="Condition rates">
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>
              Multipliers stack on the standard fare, then the total cap clips them. Heavy traffic is covered by the per-minute rate.
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr 1fr" }, gap: 1.5 }}>
              {money("nightMultiplier", "Night")}
              {money("nightStartHour", "Night starts (hour)")}
              {money("nightEndHour", "Night ends (hour)")}
              {money("holidayMultiplier", "Public holiday")}
              {money("airportAddOn", "Airport add-on (₦)")}
              {money("maxTotalMultiplier", "Total multiplier cap")}
            </Box>
            <Box sx={{ display: "grid", gap: 0.5, mt: 1 }}>
              <FormControlLabel
                control={<Switch checked={Boolean(draft.holidayActive)} onChange={(_, checked) => setDraft({ ...draft, holidayActive: checked })} />}
                label="Public holiday rate is active today"
              />
            </Box>
            <Typography color="text.secondary" sx={{ mt: 1.5 }}>
              Rain stays at ×{draft.rainMultiplier ?? 1.1} but is not applied — weather is coming later.
            </Typography>
          </Panel>

          <Panel title="Soft surge (demand / low supply)">
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>
              Set the current demand level. The rider sees the label and percentage, and surge never passes {surge.max.toFixed(2)}×.
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
              <TextField
                select
                label="Current demand level"
                value={surge.levelId}
                onChange={(event) => patchSurge({ levelId: event.target.value })}
              >
                {surge.levels.map((level) => (
                  <MenuItem key={level.id} value={level.id}>
                    {level.label} · {level.multiplier.toFixed(2)}×
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                label="Surge ceiling (×)"
                type="number"
                value={surge.max}
                onChange={(event) => patchSurge({ max: Number(event.target.value) })}
              />
            </Box>
            <FormControlLabel
              sx={{ mt: 1 }}
              control={<Switch checked={surge.enabled} onChange={(_, checked) => patchSurge({ enabled: checked })} />}
              label="Apply the selected demand level"
            />
            <Box sx={{ display: "grid", gap: 1, mt: 1.5 }}>
              {surge.levels.map((level) => (
                <Box key={level.id} sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr 120px" }, gap: 1, alignItems: "center" }}>
                  <TextField
                    size="small"
                    label="Rider copy"
                    value={level.label}
                    onChange={(event) => patchSurge({ levels: surge.levels.map((item) => (item.id === level.id ? { ...item, label: event.target.value } : item)) })}
                  />
                  <TextField
                    size="small"
                    type="number"
                    label="×"
                    value={level.multiplier}
                    onChange={(event) => patchSurge({ levels: surge.levels.map((item) => (item.id === level.id ? { ...item, multiplier: Number(event.target.value) } : item)) })}
                  />
                </Box>
              ))}
            </Box>
          </Panel>

          <Panel title="Same pickup → same destination">
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>
              A new quote for the same route is capped against recent confirmed prices, so two riders do not see very different fares minutes apart.
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
              <TextField
                label="First window (minutes)"
                type="number"
                value={consistency.windowMinutes}
                onChange={(event) => patchConsistency({ windowMinutes: Number(event.target.value) })}
              />
              <TextField
                label="Max difference in window (%)"
                type="number"
                value={Math.round(consistency.windowMaxDifference * 100)}
                onChange={(event) => patchConsistency({ windowMaxDifference: Number(event.target.value) / 100 })}
              />
              <TextField
                label="Extended window (minutes)"
                type="number"
                value={consistency.extendedWindowMinutes}
                onChange={(event) => patchConsistency({ extendedWindowMinutes: Number(event.target.value) })}
              />
              <TextField
                label="Max difference in extended window (%)"
                type="number"
                value={Math.round(consistency.extendedMaxDifference * 100)}
                onChange={(event) => patchConsistency({ extendedMaxDifference: Number(event.target.value) / 100 })}
              />
            </Box>
            <FormControlLabel
              sx={{ mt: 1 }}
              control={<Switch checked={consistency.enabled} onChange={(_, checked) => patchConsistency({ enabled: checked })} />}
              label="Hold same-route prices steady"
            />
          </Panel>

          <Panel title="Class multipliers">
            <Box sx={{ display: "grid", gap: 1 }}>
              {draft.classes.map((item) => (
                <Box key={item.id} sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 120px" }, gap: 1, alignItems: "center" }}>
                  <Typography>{item.label}</Typography>
                  <TextField size="small" type="number" label="×" value={item.multiplier} onChange={(event) => setDraft({ ...draft, classes: draft.classes.map((rate) => (rate.id === item.id ? { ...rate, multiplier: Number(event.target.value) } : rate)) })} />
                </Box>
              ))}
            </Box>
          </Panel>

          <Panel title="Distance bands (when mode is banded)">
            {draft.bands.map((band) => (
              <Box key={band.id} sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1.2fr 1fr 1fr auto" }, gap: 1, mb: 1 }}>
                <TextField size="small" label="Label" value={band.label} onChange={(event) => setDraft({ ...draft, bands: draft.bands.map((item) => (item.id === band.id ? { ...item, label: event.target.value } : item)) })} />
                <TextField size="small" label="Up to km" type="number" value={band.upToKm ?? ""} placeholder="Open" onChange={(event) => setDraft({ ...draft, bands: draft.bands.map((item) => (item.id === band.id ? { ...item, upToKm: event.target.value === "" ? null : Number(event.target.value) } : item)) })} />
                <TextField size="small" label="₦ / km" type="number" value={band.perKm} onChange={(event) => setDraft({ ...draft, bands: draft.bands.map((item) => (item.id === band.id ? { ...item, perKm: Number(event.target.value) } : item)) })} />
                {edit ? (
                  <IconButton aria-label="Remove band" onClick={() => setDraft({ ...draft, bands: draft.bands.filter((item) => item.id !== band.id) })}>
                    <DeleteOutlinedIcon />
                  </IconButton>
                ) : null}
              </Box>
            ))}
            {edit ? <Button startIcon={<AddIcon />} onClick={() => setDraft({ ...draft, bands: [...draft.bands, { id: uid("b"), label: "New band", upToKm: 20, perKm: 100 }] })}>Add band</Button> : null}
          </Panel>

          <Panel title="Stops & detours">
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>
              Mid-trip stop detours use driving distance from Google Routes, not straight-line.
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
              <TextField label="Max stops" type="number" value={ops.maxStops} onChange={(event) => patchOps({ maxStops: Number(event.target.value) })} />
              <TextField label="Minor detour (m)" type="number" value={ops.minorDetourMeters} onChange={(event) => patchOps({ minorDetourMeters: Number(event.target.value) })} />
              <TextField label="Significant above (m)" type="number" value={ops.moderateDetourMeters} onChange={(event) => patchOps({ moderateDetourMeters: Number(event.target.value) })} />
              <TextField label="Arrival geofence (m)" type="number" value={ops.arrivalGeofenceMeters} onChange={(event) => patchOps({ arrivalGeofenceMeters: Number(event.target.value) })} />
            </Box>
          </Panel>

          <Panel title="Waiting policy">
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
              <TextField label="Free waiting (min)" type="number" value={ops.freeWaitMinutes} onChange={(event) => patchOps({ freeWaitMinutes: Number(event.target.value) })} />
              <TextField label="Warning at minute" type="number" value={ops.waitWarningMinutes} onChange={(event) => patchOps({ waitWarningMinutes: Number(event.target.value) })} />
              <TextField label="Grace after free (min)" type="number" value={ops.waitGraceMinutes} onChange={(event) => patchOps({ waitGraceMinutes: Number(event.target.value) })} />
              {money("waitPerMinute", "Wait fee / minute (₦)")}
            </Box>
            <Box sx={{ display: "grid", gap: 0.5, mt: 1.5 }}>
              <FormControlLabel control={<Switch checked={ops.waitAppliesToPickup} onChange={(_, checked) => patchOps({ waitAppliesToPickup: checked })} />} label="Applies at pickup" />
              <FormControlLabel control={<Switch checked={ops.waitAppliesToStops} onChange={(_, checked) => patchOps({ waitAppliesToStops: checked })} />} label="Applies at additional stops" />
            </Box>
          </Panel>

          <Panel title="Traffic compensation (driver)">
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>
              Pays drivers for verified unexpected delay. Does not auto-debit riders unless enabled below.
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
              <TextField label="Min delay (min)" type="number" value={ops.trafficCompMinDelayMinutes} onChange={(event) => patchOps({ trafficCompMinDelayMinutes: Number(event.target.value) })} />
              <TextField label="₦ per minute" type="number" value={ops.trafficCompPerMinute} onChange={(event) => patchOps({ trafficCompPerMinute: Number(event.target.value) })} />
              <TextField label="Max per trip (₦)" type="number" value={ops.trafficCompMaxPerTrip} onChange={(event) => patchOps({ trafficCompMaxPerTrip: Number(event.target.value) })} />
            </Box>
            <FormControlLabel
              sx={{ mt: 1 }}
              control={<Switch checked={ops.chargePassengerForTraffic} onChange={(_, checked) => patchOps({ chargePassengerForTraffic: checked })} />}
              label="Also charge passenger for traffic (off by default)"
            />
          </Panel>
        </Box>

        <Box sx={{ p: 2.5, borderRadius: "8px", border: "1px solid", borderColor: "divider", bgcolor: "background.paper", position: { lg: "sticky" }, top: 84 }}>
          <Typography variant="h3">Quote check</Typography>
          <Typography color="text.secondary" sx={{ mt: 0.6, mb: 2 }}>
            Standard fare = B + (D × Rd) + (T × Rt), then night / holiday / demand (capped), minimum.
          </Typography>
          <Box sx={{ display: "grid", gap: 1.5 }}>
            <TextField label="Distance D (km)" type="number" value={km} onChange={(event) => setKm(Number(event.target.value))} />
            <TextField label="Minutes T" type="number" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} />
            <TextField select label="Class" value={classId} onChange={(event) => setClassId(event.target.value as typeof classId)}>
              {draft.classes.map((item) => (
                <MenuItem key={item.id} value={item.id}>
                  {item.label} · {item.multiplier}×
                </MenuItem>
              ))}
            </TextField>
            <Box sx={{ display: "grid", gap: 0.5 }}>
              <FormControlLabel control={<Switch checked={night} onChange={(_, checked) => setNight(checked)} />} label="Night rate" />
              <FormControlLabel control={<Switch checked={airport} onChange={(_, checked) => setAirport(checked)} />} label="Airport pickup" />
            </Box>
          </Box>
          <Box sx={{ mt: 2, display: "grid", gap: 0.5 }}>
            <Typography color="text.secondary">B {naira(quote.base)}</Typography>
            <Typography color="text.secondary">D×Rd {naira(quote.distance)}</Typography>
            <Typography color="text.secondary">T×Rt {naira(quote.time)}</Typography>
            <Typography color="text.secondary">Standard {naira(quote.standard)}</Typography>
            {quote.adjustments.map((item, index) => (
              <Typography key={`${item.label}-${index}`} color="text.secondary">
                {item.label}
                {item.amount != null ? ` ${naira(item.amount)}` : ""}
              </Typography>
            ))}
          </Box>
          <Typography variant="h2" sx={{ mt: 2 }}>
            {naira(fare)}
          </Typography>
          <Typography color="text.secondary">
            Total adjustment ×{quote.conditionalMultiplier.toFixed(2)}
            {quote.cappedByMax ? " (capped)" : ""} · driver take-home before fuel {naira(takeHome)} at {draft.commissionPercent}% commission.
          </Typography>
        </Box>
      </Box>
    </Box>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box sx={{ p: 2.5, borderRadius: "8px", border: "1px solid", borderColor: "divider", bgcolor: "background.paper" }}>
      <Typography variant="h3" sx={{ mb: 1.5 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}
