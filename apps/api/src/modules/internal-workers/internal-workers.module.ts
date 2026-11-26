import crypto from 'node:crypto';
import {
  Body,
  Controller,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  aiModelProfiles,
  aiProviderConnections,
  aiTaskBindings,
  assertionResults,
  discoveredPages,
  discoveredRoutes,
  discoveredUiElements,
  discoveryRoleRuns,
  discoveryRuns,
  executionItems,
  executionRuns,
  knowledgeBaseVersions,
  observedApiEndpoints,
  projectEnvironments,
  projects,
  type QaDatabase,
  roleAccessObservations,
  stepResults,
  targetAccounts,
  targetRoleProfiles,
  testAssertions,
  testCaseVersions,
  testCases,
  testFixtures,
  testSteps,
} from '@qa-platform/db';
import type { SseEventType } from '@qa-platform/shared-types';
import { CryptoService, QA_DB } from '../../common/db.module';
import { WorkerTokenGuard } from '../../common/guards';
import { okResponse } from '../../common/http';
import { QueueService } from '../../common/queue.module';
import { ArtifactsModule, ArtifactsService } from '../artifacts/artifacts.module';
import {
  FailureAnalysisModule,
  FailureAnalysisService,
} from '../failure-analysis/failure-analysis.module';

export interface CompleteDiscoveryPayload {
  finalStatus: 'completed' | 'completed_with_warnings' | 'failed';
  errorCode?: string;
  errorMessageSafe?: string;
  summary: Record<string, unknown>;
  roleResults: Array<{
    roleRunId: string;
    targetAccountId?: string | null;
    status: string;
    pagesVisited: number;
    actionsAttempted: number;
    actionsBlocked: number;
    authOutcome?: 'verified' | 'invalid_credentials' | 'mfa_or_captcha_blocked' | 'not_applicable';
    summary: Record<string, unknown>;
  }>;
  routes: Array<{
    tempKey: string;
    normalizedPath: string;
    exampleUrl: string;
    routeType?: string;
    firstSeenRoleId?: string | null;
    visitStatus: string;
    source?: string;
    confidence?: number;
    metadata?: Record<string, unknown>;
  }>;
  pages: Array<{
    tempKey: string;
    routeTempKey: string;
    roleProfileId: string;
    title?: string | null;
    pageFingerprint: string;
    screenshotArtifactId?: string | null;
    metadata?: Record<string, unknown>;
  }>;
  uiElements: Array<{
    pageTempKey: string;
    elementType: string;
    accessibleName?: string | null;
    textExcerptRedacted?: string | null;
    locatorHint: Record<string, unknown>;
    visualMetadata?: Record<string, unknown>;
    source?: string;
    confidence?: number;
  }>;
  apiEndpoints: Array<{
    method: string;
    normalizedPath: string;
    host: string;
    contentType?: string | null;
    observedStatusCodes: number[];
    initiatingRouteTempKey?: string | null;
    roleProfileId?: string | null;
    occurrenceCount?: number;
    redactedSample?: Record<string, unknown>;
  }>;
  roleAccess: Array<{
    roleProfileId: string;
    routeTempKey?: string | null;
    actionKey?: string | null;
    accessObservation: string;
    evidenceArtifactId?: string | null;
  }>;
}

export interface CompleteExecutionItemPayload {
  executionItemId: string;
  status: 'completed' | 'failed_to_start' | 'cancelled';
  outcome: 'pass' | 'fail' | 'inconclusive' | 'skipped';
  durationMs: number;
  failureCode?: string | null;
  summary?: Record<string, unknown>;
  steps: Array<{
    sequence: number;
    status: 'passed' | 'failed' | 'skipped';
    durationMs: number;
    safeOutput?: Record<string, unknown>;
    errorCode?: string | null;
    errorMessageSafe?: string | null;
  }>;
  assertions: Array<{
    assertionId?: string | null;
    assertionSnapshot: Record<string, unknown>;
    status: 'passed' | 'failed';
    expectedRedacted: Record<string, unknown>;
    actualRedacted: Record<string, unknown>;
  }>;
  screenshotBase64?: string | null;
  consoleLogs?: string[];
  networkLogs?: Array<Record<string, unknown>>;
}

@Controller('internal/v1/workers')
@UseGuards(WorkerTokenGuard)
export class InternalWorkersController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(QueueService) private readonly queueService: QueueService,
    @Inject(ArtifactsService) private readonly artifactsService: ArtifactsService,
    @Inject(FailureAnalysisService) private readonly failureAnalysisService: FailureAnalysisService,
  ) {}

  @Post('heartbeat')
  heartbeat(
    @Body()
    body: {
      workerId: string;
      workerKind: 'discovery' | 'execution';
      activeJobs: number;
      memoryMb?: number;
    },
  ) {
    return okResponse({
      accepted: true,
      workerId: body.workerId,
      serverTime: new Date().toISOString(),
    });
  }

  @Post('jobs/:jobId/credentials')
  async getScopedJobCredentials(
    @Param('jobId') jobId: string,
    @Body() body: { jobType: 'discovery' | 'execution' },
  ) {
    if (body.jobType === 'execution') {
      const items = await this.db
        .select({
          targetAccountId: executionItems.targetAccountId,
          workspaceId: projects.workspaceId,
        })
        .from(executionItems)
        .innerJoin(executionRuns, eq(executionItems.executionRunId, executionRuns.id))
        .innerJoin(projects, eq(executionRuns.projectId, projects.id))
        .where(eq(executionItems.id, jobId))
        .limit(1);

      const item = items[0];
      let targetAccount: {
        username: string;
        password: string;
        loginStrategy: Record<string, unknown>;
      } | null = null;

      if (item?.targetAccountId) {
        const accRows = await this.db
          .select()
          .from(targetAccounts)
          .where(eq(targetAccounts.id, item.targetAccountId))
          .limit(1);
        const acc = accRows[0];
        if (acc) {
          targetAccount = {
            username: this.crypto.decrypt(acc.usernameCiphertext),
            password: this.crypto.decrypt(acc.passwordCiphertext),
            loginStrategy: acc.loginStrategy,
          };
        }
      }

      const aiSecrets: Record<string, unknown> = {};
      if (item?.workspaceId) {
        const bindings = await this.db
          .select({
            taskType: aiTaskBindings.taskType,
            provider: aiProviderConnections.provider,
            apiKeyCiphertext: aiProviderConnections.apiKeyCiphertext,
            baseUrl: aiProviderConnections.baseUrl,
            modelIdentifier: aiModelProfiles.modelIdentifier,
          })
          .from(aiTaskBindings)
          .innerJoin(aiModelProfiles, eq(aiTaskBindings.modelProfileId, aiModelProfiles.id))
          .innerJoin(
            aiProviderConnections,
            eq(aiModelProfiles.providerConnectionId, aiProviderConnections.id),
          )
          .where(eq(aiTaskBindings.workspaceId, item.workspaceId));

        for (const b of bindings) {
          aiSecrets[b.taskType] = {
            provider: b.provider,
            apiKey: this.crypto.decrypt(b.apiKeyCiphertext),
            baseUrl: b.baseUrl ?? undefined,
            modelIdentifier: b.modelIdentifier,
          };
        }
      }

      return okResponse({ jobId, jobType: body.jobType, targetAccount, aiSecrets });
    }

    return okResponse({
      jobId,
      jobType: body.jobType,
      targetAccount: null,
      aiSecrets: {},
    });
  }

  @Post('discoveries/:discoveryId/context')
  async getDiscoveryContext(@Param('discoveryId') discoveryId: string) {
    const runRows = await this.db
      .select({
        run: discoveryRuns,
        env: projectEnvironments,
        project: projects,
      })
      .from(discoveryRuns)
      .innerJoin(projectEnvironments, eq(discoveryRuns.environmentId, projectEnvironments.id))
      .innerJoin(projects, eq(discoveryRuns.projectId, projects.id))
      .where(eq(discoveryRuns.id, discoveryId))
      .limit(1);

    const row = runRows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Discovery run not found.',
      });
    }

    const roleRows = await this.db
      .select({
        roleRun: discoveryRoleRuns,
        roleProfile: targetRoleProfiles,
      })
      .from(discoveryRoleRuns)
      .innerJoin(targetRoleProfiles, eq(discoveryRoleRuns.roleProfileId, targetRoleProfiles.id))
      .where(eq(discoveryRoleRuns.discoveryRunId, discoveryId))
      .orderBy(asc(targetRoleProfiles.createdAt));

    const accountIds = roleRows
      .map((r) => r.roleRun.targetAccountId)
      .filter((id): id is string => Boolean(id));
    const accounts =
      accountIds.length > 0
        ? await this.db
            .select()
            .from(targetAccounts)
            .where(inArray(targetAccounts.id, accountIds))
        : [];
    const accountMap = new Map(accounts.map((a) => [a.id, a]));

    const roles = roleRows.map((rr) => {
      const acc = rr.roleRun.targetAccountId ? accountMap.get(rr.roleRun.targetAccountId) : undefined;
      return {
        roleRunId: rr.roleRun.id,
        roleProfileId: rr.roleProfile.id,
        roleName: rr.roleProfile.name,
        roleType: rr.roleProfile.roleType,
        targetAccount: acc
          ? {
              id: acc.id,
              label: acc.label,
              username: this.crypto.decrypt(acc.usernameCiphertext),
              password: this.crypto.decrypt(acc.passwordCiphertext),
              loginStrategy: acc.loginStrategy,
            }
          : null,
      };
    });

    if (row.run.status === 'queued') {
      await this.db
        .update(discoveryRuns)
        .set({ status: 'preparing', startedAt: new Date(), updatedAt: new Date() })
        .where(eq(discoveryRuns.id, discoveryId));
    }

    return okResponse({
      discoveryId,
      projectId: row.project.id,
      cancelRequested: row.run.status === 'cancelled',
      configSnapshot: row.run.configSnapshot,
      environment: {
        id: row.env.id,
        name: row.env.name,
        baseUrl: row.env.baseUrl,
        allowedHosts:
          row.env.allowedHosts.length > 0
            ? row.env.allowedHosts
            : [new URL(row.env.baseUrl).hostname],
      },
      roles,
    });
  }

  @Post('discoveries/:discoveryId/progress')
  async updateDiscoveryProgress(
    @Param('discoveryId') discoveryId: string,
    @Body()
    body: {
      status?: string;
      eventType?: SseEventType;
      roleRunId?: string;
      roleStatus?: string;
      pagesVisited?: number;
      actionsAttempted?: number;
      actionsBlocked?: number;
      summary?: Record<string, unknown>;
      screenshotBase64?: string;
      screenshotKey?: string;
    },
  ) {
    const runRows = await this.db
      .select({ status: discoveryRuns.status, projectId: discoveryRuns.projectId })
      .from(discoveryRuns)
      .where(eq(discoveryRuns.id, discoveryId))
      .limit(1);

    const current = runRows[0];
    if (!current) {
      return okResponse({ discoveryId, accepted: false, cancelRequested: true });
    }
    if (current.status === 'cancelled') {
      return okResponse({ discoveryId, accepted: true, cancelRequested: true });
    }

    let screenshotArtifactId: string | null = null;
    if (body.screenshotBase64) {
      const safeName = (body.screenshotKey ?? crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '_');
      const saved = await this.artifactsService.writeArtifact({
        projectId: current.projectId,
        discoveryRunId: discoveryId,
        artifactType: 'screenshot',
        relativeSubPath: `discoveries/${discoveryId}/${safeName}.png`,
        contentType: 'image/png',
        content: Buffer.from(body.screenshotBase64, 'base64'),
        retentionDays: 30,
      });
      screenshotArtifactId = saved.id;
    }

    if (body.status || body.summary) {
      await this.db
        .update(discoveryRuns)
        .set({
          ...(body.status ? { status: body.status } : {}),
          ...(body.summary ? { summary: body.summary } : {}),
          updatedAt: new Date(),
        })
        .where(eq(discoveryRuns.id, discoveryId));
    }

    if (body.roleRunId) {
      await this.db
        .update(discoveryRoleRuns)
        .set({
          ...(body.roleStatus ? { status: body.roleStatus } : {}),
          ...(body.roleStatus === 'authenticating' || body.roleStatus === 'exploring'
            ? { startedAt: new Date() }
            : {}),
          ...(typeof body.pagesVisited === 'number' ? { pagesVisited: body.pagesVisited } : {}),
          ...(typeof body.actionsAttempted === 'number' ? { actionsAttempted: body.actionsAttempted } : {}),
          ...(typeof body.actionsBlocked === 'number' ? { actionsBlocked: body.actionsBlocked } : {}),
        })
        .where(eq(discoveryRoleRuns.id, body.roleRunId));
    }

    await this.queueService.publishEvent({
      resourceType: 'discovery',
      resourceId: discoveryId,
      eventType: body.eventType ?? 'discovery.status.changed',
      data: {
        projectId: current.projectId,
        status: body.status ?? current.status,
        pagesVisited: body.pagesVisited,
        summary: body.summary,
      },
    });

    return okResponse({
      discoveryId,
      accepted: true,
      cancelRequested: false,
      screenshotArtifactId,
    });
  }

  @Post('discoveries/:discoveryId/complete')
  async completeDiscovery(
    @Param('discoveryId') discoveryId: string,
    @Body() body: CompleteDiscoveryPayload,
  ) {
    const runRows = await this.db
      .select()
      .from(discoveryRuns)
      .where(eq(discoveryRuns.id, discoveryId))
      .limit(1);

    const run = runRows[0];
    if (!run) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Discovery run not found.',
      });
    }

    if (run.status === 'cancelled') {
      return okResponse({ discoveryId, accepted: true, status: 'cancelled' });
    }

    // Update role runs and account verification statuses
    for (const rr of body.roleResults ?? []) {
      await this.db
        .update(discoveryRoleRuns)
        .set({
          status: rr.status,
          pagesVisited: rr.pagesVisited,
          actionsAttempted: rr.actionsAttempted,
          actionsBlocked: rr.actionsBlocked,
          completedAt: new Date(),
          summary: rr.summary ?? {},
        })
        .where(eq(discoveryRoleRuns.id, rr.roleRunId));

      if (rr.targetAccountId && rr.authOutcome && rr.authOutcome !== 'not_applicable') {
        await this.db
          .update(targetAccounts)
          .set({
            status: rr.authOutcome === 'verified' ? 'verified' : 'invalid',
            ...(rr.authOutcome === 'verified' ? { lastVerifiedAt: new Date() } : {}),
            updatedAt: new Date(),
          })
          .where(eq(targetAccounts.id, rr.targetAccountId));
      }
    }

    let kbId: string | null = null;
    let kbVersionNumber: number | null = null;

    if (body.finalStatus === 'completed' || body.finalStatus === 'completed_with_warnings') {
      const maxRows = await this.db
        .select({ maxVer: sql<number>`COALESCE(MAX(${knowledgeBaseVersions.versionNumber}), 0)` })
        .from(knowledgeBaseVersions)
        .where(eq(knowledgeBaseVersions.projectId, run.projectId));

      kbVersionNumber = Number(maxRows[0]?.maxVer ?? 0) + 1;
      kbId = crypto.randomUUID();

      await this.db.insert(knowledgeBaseVersions).values({
        id: kbId,
        projectId: run.projectId,
        discoveryRunId: discoveryId,
        versionNumber: kbVersionNumber,
        status: 'ready',
        coverageSummary: body.summary ?? {},
        createdBy: run.requestedBy,
      });

      const routeIdByTempKey = new Map<string, string>();
      for (const r of body.routes ?? []) {
        const routeId = crypto.randomUUID();
        routeIdByTempKey.set(r.tempKey, routeId);
        await this.db.insert(discoveredRoutes).values({
          id: routeId,
          knowledgeBaseVersionId: kbId,
          normalizedPath: r.normalizedPath.slice(0, 512),
          exampleUrl: r.exampleUrl,
          routeType: r.routeType ?? 'page',
          firstSeenRoleId: r.firstSeenRoleId ?? null,
          visitStatus: r.visitStatus,
          source: r.source ?? 'dom',
          confidence: r.confidence ?? 1,
          metadata: r.metadata ?? {},
        });
      }

      const pageIdByTempKey = new Map<string, string>();
      for (const p of body.pages ?? []) {
        const routeId = routeIdByTempKey.get(p.routeTempKey);
        if (!routeId) continue;
        const pageId = crypto.randomUUID();
        pageIdByTempKey.set(p.tempKey, pageId);
        await this.db.insert(discoveredPages).values({
          id: pageId,
          knowledgeBaseVersionId: kbId,
          routeId,
          roleProfileId: p.roleProfileId,
          title: p.title ? p.title.slice(0, 255) : null,
          pageFingerprint: p.pageFingerprint.slice(0, 128),
          screenshotArtifactId: p.screenshotArtifactId ?? null,
          metadata: p.metadata ?? {},
        });
      }

      for (const el of body.uiElements ?? []) {
        const pageId = pageIdByTempKey.get(el.pageTempKey);
        if (!pageId) continue;
        await this.db.insert(discoveredUiElements).values({
          id: crypto.randomUUID(),
          discoveredPageId: pageId,
          elementType: el.elementType.slice(0, 48),
          accessibleName: el.accessibleName ? el.accessibleName.slice(0, 255) : null,
          textExcerptRedacted: el.textExcerptRedacted ? el.textExcerptRedacted.slice(0, 500) : null,
          locatorHint: el.locatorHint ?? {},
          visualMetadata: el.visualMetadata ?? {},
          source: el.source ?? 'accessibility_tree',
          confidence: el.confidence ?? 1,
        });
      }

      for (const api of body.apiEndpoints ?? []) {
        const initiatingRouteId = api.initiatingRouteTempKey
          ? (routeIdByTempKey.get(api.initiatingRouteTempKey) ?? null)
          : null;
        await this.db.insert(observedApiEndpoints).values({
          id: crypto.randomUUID(),
          knowledgeBaseVersionId: kbId,
          method: api.method.slice(0, 16),
          normalizedPath: api.normalizedPath.slice(0, 512),
          host: api.host.slice(0, 255),
          contentType: api.contentType ? api.contentType.slice(0, 120) : null,
          observedStatusCodes: api.observedStatusCodes ?? [],
          initiatingRouteId,
          roleProfileId: api.roleProfileId ?? null,
          occurrenceCount: api.occurrenceCount ?? 1,
          redactedSample: api.redactedSample ?? {},
        });
      }

      for (const ra of body.roleAccess ?? []) {
        const routeId = ra.routeTempKey ? (routeIdByTempKey.get(ra.routeTempKey) ?? null) : null;
        await this.db.insert(roleAccessObservations).values({
          id: crypto.randomUUID(),
          knowledgeBaseVersionId: kbId,
          roleProfileId: ra.roleProfileId,
          routeId,
          actionKey: ra.actionKey ? ra.actionKey.slice(0, 160) : null,
          accessObservation: ra.accessObservation.slice(0, 32),
          evidenceArtifactId: ra.evidenceArtifactId ?? null,
        });
      }
    }

    await this.db
      .update(discoveryRuns)
      .set({
        status: body.finalStatus,
        completedAt: new Date(),
        summary: body.summary ?? {},
        errorCode: body.errorCode ?? null,
        errorMessageSafe: body.errorMessageSafe ?? null,
        updatedAt: new Date(),
      })
      .where(eq(discoveryRuns.id, discoveryId));

    await this.queueService.publishEvent({
      resourceType: 'discovery',
      resourceId: discoveryId,
      eventType: 'discovery.status.changed',
      data: {
        projectId: run.projectId,
        status: body.finalStatus,
        knowledgeBaseVersionId: kbId,
        versionNumber: kbVersionNumber,
      },
    });

    return okResponse({
      discoveryId,
      accepted: true,
      status: body.finalStatus,
      knowledgeBaseVersionId: kbId,
      versionNumber: kbVersionNumber,
    });
  }

  @Post('executions/:executionId/context')
  async getExecutionContext(
    @Param('executionId') executionId: string,
    @Body() body: { workerId?: string },
  ) {
    const runRows = await this.db
      .select({
        run: executionRuns,
        env: projectEnvironments,
        project: projects,
      })
      .from(executionRuns)
      .innerJoin(projectEnvironments, eq(executionRuns.environmentId, projectEnvironments.id))
      .innerJoin(projects, eq(executionRuns.projectId, projects.id))
      .where(eq(executionRuns.id, executionId))
      .limit(1);

    const row = runRows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution run not found.',
      });
    }

    if (row.run.status === 'queued') {
      await this.db
        .update(executionRuns)
        .set({
          status: 'running',
          startedAt: new Date(),
          workerId: body?.workerId ?? null,
        })
        .where(eq(executionRuns.id, executionId));

      await this.queueService.publishEvent({
        resourceType: 'execution',
        resourceId: executionId,
        eventType: 'execution.status.changed',
        data: { projectId: row.project.id, status: 'running' },
      });
    }

    // Load decrypted fixtures (project-wide + environment-specific)
    const fixtureRows = await this.db
      .select()
      .from(testFixtures)
      .where(eq(testFixtures.projectId, row.project.id));

    const fixtures: Record<string, string> = {};
    for (const f of fixtureRows) {
      if (f.environmentId && f.environmentId !== row.env.id) continue;
      if (f.valueType === 'encrypted_secret' && f.valueCiphertext) {
        fixtures[f.fixtureKey] = this.crypto.decrypt(f.valueCiphertext);
      } else if (f.valuePlaintextOrTemplate !== null) {
        fixtures[f.fixtureKey] = f.valuePlaintextOrTemplate;
      }
    }

    // Load items with versions, steps, assertions, roles, and accounts
    const itemRows = await this.db
      .select({
        item: executionItems,
        version: testCaseVersions,
        testCase: testCases,
      })
      .from(executionItems)
      .innerJoin(testCaseVersions, eq(executionItems.testCaseVersionId, testCaseVersions.id))
      .innerJoin(testCases, eq(executionItems.testCaseId, testCases.id))
      .where(eq(executionItems.executionRunId, executionId))
      .orderBy(asc(executionItems.id));

    const versionIds = Array.from(new Set(itemRows.map((i) => i.version.id)));
    const steps =
      versionIds.length > 0
        ? await this.db
            .select()
            .from(testSteps)
            .where(inArray(testSteps.testCaseVersionId, versionIds))
            .orderBy(asc(testSteps.sequence))
        : [];
    const assertions =
      versionIds.length > 0
        ? await this.db
            .select()
            .from(testAssertions)
            .where(inArray(testAssertions.testCaseVersionId, versionIds))
            .orderBy(asc(testAssertions.sequence))
        : [];

    const roleIds = itemRows
      .map((i) => i.item.roleProfileId)
      .filter((id): id is string => Boolean(id));
    const roles =
      roleIds.length > 0
        ? await this.db
            .select()
            .from(targetRoleProfiles)
            .where(inArray(targetRoleProfiles.id, roleIds))
        : [];
    const roleMap = new Map(roles.map((r) => [r.id, r]));

    const accountIds = itemRows
      .map((i) => i.item.targetAccountId)
      .filter((id): id is string => Boolean(id));
    const accounts =
      accountIds.length > 0
        ? await this.db
            .select()
            .from(targetAccounts)
            .where(inArray(targetAccounts.id, accountIds))
        : [];
    const accountMap = new Map(accounts.map((a) => [a.id, a]));

    const snapshot = row.run.environmentSnapshot as {
      baseUrl?: string;
      allowedHosts?: string[];
    };
    const baseUrl = snapshot.baseUrl ?? row.env.baseUrl;
    const allowedHosts =
      snapshot.allowedHosts && snapshot.allowedHosts.length > 0
        ? snapshot.allowedHosts
        : row.env.allowedHosts.length > 0
          ? row.env.allowedHosts
          : [new URL(baseUrl).hostname];

    return okResponse({
      executionId,
      projectId: row.project.id,
      cancelRequested: row.run.status === 'cancelled',
      baseUrl,
      allowedHosts,
      fixtures,
      items: itemRows.map((ir) => {
        const role = ir.item.roleProfileId ? roleMap.get(ir.item.roleProfileId) : undefined;
        const acc = ir.item.targetAccountId ? accountMap.get(ir.item.targetAccountId) : undefined;
        const verSteps = steps.filter((s) => s.testCaseVersionId === ir.version.id);
        const verAssertions = assertions.filter((a) => a.testCaseVersionId === ir.version.id);

        return {
          executionItemId: ir.item.id,
          status: ir.item.status,
          caseKey: ir.testCase.caseKey,
          versionNumber: ir.version.versionNumber,
          title: ir.version.title,
          category: ir.version.category,
          priority: ir.version.priority,
          preconditions: ir.version.preconditions,
          roleProfile: role
            ? { id: role.id, name: role.name, roleType: role.roleType }
            : null,
          targetAccount: acc
            ? {
                username: this.crypto.decrypt(acc.usernameCiphertext),
                password: this.crypto.decrypt(acc.passwordCiphertext),
                loginStrategy: acc.loginStrategy,
              }
            : null,
          steps: verSteps.map((s) => ({
            sequence: s.sequence,
            action: s.actionType,
            target: s.target ?? undefined,
            input: s.input ?? undefined,
            safetyClass: s.safetyClass,
            timeoutMs: s.timeoutMs,
            failurePolicy: s.failurePolicy,
            description: s.description ?? undefined,
          })),
          assertions: verAssertions.map((a) => ({
            id: a.id,
            sequence: a.sequence,
            type: a.assertionType,
            target: a.target,
            expected: a.expected,
            required: a.required,
            description: a.description ?? undefined,
          })),
        };
      }),
    });
  }

  @Post('executions/:executionId/progress')
  async updateExecutionProgress(
    @Param('executionId') executionId: string,
    @Body()
    body: {
      executionItemId?: string;
      eventType?: SseEventType;
      status?: string;
      stepSequence?: number;
      stepStatus?: string;
    },
  ) {
    const runRows = await this.db
      .select({ status: executionRuns.status, projectId: executionRuns.projectId })
      .from(executionRuns)
      .where(eq(executionRuns.id, executionId))
      .limit(1);

    const run = runRows[0];
    if (!run) {
      return okResponse({ executionId, accepted: false, cancelRequested: true });
    }
    if (run.status === 'cancelled') {
      return okResponse({ executionId, accepted: true, cancelRequested: true });
    }

    if (body.executionItemId && body.status === 'running') {
      await this.db
        .update(executionItems)
        .set({ status: 'running', startedAt: new Date() })
        .where(eq(executionItems.id, body.executionItemId));
    }

    await this.queueService.publishEvent({
      resourceType: 'execution',
      resourceId: executionId,
      eventType: body.eventType ?? 'execution.status.changed',
      data: {
        projectId: run.projectId,
        executionItemId: body.executionItemId,
        status: body.status ?? run.status,
        stepSequence: body.stepSequence,
        stepStatus: body.stepStatus,
      },
    });

    return okResponse({ executionId, accepted: true, cancelRequested: false });
  }

  @Post('executions/:executionId/item-complete')
  async completeExecutionItem(
    @Param('executionId') executionId: string,
    @Body() body: CompleteExecutionItemPayload,
  ) {
    const runRows = await this.db
      .select({ status: executionRuns.status, projectId: executionRuns.projectId })
      .from(executionRuns)
      .where(eq(executionRuns.id, executionId))
      .limit(1);

    const run = runRows[0];
    if (!run) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution run not found.',
      });
    }

    const projectId = run.projectId;
    const itemId = body.executionItemId;

    // Save artifacts
    let screenshotArtifactId: string | null = null;
    if (body.screenshotBase64) {
      const saved = await this.artifactsService.writeArtifact({
        projectId,
        executionRunId: executionId,
        executionItemId: itemId,
        artifactType: 'screenshot',
        relativeSubPath: `executions/${executionId}/${itemId}/final.png`,
        contentType: 'image/png',
        content: Buffer.from(body.screenshotBase64, 'base64'),
        retentionDays: 30,
      });
      screenshotArtifactId = saved.id;
    }

    if (body.consoleLogs && body.consoleLogs.length > 0) {
      await this.artifactsService.writeArtifact({
        projectId,
        executionRunId: executionId,
        executionItemId: itemId,
        artifactType: 'console_log',
        relativeSubPath: `executions/${executionId}/${itemId}/console.log`,
        contentType: 'text/plain; charset=utf-8',
        content: body.consoleLogs.join('\n'),
        retentionDays: 30,
      });
    }

    if (body.networkLogs && body.networkLogs.length > 0) {
      await this.artifactsService.writeArtifact({
        projectId,
        executionRunId: executionId,
        executionItemId: itemId,
        artifactType: 'network_log',
        relativeSubPath: `executions/${executionId}/${itemId}/network.json`,
        contentType: 'application/json; charset=utf-8',
        content: JSON.stringify(body.networkLogs, null, 2),
        retentionDays: 30,
      });
    }

    // Save step results
    for (const st of body.steps ?? []) {
      await this.db.insert(stepResults).values({
        id: crypto.randomUUID(),
        executionItemId: itemId,
        sequence: st.sequence,
        status: st.status,
        durationMs: st.durationMs,
        safeOutput: st.safeOutput ?? {},
        errorCode: st.errorCode ?? null,
        errorMessageSafe: st.errorMessageSafe ?? null,
      });
    }

    // Save assertion results
    for (const asrt of body.assertions ?? []) {
      await this.db.insert(assertionResults).values({
        id: crypto.randomUUID(),
        executionItemId: itemId,
        assertionId: asrt.assertionId ?? null,
        assertionSnapshot: asrt.assertionSnapshot,
        status: asrt.status,
        expectedRedacted: asrt.expectedRedacted,
        actualRedacted: asrt.actualRedacted,
        evidenceArtifactId: screenshotArtifactId,
      });
    }

    await this.db
      .update(executionItems)
      .set({
        status: body.status,
        outcome: body.outcome,
        completedAt: new Date(),
        durationMs: body.durationMs,
        failureCode: body.failureCode ?? null,
        summary: body.summary ?? {},
      })
      .where(eq(executionItems.id, itemId));

    await this.queueService.publishEvent({
      resourceType: 'execution',
      resourceId: executionId,
      eventType: 'execution.item.completed',
      data: {
        projectId,
        executionItemId: itemId,
        status: body.status,
        outcome: body.outcome,
        durationMs: body.durationMs,
      },
    });

    if (body.outcome === 'fail' || body.outcome === 'inconclusive') {
      void this.failureAnalysisService.analyzeExecutionItem(itemId).catch(() => undefined);
    }

    return okResponse({
      executionId,
      executionItemId: itemId,
      accepted: true,
      cancelRequested: run.status === 'cancelled',
    });
  }

  @Post('executions/:executionId/complete')
  async completeExecution(
    @Param('executionId') executionId: string,
    @Body() body: { browserVersion?: string; workerId?: string },
  ) {
    const runRows = await this.db
      .select()
      .from(executionRuns)
      .where(eq(executionRuns.id, executionId))
      .limit(1);

    const run = runRows[0];
    if (!run) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution run not found.',
      });
    }

    const items = await this.db
      .select()
      .from(executionItems)
      .where(eq(executionItems.executionRunId, executionId));

    const pass = items.filter((i) => i.outcome === 'pass').length;
    const fail = items.filter((i) => i.outcome === 'fail').length;
    const inconclusive = items.filter((i) => i.outcome === 'inconclusive').length;
    const skipped = items.filter((i) => i.outcome === 'skipped').length;
    const cancelled = items.filter((i) => i.status === 'cancelled').length;
    const passFailDenom = pass + fail;
    const passRate = passFailDenom > 0 ? Math.round((pass / passFailDenom) * 1000) / 10 : null;

    const outcomeSummary = {
      total: items.length,
      pass,
      fail,
      inconclusive,
      skipped,
      cancelled,
      passRate,
      passRateFormula: 'PASS / (PASS + FAIL)',
    };

    const finalStatus =
      run.status === 'cancelled'
        ? 'cancelled'
        : inconclusive > 0
          ? 'completed_with_warnings'
          : 'completed';

    await this.db
      .update(executionRuns)
      .set({
        status: finalStatus,
        outcomeSummary,
        browserVersion: body.browserVersion ?? run.browserVersion,
        workerId: body.workerId ?? run.workerId,
        completedAt: new Date(),
      })
      .where(eq(executionRuns.id, executionId));

    await this.queueService.publishEvent({
      resourceType: 'execution',
      resourceId: executionId,
      eventType: finalStatus === 'cancelled' ? 'execution.cancelled' : 'execution.completed',
      data: {
        projectId: run.projectId,
        status: finalStatus,
        outcomeSummary,
      },
    });

    return okResponse({
      executionId,
      status: finalStatus,
      outcomeSummary,
    });
  }
}

@Module({
  imports: [ArtifactsModule, FailureAnalysisModule],
  controllers: [InternalWorkersController],
})
export class InternalWorkersModule {}
