import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import crypto from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { hasPermission, type Permission, type WorkspaceRole } from '@qa-platform/shared-types';
import { type QaDatabase, userSessions, users, workspaceMembers, workspaces } from '@qa-platform/db';
import { QA_DB } from './db.module';

export const PERMISSIONS_KEY = 'qa_required_permissions';
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

export interface AuthenticatedSession {
  sessionId: string;
  userId: string;
  email: string;
  displayName: string;
  csrfToken: string;
  csrfTokenHash: string;
  workspaceRole?: WorkspaceRole;
  workspaceId?: string;
}

export interface RequestWithSession extends Request {
  qaSession?: AuthenticatedSession;
  requestId?: string;
}

export const SESSION_COOKIE_NAME = 'qa_session';

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    out[key] = val;
  }
  return out;
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function deriveSessionCsrfToken(sessionId: string): string {
  const secret = process.env.SESSION_SECRET ?? 'dev-fallback-session-secret';
  return crypto.createHmac('sha256', secret).update(`csrf:${sessionId}`).digest('hex');
}

export function verifyConstantTime(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export const verifyWorkerToken = verifyConstantTime;

@Injectable()
export class WorkerTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const token = req.header('x-worker-token');
    const expected = process.env.WORKER_INTERNAL_TOKEN ?? '';
    if (!expected || !verifyConstantTime(token, expected)) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Invalid worker internal token.',
      });
    }
    return true;
  }
}

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(@Inject(QA_DB) private readonly db: QaDatabase) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithSession>();
    const cookies = parseCookies(req.headers.cookie);
    const rawSessionToken = cookies[SESSION_COOKIE_NAME];
    if (!rawSessionToken) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
      });
    }

    const tokenHash = hashToken(rawSessionToken);
    const rows = await this.db
      .select({
        sessionId: userSessions.id,
        csrfTokenHash: userSessions.csrfTokenHash,
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        userStatus: users.status,
      })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userId, users.id))
      .where(
        and(
          eq(userSessions.tokenHash, tokenHash),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, new Date()),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row || row.userStatus !== 'active') {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Session is invalid or expired.',
      });
    }

    const requestedWorkspaceId =
      req.header('x-workspace-id') ||
      (typeof req.params?.workspaceId === 'string' ? req.params.workspaceId : undefined);

    const memberships = await this.db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, row.userId));

    const activeMembership = requestedWorkspaceId
      ? memberships.find((m) => m.workspaceId === requestedWorkspaceId)
      : memberships[0];

    req.qaSession = {
      sessionId: row.sessionId,
      userId: row.userId,
      email: row.email,
      displayName: row.displayName,
      csrfToken: deriveSessionCsrfToken(row.sessionId),
      csrfTokenHash: row.csrfTokenHash,
      workspaceId: activeMembership?.workspaceId,
      workspaceRole: activeMembership?.role as WorkspaceRole | undefined,
    };
    return true;
  }
}

@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RequestWithSession>();
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return true;
    }
    const csrfHeader = req.header('x-csrf-token');
    if (!req.qaSession || !csrfHeader) {
      throw new ForbiddenException({
        code: 'CSRF_INVALID',
        message: 'Missing CSRF token.',
      });
    }
    const providedHash = hashToken(csrfHeader);
    if (!verifyConstantTime(providedHash, req.qaSession.csrfTokenHash)) {
      throw new ForbiddenException({
        code: 'CSRF_INVALID',
        message: 'Invalid CSRF token.',
      });
    }
    return true;
  }
}

@Injectable()
export class WorkspaceRbacGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<RequestWithSession>();
    const role = req.qaSession?.workspaceRole;
    if (!role) {
      throw new ForbiddenException({
        code: 'WORKSPACE_ACCESS_DENIED',
        message: 'Workspace membership is required.',
      });
    }

    const allowed = required.every((perm) => hasPermission(role, perm));
    if (!allowed) {
      throw new ForbiddenException({
        code: 'WORKSPACE_ACCESS_DENIED',
        message: 'Insufficient workspace permissions for this action.',
      });
    }
    return true;
  }
}
