import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable, catchError, tap, throwError } from 'rxjs';
import type { JwtPayload } from '../auth/auth.types';
import { AuditService } from './audit.service';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Guess the target kind from the request path. */
function targetTypeFor(path: string): string | null {
  if (path.includes('/admin/customers')) return 'customer';
  if (path.includes('/admin/drivers')) return 'driver';
  if (path.includes('/admin/staff')) return 'staff';
  if (path.includes('/admin/waitlist')) return 'waitlist';
  if (path.includes('/users/me')) return 'account';
  if (path.includes('/auth/account')) return 'account';
  return null;
}

/** Record every change made by a signed-in user. Sign-ins are logged in the auth services. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<
      Request & { user?: JwtPayload }
    >();
    const user = req.user;
    if (!user || !MUTATING.has(req.method)) return next.handle();

    const route = (req as Request & { route?: { path?: string } }).route;
    const path = `${req.baseUrl || ''}${route?.path || req.path || ''}` || req.path;
    const params = (req.params || {}) as Record<string, string>;
    const targetId = params.id || params.token || user.sub || null;
    const base = {
      kind: 'action' as const,
      action: `${req.method} ${path}`,
      actorId: user.sub,
      actorRole: user.role,
      targetType: targetTypeFor(path),
      targetId,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    };

    return next.handle().pipe(
      tap(() => {
        void this.audit.record({ ...base, status: 'success' });
      }),
      catchError((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        void this.audit.record({
          ...base,
          status: 'failed',
          detail: message,
        });
        return throwError(() => error);
      }),
    );
  }
}
