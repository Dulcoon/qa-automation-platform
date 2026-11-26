import crypto from 'node:crypto';
import {
  BadRequestException,
  Body,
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
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  projects,
  type QaDatabase,
  testCaseVersions,
  testCases,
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

const CreateSuiteSchema = z.object({
  name: z.string().min(2).max(160),
  description: z.string().max(1000).optional(),
  tags: z.array(z.string().min(1).max(40)).max(15).optional(),
  testCaseIds: z.array(z.string().uuid()).optional(),
});

const UpdateSuiteSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  description: z.string().max(1000).nullable().optional(),
  tags: z.array(z.string().min(1).max(40)).max(15).optional(),
  status: z.enum(['active', 'archived']).optional(),
});

const SetSuiteItemsSchema = z.object({
  testCaseIds: z.array(z.string().uuid()),
});

@Controller('api/v1')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class TestSuitesController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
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

  private async verifySuite(suiteId: string, workspaceId: string) {
    const rows = await this.db
      .select({ suite: testSuites, project: projects })
      .from(testSuites)
      .innerJoin(projects, eq(testSuites.projectId, projects.id))
      .where(and(eq(testSuites.id, suiteId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (!rows[0]) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Test suite not found in active workspace.',
      });
    }
    return rows[0];
  }

  private async replaceSuiteItems(suiteId: string, projectId: string, testCaseIds: string[]) {
    const uniqueIds = Array.from(new Set(testCaseIds));
    if (uniqueIds.length > 0) {
      const validCases = await this.db
        .select({ id: testCases.id })
        .from(testCases)
        .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, uniqueIds)));
      if (validCases.length !== uniqueIds.length) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Satu atau lebih test case tidak berasal dari project yang sama.',
        });
      }
    }

    await this.db.delete(testSuiteItems).where(eq(testSuiteItems.testSuiteId, suiteId));

    for (let idx = 0; idx < uniqueIds.length; idx++) {
      await this.db.insert(testSuiteItems).values({
        id: crypto.randomUUID(),
        testSuiteId: suiteId,
        testCaseId: uniqueIds[idx]!,
        sequence: idx + 1,
        isEnabled: true,
      });
    }
  }

  @Get('projects/:projectId/test-suites')
  @RequirePermissions('test_suite:read')
  async listSuites(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    await this.verifyProject(projectId, req.qaSession!.workspaceId!);

    const suites = await this.db
      .select()
      .from(testSuites)
      .where(eq(testSuites.projectId, projectId))
      .orderBy(desc(testSuites.updatedAt));

    const suiteIds = suites.map((s) => s.id);
    const items =
      suiteIds.length > 0
        ? await this.db
          .select({
            suiteItem: testSuiteItems,
            testCase: testCases,
          })
          .from(testSuiteItems)
          .innerJoin(testCases, eq(testSuiteItems.testCaseId, testCases.id))
          .where(inArray(testSuiteItems.testSuiteId, suiteIds))
          .orderBy(asc(testSuiteItems.sequence))
        : [];

    return okResponse({
      projectId,
      suites: suites.map((suite) => {
        const memberItems = items.filter((i) => i.suiteItem.testSuiteId === suite.id);
        const runnableCount = memberItems.filter(
          (m) => m.suiteItem.isEnabled && m.testCase.currentApprovedVersionId && !m.testCase.isDeprecated,
        ).length;
        return {
          ...suite,
          totalCases: memberItems.length,
          runnableApprovedCases: runnableCount,
          testCaseIds: memberItems.map((m) => m.testCase.id),
        };
      }),
    });
  }

  @Post('projects/:projectId/test-suites')
  @HttpCode(201)
  @RequirePermissions('test_suite:write')
  async createSuite(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    await this.verifyProject(projectId, workspaceId);
    const body = parseOrThrow(CreateSuiteSchema, rawBody);

    const suiteId = crypto.randomUUID();
    await this.db.insert(testSuites).values({
      id: suiteId,
      projectId,
      name: body.name,
      description: body.description ?? null,
      tags: body.tags ?? [],
      status: 'active',
      createdBy: userId,
    });

    if (body.testCaseIds && body.testCaseIds.length > 0) {
      await this.replaceSuiteItems(suiteId, projectId, body.testCaseIds);
    }

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId,
      eventType: 'test_suite.created',
      resourceType: 'test_suite',
      resourceId: suiteId,
      metadataRedacted: { name: body.name, itemCount: body.testCaseIds?.length ?? 0 },
    });

    return okResponse({ id: suiteId, projectId, name: body.name });
  }

  @Get('test-suites/:suiteId')
  @RequirePermissions('test_suite:read')
  async getSuiteDetail(@Param('suiteId') suiteId: string, @Req() req: RequestWithSession) {
    const { suite } = await this.verifySuite(suiteId, req.qaSession!.workspaceId!);

    const itemRows = await this.db
      .select({
        suiteItem: testSuiteItems,
        testCase: testCases,
      })
      .from(testSuiteItems)
      .innerJoin(testCases, eq(testSuiteItems.testCaseId, testCases.id))
      .where(eq(testSuiteItems.testSuiteId, suiteId))
      .orderBy(asc(testSuiteItems.sequence));

    const versionIds = Array.from(
      new Set(
        itemRows
          .flatMap((r) => [r.testCase.currentApprovedVersionId, r.testCase.latestVersionId])
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const versions =
      versionIds.length > 0
        ? await this.db.select().from(testCaseVersions).where(inArray(testCaseVersions.id, versionIds))
        : [];
    const verMap = new Map(versions.map((v) => [v.id, v]));

    return okResponse({
      ...suite,
      items: itemRows.map((r) => {
        const ver =
          (r.testCase.currentApprovedVersionId
            ? verMap.get(r.testCase.currentApprovedVersionId)
            : undefined) ??
          (r.testCase.latestVersionId ? verMap.get(r.testCase.latestVersionId) : undefined) ??
          null;
        return {
          ...r.suiteItem,
          caseKey: r.testCase.caseKey,
          isDeprecated: r.testCase.isDeprecated,
          currentApprovedVersionId: r.testCase.currentApprovedVersionId,
          title: ver?.title ?? r.testCase.caseKey,
          priority: ver?.priority ?? 'medium',
          category: ver?.category ?? 'functional',
          versionNumber: ver?.versionNumber ?? 1,
        };
      }),
    });
  }

  @Patch('test-suites/:suiteId')
  @RequirePermissions('test_suite:write')
  async updateSuite(
    @Param('suiteId') suiteId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const { suite } = await this.verifySuite(suiteId, req.qaSession!.workspaceId!);
    const body = parseOrThrow(UpdateSuiteSchema, rawBody);

    await this.db
      .update(testSuites)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        updatedAt: new Date(),
      })
      .where(eq(testSuites.id, suite.id));

    return okResponse({ id: suite.id, updated: true });
  }

  @Put('test-suites/:suiteId/items')
  @RequirePermissions('test_suite:write')
  async setSuiteItems(
    @Param('suiteId') suiteId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const { suite } = await this.verifySuite(suiteId, req.qaSession!.workspaceId!);
    const body = parseOrThrow(SetSuiteItemsSchema, rawBody);
    await this.replaceSuiteItems(suite.id, suite.projectId, body.testCaseIds);
    await this.db.update(testSuites).set({ updatedAt: new Date() }).where(eq(testSuites.id, suite.id));
    return okResponse({ id: suite.id, itemCount: body.testCaseIds.length });
  }

  @Delete('test-suites/:suiteId')
  @RequirePermissions('test_suite:write')
  async deleteSuite(@Param('suiteId') suiteId: string, @Req() req: RequestWithSession) {
    const { suite } = await this.verifySuite(suiteId, req.qaSession!.workspaceId!);
    await this.db.delete(testSuites).where(eq(testSuites.id, suite.id));
    return okResponse({ id: suite.id, deleted: true });
  }
}

@Module({
  controllers: [TestSuitesController],
})
export class TestSuitesModule { }

