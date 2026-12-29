import type { StaffRole } from "./types";

const apiBase = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");
const ADMIN_TOKEN_KEY = "rapyd-admin-token";

export function hasApi() {
  return apiBase.length > 0;
}

export async function api<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  const { token, ...rest } = init || {};
  const response = await fetch(`${apiBase}${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(rest.headers || {}),
    },
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

/** Token of the signed-in invited operator. Null for local seed accounts. */
export function storedAdminToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(ADMIN_TOKEN_KEY);
}

export function setStoredAdminToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) window.localStorage.setItem(ADMIN_TOKEN_KEY, token);
  else window.localStorage.removeItem(ADMIN_TOKEN_KEY);
}

export async function adminLogin(phone = "admin", password = "desk") {
  const saved = storedAdminToken();
  if (saved) return { token: saved, refresh: "" };
  return api<{ token: string; refresh: string }>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ phone, password }),
  });
}

export type InviteStatus = "pending" | "accepted" | "expired";

export type OperatorAccount = {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  status: "active" | "suspended";
};

export type AdminInviteInfo = {
  token: string;
  email: string;
  name: string | null;
  role: StaffRole;
  status: InviteStatus;
  createdAt: number;
  expiresAt: number;
  acceptedAt: number | null;
};

export type InviteCheck = {
  email: string;
  name: string | null;
  role: StaffRole;
  status: InviteStatus;
  expiresAt: number;
};

export function staffLogin(email: string, password: string) {
  return api<{ token: string; refresh: string; staff: OperatorAccount }>("/admin/staff/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export function createAdminInvite(token: string, body: { email: string; name?: string; role: StaffRole }) {
  return api<AdminInviteInfo>("/admin/staff/invites", {
    method: "POST",
    token,
    body: JSON.stringify(body),
  });
}

export function listAdminInvites(token: string) {
  return api<AdminInviteInfo[]>("/admin/staff/invites", { token });
}

export function revokeAdminInvite(token: string, inviteToken: string) {
  return api<{ ok: boolean }>(`/admin/staff/invites/${encodeURIComponent(inviteToken)}`, {
    method: "DELETE",
    token,
  });
}

export function listAdminStaff(token: string) {
  return api<OperatorAccount[]>("/admin/staff", { token });
}

export function deleteAdminStaff(token: string, id: string) {
  return api<{ ok: boolean }>(`/admin/staff/${encodeURIComponent(id)}`, {
    method: "DELETE",
    token,
  });
}

export function checkAdminInvite(inviteToken: string) {
  return api<InviteCheck>(`/admin-invites/${encodeURIComponent(inviteToken)}`);
}

export function acceptAdminInvite(inviteToken: string, body: { name: string; password: string }) {
  return api<OperatorAccount>(`/admin-invites/${encodeURIComponent(inviteToken)}/accept`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type AuditLogRow = {
  id: string;
  kind: "login" | "action";
  action: string;
  status: "success" | "failed";
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  detail: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: number;
};

export function listAuditLogs(
  token: string,
  params: { limit?: number; kind?: string; status?: string; targetId?: string } = {},
) {
  const query = new URLSearchParams();
  if (params.limit) query.set("limit", String(params.limit));
  if (params.kind) query.set("kind", params.kind);
  if (params.status) query.set("status", params.status);
  if (params.targetId) query.set("targetId", params.targetId);
  const suffix = query.toString();
  return api<AuditLogRow[]>(`/admin/audit${suffix ? `?${suffix}` : ""}`, { token });
}

/** Read a backend error message from an api() failure. */
export function apiErrorMessage(error: unknown, fallback: string) {
  const raw = error instanceof Error ? error.message : "";
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as { message?: string | string[] };
    const message = Array.isArray(parsed.message) ? parsed.message.join(" ") : parsed.message;
    if (message) return message;
  } catch {
    // Not JSON — use the raw text when it is short.
    if (raw.length <= 160 && !raw.startsWith("<")) return raw;
  }
  return fallback;
}
