"use client";

import RefreshOutlinedIcon from "@mui/icons-material/RefreshOutlined";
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
import { useCallback, useEffect, useState } from "react";
import { PageHeader, Pill } from "@/components/ui/Chrome";
import { adminLogin, apiErrorMessage, hasApi, listAuditLogs, type AuditLogRow } from "@/lib/api";

type KindFilter = "all" | "login" | "action";
type StatusFilter = "all" | "success" | "failed";

function when(value: number) {
  return new Date(value).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function actorLabel(row: AuditLogRow) {
  return row.actorName || row.actorEmail || row.actorId || "Unknown";
}

function targetLabel(row: AuditLogRow) {
  const label = row.targetLabel || row.targetId;
  if (!label) return "—";
  return row.targetType ? `${row.targetType}: ${label}` : label;
}

export function AuditView() {
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");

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
      const remote = await listAuditLogs(token, {
        limit: 300,
        kind: kind === "all" ? undefined : kind,
        status: status === "all" ? undefined : status,
      });
      setRows(remote);
    } catch (err) {
      setError(apiErrorMessage(err, "Could not load the audit log."));
    } finally {
      setLoading(false);
    }
  }, [kind, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? rows.filter((row) =>
        `${actorLabel(row)} ${row.actorEmail || ""} ${row.action} ${targetLabel(row)} ${row.detail || ""} ${row.ip || ""}`
          .toLowerCase()
          .includes(q),
      )
    : rows;

  return (
    <Box>
      <PageHeader
        kicker="System"
        title="Audit log"
        lede="Sign-in attempts and changes made on the app, users, staff and other desks. Each row shows who did it, what changed, and when."
        action={
          <Button startIcon={<RefreshOutlinedIcon />} onClick={() => void load()} disabled={loading}>
            Refresh
          </Button>
        }
      />

      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 1.5 }}>
        <TextField
          select
          size="small"
          label="Type"
          value={kind}
          onChange={(event) => setKind(event.target.value as KindFilter)}
          sx={{ width: 150 }}
        >
          <MenuItem value="all">All</MenuItem>
          <MenuItem value="login">Sign-ins</MenuItem>
          <MenuItem value="action">Actions</MenuItem>
        </TextField>
        <TextField
          select
          size="small"
          label="Result"
          value={status}
          onChange={(event) => setStatus(event.target.value as StatusFilter)}
          sx={{ width: 150 }}
        >
          <MenuItem value="all">All</MenuItem>
          <MenuItem value="success">Success</MenuItem>
          <MenuItem value="failed">Failed</MenuItem>
        </TextField>
        <TextField
          size="small"
          label="Search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          sx={{ width: { xs: "100%", sm: 280 }, ml: { sm: "auto" } }}
        />
      </Box>

      {error ? (
        <Typography color="error" sx={{ mb: 1.5, fontSize: 14 }}>
          {error}
        </Typography>
      ) : null}

      <Box sx={{ overflow: "auto", border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "background.paper" }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>When</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Actor</TableCell>
              <TableCell>Action</TableCell>
              <TableCell>Target</TableCell>
              <TableCell>Detail</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={6}>
                  <Typography color="text.secondary" sx={{ py: 2 }}>
                    Loading audit log…
                  </Typography>
                </TableCell>
              </TableRow>
            ) : null}
            {!loading && filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6}>
                  <Typography color="text.secondary" sx={{ py: 2 }}>
                    No audit entries in this filter.
                  </Typography>
                </TableCell>
              </TableRow>
            ) : null}
            {filtered.map((row) => (
              <TableRow key={row.id} hover>
                <TableCell sx={{ whiteSpace: "nowrap" }}>{when(row.createdAt)}</TableCell>
                <TableCell>
                  <Pill tone={row.kind === "login" ? "warn" : "off"}>
                    {row.kind === "login" ? "Sign-in" : "Action"}
                  </Pill>{" "}
                  <Pill tone={row.status === "success" ? "ok" : "hot"}>
                    {row.status === "success" ? "Success" : "Failed"}
                  </Pill>
                </TableCell>
                <TableCell>
                  <Box sx={{ fontWeight: 700 }}>{actorLabel(row)}</Box>
                  <Box sx={{ color: "text.secondary", fontSize: 12 }}>
                    {[row.actorRole, row.actorEmail].filter(Boolean).join(" · ") || "—"}
                  </Box>
                </TableCell>
                <TableCell sx={{ fontFamily: "monospace", fontSize: 12 }}>{row.action}</TableCell>
                <TableCell>{targetLabel(row)}</TableCell>
                <TableCell>
                  {row.detail ? (
                    <Box sx={{ fontSize: 13 }}>{row.detail}</Box>
                  ) : null}
                  {row.ip ? (
                    <Box sx={{ color: "text.secondary", fontSize: 12 }}>{row.ip}</Box>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
    </Box>
  );
}
