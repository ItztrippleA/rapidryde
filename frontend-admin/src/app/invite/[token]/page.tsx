"use client";

import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Mark } from "@/components/brand/Mark";
import { roleLabel } from "@/lib/access";
import {
  acceptAdminInvite,
  apiErrorMessage,
  checkAdminInvite,
  setStoredAdminToken,
  staffLogin,
  type InviteCheck,
} from "@/lib/api";
import { useAdminStore } from "@/store/useAdminStore";
import { useUiStore } from "@/store/useUiStore";

export default function InvitePage() {
  const params = useParams<{ token: string | string[] }>();
  const rawToken = params?.token;
  const inviteToken = Array.isArray(rawToken) ? rawToken[0] : rawToken || "";
  const router = useRouter();
  const saveStaff = useAdminStore((state) => state.saveStaff);
  const staff = useAdminStore((state) => state.staff);
  const setStaffId = useUiStore((state) => state.setStaffId);

  const [info, setInfo] = useState<InviteCheck | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    if (!inviteToken) {
      setLoadError("This invite link is not valid.");
      setLoading(false);
      return;
    }
    checkAdminInvite(inviteToken)
      .then((result) => {
        if (!active) return;
        setInfo(result);
        setName(result.name || "");
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(apiErrorMessage(err, "This invite link is not valid."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [inviteToken]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!info) return;
    if (name.trim().length < 2) {
      setError("Enter your full name.");
      return;
    }
    if (password.length < 8) {
      setError("Use a password with at least 8 characters.");
      return;
    }
    setBusy(true);
    try {
      await acceptAdminInvite(inviteToken, { name: name.trim(), password });
      const session = await staffLogin(info.email, password);
      const existing = staff.find((member) => member.id === session.staff.id);
      saveStaff(
        {
          id: session.staff.id,
          name: session.staff.name,
          email: session.staff.email,
          password: existing?.password || "",
          role: session.staff.role,
          status: session.staff.status,
        },
        !existing,
      );
      setStoredAdminToken(session.token);
      setStaffId(session.staff.id);
      router.replace("/");
    } catch (err) {
      setError(apiErrorMessage(err, "Could not accept the invite. Try again."));
      setBusy(false);
    }
  };

  const unusable =
    info && info.status === "accepted"
      ? "This invite link was already used. Sign in with your email and password."
      : info && info.status === "expired"
        ? "This invite link has expired. Ask an owner for a new link."
        : "";

  return (
    <Box sx={{ minHeight: "100vh", display: "grid", placeItems: "center", px: 2, py: 4, bgcolor: "background.default", position: "relative" }}>
      <Box aria-hidden sx={{ position: "absolute", top: 0, left: 0, right: 0, height: 3, background: "linear-gradient(90deg, #D6F25C 0%, #FF6A00 52%, #E2B657 100%)" }} />
      <Box sx={{ width: "100%", maxWidth: 440, p: { xs: 2.5, sm: 3 }, borderRadius: "8px", border: "1px solid", borderColor: "divider", bgcolor: "background.paper" }}>
        <Mark height={36} />
        <Typography variant="h1" sx={{ mt: 2 }}>Operator invite</Typography>
        {loading ? (
          <Typography color="text.secondary" sx={{ mt: 1.5, fontSize: 14 }}>Checking this invite link...</Typography>
        ) : loadError ? (
          <>
            <Typography color="error" sx={{ mt: 1.5, fontSize: 14 }}>{loadError}</Typography>
            <Button sx={{ mt: 2 }} variant="outlined" onClick={() => router.replace("/")}>Go to sign in</Button>
          </>
        ) : !info ? null : unusable ? (
          <>
            <Typography color="text.secondary" sx={{ mt: 1.5, fontSize: 14 }}>{unusable}</Typography>
            <Button sx={{ mt: 2 }} variant="outlined" onClick={() => router.replace("/")}>Go to sign in</Button>
          </>
        ) : (
          <Box component="form" onSubmit={submit} sx={{ display: "grid", gap: 1.5, mt: 1.5 }}>
            <Typography color="text.secondary" sx={{ fontSize: 14 }}>
              You were invited as <strong>{roleLabel[info.role]}</strong> with {info.email}. Create your password to open the console.
            </Typography>
            <TextField label="Full name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" />
            <TextField label="Password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" helperText="At least 8 characters." />
            {error ? <Typography color="error" sx={{ fontSize: 13 }}>{error}</Typography> : null}
            <Button type="submit" variant="contained" size="large" disabled={busy}>{busy ? "Creating your account..." : "Accept invite and sign in"}</Button>
          </Box>
        )}
      </Box>
    </Box>
  );
}
