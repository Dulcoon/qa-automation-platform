import crypto from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { hasPermission } from '@qa-platform/shared-types';
import { type QaDatabase, userSessions, users, workspaceMembers, workspaces } from '@qa-platform/db';
import { QA_DB } from '../../common/db.module';
import {
  CsrfGuard,
  deriveSessionCsrfToken,
  hashToken,
  parseCookies,
  RequirePermissions,
  type RequestWithSession,
  SESSION_COOKIE_NAME,
  SessionAuthGuard,
  WorkspaceRbacGuard,
} from '../../common/guards';
import { okResponse, parseOrThrow } from '../../common/http';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, expected] = storedHash.split(':');
  if (!salt || !expected) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expected, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

function slugifyWorkspace(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base || 'workspace'}-${suffix}`;
}

const RegisterSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(200),
  displayName: z.string().min(2).max(120),
  workspaceName: z.string().min(2).max(120).optional(),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const CreateWorkspaceSchema = z.object({
  name: z.string().min(2).max(120),
});

const AddMemberSchema = z.object({
  email: z.string().email().max(255),
  displayName: z.string().min(2).max(120).optional(),
  password: z.string().min(8).max(200).optional(),
  role: z.enum(['admin', 'member', 'viewer']),
});

@Controller('api/v1/auth')
export class AuthController {
  constructor(@Inject(QA_DB) private readonly db: QaDatabase) {}

  private async issueSession(userId: string, req: Request, res: Response) {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const sessionId = crypto.randomUUID();
    const csrfToken = deriveSessionCsrfToken(sessionId);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.db.insert(userSessions).values({
      id: sessionId,
      userId,
      tokenHash: hashToken(rawToken),
      csrfTokenHash: hashToken(csrfToken),
      expiresAt,
      userAgent: (req.headers['user-agent'] ?? '').slice(0, 255) || null,
    });

    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      expires: expiresAt,
    });

    return csrfToken;
  }

  private async getUserWorkspaces(userId: string) {
    return this.db
      .select({
        workspaceId: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, userId));
  }

  @Post('register')
  async register(@Body() rawBody: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const body = parseOrThrow(RegisterSchema, rawBody);
    const normalizedEmail = body.email.trim().toLowerCase();

    const existing = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException({
        code: 'VALIDATION_ERROR',
        message: 'Email is already registered.',
      });
    }

    const userId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const wsName = body.workspaceName?.trim() || `${body.displayName.trim()}'s Workspace`;

    await this.db.transaction(async (tx) => {
      await tx.insert(users).values({
        id: userId,
        email: normalizedEmail,
        displayName: body.displayName.trim(),
        passwordHash: hashPassword(body.password),
        status: 'active',
      });

      await tx.insert(workspaces).values({
        id: workspaceId,
        name: wsName,
        slug: slugifyWorkspace(wsName),
        createdBy: userId,
      });

      await tx.insert(workspaceMembers).values({
        workspaceId,
        userId,
        role: 'owner',
      });
    });

    const csrfToken = await this.issueSession(userId, req, res);
    const wsList = await this.getUserWorkspaces(userId);

    return okResponse({
      authenticated: true,
      csrfToken,
      user: {
        id: userId,
        email: normalizedEmail,
        displayName: body.displayName.trim(),
      },
      workspaces: wsList,
      activeWorkspace: wsList[0] ?? null,
    });
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() rawBody: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const body = parseOrThrow(LoginSchema, rawBody);
    const normalizedEmail = body.email.trim().toLowerCase();

    const rows = await this.db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);
    const user = rows[0];

    if (!user || !user.passwordHash || !verifyPassword(body.password, user.passwordHash)) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Invalid email or password.',
      });
    }

    if (user.status !== 'active') {
      throw new ForbiddenException({
        code: 'WORKSPACE_ACCESS_DENIED',
        message: 'User account is disabled.',
      });
    }

    const csrfToken = await this.issueSession(user.id, req, res);
    const wsList = await this.getUserWorkspaces(user.id);

    return okResponse({
      authenticated: true,
      csrfToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
      },
      workspaces: wsList,
      activeWorkspace: wsList[0] ?? null,
    });
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = parseCookies(req.headers.cookie);
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (rawSession) {
      await this.db
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(eq(userSessions.tokenHash, hashToken(rawSession)));
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  }

  @Get('me')
  async me(@Req() req: Request) {
    const cookies = parseCookies(req.headers.cookie);
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (!rawSession) {
      return okResponse({ authenticated: false, user: null, workspaces: [], activeWorkspace: null });
    }

    const tokenHash = hashToken(rawSession);
    const rows = await this.db
      .select({
        sessionId: userSessions.id,
        expiresAt: userSessions.expiresAt,
        revokedAt: userSessions.revokedAt,
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        status: users.status,
      })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userId, users.id))
      .where(eq(userSessions.tokenHash, tokenHash))
      .limit(1);

    const row = rows[0];
    if (!row || row.revokedAt || row.expiresAt <= new Date() || row.status !== 'active') {
      return okResponse({ authenticated: false, user: null, workspaces: [], activeWorkspace: null });
    }

    const wsList = await this.getUserWorkspaces(row.userId);
    const requestedWorkspaceId = req.header('x-workspace-id');
    const activeWorkspace =
      (requestedWorkspaceId ? wsList.find((w) => w.workspaceId === requestedWorkspaceId) : wsList[0]) ??
      wsList[0] ??
      null;

    return okResponse({
      authenticated: true,
      csrfToken: deriveSessionCsrfToken(row.sessionId),
      user: {
        id: row.userId,
        email: row.email,
        displayName: row.displayName,
      },
      workspaces: wsList,
      activeWorkspace,
    });
  }
}

@Controller('api/v1/workspaces')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class WorkspacesController {
  constructor(@Inject(QA_DB) private readonly db: QaDatabase) {}

  @Get()
  async listWorkspaces(@Req() req: RequestWithSession) {
    const userId = req.qaSession!.userId;
    const rows = await this.db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        role: workspaceMembers.role,
        joinedAt: workspaceMembers.joinedAt,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, userId));

    return okResponse(rows);
  }

  @Post()
  async createWorkspace(@Body() rawBody: unknown, @Req() req: RequestWithSession) {
    const body = parseOrThrow(CreateWorkspaceSchema, rawBody);
    const userId = req.qaSession!.userId;
    const workspaceId = crypto.randomUUID();
    const slug = slugifyWorkspace(body.name);

    await this.db.transaction(async (tx) => {
      await tx.insert(workspaces).values({
        id: workspaceId,
        name: body.name.trim(),
        slug,
        createdBy: userId,
      });
      await tx.insert(workspaceMembers).values({
        workspaceId,
        userId,
        role: 'owner',
      });
    });

    return okResponse({ id: workspaceId, name: body.name.trim(), slug, role: 'owner' });
  }

  @Get(':workspaceId/members')
  @RequirePermissions('workspace:read')
  async listMembers(@Param('workspaceId') workspaceId: string) {
    const rows = await this.db
      .select({
        id: workspaceMembers.id,
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        role: workspaceMembers.role,
        joinedAt: workspaceMembers.joinedAt,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, workspaceId));

    return okResponse(rows);
  }

  @Post(':workspaceId/members')
  @RequirePermissions('workspace:members:manage_basic')
  async addMember(
    @Param('workspaceId') workspaceId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const body = parseOrThrow(AddMemberSchema, rawBody);
    const actorRole = req.qaSession!.workspaceRole!;

    if (body.role === 'admin' && !hasPermission(actorRole, 'workspace:members:manage_privileged')) {
      throw new ForbiddenException({
        code: 'WORKSPACE_ACCESS_DENIED',
        message: 'Only workspace owner can assign admin role.',
      });
    }

    const email = body.email.trim().toLowerCase();
    const existingUsers = await this.db
      .select({ id: users.id, email: users.email, displayName: users.displayName })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    let targetUser = existingUsers[0];
    if (!targetUser) {
      if (!body.password || !body.displayName) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'displayName and password are required when creating a new user.',
        });
      }
      const newUserId = crypto.randomUUID();
      await this.db.insert(users).values({
        id: newUserId,
        email,
        displayName: body.displayName.trim(),
        passwordHash: hashPassword(body.password),
        status: 'active',
      });
      targetUser = { id: newUserId, email, displayName: body.displayName.trim() };
    }

    await this.db
      .insert(workspaceMembers)
      .values({
        workspaceId,
        userId: targetUser.id,
        role: body.role,
      })
      .onConflictDoUpdate({
        target: [workspaceMembers.workspaceId, workspaceMembers.userId],
        set: { role: body.role },
      });

    return okResponse({
      userId: targetUser.id,
      email: targetUser.email,
      displayName: targetUser.displayName,
      role: body.role,
    });
  }
}

@Module({
  controllers: [AuthController, WorkspacesController],
})
export class AuthModule {}
