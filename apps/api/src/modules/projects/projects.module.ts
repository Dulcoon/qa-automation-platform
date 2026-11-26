import crypto from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  isHostAllowed,
  resolveAndValidateHostname,
  validateTargetUrlSyntax,
} from '@qa-platform/browser-core';
import {
  projectEnvironments,
  projects,
  type QaDatabase,
  targetAccounts,
  targetRoleProfiles,
  testFixtures,
} from '@qa-platform/db';
import { AuditService, CryptoService, QA_DB } from '../../common/db.module';
import {
  CsrfGuard,
  RequirePermissions,
  type RequestWithSession,
  SessionAuthGuard,
  WorkspaceRbacGuard,
} from '../../common/guards';
import { okResponse, parseOrThrow } from '../../common/http';

const CreateProjectSchema = z.object({
  name: z.string().min(2).max(160),
  description: z.string().max(2000).optional(),
  environment: z
    .object({
      name: z.string().min(1).max(80).default('Staging'),
      environmentType: z.enum(['staging', 'testing']).default('staging'),
      baseUrl: z.string().url(),
      allowedHosts: z.array(z.string().min(1)).optional(),
    })
    .optional(),
});

const UpdateProjectSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  description: z.string().max(2000).nullable().optional(),
  defaultEnvironmentId: z.string().uuid().optional(),
});

const EnvironmentSchema = z.object({
  name: z.string().min(1).max(80),
  environmentType: z.enum(['staging', 'testing']).default('staging'),
  baseUrl: z.string().url(),
  allowedHosts: z.array(z.string().min(1)).optional(),
  isDefault: z.boolean().optional(),
});

const UpdateEnvironmentSchema = EnvironmentSchema.partial();

const RoleProfileSchema = z.object({
  name: z.string().min(1).max(80),
  roleType: z.enum(['authenticated', 'guest']).default('authenticated'),
  description: z.string().max(500).optional(),
  isEnabled: z.boolean().optional(),
});

const UpdateRoleProfileSchema = RoleProfileSchema.partial();

const LoginStrategySchema = z
  .object({
    type: z.enum(['form', 'custom']).default('form'),
    loginPath: z.string().min(1).default('/login'),
    usernameLocator: z
      .object({
        kind: z.enum(['label', 'placeholder', 'test_id', 'css', 'role']).default('label'),
        value: z.string().min(1),
      })
      .optional(),
    passwordLocator: z
      .object({
        kind: z.enum(['label', 'placeholder', 'test_id', 'css', 'role']).default('label'),
        value: z.string().min(1),
      })
      .optional(),
    submitLocator: z
      .object({
        kind: z.enum(['role', 'test_id', 'text', 'css']).default('role'),
        role: z.string().optional(),
        name: z.string().optional(),
        value: z.string().optional(),
      })
      .optional(),
  })
  .default({ type: 'form', loginPath: '/login' });

const CreateAccountSchema = z.object({
  label: z.string().min(1).max(120),
  username: z.string().min(1).max(320),
  password: z.string().min(1).max(500),
  loginStrategy: LoginStrategySchema.optional(),
});

const UpdateAccountSchema = z.object({
  label: z.string().min(1).max(120).optional(),
  username: z.string().min(1).max(320).optional(),
  password: z.string().min(1).max(500).optional(),
  loginStrategy: LoginStrategySchema.optional(),
  status: z.enum(['active', 'disabled', 'pending_verification']).optional(),
});

const CreateFixtureSchema = z.object({
  environmentId: z.string().uuid().nullable().optional(),
  fixtureKey: z.string().min(1).max(120).regex(/^[a-zA-Z0-9_.-]+$/),
  valueType: z.enum(['static_safe', 'synthetic_template', 'encrypted_secret']).default('static_safe'),
  value: z.string().min(1).max(2000),
  description: z.string().max(500).optional(),
});

@Controller('api/v1/projects')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class ProjectsController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private async assertProjectAccess(projectId: string, workspaceId: string) {
    const rows = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    const project = rows[0];
    if (!project) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Project not found in active workspace.',
      });
    }
    return project;
  }

  private async validateEnvironmentUrlPolicy(rawBaseUrl: string, rawAllowedHosts?: string[]) {
    const syntax = validateTargetUrlSyntax(rawBaseUrl);
    if (!syntax.valid || !syntax.hostname || !syntax.normalizedUrl) {
      throw new BadRequestException({
        code: 'TARGET_HOST_NOT_ALLOWED',
        message: syntax.reason ?? 'Invalid target base URL.',
        details: [{ field: 'baseUrl', reason: syntax.reason ?? 'Blocked URL.' }],
      });
    }

    const allowedHosts = Array.from(
      new Set([syntax.hostname, ...(rawAllowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean)]),
    );

    if (!isHostAllowed(syntax.hostname, allowedHosts)) {
      throw new BadRequestException({
        code: 'TARGET_HOST_NOT_ALLOWED',
        message: 'Base URL hostname must be present in allowedHosts.',
      });
    }

    // Validate DNS resolution against SSRF if host resolves
    try {
      const dnsRes = await resolveAndValidateHostname(syntax.hostname);
      if (!dnsRes.allowed) {
        throw new BadRequestException({
          code: 'TARGET_HOST_NOT_ALLOWED',
          message: dnsRes.reason ?? 'Target host resolved to restricted IP.',
        });
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      // Allow saving staging hostname even if DNS is temporarily offline; explicit /validate checks live reachability
    }

    return { normalizedUrl: syntax.normalizedUrl, hostname: syntax.hostname, allowedHosts };
  }

  @Get()
  @RequirePermissions('project:read')
  async listProjects(@Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const projectRows = await this.db
      .select()
      .from(projects)
      .where(eq(projects.workspaceId, workspaceId))
      .orderBy(desc(projects.createdAt));

    const envRows = await this.db.select().from(projectEnvironments);
    const roleRows = await this.db.select().from(targetRoleProfiles);

    const enriched = projectRows.map((p) => {
      const envs = envRows.filter((e) => e.projectId === p.id);
      const defaultEnv = envs.find((e) => e.id === p.defaultEnvironmentId) ?? envs.find((e) => e.isDefault) ?? envs[0] ?? null;
      const roles = roleRows.filter((r) => r.projectId === p.id);
      return {
        ...p,
        defaultEnvironment: defaultEnv,
        environmentCount: envs.length,
        roleCount: roles.length,
      };
    });

    return okResponse(enriched);
  }

  @Post()
  @RequirePermissions('project:write')
  async createProject(@Body() rawBody: unknown, @Req() req: RequestWithSession) {
    const body = parseOrThrow(CreateProjectSchema, rawBody);
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    const projectId = crypto.randomUUID();

    let validatedEnv: { normalizedUrl: string; allowedHosts: string[] } | null = null;
    if (body.environment) {
      validatedEnv = await this.validateEnvironmentUrlPolicy(
        body.environment.baseUrl,
        body.environment.allowedHosts,
      );
    }

    const envId = validatedEnv ? crypto.randomUUID() : null;

    await this.db.transaction(async (tx) => {
      await tx.insert(projects).values({
        id: projectId,
        workspaceId,
        name: body.name.trim(),
        description: body.description?.trim() || null,
        status: 'active',
        createdBy: userId,
      });

      if (body.environment && validatedEnv && envId) {
        await tx.insert(projectEnvironments).values({
          id: envId,
          projectId,
          name: body.environment.name.trim(),
          environmentType: body.environment.environmentType,
          baseUrl: validatedEnv.normalizedUrl,
          allowedHosts: validatedEnv.allowedHosts,
          isDefault: true,
          status: 'active',
        });

        await tx
          .update(projects)
          .set({ defaultEnvironmentId: envId })
          .where(eq(projects.id, projectId));
      }

      // Built-in Guest / Unauthenticated profile for public pages & login testing
      await tx.insert(targetRoleProfiles).values({
        projectId,
        name: 'Guest',
        roleType: 'guest',
        description: 'Unauthenticated visitor profile for public routes and login flows.',
        isEnabled: true,
      });
    });

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId,
      eventType: 'project.created',
      resourceType: 'project',
      resourceId: projectId,
      metadataRedacted: {
        name: body.name.trim(),
        hasInitialEnvironment: Boolean(envId),
      },
    });

    return okResponse(await this.getProjectAggregate(projectId, workspaceId));
  }

  private async getProjectAggregate(projectId: string, workspaceId: string) {
    const project = await this.assertProjectAccess(projectId, workspaceId);
    const envs = await this.db
      .select()
      .from(projectEnvironments)
      .where(eq(projectEnvironments.projectId, projectId))
      .orderBy(desc(projectEnvironments.isDefault), asc(projectEnvironments.name));

    const roles = await this.db
      .select()
      .from(targetRoleProfiles)
      .where(eq(targetRoleProfiles.projectId, projectId))
      .orderBy(asc(targetRoleProfiles.createdAt));

    const accounts = await this.db
      .select({
        id: targetAccounts.id,
        roleProfileId: targetAccounts.roleProfileId,
        label: targetAccounts.label,
        loginStrategy: targetAccounts.loginStrategy,
        status: targetAccounts.status,
        lastVerifiedAt: targetAccounts.lastVerifiedAt,
        createdAt: targetAccounts.createdAt,
        updatedAt: targetAccounts.updatedAt,
      })
      .from(targetAccounts);

    const fixtures = await this.db
      .select({
        id: testFixtures.id,
        environmentId: testFixtures.environmentId,
        fixtureKey: testFixtures.fixtureKey,
        valueType: testFixtures.valueType,
        valuePlaintextOrTemplate: testFixtures.valuePlaintextOrTemplate,
        description: testFixtures.description,
        createdAt: testFixtures.createdAt,
      })
      .from(testFixtures)
      .where(eq(testFixtures.projectId, projectId))
      .orderBy(asc(testFixtures.fixtureKey));

    return {
      ...project,
      environments: envs,
      roles: roles.map((role) => ({
        ...role,
        accounts: accounts
          .filter((a) => a.roleProfileId === role.id)
          .map((a) => ({
            ...a,
            credentialsConfigured: true,
            usernameMasked: '****',
            passwordMasked: '********',
          })),
      })),
      fixtures: fixtures.map((f) => ({
        ...f,
        valuePreview: f.valueType === 'encrypted_secret' ? '********' : f.valuePlaintextOrTemplate,
      })),
    };
  }

  @Get(':projectId')
  @RequirePermissions('project:read')
  async getProject(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    const data = await this.getProjectAggregate(projectId, req.qaSession!.workspaceId!);
    return okResponse(data);
  }

  @Patch(':projectId')
  @RequirePermissions('project:write')
  async updateProject(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.assertProjectAccess(projectId, workspaceId);
    const body = parseOrThrow(UpdateProjectSchema, rawBody);

    await this.db
      .update(projects)
      .set({
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.description !== undefined ? { description: body.description?.trim() ?? null } : {}),
        ...(body.defaultEnvironmentId !== undefined
          ? { defaultEnvironmentId: body.defaultEnvironmentId }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId));

    return okResponse(await this.getProjectAggregate(projectId, workspaceId));
  }

  @Post(':projectId/archive')
  @RequirePermissions('project:archive')
  async archiveProject(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.assertProjectAccess(projectId, workspaceId);

    await this.db
      .update(projects)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(eq(projects.id, projectId));

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId,
      eventType: 'project.archived',
      resourceType: 'project',
      resourceId: projectId,
    });

    return okResponse({ id: projectId, status: 'archived' });
  }

  // --- Environments ---

  @Get(':projectId/environments')
  @RequirePermissions('project:read')
  async listEnvironments(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    const rows = await this.db
      .select()
      .from(projectEnvironments)
      .where(eq(projectEnvironments.projectId, projectId))
      .orderBy(desc(projectEnvironments.isDefault), asc(projectEnvironments.name));
    return okResponse(rows);
  }

  @Post(':projectId/environments')
  @RequirePermissions('project:write')
  async createEnvironment(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.assertProjectAccess(projectId, workspaceId);
    const body = parseOrThrow(EnvironmentSchema, rawBody);
    const validated = await this.validateEnvironmentUrlPolicy(body.baseUrl, body.allowedHosts);
    const envId = crypto.randomUUID();

    await this.db.transaction(async (tx) => {
      if (body.isDefault) {
        await tx
          .update(projectEnvironments)
          .set({ isDefault: false })
          .where(eq(projectEnvironments.projectId, projectId));
      }
      await tx.insert(projectEnvironments).values({
        id: envId,
        projectId,
        name: body.name.trim(),
        environmentType: body.environmentType,
        baseUrl: validated.normalizedUrl,
        allowedHosts: validated.allowedHosts,
        isDefault: body.isDefault ?? false,
        status: 'active',
      });
      if (body.isDefault) {
        await tx
          .update(projects)
          .set({ defaultEnvironmentId: envId, updatedAt: new Date() })
          .where(eq(projects.id, projectId));
      }
    });

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId,
      eventType: 'environment.created',
      resourceType: 'project_environment',
      resourceId: envId,
      metadataRedacted: {
        name: body.name.trim(),
        environmentType: body.environmentType,
        baseUrl: validated.normalizedUrl,
        allowedHosts: validated.allowedHosts,
      },
    });

    const created = await this.db
      .select()
      .from(projectEnvironments)
      .where(eq(projectEnvironments.id, envId))
      .limit(1);
    return okResponse(created[0]);
  }

  @Patch(':projectId/environments/:environmentId')
  @RequirePermissions('project:write')
  async updateEnvironment(
    @Param('projectId') projectId: string,
    @Param('environmentId') environmentId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.assertProjectAccess(projectId, workspaceId);
    const existingRows = await this.db
      .select()
      .from(projectEnvironments)
      .where(and(eq(projectEnvironments.id, environmentId), eq(projectEnvironments.projectId, projectId)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Environment not found.' });
    }

    const body = parseOrThrow(UpdateEnvironmentSchema, rawBody);
    const nextUrl = body.baseUrl ?? existing.baseUrl;
    const nextHosts = body.allowedHosts ?? existing.allowedHosts;
    const validated = await this.validateEnvironmentUrlPolicy(nextUrl, nextHosts);

    await this.db.transaction(async (tx) => {
      if (body.isDefault) {
        await tx
          .update(projectEnvironments)
          .set({ isDefault: false })
          .where(eq(projectEnvironments.projectId, projectId));
        await tx
          .update(projects)
          .set({ defaultEnvironmentId: environmentId, updatedAt: new Date() })
          .where(eq(projects.id, projectId));
      }
      await tx
        .update(projectEnvironments)
        .set({
          ...(body.name !== undefined ? { name: body.name.trim() } : {}),
          ...(body.environmentType !== undefined ? { environmentType: body.environmentType } : {}),
          baseUrl: validated.normalizedUrl,
          allowedHosts: validated.allowedHosts,
          ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
          updatedAt: new Date(),
        })
        .where(eq(projectEnvironments.id, environmentId));
    });

    const updated = await this.db
      .select()
      .from(projectEnvironments)
      .where(eq(projectEnvironments.id, environmentId))
      .limit(1);
    return okResponse(updated[0]);
  }

  @Post(':projectId/environments/:environmentId/validate')
  @RequirePermissions('project:write')
  async validateEnvironment(
    @Param('projectId') projectId: string,
    @Param('environmentId') environmentId: string,
    @Req() req: RequestWithSession,
  ) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    const rows = await this.db
      .select()
      .from(projectEnvironments)
      .where(and(eq(projectEnvironments.id, environmentId), eq(projectEnvironments.projectId, projectId)))
      .limit(1);
    const env = rows[0];
    if (!env) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Environment not found.' });
    }

    const syntax = validateTargetUrlSyntax(env.baseUrl);
    if (!syntax.valid || !syntax.hostname) {
      return okResponse({ valid: false, reachable: false, reason: syntax.reason ?? 'Invalid URL' });
    }

    if (!isHostAllowed(syntax.hostname, env.allowedHosts)) {
      return okResponse({ valid: false, reachable: false, reason: 'Host not in allowedHosts.' });
    }

    let resolvedIps: string[] = [];
    try {
      const dnsRes = await resolveAndValidateHostname(syntax.hostname);
      if (!dnsRes.allowed) {
        return okResponse({ valid: false, reachable: false, reason: dnsRes.reason });
      }
      resolvedIps = dnsRes.resolvedIps;
    } catch {
      return okResponse({
        valid: false,
        reachable: false,
        reason: `DNS lookup failed for ${syntax.hostname}.`,
      });
    }

    try {
      const res = await fetch(env.baseUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      });
      const location = res.headers.get('location');
      if (location) {
        const redirectTarget = new URL(location, env.baseUrl);
        if (!isHostAllowed(redirectTarget.hostname, env.allowedHosts)) {
          return okResponse({
            valid: false,
            reachable: true,
            statusCode: res.status,
            resolvedIps,
            reason: `Redirect host ${redirectTarget.hostname} is outside allowedHosts.`,
          });
        }
      }
      return okResponse({
        valid: true,
        reachable: true,
        statusCode: res.status,
        resolvedIps,
      });
    } catch (err) {
      return okResponse({
        valid: true,
        reachable: false,
        resolvedIps,
        reason: err instanceof Error ? err.message : 'Target unreachable.',
      });
    }
  }

  // --- Target Role Profiles & Encrypted Accounts ---

  @Get(':projectId/roles')
  @RequirePermissions('target_role:read')
  async listRoles(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    const project = await this.getProjectAggregate(projectId, req.qaSession!.workspaceId!);
    return okResponse(project.roles);
  }

  @Post(':projectId/roles')
  @RequirePermissions('target_role:write')
  async createRole(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.assertProjectAccess(projectId, workspaceId);
    const body = parseOrThrow(RoleProfileSchema, rawBody);
    const roleId = crypto.randomUUID();

    await this.db.insert(targetRoleProfiles).values({
      id: roleId,
      projectId,
      name: body.name.trim(),
      roleType: body.roleType,
      description: body.description?.trim() || null,
      isEnabled: body.isEnabled ?? true,
    });

    const created = await this.db
      .select()
      .from(targetRoleProfiles)
      .where(eq(targetRoleProfiles.id, roleId))
      .limit(1);
    return okResponse({ ...created[0], accounts: [] });
  }

  @Patch(':projectId/roles/:roleId')
  @RequirePermissions('target_role:write')
  async updateRole(
    @Param('projectId') projectId: string,
    @Param('roleId') roleId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    const body = parseOrThrow(UpdateRoleProfileSchema, rawBody);

    await this.db
      .update(targetRoleProfiles)
      .set({
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.roleType !== undefined ? { roleType: body.roleType } : {}),
        ...(body.description !== undefined ? { description: body.description?.trim() ?? null } : {}),
        ...(body.isEnabled !== undefined ? { isEnabled: body.isEnabled } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(targetRoleProfiles.id, roleId), eq(targetRoleProfiles.projectId, projectId)));

    const updated = await this.db
      .select()
      .from(targetRoleProfiles)
      .where(eq(targetRoleProfiles.id, roleId))
      .limit(1);
    return okResponse(updated[0]);
  }

  @Delete(':projectId/roles/:roleId')
  @HttpCode(204)
  @RequirePermissions('target_role:write')
  async deleteRole(
    @Param('projectId') projectId: string,
    @Param('roleId') roleId: string,
    @Req() req: RequestWithSession,
  ) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    await this.db
      .delete(targetRoleProfiles)
      .where(and(eq(targetRoleProfiles.id, roleId), eq(targetRoleProfiles.projectId, projectId)));
  }

  @Post(':projectId/roles/:roleId/accounts')
  @RequirePermissions('target_role:write')
  async addAccount(
    @Param('projectId') projectId: string,
    @Param('roleId') roleId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.assertProjectAccess(projectId, workspaceId);

    const roleRows = await this.db
      .select()
      .from(targetRoleProfiles)
      .where(and(eq(targetRoleProfiles.id, roleId), eq(targetRoleProfiles.projectId, projectId)))
      .limit(1);
    const role = roleRows[0];
    if (!role) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Role profile not found.' });
    }
    if (role.roleType === 'guest') {
      throw new ConflictException({
        code: 'VALIDATION_ERROR',
        message: 'Guest role profile does not take login credentials.',
      });
    }

    const body = parseOrThrow(CreateAccountSchema, rawBody);
    const encUser = this.crypto.encrypt(body.username);
    const encPass = this.crypto.encrypt(body.password);
    const accountId = crypto.randomUUID();
    const strategy = body.loginStrategy ?? { type: 'form', loginPath: '/login' };

    await this.db.insert(targetAccounts).values({
      id: accountId,
      roleProfileId: roleId,
      label: body.label.trim(),
      usernameCiphertext: encUser.ciphertext,
      passwordCiphertext: encPass.ciphertext,
      secretKeyVersion: encUser.keyVersion,
      loginStrategy: strategy,
      status: 'pending_verification',
    });

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId,
      eventType: 'target_account.created',
      resourceType: 'target_account',
      resourceId: accountId,
      metadataRedacted: { roleId, label: body.label.trim() },
    });

    return okResponse({
      id: accountId,
      roleProfileId: roleId,
      label: body.label.trim(),
      loginStrategy: strategy,
      status: 'pending_verification',
      credentialsConfigured: true,
      usernameMasked: encUser.masked,
      passwordMasked: '********',
    });
  }

  @Patch(':projectId/roles/:roleId/accounts/:accountId')
  @RequirePermissions('target_role:write')
  async updateAccount(
    @Param('projectId') projectId: string,
    @Param('roleId') roleId: string,
    @Param('accountId') accountId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.assertProjectAccess(projectId, workspaceId);
    const body = parseOrThrow(UpdateAccountSchema, rawBody);

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (body.label !== undefined) updates.label = body.label.trim();
    if (body.loginStrategy !== undefined) updates.loginStrategy = body.loginStrategy;
    if (body.status !== undefined) updates.status = body.status;
    if (body.username !== undefined) {
      const enc = this.crypto.encrypt(body.username);
      updates.usernameCiphertext = enc.ciphertext;
      updates.secretKeyVersion = enc.keyVersion;
    }
    if (body.password !== undefined) {
      const enc = this.crypto.encrypt(body.password);
      updates.passwordCiphertext = enc.ciphertext;
      updates.secretKeyVersion = enc.keyVersion;
    }

    await this.db
      .update(targetAccounts)
      .set(updates)
      .where(and(eq(targetAccounts.id, accountId), eq(targetAccounts.roleProfileId, roleId)));

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId,
      eventType: 'target_account.updated',
      resourceType: 'target_account',
      resourceId: accountId,
      metadataRedacted: { roleId, updatedFields: Object.keys(updates) },
    });

    return okResponse({ id: accountId, updated: true });
  }

  @Post(':projectId/roles/:roleId/accounts/:accountId/verify')
  @RequirePermissions('target_role:write')
  async verifyAccountConfig(
    @Param('projectId') projectId: string,
    @Param('roleId') roleId: string,
    @Param('accountId') accountId: string,
    @Req() req: RequestWithSession,
  ) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    const rows = await this.db
      .select()
      .from(targetAccounts)
      .where(and(eq(targetAccounts.id, accountId), eq(targetAccounts.roleProfileId, roleId)))
      .limit(1);
    const acc = rows[0];
    if (!acc) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Target account not found.' });
    }

    // Verify ciphertext integrity without exposing plaintext
    const username = this.crypto.decrypt(acc.usernameCiphertext);
    const password = this.crypto.decrypt(acc.passwordCiphertext);
    const valid = username.length > 0 && password.length > 0;

    if (valid) {
      await this.db
        .update(targetAccounts)
        .set({ status: 'active', lastVerifiedAt: new Date(), updatedAt: new Date() })
        .where(eq(targetAccounts.id, accountId));
    }

    return okResponse({
      id: accountId,
      status: valid ? 'active' : 'invalid',
      note: 'Ciphertext verified; live Playwright login check runs during M3 worker spike.',
    });
  }

  @Delete(':projectId/roles/:roleId/accounts/:accountId')
  @HttpCode(204)
  @RequirePermissions('target_role:write')
  async deleteAccount(
    @Param('projectId') projectId: string,
    @Param('roleId') roleId: string,
    @Param('accountId') accountId: string,
    @Req() req: RequestWithSession,
  ) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    await this.db
      .delete(targetAccounts)
      .where(and(eq(targetAccounts.id, accountId), eq(targetAccounts.roleProfileId, roleId)));
  }

  // --- Test Fixtures ---

  @Get(':projectId/fixtures')
  @RequirePermissions('target_role:read')
  async listFixtures(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    const project = await this.getProjectAggregate(projectId, req.qaSession!.workspaceId!);
    return okResponse(project.fixtures);
  }

  @Post(':projectId/fixtures')
  @RequirePermissions('target_role:write')
  async createFixture(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    const body = parseOrThrow(CreateFixtureSchema, rawBody);
    const fixtureId = crypto.randomUUID();
    const isSecret = body.valueType === 'encrypted_secret';
    const enc = isSecret ? this.crypto.encrypt(body.value) : null;

    await this.db.insert(testFixtures).values({
      id: fixtureId,
      projectId,
      environmentId: body.environmentId ?? null,
      fixtureKey: body.fixtureKey.trim(),
      valueType: body.valueType,
      valuePlaintextOrTemplate: isSecret ? null : body.value,
      valueCiphertext: enc?.ciphertext ?? null,
      secretKeyVersion: enc?.keyVersion ?? null,
      description: body.description?.trim() || null,
      createdBy: req.qaSession!.userId,
    });

    return okResponse({
      id: fixtureId,
      fixtureKey: body.fixtureKey.trim(),
      valueType: body.valueType,
      valuePreview: isSecret ? '********' : body.value,
      description: body.description?.trim() || null,
    });
  }

  @Delete(':projectId/fixtures/:fixtureId')
  @HttpCode(204)
  @RequirePermissions('target_role:write')
  async deleteFixture(
    @Param('projectId') projectId: string,
    @Param('fixtureId') fixtureId: string,
    @Req() req: RequestWithSession,
  ) {
    await this.assertProjectAccess(projectId, req.qaSession!.workspaceId!);
    await this.db
      .delete(testFixtures)
      .where(and(eq(testFixtures.id, fixtureId), eq(testFixtures.projectId, projectId)));
  }
}

@Module({
  controllers: [ProjectsController],
})
export class ProjectsModule {}

