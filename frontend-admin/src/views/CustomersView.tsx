"use client";

import ChatOutlinedIcon from "@mui/icons-material/ChatOutlined";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import IconButton from "@mui/material/IconButton";
import RefreshOutlinedIcon from "@mui/icons-material/RefreshOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import MenuItem from "@mui/material/MenuItem";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useEdit, useSession } from "@/components/access/Gate";
import { DojahCheck, type StoredDojahDetails } from "@/components/kyc/DojahCheck";
import { Confirm, Editor, PageHeader, Pill } from "@/components/ui/Chrome";
import { adminLogin, api, hasApi } from "@/lib/api";
import { cityLabel, naira, titleCase } from "@/lib/format";
import { labelOf, RideDetailDialog, type SessionRow, whenOf } from "@/views/RidesView";

type CustomerRow = {
  id: string;
  code: string | null;
  name: string;
  phone: string;
  email: string;
  city: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  dob?: string;
  gender?: string;
  address?: string;
  state?: string;
  lga?: string;
  ninStatus: string;
  identityStatus?: string;
  maskedNin?: string | null;
  slipUrl?: string | null;
  provider?: string | null;
  verifiedAt?: number | null;
  failureReason?: string | null;
  matchConfidence?: number | null;
  slipAttached?: boolean;
  consented?: boolean;
  dojah?: StoredDojahDetails | null;
  status: string;
  rating: number;
  trips: number;
  wallet: number;
  rideSpend: number;
  joined: string;
};

function accountTone(status: string): "ok" | "warn" | "hot" | "off" {
  if (status === "active" || status === "approved") return "ok";
  if (status === "pending" || status === "under_review") return "warn";
  if (status === "suspended" || status === "closed" || status === "rejected") return "hot";
  return "off";
}

function ninTone(status: string): "ok" | "warn" | "hot" | "off" {
  if (status === "verified" || status === "approved") return "ok";
  if (status === "failed" || status === "rejected") return "hot";
  if (status === "pending") return "warn";
  return "off";
}

function placeLabel(city: string) {
  if (city === "abuja" || city === "lagos") return cityLabel(city);
  return titleCase(city || "—");
}

function Section({ children }: { children: string }) {
  return (
    <Typography sx={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, color: "text.secondary", mt: 1 }}>
      {children}
    </Typography>
  );
}

function DetailLine({ label, value }: { label: string; value?: string | number | null }) {
  const text = value == null || value === "" ? "—" : String(value);
  return (
    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, py: 0.6, borderBottom: "1px solid", borderColor: "divider" }}>
      <Typography sx={{ fontSize: 13, color: "text.secondary" }}>{label}</Typography>
      <Typography sx={{ fontSize: 13, fontWeight: 600, textAlign: "right" }}>{text}</Typography>
    </Box>
  );
}

export function CustomersView() {
  const router = useRouter();
  const edit = useEdit();
  const { canView } = useSession();
  const canChat = canView("support");
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [loading, setLoading] = useState(hasApi());
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [ninFilter, setNinFilter] = useState("all");
  const [selected, setSelected] = useState<CustomerRow | null>(null);
  const [customerRides, setCustomerRides] = useState<SessionRow[]>([]);
  const [ridesLoading, setRidesLoading] = useState(false);
  const [rideDetail, setRideDetail] = useState<SessionRow | null>(null);
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);
  const [draft, setDraft] = useState<CustomerRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [unapproveId, setUnapproveId] = useState<string | null>(null);
  const [unapproving, setUnapproving] = useState(false);

  const openChat = useCallback(
    async (customer: CustomerRow) => {
      if (!canChat || !hasApi()) return;
      setOpeningChatId(customer.id);
      setError("");
      try {
        const { token } = await adminLogin();
        const thread = await api<{ id: string }>("/admin/support/open", {
          method: "POST",
          token,
          body: JSON.stringify({
            party: "customer",
            partyId: customer.id,
            subject: `Chat with ${customer.name}`,
          }),
        });
        router.push(`/support?thread=${encodeURIComponent(thread.id)}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not open chat.");
      } finally {
        setOpeningChatId(null);
      }
    },
    [canChat, router],
  );

  const openCustomer = useCallback(async (row: CustomerRow) => {
    setSelected(row);
    setCustomerRides([]);
    setRideDetail(null);
    if (!hasApi()) return;
    setRidesLoading(true);
    try {
      const { token } = await adminLogin();
      const rides = await api<SessionRow[]>(
        `/rides?customerId=${encodeURIComponent(row.id)}&limit=50`,
        { token },
      );
      setCustomerRides(rides);
    } catch {
      setCustomerRides([]);
    } finally {
      setRidesLoading(false);
    }
  }, []);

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
      const remote = await api<CustomerRow[]>("/admin/customers?limit=300", { token });
      setRows(remote);
      setSelected((current) =>
        current ? remote.find((row) => row.id === current.id) ?? null : current,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load customers.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((customer) => {
      if (statusFilter !== "all" && customer.status !== statusFilter) return false;
      if (ninFilter !== "all" && customer.ninStatus !== ninFilter) return false;
      if (!q) return true;
      return `${customer.name} ${customer.phone} ${customer.email} ${customer.code || ""} ${customer.city} ${customer.maskedNin || ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [rows, query, statusFilter, ninFilter]);

  const walletTotal = rows.reduce((sum, customer) => sum + (customer.wallet || 0), 0);
  const spendTotal = rows.reduce((sum, customer) => sum + (customer.rideSpend || 0), 0);

  function replaceRow(next: CustomerRow) {
    setRows((current) => current.map((row) => (row.id === next.id ? next : row)));
    setSelected((current) => (current && current.id === next.id ? next : current));
  }

  async function saveCustomer() {
    if (!draft || !edit) return;
    setSaving(true);
    setError("");
    try {
      const { token } = await adminLogin();
      const next = await api<CustomerRow>(`/admin/customers/${draft.id}`, {
        method: "PUT",
        token,
        body: JSON.stringify({
          firstName: draft.firstName,
          middleName: draft.middleName,
          lastName: draft.lastName,
          email: draft.email,
          phone: draft.phone,
          city: draft.city,
          state: draft.state,
          lga: draft.lga,
          address: draft.address,
          dob: draft.dob,
          gender: draft.gender,
          status: draft.status,
          identityStatus: draft.identityStatus,
          maskedNin: draft.maskedNin,
        }),
      });
      replaceRow(next);
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save customer.");
    } finally {
      setSaving(false);
    }
  }

  async function updateCustomer(customer: CustomerRow, body: Record<string, unknown>) {
    if (!edit) return;
    setUpdating(true);
    setError("");
    try {
      const { token } = await adminLogin();
      const next = await api<CustomerRow>(`/admin/customers/${customer.id}`, {
        method: "PUT",
        token,
        body: JSON.stringify(body),
      });
      replaceRow(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update customer.");
    } finally {
      setUpdating(false);
    }
  }

  async function confirmDeleteCustomer() {
    if (!removeId) return;
    setRemoving(true);
    setError("");
    try {
      const { token } = await adminLogin();
      await api(`/admin/customers/${removeId}`, { method: "DELETE", token });
      setRows((current) => current.filter((row) => row.id !== removeId));
      setSelected((current) => (current && current.id === removeId ? null : current));
      setRemoveId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete customer.");
    } finally {
      setRemoving(false);
    }
  }

  async function confirmUnapproveCustomer() {
    if (!unapproveId || !edit) return;
    setUnapproving(true);
    setError("");
    try {
      const { token } = await adminLogin();
      const next = await api<CustomerRow>(`/admin/customers/${unapproveId}/unapprove`, {
        method: "POST",
        token,
      });
      replaceRow(next);
      setUnapproveId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not unapprove customer.");
    } finally {
      setUnapproving(false);
    }
  }

  const patchDraft = (partial: Partial<CustomerRow>) =>
    setDraft((current) => (current ? { ...current, ...partial } : current));

  return (
    <Box>
      <PageHeader
        kicker="People"
        title="Customers"
        lede="Review every customer account: personal details, NIN check, status, and ride history. Open a row to review or edit."
        action={
          <Button startIcon={<RefreshOutlinedIcon />} onClick={() => void load()} disabled={loading}>
            Refresh
          </Button>
        }
      />
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5, mb: 2 }}>
        <Box sx={{ p: 2, borderRadius: "8px", border: "1px solid", borderColor: "divider", bgcolor: "background.paper" }}>
          <Typography sx={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "text.secondary" }}>
            Accounts
          </Typography>
          <Typography variant="h2" sx={{ mt: 0.6 }}>
            {rows.length}
          </Typography>
          <Typography color="text.secondary" sx={{ fontSize: 13 }}>
            {rows.filter((row) => row.status === "active").length} active
          </Typography>
        </Box>
        <Box sx={{ p: 2, borderRadius: "8px", border: "1px solid", borderColor: "divider", bgcolor: "background.paper" }}>
          <Typography sx={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "text.secondary" }}>
            Wallets / spend
          </Typography>
          <Typography variant="h2" sx={{ mt: 0.6 }}>
            {naira(walletTotal)}
          </Typography>
          <Typography color="text.secondary" sx={{ fontSize: 13 }}>
            Ride spend tracked {naira(spendTotal)}
          </Typography>
        </Box>
      </Box>
      <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap", mb: 2 }}>
        <TextField
          size="small"
          label="Search customers"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          sx={{ width: { xs: "100%", sm: 320 } }}
        />
        <TextField
          select
          size="small"
          label="Account"
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value)}
          sx={{ minWidth: 170 }}
        >
          <MenuItem value="all">All</MenuItem>
          <MenuItem value="active">Active</MenuItem>
          <MenuItem value="pending">Pending</MenuItem>
          <MenuItem value="suspended">Suspended</MenuItem>
          <MenuItem value="closed">Closed</MenuItem>
        </TextField>
        <TextField
          select
          size="small"
          label="NIN"
          value={ninFilter}
          onChange={(event) => setNinFilter(event.target.value)}
          sx={{ minWidth: 170 }}
        >
          <MenuItem value="all">All</MenuItem>
          <MenuItem value="verified">Verified</MenuItem>
          <MenuItem value="pending">Pending</MenuItem>
          <MenuItem value="failed">Failed</MenuItem>
        </TextField>
      </Box>
      {error ? (
        <Typography color="error" sx={{ mb: 1.5, fontSize: 13 }}>
          {error}
        </Typography>
      ) : null}
      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper" }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Customer</TableCell>
              <TableCell>City</TableCell>
              <TableCell>NIN</TableCell>
              <TableCell>Account</TableCell>
              <TableCell>Wallet</TableCell>
              <TableCell>Trips</TableCell>
              <TableCell>Joined</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={8}>Loading customers…</TableCell>
              </TableRow>
            ) : filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8}>No customers yet.</TableCell>
              </TableRow>
            ) : (
              filtered.map((customer) => (
                <TableRow
                  key={customer.id}
                  hover
                  selected={selected?.id === customer.id}
                  onClick={() => void openCustomer(customer)}
                  sx={{ cursor: "pointer" }}
                >
                  <TableCell>
                    <Box sx={{ fontWeight: 700 }}>{customer.name}</Box>
                    <Box sx={{ color: "text.secondary", fontSize: 13 }}>
                      {customer.code || customer.id} · {customer.phone}
                      {customer.email ? ` · ${customer.email}` : ""}
                    </Box>
                  </TableCell>
                  <TableCell>{placeLabel(customer.city)}</TableCell>
                  <TableCell>
                    <Pill tone={ninTone(customer.ninStatus)}>
                      {customer.identityStatus || customer.ninStatus}
                    </Pill>
                    {customer.maskedNin ? (
                      <Box sx={{ color: "text.secondary", fontSize: 12, mt: 0.4 }}>{customer.maskedNin}</Box>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Pill tone={accountTone(customer.status)}>{titleCase(customer.status)}</Pill>
                  </TableCell>
                  <TableCell>{naira(customer.wallet || 0)}</TableCell>
                  <TableCell>{customer.trips}</TableCell>
                  <TableCell>{customer.joined}</TableCell>
                  <TableCell align="right" onClick={(event) => event.stopPropagation()}>
                    <Button size="small" onClick={() => void openCustomer(customer)}>
                      Review
                    </Button>
                    {edit ? (
                      <IconButton
                        aria-label={`Delete ${customer.name}`}
                        size="small"
                        color="error"
                        onClick={() => setRemoveId(customer.id)}
                      >
                        <DeleteOutlinedIcon fontSize="small" />
                      </IconButton>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Box>

      <Editor
        open={Boolean(selected)}
        title={selected ? `Review · ${selected.name}` : "Review"}
        saveLabel="Close"
        onClose={() => {
          setSelected(null);
          setCustomerRides([]);
          setRideDetail(null);
        }}
        onSave={() => {
          setSelected(null);
          setCustomerRides([]);
          setRideDetail(null);
        }}
      >
        {selected ? (
          <>
            <Box sx={{ display: "flex", gap: 0.6, flexWrap: "wrap" }}>
              <Pill tone={accountTone(selected.status)}>{titleCase(selected.status)}</Pill>
              <Pill tone={ninTone(selected.ninStatus)}>
                NIN {selected.identityStatus || selected.ninStatus}
              </Pill>
            </Box>

            <Section>PERSONAL</Section>
            <DetailLine label="Code" value={selected.code} />
            <DetailLine label="Name" value={selected.name} />
            <DetailLine label="Phone" value={selected.phone} />
            <DetailLine label="Email" value={selected.email} />
            <DetailLine label="DOB" value={selected.dob} />
            <DetailLine label="Gender" value={selected.gender} />
            <DetailLine label="Address" value={selected.address} />
            <DetailLine label="State / LGA" value={[selected.state, selected.lga].filter(Boolean).join(" · ")} />
            <DetailLine label="City" value={placeLabel(selected.city)} />
            <DetailLine label="Joined" value={selected.joined} />

            <Section>IDENTITY</Section>
            {edit ? (
              <ImageField
                label="NIN slip photo"
                url={selected.slipUrl || ""}
                onChange={(url) => void updateCustomer(selected, { slipUrl: url })}
              />
            ) : (
              <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, py: 0.6, borderBottom: "1px solid", borderColor: "divider" }}>
                <Typography sx={{ fontSize: 13, color: "text.secondary" }}>NIN photo</Typography>
                {selected.slipUrl ? (
                  <a href={selected.slipUrl} target="_blank" rel="noreferrer" style={{ fontSize: 13, fontWeight: 600, color: "#1976d2" }}>
                    Open
                  </a>
                ) : (
                  <Typography sx={{ fontSize: 13, fontWeight: 600 }}>—</Typography>
                )}
              </Box>
            )}
            <DojahCheck
              userId={selected.id}
              onUpdated={() => void load()}
              stored={{
                identityStatus: selected.identityStatus,
                maskedNin: selected.maskedNin,
                provider: selected.provider,
                verifiedAt: selected.verifiedAt,
                failureReason: selected.failureReason,
                matchConfidence: selected.matchConfidence,
                slipAttached: selected.slipAttached,
                consented: selected.consented,
                dojah: selected.dojah,
              }}
            />

            {edit && selected.identityStatus !== "approved" ? (
              <Box sx={{ display: "flex", gap: 1, mt: 1.5 }}>
                <Button
                  variant="outlined"
                  color="error"
                  disabled={updating}
                  onClick={() => void updateCustomer(selected, { identityStatus: "rejected" })}
                  fullWidth
                >
                  Reject NIN
                </Button>
                <Button
                  variant="contained"
                  disabled={updating}
                  onClick={() => void updateCustomer(selected, { identityStatus: "approved" })}
                  fullWidth
                >
                  {updating ? "Saving…" : "Approve NIN"}
                </Button>
              </Box>
            ) : null}

            {edit && selected.identityStatus === "approved" ? (
              <Button
                variant="outlined"
                color="error"
                disabled={unapproving}
                onClick={() => setUnapproveId(selected.id)}
                sx={{ mt: 1.5 }}
                fullWidth
              >
                Unapprove
              </Button>
            ) : null}

            <Section>ACCOUNT</Section>
            <DetailLine label="Status" value={titleCase(selected.status)} />
            <DetailLine label="Rating" value={selected.rating} />
            <DetailLine label="Trips" value={selected.trips} />
            <DetailLine label="Wallet" value={naira(selected.wallet || 0)} />
            <DetailLine label="Ride spend" value={naira(selected.rideSpend || 0)} />

            {edit ? (
              <Box sx={{ display: "flex", gap: 1, mt: 1.5 }}>
                {selected.status !== "active" ? (
                  <Button
                    variant="contained"
                    disabled={updating}
                    onClick={() => void updateCustomer(selected, { status: "active" })}
                    fullWidth
                  >
                    {updating ? "Saving…" : "Activate account"}
                  </Button>
                ) : null}
                {selected.status !== "suspended" ? (
                  <Button
                    variant="outlined"
                    color="error"
                    disabled={updating}
                    onClick={() => void updateCustomer(selected, { status: "suspended" })}
                    fullWidth
                  >
                    Suspend
                  </Button>
                ) : null}
              </Box>
            ) : null}

            <Box sx={{ display: "flex", gap: 1, mt: 1.5 }}>
              {edit ? (
                <Button
                  variant="outlined"
                  onClick={() =>
                    setDraft({
                      ...selected,
                      firstName: selected.firstName || selected.name.split(" ")[0] || "",
                      lastName:
                        selected.lastName ||
                        selected.name.split(" ").slice(1).join(" ") ||
                        "",
                    })
                  }
                  fullWidth
                >
                  Edit all details
                </Button>
              ) : null}
              {canChat ? (
                <Button
                  variant="outlined"
                  startIcon={
                    openingChatId === selected.id ? <CircularProgress size={14} /> : <ChatOutlinedIcon fontSize="small" />
                  }
                  disabled={openingChatId === selected.id}
                  onClick={() => void openChat(selected)}
                  fullWidth
                >
                  Chat
                </Button>
              ) : null}
            </Box>

            <Section>RIDE HISTORY</Section>
            {ridesLoading ? (
              <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                Loading rides…
              </Typography>
            ) : customerRides.length === 0 ? (
              <Typography color="text.secondary" sx={{ fontSize: 13 }}>
                No rides for this customer yet.
              </Typography>
            ) : (
              <Box sx={{ display: "grid", gap: 0.8 }}>
                {customerRides.map((ride) => (
                  <Box
                    key={ride.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setRideDetail(ride)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setRideDetail(ride);
                      }
                    }}
                    sx={{
                      p: 1.2,
                      borderRadius: "8px",
                      border: "1px solid",
                      borderColor: "divider",
                      cursor: "pointer",
                      "&:hover": { bgcolor: "action.hover" },
                    }}
                  >
                    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1, alignItems: "center" }}>
                      <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                        {labelOf(ride.pickup)} → {labelOf(ride.dropoff)}
                      </Typography>
                      <Pill tone={ride.status === "cancelled" ? "hot" : ride.status === "completed" ? "ok" : ride.status === "searching" ? "warn" : "ok"}>
                        {titleCase(ride.status)}
                      </Pill>
                    </Box>
                    <Typography color="text.secondary" sx={{ fontSize: 12, mt: 0.4 }}>
                      {whenOf(ride)} · {naira(ride.fare)}
                      {ride.driver?.name ? ` · ${ride.driver.name}` : " · Unassigned"}
                    </Typography>
                  </Box>
                ))}
              </Box>
            )}
          </>
        ) : null}
      </Editor>

      <Editor
        open={Boolean(draft)}
        title={draft ? `Edit · ${draft.name}` : "Edit customer"}
        saveLabel={saving ? "Saving…" : "Save changes"}
        onClose={() => setDraft(null)}
        onSave={() => void saveCustomer()}
      >
        {draft ? (
          <>
            <TextField label="First name" value={draft.firstName || ""} onChange={(event) => patchDraft({ firstName: event.target.value })} />
            <TextField label="Middle name" value={draft.middleName || ""} onChange={(event) => patchDraft({ middleName: event.target.value })} />
            <TextField label="Last name" value={draft.lastName || ""} onChange={(event) => patchDraft({ lastName: event.target.value })} />
            <TextField label="Phone" value={draft.phone} onChange={(event) => patchDraft({ phone: event.target.value })} />
            <TextField label="Email" value={draft.email} onChange={(event) => patchDraft({ email: event.target.value })} />
            <TextField select label="City" value={draft.city} onChange={(event) => patchDraft({ city: event.target.value })}>
              <MenuItem value="abuja">Abuja</MenuItem>
              <MenuItem value="lagos">Lagos</MenuItem>
            </TextField>
            <TextField label="Address" value={draft.address || ""} onChange={(event) => patchDraft({ address: event.target.value })} />
            <TextField label="State" value={draft.state || ""} onChange={(event) => patchDraft({ state: event.target.value })} />
            <TextField label="LGA" value={draft.lga || ""} onChange={(event) => patchDraft({ lga: event.target.value })} />
            <TextField label="Date of birth" type="date" value={draft.dob || ""} onChange={(event) => patchDraft({ dob: event.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
            <TextField select label="Gender" value={draft.gender || ""} onChange={(event) => patchDraft({ gender: event.target.value })}>
              <MenuItem value="">Not set</MenuItem>
              <MenuItem value="Female">Female</MenuItem>
              <MenuItem value="Male">Male</MenuItem>
              <MenuItem value="Prefer not to say">Prefer not to say</MenuItem>
            </TextField>
            <TextField select label="Account status" value={draft.status} onChange={(event) => patchDraft({ status: event.target.value })}>
              <MenuItem value="active">Active</MenuItem>
              <MenuItem value="pending">Pending</MenuItem>
              <MenuItem value="suspended">Suspended</MenuItem>
              <MenuItem value="closed">Closed</MenuItem>
            </TextField>
            <TextField
              select
              label="Identity status"
              value={draft.identityStatus || "missing"}
              onChange={(event) => patchDraft({ identityStatus: event.target.value })}
            >
              <MenuItem value="missing">Missing</MenuItem>
              <MenuItem value="pending">Pending</MenuItem>
              <MenuItem value="approved">Approved</MenuItem>
              <MenuItem value="rejected">Rejected</MenuItem>
            </TextField>
            <TextField label="Masked NIN" value={draft.maskedNin || ""} onChange={(event) => patchDraft({ maskedNin: event.target.value })} />
          </>
        ) : null}
      </Editor>

      <Confirm
        open={Boolean(removeId)}
        title="Delete this customer?"
        body="Their account, rides history link and NIN slip image are removed. This cannot be undone."
        onClose={() => setRemoveId(null)}
        onConfirm={() => void confirmDeleteCustomer()}
        confirmLabel={removing ? "Deleting…" : "Delete"}
      />

      <Confirm
        open={Boolean(unapproveId)}
        title="Unapprove this customer?"
        body="Their NIN verification is reset. On the next sign-in they must add their NIN and NIN slip again. The new details go to the desk for manual review."
        onClose={() => setUnapproveId(null)}
        onConfirm={() => void confirmUnapproveCustomer()}
        confirmLabel={unapproving ? "Unapproving…" : "Unapprove"}
      />

      <RideDetailDialog
        ride={rideDetail}
        onClose={() => setRideDetail(null)}
        onUpdated={(next) => {
          setCustomerRides((rows) => rows.map((row) => (row.id === next.id ? { ...row, ...next } : row)));
          setRideDetail(null);
        }}
      />
    </Box>
  );
}

function ImageField({
  label,
  url,
  onChange,
}: {
  label: string;
  url: string;
  onChange: (url: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [note, setNote] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  async function upload(file?: File) {
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) {
      setNote("Keep uploads under 6 MB.");
      return;
    }
    setUploading(true);
    setNote("");
    try {
      const { uploadImageFile } = await import("@/lib/cloudinary");
      const next = await uploadImageFile(file, "customers");
      onChange(next);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not upload that image.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <Box sx={{ display: "grid", gap: 0.75, mb: 1 }}>
      <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{label}</Typography>
      {url ? (
        <Box
          component="img"
          src={url}
          alt={label}
          sx={{ width: "100%", maxHeight: 150, objectFit: "contain", borderRadius: "8px", border: "1px solid", borderColor: "divider", bgcolor: "action.hover" }}
        />
      ) : null}
      <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
        <Button size="small" variant="outlined" disabled={uploading} onClick={() => inputRef.current?.click()}>
          {uploading ? "Uploading…" : url ? "Replace" : "Upload"}
        </Button>
        {url ? (
          <Button size="small" color="inherit" onClick={() => onChange("")}>
            Remove
          </Button>
        ) : null}
        <Box
          component="input"
          ref={inputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            void upload(file);
          }}
        />
      </Box>
      {note ? (
        <Typography sx={{ fontSize: 12, color: "error.main" }}>{note}</Typography>
      ) : null}
    </Box>
  );
}
