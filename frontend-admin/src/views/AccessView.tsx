"use client";

import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import MenuItem from "@mui/material/MenuItem";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useEffect, useState } from "react";
import { useEdit } from "@/components/access/Gate";
import { Confirm, Editor, PageHeader, Pill } from "@/components/ui/Chrome";
import { grants, roleLabel, roleSummary, sectionLabel, sections } from "@/lib/access";
import {
  adminLogin,
  apiErrorMessage,
  createAdminInvite,
  hasApi,
  listAdminInvites,
  deleteAdminStaff,
  listAdminStaff,
  revokeAdminInvite,
  type AdminInviteInfo,
  type OperatorAccount,
} from "@/lib/api";
import { uid } from "@/lib/format";
import type { Staff, StaffRole } from "@/lib/types";
import { useAdminStore } from "@/store/useAdminStore";

const roles: StaffRole[] = ["owner", "operations", "support", "finance", "viewer"];

function inviteLink(token: string) {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/invite/${token}`;
}

function shortDate(value: number) {
  return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function AccessView() {
  const staff = useAdminStore((state) => state.staff);
  const saveStaff = useAdminStore((state) => state.saveStaff);
  const removeStaff = useAdminStore((state) => state.removeStaff);
  const edit = useEdit();
  const [draft, setDraft] = useState<Staff | null>(null);
  const [creating, setCreating] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteDraft, setInviteDraft] = useState<{ email: string; name: string; role: StaffRole }>({ email: "", name: "", role: "viewer" });
  const [inviteError, setInviteError] = useState("");
  const [createdLink, setCreatedLink] = useState("");
  const [invites, setInvites] = useState<AdminInviteInfo[]>([]);
  const [operators, setOperators] = useState<OperatorAccount[]>([]);
  const [deleteOperatorId, setDeleteOperatorId] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const [revokeToken, setRevokeToken] = useState<string | null>(null);
  const localStaff = staff.filter((member) => member.password.length > 0);
  const owners = localStaff.filter((member) => member.role === "owner" && member.status === "active");
  const pendingInvites = invites.filter((invite) => invite.status === "pending");

  const refresh = async () => {
    if (!hasApi()) return;
    try {
      const { token } = await adminLogin();
      const [inviteRows, operatorRows] = await Promise.all([listAdminInvites(token), listAdminStaff(token)]);
      setInvites(inviteRows);
      setOperators(operatorRows);
    } catch {
      // The lists stay empty when the API is unreachable.
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((value) => (value === key ? "" : value)), 1500);
    } catch {
      setCopied("");
    }
  };

  const sendInvite = async () => {
    setInviteError("");
    const email = inviteDraft.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setInviteError("Enter a valid email address.");
      return;
    }
    try {
      const { token } = await adminLogin();
      const created = await createAdminInvite(token, {
        email,
        name: inviteDraft.name.trim() || undefined,
        role: inviteDraft.role,
      });
      setInvites((list) => [created, ...list.filter((item) => item.token !== created.token)]);
      setCreatedLink(inviteLink(created.token));
      setInviteDraft({ email: "", name: "", role: "viewer" });
      setInviteOpen(false);
    } catch (err) {
      setInviteError(apiErrorMessage(err, "Could not create the invite link."));
    }
  };

  const doRevoke = async () => {
    const tokenToRevoke = revokeToken;
    setRevokeToken(null);
    if (!tokenToRevoke) return;
    try {
      const { token } = await adminLogin();
      await revokeAdminInvite(token, tokenToRevoke);
      setInvites((list) => list.filter((item) => item.token !== tokenToRevoke));
      if (createdLink.endsWith(`/invite/${tokenToRevoke}`)) setCreatedLink("");
    } catch {
      // Keep the row when the request fails.
    }
  };

  const doDeleteOperator = async () => {
    const id = deleteOperatorId;
    setDeleteOperatorId(null);
    if (!id) return;
    try {
      const { token } = await adminLogin();
      await deleteAdminStaff(token, id);
      setOperators((list) => list.filter((item) => item.id !== id));
    } catch (err) {
      // Surface the error through the invite error slot.
      setInviteError(apiErrorMessage(err, "Could not delete the operator."));
    }
  };

  return (
    <Box>
      <PageHeader
        kicker="System"
        title="Access"
        lede="Five roles. Owners open every desk. Operations runs the city. Support handles people and trips. Finance owns price, plans, and promos. Viewers can look, not change."
        action={edit ? (
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
            <Button variant="contained" onClick={() => { setInviteError(""); setInviteDraft({ email: "", name: "", role: "viewer" }); setInviteOpen(true); }} disabled={!hasApi()}>Invite operator</Button>
            <Button variant="outlined" onClick={() => { setCreating(true); setDraft({ id: uid("st"), name: "", email: "", password: "", role: "viewer", status: "active" }); }}>Add operator</Button>
          </Box>
        ) : null}
      />

      {createdLink ? (
        <Box sx={{ mb: 3, p: 2, border: "1px solid", borderColor: "primary.main", borderRadius: "8px", bgcolor: "background.paper", display: "grid", gap: 1 }}>
          <Typography sx={{ fontWeight: 650 }}>Invite link ready</Typography>
          <Typography color="text.secondary" sx={{ fontSize: 13 }}>Send this link to the operator. It works once and expires in 7 days.</Typography>
          <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
            <TextField size="small" value={createdLink} slotProps={{ input: { readOnly: true } }} sx={{ flex: 1, minWidth: 240, "& input": { fontFamily: "monospace", fontSize: 12 } }} />
            <Button variant="contained" onClick={() => void copy(createdLink, "created")}>{copied === "created" ? "Copied" : "Copy link"}</Button>
          </Box>
        </Box>
      ) : null}

      <Typography variant="h3" sx={{ mb: 1 }}>Invited operators</Typography>
      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper", mb: 3 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Operator</TableCell>
              <TableCell>Role</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Sign in</TableCell>
              {edit ? <TableCell /> : null}
            </TableRow>
          </TableHead>
          <TableBody>
            {operators.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4}>
                  <Typography color="text.secondary" sx={{ fontSize: 13 }}>No invited operators yet. Create a link above.</Typography>
                </TableCell>
              </TableRow>
            ) : operators.map((member) => (
              <TableRow key={member.id} hover>
                <TableCell>
                  <Box sx={{ fontWeight: 650 }}>{member.name}</Box>
                  <Box sx={{ color: "text.secondary", fontSize: 13 }}>{member.email}</Box>
                </TableCell>
                <TableCell>{roleLabel[member.role]}</TableCell>
                <TableCell><Pill tone={member.status === "active" ? "ok" : "hot"}>{member.status}</Pill></TableCell>
                <TableCell><Typography color="text.secondary" sx={{ fontSize: 13 }}>Email and their own password</Typography></TableCell>
                {edit ? (
                  <TableCell align="right">
                    <Button size="small" color="error" onClick={() => setDeleteOperatorId(member.id)}>Delete</Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>

      <Typography variant="h3" sx={{ mb: 1 }}>Pending invites</Typography>
      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper", mb: 3 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Email</TableCell>
              <TableCell>Role</TableCell>
              <TableCell>Expires</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {pendingInvites.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4}>
                  <Typography color="text.secondary" sx={{ fontSize: 13 }}>No pending invites.</Typography>
                </TableCell>
              </TableRow>
            ) : pendingInvites.map((invite) => (
              <TableRow key={invite.token} hover>
                <TableCell>
                  <Box sx={{ fontWeight: 650 }}>{invite.name || invite.email}</Box>
                  {invite.name ? <Box sx={{ color: "text.secondary", fontSize: 13 }}>{invite.email}</Box> : null}
                </TableCell>
                <TableCell>{roleLabel[invite.role]}</TableCell>
                <TableCell>{shortDate(invite.expiresAt)}</TableCell>
                <TableCell align="right">
                  <Button size="small" onClick={() => void copy(inviteLink(invite.token), invite.token)}>{copied === invite.token ? "Copied" : "Copy link"}</Button>
                  {edit ? <Button size="small" color="error" onClick={() => setRevokeToken(invite.token)}>Revoke</Button> : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>

      <Typography variant="h3" sx={{ mb: 1 }}>Console accounts</Typography>
      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper", mb: 3 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Operator</TableCell>
              <TableCell>Role</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Reach</TableCell>
              {edit ? <TableCell /> : null}
            </TableRow>
          </TableHead>
          <TableBody>
            {localStaff.map((member) => (
              <TableRow key={member.id} hover>
                <TableCell>
                  <Box sx={{ fontWeight: 650 }}>{member.name}</Box>
                  <Box sx={{ color: "text.secondary", fontSize: 13 }}>{member.email}</Box>
                </TableCell>
                <TableCell>{roleLabel[member.role]}</TableCell>
                <TableCell><Pill tone={member.status === "active" ? "ok" : "hot"}>{member.status}</Pill></TableCell>
                <TableCell>{roleSummary(member.role)}</TableCell>
                {edit ? (
                  <TableCell align="right">
                    <Button size="small" onClick={() => { setCreating(false); setDraft({ ...member }); }}>Edit</Button>
                    <Button size="small" color="error" disabled={member.role === "owner" && owners.length < 2} onClick={() => setRemoveId(member.id)}>Remove</Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>

      <Typography variant="h3" sx={{ mb: 1 }}>What each role can do</Typography>
      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper" }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Desk</TableCell>
              {roles.map((role) => <TableCell key={role}>{roleLabel[role]}</TableCell>)}
            </TableRow>
          </TableHead>
          <TableBody>
            {sections.map((section) => (
              <TableRow key={section}>
                <TableCell sx={{ fontWeight: 600 }}>{sectionLabel[section]}</TableCell>
                {roles.map((role) => {
                  const grant = grants[role];
                  const level = grant.edit.includes(section) ? "Edit" : grant.view.includes(section) ? "View" : "—";
                  return <TableCell key={role}><Pill tone={level === "Edit" ? "ok" : level === "View" ? "warn" : "off"}>{level}</Pill></TableCell>;
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>

      <Editor
        open={inviteOpen}
        title="Invite operator"
        saveLabel="Create link"
        onClose={() => setInviteOpen(false)}
        onSave={() => void sendInvite()}
      >
        {inviteError ? <Typography color="error" sx={{ fontSize: 13 }}>{inviteError}</Typography> : null}
        <TextField label="Name (optional)" value={inviteDraft.name} onChange={(event) => setInviteDraft({ ...inviteDraft, name: event.target.value })} />
        <TextField label="Email" type="email" value={inviteDraft.email} onChange={(event) => setInviteDraft({ ...inviteDraft, email: event.target.value })} helperText="The operator uses this email to sign in." />
        <TextField select label="Role" value={inviteDraft.role} onChange={(event) => setInviteDraft({ ...inviteDraft, role: event.target.value as StaffRole })}>
          {roles.map((role) => <MenuItem key={role} value={role}>{roleLabel[role]}</MenuItem>)}
        </TextField>
        <Typography color="text.secondary" sx={{ fontSize: 13 }}>The link lets the operator set their own password. It works once and expires in 7 days.</Typography>
      </Editor>

      <Editor
        open={Boolean(draft)}
        title={creating ? "New operator" : "Edit operator"}
        onClose={() => setDraft(null)}
        onSave={() => {
          if (!draft || !draft.name.trim() || !draft.email.trim() || draft.password.trim().length < 4) return;
          if (!creating && draft.role !== "owner" && owners.length < 2 && staff.find((member) => member.id === draft.id)?.role === "owner") return;
          saveStaff({ ...draft, name: draft.name.trim(), email: draft.email.trim(), password: draft.password.trim() }, creating);
          setDraft(null);
        }}
      >
        {draft ? (
          <>
            <TextField label="Name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            <TextField label="Email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} />
            <TextField label="Password" type="password" value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} helperText="At least 4 characters. This is what they type on the sign-in page." />
            <TextField select label="Role" value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as StaffRole })}>
              {roles.map((role) => <MenuItem key={role} value={role}>{roleLabel[role]}</MenuItem>)}
            </TextField>
            <TextField select label="Status" value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as Staff["status"] })}>
              <MenuItem value="active">Active</MenuItem>
              <MenuItem value="suspended">Suspended</MenuItem>
            </TextField>
          </>
        ) : null}
      </Editor>
      <Confirm open={Boolean(removeId)} title="Remove this operator?" body="They lose the console. The last active owner cannot be removed." onClose={() => setRemoveId(null)} onConfirm={() => { if (removeId) removeStaff(removeId); setRemoveId(null); }} />
      <Confirm open={Boolean(revokeToken)} title="Revoke this invite link?" body="The link stops working. You can create a new one later." confirmLabel="Revoke" onClose={() => setRevokeToken(null)} onConfirm={() => void doRevoke()} />
      <Confirm open={Boolean(deleteOperatorId)} title="Delete this operator?" body="They lose the console and cannot sign in again." confirmLabel="Delete" onClose={() => setDeleteOperatorId(null)} onConfirm={() => void doDeleteOperator()} />
    </Box>
  );
}
