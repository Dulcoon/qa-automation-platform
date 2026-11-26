import { Controller, Get, Inject, Module, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  aiProviderConnections,
  aiTaskBindings,
  discoveryRuns,
  executionItems,
  executionRuns,
  knowledgeBaseVersions,
  projectEnvironments,
  projects,
  type QaDatabase,
  targetAccounts,
  targetRoleProfiles,
  testCaseVersions,
  testCases,
  testSuites,
} from '@qa-platform/db';
import { QA_DB } from '../../common/db.module';
import {
  CsrfGuard,
  RequirePermissions,
  type RequestWithSession,
  SessionAuthGuard,
  WorkspaceRbacGuard,
} from '../../common/guards';
import { okResponse } from '../../common/http';

@Controller('api/v1')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class DashboardController {
  constructor(@Inject(QA_DB) private readonly db: QaDatabase) { }

  @Get('dashboard')
  @RequirePermissions('project:read')
  async getWorkspaceDashboard(@Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const projRows = await this.db
      .select()
      .from(projects)
      .where(eq(projects.workspaceId, workspaceId))
      .orderBy(desc(projects.updatedAt));

    const projectIds = projRows.map((p) => p.id);
    const projectMap = new Map(projRows.map((p) => [p.id, p.name]));

    const [aiRows, bindingRows] = await Promise.all([
      this.db
        .select({ id: aiProviderConnections.id })
        .from(aiProviderConnections)
        .where(eq(aiProviderConnections.workspaceId, workspaceId)),
      this.db
        .select({ id: aiTaskBindings.id })
        .from(aiTaskBindings)
        .where(eq(aiTaskBindings.workspaceId, workspaceId)),
    ]);

    if (projectIds.length === 0) {
      return okResponse({
        workspaceId,
        activeProjects: 0,
        totalProjects: 0,
        totalEnvironments: 0,
        totalRoleProfiles: 0,
        totalTargetAccounts: 0,
        aiConnectionsConfigured: aiRows.length,
        aiTaskBindingsConfigured: bindingRows.length,
        totalTestCases: 0,
        approvedTestCases: 0,
        executionMetrics: {
          totalRuns: 0,
          pass: 0,
          fail: 0,
          inconclusive: 0,
          passRate: null,
        },
        recentExecutions: [],
        recentDiscoveries: [],
        recentFailures: [],
      });
    }

    const [envRows, roleRows, casesRows, discRows, execRows] = await Promise.all([
      this.db
        .select({ id: projectEnvironments.id })
        .from(projectEnvironments)
        .where(inArray(projectEnvironments.projectId, projectIds)),
      this.db
        .select({ id: targetRoleProfiles.id })
        .from(targetRoleProfiles)
        .where(inArray(targetRoleProfiles.projectId, projectIds)),
      this.db
        .select({
          id: testCases.id,
          currentApprovedVersionId: testCases.currentApprovedVersionId,
          isDeprecated: testCases.isDeprecated,
        })
        .from(testCases)
        .where(inArray(testCases.projectId, projectIds)),
      this.db
        .select()
        .from(discoveryRuns)
        .where(inArray(discoveryRuns.projectId, projectIds))
        .orderBy(desc(discoveryRuns.createdAt))
        .limit(8),
      this.db
        .select()
        .from(executionRuns)
        .where(inArray(executionRuns.projectId, projectIds))
        .orderBy(desc(executionRuns.createdAt))
        .limit(12),
    ]);

    const roleIds = roleRows.map((r) => r.id);
    const accountRows =
      roleIds.length > 0
        ? await this.db
          .select({ id: targetAccounts.id })
          .from(targetAccounts)
          .where(inArray(targetAccounts.roleProfileId, roleIds))
        : [];

    let passTotal = 0;
    let failTotal = 0;
    let inconclusiveTotal = 0;
    for (const r of execRows) {
      const s = r.outcomeSummary as { pass?: number; fail?: number; inconclusive?: number };
      passTotal += Number(s.pass ?? 0);
      failTotal += Number(s.fail ?? 0);
      inconclusiveTotal += Number(s.inconclusive ?? 0);
    }
    const denom = passTotal + failTotal;
    const passRate = denom > 0 ? Math.round((passTotal / denom) * 1000) / 10 : null;

    const recentRunIds = execRows.map((e) => e.id);
    const recentFailures =
      recentRunIds.length > 0
        ? await this.db
          .select({
            itemId: executionItems.id,
            executionRunId: executionItems.executionRunId,
            projectId: executionRuns.projectId,
            outcome: executionItems.outcome,
            completedAt: executionItems.completedAt,
            caseKey: testCases.caseKey,
            title: testCaseVersions.title,
          })
          .from(executionItems)
          .innerJoin(executionRuns, eq(executionItems.executionRunId, executionRuns.id))
          .innerJoin(testCases, eq(executionItems.testCaseId, testCases.id))
          .innerJoin(testCaseVersions, eq(executionItems.testCaseVersionId, testCaseVersions.id))
          .where(
            and(
              inArray(executionItems.executionRunId, recentRunIds),
              inArray(executionItems.outcome, ['fail', 'inconclusive']),
            ),
          )
          .orderBy(desc(executionItems.completedAt))
          .limit(8)
        : [];

    return okResponse({
      workspaceId,
      activeProjects: projRows.filter((p) => p.status === 'active').length,
      totalProjects: projRows.length,
      totalEnvironments: envRows.length,
      totalRoleProfiles: roleRows.length,
      totalTargetAccounts: accountRows.length,
      aiConnectionsConfigured: aiRows.length,
      aiTaskBindingsConfigured: bindingRows.length,
      totalTestCases: casesRows.filter((c) => !c.isDeprecated).length,
      approvedTestCases: casesRows.filter((c) => !c.isDeprecated && c.currentApprovedVersionId).length,
      executionMetrics: {
        totalRuns: execRows.length,
        pass: passTotal,
        fail: failTotal,
        inconclusive: inconclusiveTotal,
        passRate,
      },
      recentExecutions: execRows.slice(0, 6).map((e) => ({
        ...e,
        projectName: projectMap.get(e.projectId) ?? '',
      })),
      recentDiscoveries: discRows.slice(0, 6).map((d) => ({
        ...d,
        projectName: projectMap.get(d.projectId) ?? '',
      })),
      recentFailures: recentFailures.map((f) => ({
        ...f,
        projectName: projectMap.get(f.projectId) ?? '',
      })),
    });
  }

  @Get('projects/:projectId/dashboard')
  @RequirePermissions('project:read')
  async getProjectDashboard(
    @Param('projectId') projectId: string,
    @Req() req: RequestWithSession,
  ) {
    const projRows = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, req.qaSession!.workspaceId!)))
      .limit(1);
    if (!projRows[0]) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found.' });
    }

    const [cases, suites, disc, kbs, execs] = await Promise.all([
      this.db.select().from(testCases).where(eq(testCases.projectId, projectId)),
      this.db.select({ id: testSuites.id }).from(testSuites).where(eq(testSuites.projectId, projectId)),
      this.db
        .select()
        .from(discoveryRuns)
        .where(eq(discoveryRuns.projectId, projectId))
        .orderBy(desc(discoveryRuns.createdAt))
        .limit(5),
      this.db
        .select()
        .from(knowledgeBaseVersions)
        .where(eq(knowledgeBaseVersions.projectId, projectId))
        .orderBy(desc(knowledgeBaseVersions.versionNumber))
        .limit(1),
      this.db
        .select()
        .from(executionRuns)
        .where(eq(executionRuns.projectId, projectId))
        .orderBy(desc(executionRuns.createdAt))
        .limit(5),
    ]);

    const activeCases = cases.filter((c) => !c.isDeprecated);
    const approvedCases = activeCases.filter((c) => Boolean(c.currentApprovedVersionId));

    return okResponse({
      projectId,
      totals: {
        testCases: activeCases.length,
        approvedTestCases: approvedCases.length,
        draftOrReviewCases: activeCases.length - approvedCases.length,
        testSuites: suites.length,
        discoveryRuns: disc.length,
        executionRuns: execs.length,
      },
      latestKnowledgeBase: kbs[0] ?? null,
      latestDiscovery: disc[0] ?? null,
      latestExecution: execs[0] ?? null,
    });
  }
}

@Module({
  controllers: [DashboardController],
})
export class DashboardModule { }

