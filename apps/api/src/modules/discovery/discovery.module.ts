import crypto from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { validateTargetUrlSyntax } from '@qa-platform/browser-core';
import {
  discoveredPages,
  discoveredRoutes,
  discoveredUiElements,
  discoveryRoleRuns,
  discoveryRuns,
  knowledgeBaseVersions,
  observedApiEndpoints,
  projectEnvironments,
  projects,
  type QaDatabase,
  roleAccessObservations,
  targetAccounts,
  targetRoleProfiles,
} from '@qa-platform/db';
import { AuditService, QA_DB } from '../../common/db.module';
import {
  CsrfGuard,
  RequirePermissions,
  type RequestWithSession,
  SessionAuthGuard,
  WorkspaceRbacGuard,
} from '../../common/guards';
import { okResponse, parseOrThrow } from '../../common/http';
import { QueueService } from '../../common/queue.module';

const StartDiscoverySchema = z.object({
  environmentId: z.string().uuid().optional(),
  roleProfileIds: z.array(z.string().uuid()).min(1).optional(),
  limits: z
    .object({
      maxPages: z.number().int().min(1).max(200).default(30),
      maxDepth: z.number().int().min(1).max(8).default(3),
      maxDurationSeconds: z.number().int().min(15).max(1800).default(300),
      maxActions: z.number().int().min(5).max(500).default(150),
    })
    .optional(),
  safetyPolicy: z
    .object({
      allowSyntheticCreate: z.boolean().default(false),
      allowUpdate: z.boolean().default(false),
      allowDelete: z.boolean().default(false),
    })
    .optional(),
  seedPaths: z.array(z.string().min(1)).max(20).optional(),
});

const ACTIVE_DISCOVERY_STATUSES = [
  'queued',
  'preparing',
  'authenticating',
  'exploring',
  'processing',
];

@Controller('api/v1')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class DiscoveryController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(QueueService) private readonly queueService: QueueService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) { }

  private async verifyProject(projectId: string, workspaceId: string) {
    const rows = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    const proj = rows[0];
    if (!proj) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Project not found in active workspace.',
      });
    }
    return proj;
  }

  private async verifyDiscovery(discoveryId: string, workspaceId: string) {
    const rows = await this.db
      .select({
        run: discoveryRuns,
        project: projects,
        env: projectEnvironments,
      })
      .from(discoveryRuns)
      .innerJoin(projects, eq(discoveryRuns.projectId, projects.id))
      .innerJoin(projectEnvironments, eq(discoveryRuns.environmentId, projectEnvironments.id))
      .where(and(eq(discoveryRuns.id, discoveryId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Discovery run not found in active workspace.',
      });
    }
    return row;
  }

  private async verifyKnowledgeBase(kbId: string, workspaceId: string) {
    const rows = await this.db
      .select({
        kb: knowledgeBaseVersions,
        project: projects,
      })
      .from(knowledgeBaseVersions)
      .innerJoin(projects, eq(knowledgeBaseVersions.projectId, projects.id))
      .where(and(eq(knowledgeBaseVersions.id, kbId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Knowledge Base version not found in active workspace.',
      });
    }
    return row;
  }

  @Post('projects/:projectId/discoveries')
  @HttpCode(202)
  @RequirePermissions('discovery:execute')
  async startDiscovery(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    const body = parseOrThrow(StartDiscoverySchema, rawBody ?? {});
    const project = await this.verifyProject(projectId, workspaceId);

    if (project.status !== 'active') {
      throw new BadRequestException({
        code: 'ENVIRONMENT_NOT_ALLOWED',
        message: 'Cannot run discovery on an archived project.',
      });
    }

    // Check active discovery concurrency
    const existingRuns = await this.db
      .select({ id: discoveryRuns.id, status: discoveryRuns.status })
      .from(discoveryRuns)
      .where(eq(discoveryRuns.projectId, projectId));

    const running = existingRuns.find((r) => ACTIVE_DISCOVERY_STATUSES.includes(r.status));
    if (running) {
      throw new ConflictException({
        code: 'EXECUTION_CONCURRENCY_LIMIT',
        message: 'Masih ada proses Discovery yang sedang berjalan pada project ini.',
      });
    }

    // Resolve environment
    const envs = await this.db
      .select()
      .from(projectEnvironments)
      .where(and(eq(projectEnvironments.projectId, projectId), eq(projectEnvironments.status, 'active')));

    const env = body.environmentId
      ? envs.find((e) => e.id === body.environmentId)
      : envs.find((e) => e.id === project.defaultEnvironmentId) ?? envs[0];

    if (!env) {
      throw new BadRequestException({
        code: 'ENVIRONMENT_NOT_ALLOWED',
        message: 'Project belum memiliki environment staging/testing aktif. Tambahkan Base URL terlebih dahulu.',
      });
    }

    const urlCheck = validateTargetUrlSyntax(env.baseUrl);
    if (!urlCheck.valid) {
      throw new BadRequestException({
        code: 'TARGET_HOST_NOT_ALLOWED',
        message: urlCheck.reason ?? 'Environment Base URL tidak diizinkan.',
      });
    }

    // Resolve role profiles
    const allRoles = await this.db
      .select()
      .from(targetRoleProfiles)
      .where(and(eq(targetRoleProfiles.projectId, projectId), eq(targetRoleProfiles.isEnabled, true)))
      .orderBy(asc(targetRoleProfiles.createdAt));

    const selectedRoles = body.roleProfileIds
      ? allRoles.filter((r) => body.roleProfileIds!.includes(r.id))
      : allRoles;

    if (selectedRoles.length === 0) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Tidak ada role profile aktif yang dipilih untuk eksplorasi.',
      });
    }

    const roleIds = selectedRoles.map((r) => r.id);
    const accounts = await this.db
      .select()
      .from(targetAccounts)
      .where(inArray(targetAccounts.roleProfileId, roleIds))
      .orderBy(desc(targetAccounts.updatedAt));

    const limits = {
      maxPages: body.limits?.maxPages ?? 30,
      maxDepth: body.limits?.maxDepth ?? 3,
      maxDurationSeconds: body.limits?.maxDurationSeconds ?? 300,
      maxActions: body.limits?.maxActions ?? 150,
    };
    const safetyPolicy = {
      allowSyntheticCreate: body.safetyPolicy?.allowSyntheticCreate ?? false,
      allowUpdate: body.safetyPolicy?.allowUpdate ?? false,
      allowDelete: body.safetyPolicy?.allowDelete ?? false,
    };
    const seedPaths = body.seedPaths && body.seedPaths.length > 0 ? body.seedPaths : ['/'];

    const discoveryId = crypto.randomUUID();
    const configSnapshot = {
      environmentName: env.name,
      baseUrl: env.baseUrl,
      allowedHosts: env.allowedHosts,
      limits,
      safetyPolicy,
      seedPaths,
      roleCount: selectedRoles.length,
    };

    await this.db.insert(discoveryRuns).values({
      id: discoveryId,
      projectId,
      environmentId: env.id,
      requestedBy: userId,
      status: 'queued',
      configSnapshot,
      summary: {
        visitedPages: 0,
        totalRoutes: 0,
        totalUiElements: 0,
        totalApiEndpoints: 0,
      },
    });

    for (const role of selectedRoles) {
      const account =
        role.roleType === 'authenticated'
          ? accounts.find((a) => a.roleProfileId === role.id && a.status !== 'disabled')
          : undefined;

      await this.db.insert(discoveryRoleRuns).values({
        id: crypto.randomUUID(),
        discoveryRunId: discoveryId,
        roleProfileId: role.id,
        targetAccountId: account?.id ?? null,
        status: 'queued',
        summary: {
          roleName: role.name,
          roleType: role.roleType,
          hasCredentials: role.roleType === 'guest' ? true : Boolean(account),
        },
      });
    }

    await this.queueService.enqueueDiscovery(discoveryId);
    await this.queueService.publishEvent({
      resourceType: 'discovery',
      resourceId: discoveryId,
      eventType: 'discovery.status.changed',
      data: { projectId, status: 'queued' },
    });

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId,
      eventType: 'discovery.started',
      resourceType: 'discovery_run',
      resourceId: discoveryId,
      metadataRedacted: { environmentId: env.id, roleCount: selectedRoles.length, limits },
    });

    return okResponse({
      id: discoveryId,
      projectId,
      environmentId: env.id,
      status: 'queued',
      configSnapshot,
    });
  }

  @Get('projects/:projectId/discoveries')
  @RequirePermissions('discovery:read')
  async listDiscoveries(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    await this.verifyProject(projectId, req.qaSession!.workspaceId!);

    const runs = await this.db
      .select()
      .from(discoveryRuns)
      .where(eq(discoveryRuns.projectId, projectId))
      .orderBy(desc(discoveryRuns.createdAt));

    const kbs = await this.db
      .select()
      .from(knowledgeBaseVersions)
      .where(eq(knowledgeBaseVersions.projectId, projectId));

    const kbByRunId = new Map(kbs.map((kb) => [kb.discoveryRunId, kb]));

    return okResponse({
      projectId,
      runs: runs.map((r) => {
        const kb = kbByRunId.get(r.id);
        return {
          ...r,
          knowledgeBaseVersion: kb
            ? {
              id: kb.id,
              versionNumber: kb.versionNumber,
              status: kb.status,
              coverageSummary: kb.coverageSummary,
              generatedAt: kb.generatedAt,
            }
            : null,
        };
      }),
    });
  }

  @Get('discoveries/:discoveryId')
  @RequirePermissions('discovery:read')
  async getDiscovery(@Param('discoveryId') discoveryId: string, @Req() req: RequestWithSession) {
    const { run, env } = await this.verifyDiscovery(discoveryId, req.qaSession!.workspaceId!);

    const roleRuns = await this.db
      .select({
        roleRun: discoveryRoleRuns,
        roleName: targetRoleProfiles.name,
        roleType: targetRoleProfiles.roleType,
      })
      .from(discoveryRoleRuns)
      .innerJoin(targetRoleProfiles, eq(discoveryRoleRuns.roleProfileId, targetRoleProfiles.id))
      .where(eq(discoveryRoleRuns.discoveryRunId, discoveryId));

    const kbRows = await this.db
      .select()
      .from(knowledgeBaseVersions)
      .where(eq(knowledgeBaseVersions.discoveryRunId, discoveryId))
      .limit(1);

    return okResponse({
      ...run,
      environment: {
        id: env.id,
        name: env.name,
        baseUrl: env.baseUrl,
        environmentType: env.environmentType,
      },
      roleRuns: roleRuns.map((rr) => ({
        ...rr.roleRun,
        roleName: rr.roleName,
        roleType: rr.roleType,
      })),
      knowledgeBaseVersion: kbRows[0] ?? null,
    });
  }

  @Get('discoveries/:discoveryId/role-runs')
  @RequirePermissions('discovery:read')
  async listRoleRuns(@Param('discoveryId') discoveryId: string, @Req() req: RequestWithSession) {
    await this.verifyDiscovery(discoveryId, req.qaSession!.workspaceId!);
    const roleRuns = await this.db
      .select({
        roleRun: discoveryRoleRuns,
        roleName: targetRoleProfiles.name,
        roleType: targetRoleProfiles.roleType,
      })
      .from(discoveryRoleRuns)
      .innerJoin(targetRoleProfiles, eq(discoveryRoleRuns.roleProfileId, targetRoleProfiles.id))
      .where(eq(discoveryRoleRuns.discoveryRunId, discoveryId));

    return okResponse(
      roleRuns.map((rr) => ({
        ...rr.roleRun,
        roleName: rr.roleName,
        roleType: rr.roleType,
      })),
    );
  }

  @Get('discoveries/:discoveryId/findings')
  @RequirePermissions('discovery:read')
  async getFindings(@Param('discoveryId') discoveryId: string, @Req() req: RequestWithSession) {
    await this.verifyDiscovery(discoveryId, req.qaSession!.workspaceId!);
    const kbRows = await this.db
      .select()
      .from(knowledgeBaseVersions)
      .where(eq(knowledgeBaseVersions.discoveryRunId, discoveryId))
      .limit(1);

    const kb = kbRows[0];
    if (!kb) {
      return okResponse({
        knowledgeBaseVersion: null,
        routes: [],
        pages: [],
        uiElements: [],
        apiEndpoints: [],
        roleAccess: [],
      });
    }

    const [routes, pages, apiEndpoints, roleAccess] = await Promise.all([
      this.db.select().from(discoveredRoutes).where(eq(discoveredRoutes.knowledgeBaseVersionId, kb.id)),
      this.db.select().from(discoveredPages).where(eq(discoveredPages.knowledgeBaseVersionId, kb.id)),
      this.db.select().from(observedApiEndpoints).where(eq(observedApiEndpoints.knowledgeBaseVersionId, kb.id)),
      this.db.select().from(roleAccessObservations).where(eq(roleAccessObservations.knowledgeBaseVersionId, kb.id)),
    ]);

    const pageIds = pages.map((p) => p.id);
    const uiElements =
      pageIds.length > 0
        ? await this.db
          .select()
          .from(discoveredUiElements)
          .where(inArray(discoveredUiElements.discoveredPageId, pageIds))
        : [];

    return okResponse({
      knowledgeBaseVersion: kb,
      routes,
      pages,
      uiElements,
      apiEndpoints,
      roleAccess,
    });
  }

  @Post('discoveries/:discoveryId/cancel')
  @RequirePermissions('discovery:execute')
  async cancelDiscovery(@Param('discoveryId') discoveryId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const { run } = await this.verifyDiscovery(discoveryId, workspaceId);

    if (!ACTIVE_DISCOVERY_STATUSES.includes(run.status)) {
      throw new ConflictException({
        code: 'JOB_ALREADY_FINISHED',
        message: `Discovery run sudah selesai dengan status "${run.status}".`,
      });
    }

    await this.db
      .update(discoveryRuns)
      .set({
        status: 'cancelled',
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(discoveryRuns.id, discoveryId));

    await this.db
      .update(discoveryRoleRuns)
      .set({
        status: 'cancelled',
        completedAt: new Date(),
      })
      .where(
        and(
          eq(discoveryRoleRuns.discoveryRunId, discoveryId),
          inArray(discoveryRoleRuns.status, ['queued', 'authenticating', 'exploring']),
        ),
      );

    await this.queueService.publishEvent({
      resourceType: 'discovery',
      resourceId: discoveryId,
      eventType: 'discovery.status.changed',
      data: { projectId: run.projectId, status: 'cancelled' },
    });

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId: run.projectId,
      eventType: 'discovery.cancelled',
      resourceType: 'discovery_run',
      resourceId: discoveryId,
    });

    return okResponse({ id: discoveryId, status: 'cancelled' });
  }

  @Get('projects/:projectId/knowledge-bases')
  @RequirePermissions('discovery:read')
  async listKnowledgeBases(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    await this.verifyProject(projectId, req.qaSession!.workspaceId!);
    const kbs = await this.db
      .select()
      .from(knowledgeBaseVersions)
      .where(eq(knowledgeBaseVersions.projectId, projectId))
      .orderBy(desc(knowledgeBaseVersions.versionNumber));

    return okResponse({ projectId, items: kbs });
  }

  @Get('knowledge-bases/:kbId')
  @RequirePermissions('discovery:read')
  async getKnowledgeBase(@Param('kbId') kbId: string, @Req() req: RequestWithSession) {
    const { kb } = await this.verifyKnowledgeBase(kbId, req.qaSession!.workspaceId!);
    const [routes, pages, apis, roleObs] = await Promise.all([
      this.db.select({ id: discoveredRoutes.id }).from(discoveredRoutes).where(eq(discoveredRoutes.knowledgeBaseVersionId, kbId)),
      this.db.select({ id: discoveredPages.id }).from(discoveredPages).where(eq(discoveredPages.knowledgeBaseVersionId, kbId)),
      this.db.select({ id: observedApiEndpoints.id }).from(observedApiEndpoints).where(eq(observedApiEndpoints.knowledgeBaseVersionId, kbId)),
      this.db.select({ id: roleAccessObservations.id }).from(roleAccessObservations).where(eq(roleAccessObservations.knowledgeBaseVersionId, kbId)),
    ]);

    const pageIds = pages.map((p) => p.id);
    const uiElems =
      pageIds.length > 0
        ? await this.db
          .select({ id: discoveredUiElements.id })
          .from(discoveredUiElements)
          .where(inArray(discoveredUiElements.discoveredPageId, pageIds))
        : [];

    return okResponse({
      ...kb,
      counts: {
        routes: routes.length,
        pages: pages.length,
        uiElements: uiElems.length,
        apiEndpoints: apis.length,
        roleAccessObservations: roleObs.length,
      },
    });
  }

  @Get('knowledge-bases/:kbId/routes')
  @RequirePermissions('discovery:read')
  async getKbRoutes(@Param('kbId') kbId: string, @Req() req: RequestWithSession) {
    await this.verifyKnowledgeBase(kbId, req.qaSession!.workspaceId!);
    const routes = await this.db
      .select()
      .from(discoveredRoutes)
      .where(eq(discoveredRoutes.knowledgeBaseVersionId, kbId))
      .orderBy(asc(discoveredRoutes.normalizedPath));

    const pages = await this.db
      .select({
        page: discoveredPages,
        roleName: targetRoleProfiles.name,
      })
      .from(discoveredPages)
      .innerJoin(targetRoleProfiles, eq(discoveredPages.roleProfileId, targetRoleProfiles.id))
      .where(eq(discoveredPages.knowledgeBaseVersionId, kbId));

    const pagesByRoute = new Map<string, Array<Record<string, unknown>>>();
    for (const p of pages) {
      const list = pagesByRoute.get(p.page.routeId) ?? [];
      list.push({ ...p.page, roleName: p.roleName });
      pagesByRoute.set(p.page.routeId, list);
    }

    return okResponse(
      routes.map((r) => ({
        ...r,
        pages: pagesByRoute.get(r.id) ?? [],
      })),
    );
  }

  @Get('knowledge-bases/:kbId/api-endpoints')
  @RequirePermissions('discovery:read')
  async getKbApiEndpoints(@Param('kbId') kbId: string, @Req() req: RequestWithSession) {
    await this.verifyKnowledgeBase(kbId, req.qaSession!.workspaceId!);
    const endpoints = await this.db
      .select()
      .from(observedApiEndpoints)
      .where(eq(observedApiEndpoints.knowledgeBaseVersionId, kbId))
      .orderBy(asc(observedApiEndpoints.normalizedPath));
    return okResponse(endpoints);
  }

  @Get('knowledge-bases/:kbId/ui-elements')
  @RequirePermissions('discovery:read')
  async getKbUiElements(@Param('kbId') kbId: string, @Req() req: RequestWithSession) {
    await this.verifyKnowledgeBase(kbId, req.qaSession!.workspaceId!);
    const rows = await this.db
      .select({
        element: discoveredUiElements,
        pageTitle: discoveredPages.title,
        routePath: discoveredRoutes.normalizedPath,
        roleName: targetRoleProfiles.name,
      })
      .from(discoveredUiElements)
      .innerJoin(discoveredPages, eq(discoveredUiElements.discoveredPageId, discoveredPages.id))
      .innerJoin(discoveredRoutes, eq(discoveredPages.routeId, discoveredRoutes.id))
      .innerJoin(targetRoleProfiles, eq(discoveredPages.roleProfileId, targetRoleProfiles.id))
      .where(eq(discoveredPages.knowledgeBaseVersionId, kbId));

    return okResponse(
      rows.map((r) => ({
        ...r.element,
        pageTitle: r.pageTitle,
        routePath: r.routePath,
        roleName: r.roleName,
      })),
    );
  }

  @Get('knowledge-bases/:kbId/coverage')
  @RequirePermissions('discovery:read')
  async getKbCoverage(@Param('kbId') kbId: string, @Req() req: RequestWithSession) {
    const { kb } = await this.verifyKnowledgeBase(kbId, req.qaSession!.workspaceId!);

    const [routes, pages, roleObs] = await Promise.all([
      this.db.select().from(discoveredRoutes).where(eq(discoveredRoutes.knowledgeBaseVersionId, kbId)),
      this.db
        .select({
          page: discoveredPages,
          routePath: discoveredRoutes.normalizedPath,
          roleName: targetRoleProfiles.name,
        })
        .from(discoveredPages)
        .innerJoin(discoveredRoutes, eq(discoveredPages.routeId, discoveredRoutes.id))
        .innerJoin(targetRoleProfiles, eq(discoveredPages.roleProfileId, targetRoleProfiles.id))
        .where(eq(discoveredPages.knowledgeBaseVersionId, kbId)),
      this.db
        .select({
          obs: roleAccessObservations,
          routePath: discoveredRoutes.normalizedPath,
          roleName: targetRoleProfiles.name,
        })
        .from(roleAccessObservations)
        .leftJoin(discoveredRoutes, eq(roleAccessObservations.routeId, discoveredRoutes.id))
        .innerJoin(targetRoleProfiles, eq(roleAccessObservations.roleProfileId, targetRoleProfiles.id))
        .where(eq(roleAccessObservations.knowledgeBaseVersionId, kbId)),
    ]);

    const visitedRoutes = routes.filter((r) => r.visitStatus === 'visited').length;
    const unvisitedRoutes = routes.filter((r) => r.visitStatus !== 'visited');
    const screenshots = pages
      .filter((p) => p.page.screenshotArtifactId)
      .map((p) => ({
        pageId: p.page.id,
        title: p.page.title,
        routePath: p.routePath,
        roleName: p.roleName,
        screenshotArtifactId: p.page.screenshotArtifactId,
      }));

    return okResponse({
      knowledgeBaseVersionId: kb.id,
      versionNumber: kb.versionNumber,
      summary: kb.coverageSummary,
      routeStats: {
        totalDiscovered: routes.length,
        visited: visitedRoutes,
        unvisited: unvisitedRoutes.length,
      },
      roleAccessMatrix: roleObs.map((r) => ({
        id: r.obs.id,
        roleName: r.roleName,
        routePath: r.routePath,
        actionKey: r.obs.actionKey,
        accessObservation: r.obs.accessObservation,
      })),
      screenshots,
      unvisitedRoutes: unvisitedRoutes.map((r) => ({
        normalizedPath: r.normalizedPath,
        exampleUrl: r.exampleUrl,
        visitStatus: r.visitStatus,
        metadata: r.metadata,
      })),
    });
  }
}

@Module({
  controllers: [DiscoveryController],
})
export class DiscoveryModule { }

