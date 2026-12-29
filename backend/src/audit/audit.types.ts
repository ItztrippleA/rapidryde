export type AuditKind = 'login' | 'action';
export type AuditStatus = 'success' | 'failed';

export type AuditLogRow = {
  id: string;
  kind: AuditKind;
  action: string;
  status: AuditStatus;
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

export type AuditInput = Partial<AuditLogRow> & {
  kind: AuditKind;
  action: string;
};

export type AuditFilter = {
  limit?: number;
  kind?: AuditKind;
  status?: AuditStatus;
  actorId?: string;
  targetId?: string;
};
