import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AuditService } from './audit.service';
import type { AuditKind, AuditStatus } from './audit.types';

@Controller()
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/audit')
  list(
    @Query('limit') limit?: string,
    @Query('kind') kind?: string,
    @Query('status') status?: string,
    @Query('actorId') actorId?: string,
    @Query('targetId') targetId?: string,
  ) {
    const cleanKind: AuditKind | undefined =
      kind === 'login' || kind === 'action' ? kind : undefined;
    const cleanStatus: AuditStatus | undefined =
      status === 'success' || status === 'failed' ? status : undefined;
    return this.audit.list({
      limit: limit != null ? Number(limit) : undefined,
      kind: cleanKind,
      status: cleanStatus,
      actorId: actorId || undefined,
      targetId: targetId || undefined,
    });
  }
}
