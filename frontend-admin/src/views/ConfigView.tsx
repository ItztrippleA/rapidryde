"use client";

import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/ui/Chrome";
import { useEdit } from "@/components/access/Gate";
import { adminLogin, api, hasApi } from "@/lib/api";
import type { AppConfig } from "@/lib/types";
import { useAdminStore } from "@/store/useAdminStore";

type KycSettings = {
  mode: "auto" | "manual";
  autoVerify: boolean;
  dojahConfigured: boolean;
};

type KycWallet = {
  configured: boolean;
  balance: number | null;
  low: boolean;
  threshold: number;
  error?: string;
};

function money(value: number) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 2 }).format(value);
}

export function ConfigView() {
  const edit = useEdit();
  const saved = useAdminStore((state) => state.config);
  const setConfig = useAdminStore((state) => state.setConfig);
  const reset = useAdminStore((state) => state.reset);
  const hydrated = useAdminStore((state) => state.hasHydrated);
  const [draft, setDraft] = useState<AppConfig>(saved);
  const [copied, setCopied] = useState(false);
  const [kycSettings, setKycSettings] = useState<KycSettings | null>(null);
  const [kycWallet, setKycWallet] = useState<KycWallet | null>(null);
  const [kycWalletBusy, setKycWalletBusy] = useState(false);
  const [kycBusy, setKycBusy] = useState(false);
  const [kycError, setKycError] = useState("");

  useEffect(() => {
    if (hydrated && !copied) {
      setDraft(saved);
      setCopied(true);
    }
  }, [hydrated, copied, saved]);

  const toggle = (key: "abujaLive" | "lagosLive" | "ninRequired" | "stillPlay") => setDraft({ ...draft, [key]: !draft[key] });

  async function loadWallet() {
    if (!hasApi()) return;
    setKycWalletBusy(true);
    try {
      const { token } = await adminLogin();
      const next = await api<KycWallet>("/admin/kyc/wallet", { token });
      setKycWallet(next);
    } catch (err) {
      setKycWallet({
        configured: true,
        balance: null,
        low: false,
        threshold: 0,
        error: err instanceof Error ? err.message : "Could not read Dojah wallet balance.",
      });
    } finally {
      setKycWalletBusy(false);
    }
  }

  useEffect(() => {
    let live = true;
    async function load() {
      if (!hasApi()) {
        setKycError("API URL is not configured.");
        return;
      }
      setKycBusy(true);
      try {
        const { token } = await adminLogin();
        const next = await api<KycSettings>("/admin/kyc/settings", { token });
        if (live) setKycSettings(next);
      } catch (err) {
        if (live) setKycError(err instanceof Error ? err.message : "Could not load verification mode.");
      } finally {
        if (live) setKycBusy(false);
      }
      if (live) void loadWallet();
    }
    void load();
    return () => {
      live = false;
    };
  }, []);

  async function setKycMode(mode: "auto" | "manual") {
    if (!edit || kycBusy) return;
    if (!hasApi()) {
      setKycError("API URL is not configured.");
      return;
    }
    setKycBusy(true);
    setKycError("");
    try {
      const { token } = await adminLogin();
      const next = await api<KycSettings>("/admin/kyc/settings", {
        method: "POST",
        token,
        body: JSON.stringify({ mode }),
      });
      setKycSettings(next);
    } catch (err) {
      setKycError(err instanceof Error ? err.message : "Could not change verification mode.");
    } finally {
      setKycBusy(false);
    }
  }

  const autoOn = kycSettings?.mode === "auto";

  return (
    <Box>
      <PageHeader kicker="System" title="Configuration" lede="Settings the driver app and the customer app will read. Those apps are not built yet. Changes here are what they will start from." action={edit ? <Button variant="contained" onClick={() => setConfig(draft)}>Save configuration</Button> : null} />
      <Box sx={{ mb: 2 }}>
        <Panel title="NIN verification">
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2 }}>
            <Box>
              <Typography>Automatic NIN verification (Dojah)</Typography>
              <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                On: Dojah checks each NIN when the user submits it. Off: each NIN goes to manual review by the desk.
              </Typography>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              {kycBusy ? <CircularProgress size={16} /> : null}
              <Switch
                checked={autoOn}
                disabled={!edit || kycBusy || !kycSettings}
                onChange={() => void setKycMode(autoOn ? "manual" : "auto")}
              />
            </Box>
          </Box>
          {kycWallet?.low ? (
            <Alert severity="error" data-testid="dojah-low-balance-alert" sx={{ mt: 1.5, fontWeight: 600 }}>
              Low Dojah wallet balance: {money(kycWallet.balance ?? 0)}. The warning level is {money(kycWallet.threshold)}. Top up now. If the wallet runs out, new NIN checks go to manual review
              {autoOn ? " instead of Dojah auto verify." : "."}
            </Alert>
          ) : null}
          <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
            {kycSettings === null
              ? kycError || "Loading verification mode..."
              : autoOn
                ? kycSettings.dojahConfigured
                  ? "Auto verify is on. New NINs are checked with Dojah."
                  : "Auto is selected, but Dojah keys are missing on the server. New NINs go to manual review."
                : "Manual review is on. New NINs stay pending until the desk approves them."}
          </Typography>
          {kycError && kycSettings !== null ? <Typography color="error" sx={{ fontSize: 13 }}>{kycError}</Typography> : null}
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2, pt: 1, borderTop: "1px solid", borderColor: "divider" }}>
            <Box>
              <Typography sx={{ fontSize: 13, color: "text.secondary" }}>Dojah wallet balance</Typography>
              <Typography
                data-testid="dojah-wallet-balance"
                sx={{ fontSize: 15, fontWeight: 700, color: kycWallet?.low ? "#B42318" : kycWallet?.error ? "#B42318" : "text.primary" }}
              >
                {kycWallet === null
                  ? kycWalletBusy
                    ? "Loading..."
                    : "—"
                  : !kycWallet.configured
                    ? "Dojah keys are not configured."
                    : kycWallet.balance !== null
                      ? `${money(kycWallet.balance)}${kycWallet.low ? ` — low, top up below ${money(kycWallet.threshold)}` : ""}`
                      : kycWallet.error || "Balance unavailable."}
              </Typography>
            </Box>
            <Button size="small" color="inherit" onClick={() => void loadWallet()} disabled={kycWalletBusy || !hasApi()}>
              {kycWalletBusy ? <CircularProgress size={14} /> : "Refresh balance"}
            </Button>
          </Box>
        </Panel>
      </Box>
      <Box component="fieldset" disabled={!edit} sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" }, gap: 2, border: 0, p: 0, m: 0, minWidth: 0 }}>
        <Panel title="Shared">
          <Toggle label="Abuja is live" checked={draft.abujaLive} onChange={() => toggle("abujaLive")} />
          <Toggle label="Lagos is live" checked={draft.lagosLive} onChange={() => toggle("lagosLive")} />
          <Toggle label="NIN check required" checked={draft.ninRequired} onChange={() => toggle("ninRequired")} />
          <Toggle label="Still Play payments" checked={draft.stillPlay} onChange={() => toggle("stillPlay")} />
          <TextField label="Support email" value={draft.supportEmail} onChange={(event) => setDraft({ ...draft, supportEmail: event.target.value })} />
          <TextField label="Support phone" value={draft.supportPhone} onChange={(event) => setDraft({ ...draft, supportPhone: event.target.value })} />
          <TextField label="Search radius (km)" type="number" value={draft.searchRadiusKm} onChange={(event) => setDraft({ ...draft, searchRadiusKm: Number(event.target.value) })} />
          <TextField label="Offer window (seconds)" type="number" value={draft.offerWindowSec} onChange={(event) => setDraft({ ...draft, offerWindowSec: Number(event.target.value) })} />
        </Panel>
        <Box sx={{ display: "grid", gap: 2 }}>
          <Panel title="Driver app">
            <TextField label="Minimum version" value={draft.driver.minVersion} onChange={(event) => setDraft({ ...draft, driver: { ...draft.driver, minVersion: event.target.value } })} />
            <TextField label="Max hours online" type="number" value={draft.driver.maxOnlineHours} onChange={(event) => setDraft({ ...draft, driver: { ...draft.driver, maxOnlineHours: Number(event.target.value) } })} />
            <Toggle label="Vehicle papers required" checked={draft.driver.documentsRequired} onChange={() => setDraft({ ...draft, driver: { ...draft.driver, documentsRequired: !draft.driver.documentsRequired } })} />
            <Toggle label="Destination filter" checked={draft.driver.destinationFilter} onChange={() => setDraft({ ...draft, driver: { ...draft.driver, destinationFilter: !draft.driver.destinationFilter } })} />
            <Toggle label="Demand map" checked={draft.driver.demandMap} onChange={() => setDraft({ ...draft, driver: { ...draft.driver, demandMap: !draft.driver.demandMap } })} />
          </Panel>
          <Panel title="Customer app">
            <TextField label="Minimum version" value={draft.customer.minVersion} onChange={(event) => setDraft({ ...draft, customer: { ...draft.customer, minVersion: event.target.value } })} />
            <TextField label="Stops on a trip" type="number" value={draft.customer.maxStops} onChange={(event) => setDraft({ ...draft, customer: { ...draft.customer, maxStops: Number(event.target.value) } })} />
            <TextField label="Schedule ahead (hours)" type="number" value={draft.customer.scheduleAheadHours} onChange={(event) => setDraft({ ...draft, customer: { ...draft.customer, scheduleAheadHours: Number(event.target.value) } })} />
            <Toggle label="Your price" checked={draft.customer.yourPrice} onChange={() => setDraft({ ...draft, customer: { ...draft.customer, yourPrice: !draft.customer.yourPrice } })} />
            <Toggle label="Share trip" checked={draft.customer.shareTrip} onChange={() => setDraft({ ...draft, customer: { ...draft.customer, shareTrip: !draft.customer.shareTrip } })} />
            <Toggle label="SOS" checked={draft.customer.sos} onChange={() => setDraft({ ...draft, customer: { ...draft.customer, sos: !draft.customer.sos } })} />
            <Toggle label="Quiet ride" checked={draft.customer.quietRide} onChange={() => setDraft({ ...draft, customer: { ...draft.customer, quietRide: !draft.customer.quietRide } })} />
          </Panel>
        </Box>
      </Box>
      <Box sx={{ mt: 3 }}>
        {edit ? <Button color="inherit" onClick={() => { reset(); setDraft(useAdminStore.getState().config); }}>Restore sample data</Button> : null}
      </Box>
    </Box>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box sx={{ p: 2.5, borderRadius: "8px", border: "1px solid", borderColor: "divider", bgcolor: "background.paper", display: "grid", gap: 1.4 }}>
      <Typography variant="h3">{title}</Typography>
      {children}
    </Box>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2 }}>
      <Typography>{label}</Typography>
      <Switch checked={checked} onChange={onChange} />
    </Box>
  );
}
