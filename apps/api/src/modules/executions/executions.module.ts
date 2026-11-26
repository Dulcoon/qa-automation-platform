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
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { validateTargetUrlSyntax } from '@qa-platform/browser-core';
import {
  artifacts,
  assertionResults,
  executionItems,
  executionRuns,
  failureAnalyses,
  projectEnvironments,
  projects,
  type QaDatabase,
  stepResults,
  targetAccounts,
  targetRoleProfiles,
  testCaseVersions,
  testCases,
  testSteps,
  testSuiteItems,
  testSuites,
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
import {
  FailureAnalysisModule,
  FailureAnalysisService,
} from '../failure-analysis/failure-analysis.module';

const StartExecutionSchema = z.object({
  runType: z.enum(['single', 'suite', 'all']),
  testCaseId: z.string().uuid().optional(),
  suiteId: z.string().uuid().optional(),
  environmentId: z.string().uuid().optional(),
  allowExplicitSafetyPolicy: z.boolean().default(false),
});

const ACTIVE_RUN_STATUSES = ['queued', 'preparing', 'running', 'validating'];

@Controller('api/v1')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class ExecutionsController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(QueueService) private readonly queueService: QueueService,
    @Inject(FailureAnalysisService) private readonly failureAnalysisService: FailureAnalysisService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) { }

  private async verifyProject(projectId: string, workspaceId: string) {
    const rows = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (!rows[0]) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Project not found in active workspace.',
      });
    }
    return rows[0];
  }

  private async verifyExecution(executionId: string, workspaceId: string) {
    const rows = await this.db
      .select({
        run: executionRuns,
        project: projects,
        env: projectEnvironments,
      })
      .from(executionRuns)
      .innerJoin(projects, eq(executionRuns.projectId, projects.id))
      .innerJoin(projectEnvironments, eq(executionRuns.environmentId, projectEnvironments.id))
      .where(and(eq(executionRuns.id, executionId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (!rows[0]) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution run not found in active workspace.',
      });
    }
    return rows[0];
  }

  @Post('projects/:projectId/executions')
  @HttpCode(202)
  @RequirePermissions('execution:run')
  async triggerExecution(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    const project = await this.verifyProject(projectId, workspaceId);
    const body = parseOrThrow(StartExecutionSchema, rawBody);

    if (project.status !== 'active') {
      throw new BadRequestException({
        code: 'ENVIRONMENT_NOT_ALLOWED',
        message: 'Project telah diarsipkan dan tidak dapat mengeksekusi pengujian.',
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
        message: 'Project belum memiliki environment staging/testing aktif.',
      });
    }

    const urlCheck = validateTargetUrlSyntax(env.baseUrl);
    if (!urlCheck.valid) {
      throw new BadRequestException({
        code: 'TARGET_HOST_NOT_ALLOWED',
        message: urlCheck.reason ?? 'Base URL environment tidak diizinkan.',
      });
    }

    // Resolve target test cases
    let targetCases: Array<typeof testCases.$inferSelect> = [];

    if (body.runType === 'single') {
      if (!body.testCaseId) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'testCaseId wajib diisi untuk runType = single.',
        });
      }
      const rows = await this.db
        .select()
        .from(testCases)
        .where(and(eq(testCases.id, body.testCaseId), eq(testCases.projectId, projectId)))
        .limit(1);
      if (!rows[0]) {
        throw new NotFoundException({
          code: 'PROJECT_NOT_FOUND',
          message: 'Test case tidak ditemukan.',
        });
      }
      if (!rows[0].currentApprovedVersionId || rows[0].isDeprecated) {
        throw new BadRequestException({
          code: 'TEST_CASE_NOT_APPROVED',
          message: 'Hanya test case berstatus Approved dan tidak deprecated yang dapat dieksekusi.',
        });
      }
      targetCases = [rows[0]];
    } else if (body.runType === 'suite') {
      if (!body.suiteId) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'suiteId wajib diisi untuk runType = suite.',
        });
      }
      const suiteRows = await this.db
        .select()
        .from(testSuites)
        .where(and(eq(testSuites.id, body.suiteId), eq(testSuites.projectId, projectId)))
        .limit(1);
      if (!suiteRows[0]) {
        throw new NotFoundException({
          code: 'PROJECT_NOT_FOUND',
          message: 'Test suite tidak ditemukan.',
        });
      }
      const memberRows = await this.db
        .select({ suiteItem: testSuiteItems, testCase: testCases })
        .from(testSuiteItems)
        .innerJoin(testCases, eq(testSuiteItems.testCaseId, testCases.id))
        .where(and(eq(testSuiteItems.testSuiteId, body.suiteId), eq(testSuiteItems.isEnabled, true)))
        .orderBy(asc(testSuiteItems.sequence));

      targetCases = memberRows
        .map((m) => m.testCase)
        .filter((tc) => Boolean(tc.currentApprovedVersionId) && !tc.isDeprecated);

      if (targetCases.length === 0) {
        throw new BadRequestException({
          code: 'TEST_CASE_NOT_APPROVED',
          message: 'Test suite ini belum memiliki test case berstatus Approved yang siap dijalankan.',
        });
      }
    } else {
      const allProjectCases = await this.db
        .select()
        .from(testCases)
        .where(and(eq(testCases.projectId, projectId), eq(testCases.isDeprecated, false)))
        .orderBy(asc(testCases.caseKey));
      targetCases = allProjectCases.filter((tc) => Boolean(tc.currentApprovedVersionId));
      if (targetCases.length === 0) {
        throw new BadRequestException({
          code: 'TEST_CASE_NOT_APPROVED',
          message: 'Belum ada test case berstatus Approved pada project ini.',
        });
      }
    }

    const approvedVersionIds = targetCases.map((tc) => tc.currentApprovedVersionId!);
    const versions = await this.db
      .select()
      .from(testCaseVersions)
      .where(inArray(testCaseVersions.id, approvedVersionIds));
    const versionMap = new Map(versions.map((v) => [v.id, v]));

    // Check explicit safety policy if any step requires it
    const stepsRows = await this.db
      .select({
        testCaseVersionId: testSteps.testCaseVersionId,
        safetyClass: testSteps.safetyClass,
      })
      .from(testSteps)
      .where(inArray(testSteps.testCaseVersionId, approvedVersionIds));

    const needsExplicitPolicy = stepsRows.some(
      (s) => s.safetyClass === 'requires_explicit_policy',
    );
    if (needsExplicitPolicy && !body.allowExplicitSafetyPolicy) {
      throw new BadRequestException({
        code: 'ENVIRONMENT_NOT_ALLOWED',
        message: 'Terdapat langkah mutasi yang memerlukan konfirmasi allowExplicitSafetyPolicy.',
      });
    }

    // Resolve accounts for roles
    const roles = await this.db
      .select()
      .from(targetRoleProfiles)
      .where(eq(targetRoleProfiles.projectId, projectId));
    const roleIds = roles.map((r) => r.id);
    const accounts =
      roleIds.length > 0
        ? await this.db
          .select()
          .from(targetAccounts)
          .where(inArray(targetAccounts.roleProfileId, roleIds))
          .orderBy(desc(targetAccounts.updatedAt))
        : [];

    const executionId = crypto.randomUUID();
    const environmentSnapshot = {
      id: env.id,
      name: env.name,
      environmentType: env.environmentType,
      baseUrl: env.baseUrl,
      allowedHosts:
        env.allowedHosts.length > 0 ? env.allowedHosts : [new URL(env.baseUrl).hostname],
    };

    await this.db.insert(executionRuns).values({
      id: executionId,
      projectId,
      environmentId: env.id,
      requestedBy: userId,
      runType: body.runType,
      suiteId: body.runType === 'suite' ? (body.suiteId ?? null) : null,
      environmentSnapshot,
      status: 'queued',
      outcomeSummary: {
        total: targetCases.length,
        pass: 0,
        fail: 0,
        inconclusive: 0,
        skipped: 0,
        passRate: null,
      },
      browserName: 'chromium',
      concurrencySnapshot: 1,
    });

    for (const tc of targetCases) {
      const ver = versionMap.get(tc.currentApprovedVersionId!);
      if (!ver) continue;
      const role = ver.roleProfileId ? roles.find((r) => r.id === ver.roleProfileId) : undefined;
      const acc =
        role?.roleType === 'authenticated'
          ? accounts.find((a) => a.roleProfileId === role.id && a.status !== 'disabled')
          : undefined;

      await this.db.insert(executionItems).values({
        id: crypto.randomUUID(),
        executionRunId: executionId,
        testCaseId: tc.id,
        testCaseVersionId: ver.id,
        roleProfileId: ver.roleProfileId ?? null,
        targetAccountId: acc?.id ?? null,
        status: 'queued',
        attemptNumber: 1,
        summary: {
          caseKey: tc.caseKey,
          title: ver.title,
          versionNumber: ver.versionNumber,
        },
      });
    }

    await this.queueService.enqueueExecution(executionId);
    await this.queueService.publishEvent({
      resourceType: 'execution',
      resourceId: executionId,
      eventType: 'execution.status.changed',
      data: { projectId, status: 'queued', totalItems: targetCases.length },
    });

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId,
      eventType: 'execution.started',
      resourceType: 'execution_run',
      resourceId: executionId,
      metadataRedacted: {
        runType: body.runType,
        suiteId: body.suiteId,
        totalItems: targetCases.length,
      },
    });

    return okResponse({
      id: executionId,
      projectId,
      runType: body.runType,
      status: 'queued',
      totalItems: targetCases.length,
    });
  }

  @Get('projects/:projectId/executions')
  @RequirePermissions('execution:read')
  async listProjectExecutions(
    @Param('projectId') projectId: string,
    @Req() req: RequestWithSession,
  ) {
    await this.verifyProject(projectId, req.qaSession!.workspaceId!);

    const runs = await this.db
      .select({
        run: executionRuns,
        envName: projectEnvironments.name,
        suiteName: testSuites.name,
      })
      .from(executionRuns)
      .innerJoin(projectEnvironments, eq(executionRuns.environmentId, projectEnvironments.id))
      .leftJoin(testSuites, eq(executionRuns.suiteId, testSuites.id))
      .where(eq(executionRuns.projectId, projectId))
      .orderBy(desc(executionRuns.createdAt));

    return okResponse({
      projectId,
      executions: runs.map((r) => ({
        ...r.run,
        environmentName: r.envName,
        suiteName: r.suiteName,
      })),
    });
  }

  @Get('execution-history')
  @RequirePermissions('execution:read')
  async listWorkspaceHistory(
    @Query('projectId') projectIdFilter: string | undefined,
    @Query('status') statusFilter: string | undefined,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const rows = await this.db
      .select({
        run: executionRuns,
        projectName: projects.name,
        envName: projectEnvironments.name,
        suiteName: testSuites.name,
      })
      .from(executionRuns)
      .innerJoin(projects, eq(executionRuns.projectId, projects.id))
      .innerJoin(projectEnvironments, eq(executionRuns.environmentId, projectEnvironments.id))
      .leftJoin(testSuites, eq(executionRuns.suiteId, testSuites.id))
      .where(eq(projects.workspaceId, workspaceId))
      .orderBy(desc(executionRuns.createdAt))
      .limit(100);

    const filtered = rows
      .filter((r) => (!projectIdFilter || projectIdFilter === 'all' ? true : r.run.projectId === projectIdFilter))
      .filter((r) => (!statusFilter || statusFilter === 'all' ? true : r.run.status === statusFilter))
      .map((r) => ({
        ...r.run,
        projectName: r.projectName,
        environmentName: r.envName,
        suiteName: r.suiteName,
      }));

    return okResponse(filtered);
  }

  @Get('executions/:executionId')
  @RequirePermissions('execution:read')
  async getExecutionDetail(
    @Param('executionId') executionId: string,
    @Req() req: RequestWithSession,
  ) {
    const { run, project, env } = await this.verifyExecution(
      executionId,
      req.qaSession!.workspaceId!,
    );

    const items = await this.db
      .select({
        item: executionItems,
        caseKey: testCases.caseKey,
        title: testCaseVersions.title,
        category: testCaseVersions.category,
        priority: testCaseVersions.priority,
        versionNumber: testCaseVersions.versionNumber,
        roleName: targetRoleProfiles.name,
      })
      .from(executionItems)
      .innerJoin(testCases, eq(executionItems.testCaseId, testCases.id))
      .innerJoin(testCaseVersions, eq(executionItems.testCaseVersionId, testCaseVersions.id))
      .leftJoin(targetRoleProfiles, eq(executionItems.roleProfileId, targetRoleProfiles.id))
      .where(eq(executionItems.executionRunId, executionId))
      .orderBy(asc(testCases.caseKey));

    return okResponse({
      ...run,
      projectName: project.name,
      environmentName: env.name,
      items: items.map((i) => ({
        ...i.item,
        caseKey: i.caseKey,
        title: i.title,
        category: i.category,
        priority: i.priority,
        versionNumber: i.versionNumber,
        roleName: i.roleName,
      })),
    });
  }

  @Get('executions/:executionId/items')
  @RequirePermissions('execution:read')
  async listExecutionItems(
    @Param('executionId') executionId: string,
    @Req() req: RequestWithSession,
  ) {
    await this.verifyExecution(executionId, req.qaSession!.workspaceId!);
    const detail = await this.getExecutionDetail(executionId, req);
    return okResponse(detail.data.items);
  }

  @Get('execution-items/:itemId')
  @RequirePermissions('execution:read')
  async getExecutionItemDetail(
    @Param('itemId') itemId: string,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const rows = await this.db
      .select({
        item: executionItems,
        run: executionRuns,
        project: projects,
        testCase: testCases,
        version: testCaseVersions,
        roleName: targetRoleProfiles.name,
      })
      .from(executionItems)
      .innerJoin(executionRuns, eq(executionItems.executionRunId, executionRuns.id))
      .innerJoin(projects, eq(executionRuns.projectId, projects.id))
      .innerJoin(testCases, eq(executionItems.testCaseId, testCases.id))
      .innerJoin(testCaseVersions, eq(executionItems.testCaseVersionId, testCaseVersions.id))
      .leftJoin(targetRoleProfiles, eq(executionItems.roleProfileId, targetRoleProfiles.id))
      .where(and(eq(executionItems.id, itemId), eq(projects.workspaceId, workspaceId)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution item not found.',
      });
    }

    const [steps, verSteps, assertions, itemArtifacts, faRows] = await Promise.all([
      this.db
        .select()
        .from(stepResults)
        .where(eq(stepResults.executionItemId, itemId))
        .orderBy(asc(stepResults.sequence)),
      this.db
        .select()
        .from(testSteps)
        .where(eq(testSteps.testCaseVersionId, row.version.id))
        .orderBy(asc(testSteps.sequence)),
      this.db
        .select()
        .from(assertionResults)
        .where(eq(assertionResults.executionItemId, itemId)),
      this.db
        .select()
        .from(artifacts)
        .where(eq(artifacts.executionItemId, itemId)),
      this.db
        .select()
        .from(failureAnalyses)
        .where(eq(failureAnalyses.executionItemId, itemId))
        .limit(1),
    ]);

    const stepDefBySeq = new Map(verSteps.map((s) => [s.sequence, s]));

    return okResponse({
      ...row.item,
      caseKey: row.testCase.caseKey,
      title: row.version.title,
      category: row.version.category,
      priority: row.version.priority,
      versionNumber: row.version.versionNumber,
      roleName: row.roleName,
      steps: steps.map((sr) => {
        const def = stepDefBySeq.get(sr.sequence);
        return {
          ...sr,
          actionType: def?.actionType ?? 'step',
          target: def?.target ?? null,
          description: def?.description ?? null,
        };
      }),
      assertions,
      artifacts: itemArtifacts,
      failureAnalysis: faRows[0]
        ? this.failureAnalysisService.formatStoredAnalysis(faRows[0])
        : null,
    });
  }

  @Post('executions/:executionId/cancel')
  @RequirePermissions('execution:run')
  async cancelExecution(
    @Param('executionId') executionId: string,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const { run } = await this.verifyExecution(executionId, workspaceId);

    if (!ACTIVE_RUN_STATUSES.includes(run.status)) {
      throw new ConflictException({
        code: 'JOB_ALREADY_FINISHED',
        message: `Execution run sudah selesai dengan status "${run.status}".`,
      });
    }

    await this.db
      .update(executionRuns)
      .set({ status: 'cancelled', completedAt: new Date() })
      .where(eq(executionRuns.id, executionId));

    await this.db
      .update(executionItems)
      .set({ status: 'cancelled', outcome: 'skipped', completedAt: new Date() })
      .where(
        and(
          eq(executionItems.executionRunId, executionId),
          inArray(executionItems.status, ['queued', 'preparing', 'running']),
        ),
      );

    await this.queueService.publishEvent({
      resourceType: 'execution',
      resourceId: executionId,
      eventType: 'execution.cancelled',
      data: { projectId: run.projectId, status: 'cancelled' },
    });

    return okResponse({ id: executionId, status: 'cancelled' });
  }

  @Post('execution-items/:itemId/retry')
  @HttpCode(202)
  @RequirePermissions('execution:run')
  async retryExecutionItem(@Param('itemId') itemId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;

    const rows = await this.db
      .select({
        item: executionItems,
        run: executionRuns,
        project: projects,
      })
      .from(executionItems)
      .innerJoin(executionRuns, eq(executionItems.executionRunId, executionRuns.id))
      .innerJoin(projects, eq(executionRuns.projectId, projects.id))
      .where(and(eq(executionItems.id, itemId), eq(projects.workspaceId, workspaceId)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution item not found.',
      });
    }

    const newExecutionId = crypto.randomUUID();
    await this.db.insert(executionRuns).values({
      id: newExecutionId,
      projectId: row.project.id,
      environmentId: row.run.environmentId,
      requestedBy: userId,
      runType: 'single',
      parentExecutionRunId: row.run.id,
      environmentSnapshot: row.run.environmentSnapshot,
      status: 'queued',
      outcomeSummary: { total: 1, pass: 0, fail: 0, inconclusive: 0, skipped: 0, passRate: null },
      browserName: 'chromium',
      concurrencySnapshot: 1,
    });

    await this.db.insert(executionItems).values({
      id: crypto.randomUUID(),
      executionRunId: newExecutionId,
      testCaseId: row.item.testCaseId,
      testCaseVersionId: row.item.testCaseVersionId,
      roleProfileId: row.item.roleProfileId,
      targetAccountId: row.item.targetAccountId,
      retryOfItemId: row.item.id,
      status: 'queued',
      attemptNumber: row.item.attemptNumber + 1,
      summary: row.item.summary,
    });

    await this.queueService.enqueueExecution(newExecutionId);
    return okResponse({
      id: newExecutionId,
      parentExecutionRunId: row.run.id,
      retryOfItemId: row.item.id,
      status: 'queued',
    });
  }

  @Get('executions/:executionId/compare/:otherExecutionId')
  @RequirePermissions('execution:read')
  async compareExecutions(
    @Param('executionId') executionId: string,
    @Param('otherExecutionId') otherExecutionId: string,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const [base, target] = await Promise.all([
      this.verifyExecution(executionId, workspaceId),
      this.verifyExecution(otherExecutionId, workspaceId),
    ]);

    const [baseItems, targetItems] = await Promise.all([
      this.db
        .select({
          item: executionItems,
          caseKey: testCases.caseKey,
          title: testCaseVersions.title,
        })
        .from(executionItems)
        .innerJoin(testCases, eq(executionItems.testCaseId, testCases.id))
        .innerJoin(testCaseVersions, eq(executionItems.testCaseVersionId, testCaseVersions.id))
        .where(eq(executionItems.executionRunId, executionId)),
      this.db
        .select({
          item: executionItems,
          caseKey: testCases.caseKey,
          title: testCaseVersions.title,
        })
        .from(executionItems)
        .innerJoin(testCases, eq(executionItems.testCaseId, testCases.id))
        .innerJoin(testCaseVersions, eq(executionItems.testCaseVersionId, testCaseVersions.id))
        .where(eq(executionItems.executionRunId, otherExecutionId)),
    ]);

    const baseByCase = new Map(baseItems.map((i) => [i.item.testCaseId, i]));
    const targetByCase = new Map(targetItems.map((i) => [i.item.testCaseId, i]));
    const allCaseIds = Array.from(new Set([...baseByCase.keys(), ...targetByCase.keys()]));

    const regressions: Array<Record<string, unknown>> = [];
    const fixed: Array<Record<string, unknown>> = [];
    const persistentFailures: Array<Record<string, unknown>> = [];
    const unchangedPass: Array<Record<string, unknown>> = [];
    const otherDiffs: Array<Record<string, unknown>> = [];

    for (const cid of allCaseIds) {
      const b = baseByCase.get(cid);
      const t = targetByCase.get(cid);
      const entry = {
        testCaseId: cid,
        caseKey: t?.caseKey ?? b?.caseKey ?? '',
        title: t?.title ?? b?.title ?? '',
        baseOutcome: b?.item.outcome ?? 'not_run',
        targetOutcome: t?.item.outcome ?? 'not_run',
      };

      if (b?.item.outcome === 'pass' && t?.item.outcome === 'fail') {
        regressions.push(entry);
      } else if (b?.item.outcome === 'fail' && t?.item.outcome === 'pass') {
        fixed.push(entry);
      } else if (b?.item.outcome === 'fail' && t?.item.outcome === 'fail') {
        persistentFailures.push(entry);
      } else if (b?.item.outcome === 'pass' && t?.item.outcome === 'pass') {
        unchangedPass.push(entry);
      } else {
        otherDiffs.push(entry);
      }
    }

    return okResponse({
      baseExecution: {
        id: base.run.id,
        createdAt: base.run.createdAt,
        status: base.run.status,
        outcomeSummary: base.run.outcomeSummary,
      },
      targetExecution: {
        id: target.run.id,
        createdAt: target.run.createdAt,
        status: target.run.status,
        outcomeSummary: target.run.outcomeSummary,
      },
      summary: {
        regressionsCount: regressions.length,
        fixedCount: fixed.length,
        persistentFailuresCount: persistentFailures.length,
        unchangedPassCount: unchangedPass.length,
        otherCount: otherDiffs.length,
      },
      regressions,
      fixed,
      persistentFailures,
      otherDiffs,
    });
  }
}

@Module({
  imports: [FailureAnalysisModule],
  controllers: [ExecutionsController],
})
export class ExecutionsModule { }

