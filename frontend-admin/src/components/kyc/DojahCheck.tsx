"use client";

import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useState } from "react";
import { adminLogin, api, hasApi } from "@/lib/api";

export type StoredDojahDetails = {
  found?: boolean;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  gender?: string;
  birthdate?: string;
  checkedAt?: number;
  slipCheck?: {
    valid?: boolean | null;
    reason?: string;
    documentType?: string;
    documentNumberMasked?: string;
    error?: string;
    checkedAt?: number;
  } | null;
};

export type StoredDojah = {
  identityStatus?: string | null;
  maskedNin?: string | null;
  provider?: string | null;
  verifiedAt?: number | null;
  failureReason?: string | null;
  matchConfidence?: number | null;
  slipAttached?: boolean;
  consented?: boolean;
  dojah?: StoredDojahDetails | null;
};

type DojahResult = {
  found: boolean;
  status: string;
  masked: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  gender?: string;
  birthdate?: string;
  provider?: string;
  checkedAt: number;
  savedStatus?: string;
  failureReason?: string;
  dojah?: StoredDojahDetails;
};

function when(ts: number | null | undefined) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString();
}

function Line({ label, value }: { label: string; value?: string | number | null }) {
  const text = value == null || value === "" ? "—" : String(value);
  return (
    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, py: 0.6, borderBottom: "1px solid", borderColor: "divider" }}>
      <Typography sx={{ fontSize: 13, color: "text.secondary" }}>{label}</Typography>
      <Typography sx={{ fontSize: 13, fontWeight: 600, textAlign: "right" }}>{text}</Typography>
    </Box>
  );
}

/** Stored Dojah identity status plus live Dojah re-check / lookup for the admin desk. */
export function DojahCheck({
  stored,
  userId,
  onUpdated,
}: {
  stored: StoredDojah;
  userId?: string;
  onUpdated?: () => void;
}) {
  const [nin, setNin] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DojahResult | null>(null);
  const [rerunLoading, setRerunLoading] = useState(false);
  const [rerunError, setRerunError] = useState("");

  async function rerunCheck() {
    if (!userId) return;
    if (!hasApi()) {
      setRerunError("API URL is not configured.");
      return;
    }
    setRerunLoading(true);
    setRerunError("");
    setResult(null);
    try {
      const { token } = await adminLogin();
      const next = await api<DojahResult>("/admin/kyc/dojah-rerun", {
        method: "POST",
        token,
        body: JSON.stringify({ userId }),
      });
      setResult(next);
      onUpdated?.();
    } catch (err) {
      setRerunError(err instanceof Error ? err.message : "Could not re-run the Dojah check.");
    } finally {
      setRerunLoading(false);
    }
  }

  async function fetchStatus() {
    if (!/^\d{11}$/.test(nin)) {
      setError("Enter the 11-digit NIN from the NIN slip.");
      return;
    }
    if (!hasApi()) {
      setError("API URL is not configured.");
      return;
    }
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const { token } = await adminLogin();
      const next = await api<DojahResult>("/admin/kyc/dojah-status", {
        method: "POST",
        token,
        body: JSON.stringify({ nin }),
      });
      setResult(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not fetch Dojah status.");
    } finally {
      setLoading(false);
    }
  }

  const name = result
    ? [result.firstName, result.middleName, result.lastName].filter(Boolean).join(" ")
    : "";
  const savedDojah = stored.dojah;
  const savedName = savedDojah
    ? [savedDojah.firstName, savedDojah.middleName, savedDojah.lastName].filter(Boolean).join(" ")
    : "";

  return (
    <>
      <Typography sx={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, color: "text.secondary", mt: 1.5 }}>
        DOJAH STATUS
      </Typography>
      <Line label="Status" value={stored.identityStatus || null} />
      <Line label="Masked NIN" value={stored.maskedNin} />
      <Line label="Provider" value={stored.provider} />
      <Line
        label="Face match"
        value={typeof stored.matchConfidence === "number" ? `${Math.round(stored.matchConfidence)}%` : null}
      />
      <Line label="Slip attached" value={stored.slipAttached ? "Yes" : "No"} />
      <Line label="Consented" value={stored.consented ? "Yes" : "No"} />
      <Line label="Failure" value={stored.failureReason} />
      <Line label="Verified at" value={when(stored.verifiedAt)} />

      <Typography sx={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, color: "text.secondary", mt: 1.5 }}>
        DOJAH NIN DETAILS
      </Typography>
      {savedDojah ? (
        <>
          <Line label="Dojah result" value={savedDojah.found ? "Details found" : "No details found"} />
          <Line label="Name" value={savedName} />
          <Line label="Date of birth" value={savedDojah.birthdate} />
          <Line label="Gender" value={savedDojah.gender} />
          <Line label="Checked at" value={when(savedDojah.checkedAt ?? null)} />
          <Line
            label="Slip check"
            value={
              savedDojah.slipCheck
                ? savedDojah.slipCheck.valid === true
                  ? "Valid"
                  : savedDojah.slipCheck.valid === false
                    ? "Invalid"
                    : "Not checked"
                : null
            }
          />
          {savedDojah.slipCheck?.documentType ? (
            <Line label="Slip document type" value={savedDojah.slipCheck.documentType} />
          ) : null}
          {savedDojah.slipCheck?.documentNumberMasked ? (
            <Line label="Slip NIN" value={savedDojah.slipCheck.documentNumberMasked} />
          ) : null}
          {savedDojah.slipCheck?.reason ? (
            <Line label="Slip check reason" value={savedDojah.slipCheck.reason} />
          ) : null}
          {savedDojah.slipCheck?.error ? (
            <Line label="Slip check error" value={savedDojah.slipCheck.error} />
          ) : null}
        </>
      ) : (
        <Typography sx={{ fontSize: 12, color: "text.secondary", py: 0.6 }}>
          No Dojah details saved yet. Use "Re-run Dojah check" to fetch the holder details for this user.
        </Typography>
      )}

      <Box sx={{ display: "grid", gap: 1, mt: 1 }}>
        <Button
          variant="contained"
          onClick={() => void rerunCheck()}
          disabled={rerunLoading || loading || !userId}
        >
          {rerunLoading ? <CircularProgress size={16} color="inherit" /> : "Re-run Dojah check"}
        </Button>
        <Typography sx={{ fontSize: 12, color: "text.secondary" }}>
          Uses the NIN the user submitted in the app. Fetches the NIN holder details from Dojah and saves them for this user.
        </Typography>
        {rerunError ? (
          <Typography color="error" sx={{ fontSize: 13 }}>
            {rerunError}
          </Typography>
        ) : null}
        <TextField
          size="small"
          label="Customer NIN for Dojah lookup"
          value={nin}
          onChange={(event) => setNin(event.target.value.replace(/\D/g, "").slice(0, 11))}
          placeholder="11 digits"
          helperText="Read the NIN from the NIN slip photo. The NIN is not saved."
          error={Boolean(error) && !result}
        />
        <Button variant="outlined" onClick={() => void fetchStatus()} disabled={loading}>
          {loading ? <CircularProgress size={16} /> : "Lookup on Dojah"}
        </Button>
        {error ? (
          <Typography color="error" sx={{ fontSize: 13 }}>
            {error}
          </Typography>
        ) : null}
        {result ? (
          <Box sx={{ p: 1.2, borderRadius: "8px", border: "1px solid", borderColor: "divider" }}>
            <Typography sx={{ fontSize: 13, fontWeight: 700, color: result.found ? "#067647" : "#B42318" }}>
              {result.found ? "Dojah found this NIN" : "Dojah has no details for this NIN"}
            </Typography>
            {result.found ? (
              <>
                <Line label="Name" value={name} />
                <Line label="Date of birth" value={result.birthdate} />
                <Line label="Gender" value={result.gender} />
              </>
            ) : null}
            {result.savedStatus ? <Line label="Saved status" value={result.savedStatus} /> : null}
            <Line label="Masked NIN" value={result.masked} />
            <Line label="Checked at" value={when(result.checkedAt)} />
          </Box>
        ) : null}
      </Box>
    </>
  );
}
