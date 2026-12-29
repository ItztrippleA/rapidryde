import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PgStore } from '../storage/pg-store';
import type { AuditFilter, AuditInput, AuditLogRow } from './audit.types';

function clip(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

@Injectable()
export class AuditService {
  private readonly log = new Logger(AuditService.name);

  constructor(private readonly store: PgStore) {}

  /** Save one audit event. Never throws — a logging problem must not block the request. */
  async record(input: AuditInput): Promise<void> {
    try {
      const row: AuditLogRow = {
        id: `au_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`,
        kind: input.kind,
        action: input.action,
        status: input.status || 'success',
        actorId: input.actorId || null,
        actorName: input.actorName || null,
        actorEmail: input.actorEmail || null,
        actorRole: input.actorRole || null,
        targetType: input.targetType || null,
        targetId: input.targetId || null,
        targetLabel: input.targetLabel || null,
        detail: clip(input.detail, 500),
        ip: clip(input.ip, 80),
        userAgent: clip(input.userAgent, 300),
        createdAt: input.createdAt || Date.now(),
      };
      if (row.actorId && (!row.actorName || !row.actorEmail || !row.actorRole)) {
        const actor = await this.store.findUserById(row.actorId).catch(() => null);
        if (actor) {
          row.actorName = row.actorName || actor.name || null;
          row.actorEmail = row.actorEmail || actor.email || null;
          row.actorRole = row.actorRole || actor.adminRole || actor.role || null;
        }
      }
      await this.store.recordAuditLog(row);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.log.warn(`[audit] could not save ${input.action}: ${reason}`);
    }
  }

  list(filter: AuditFilter) {
    return this.store.listAuditLogs(filter);
  }
}
