import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import {
  Body,
  Controller,
  Get,
  GoneException,
  HttpCode,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import {
  artifacts,
  executionItems,
  executionRuns,
  failureAnalyses,
  projectEnvironments,
  projects,
  qaReports,
  type QaDatabase,
  targetRoleProfiles,
  testCaseVersions,
  testCases,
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
import { ArtifactsModule, ArtifactsService } from '../artifacts/artifacts.module';

const CreateReportSchema = z.object({
  executionRunId: z.string().uuid(),
  reportType: z.enum(['run_summary', 'executive_release', 'technical_audit']).default('run_summary'),
  format: z.enum(['html', 'csv', 'json']).default('html'),
});

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeCsv(raw: string): string {
  const str = raw.replace(/"/g, '""');
  return /[",\n\r]/.test(str) ? `"${str}"` : str;
}

@Controller('api/v1')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class ReportsController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(ArtifactsService) private readonly artifactsService: ArtifactsService,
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

  @Post('projects/:projectId/reports')
  @HttpCode(201)
  @RequirePermissions('report:generate')
  async generateReport(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    const project = await this.verifyProject(projectId, workspaceId);
    const body = parseOrThrow(CreateReportSchema, rawBody);

    const runRows = await this.db
      .select({
        run: executionRuns,
        env: projectEnvironments,
      })
      .from(executionRuns)
      .innerJoin(projectEnvironments, eq(executionRuns.environmentId, projectEnvironments.id))
      .where(and(eq(executionRuns.id, body.executionRunId), eq(executionRuns.projectId, projectId)))
      .limit(1);

    const runRow = runRows[0];
    if (!runRow) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution run tidak ditemukan pada project ini.',
      });
    }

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
      .where(eq(executionItems.executionRunId, body.executionRunId))
      .orderBy(asc(testCases.caseKey));

    const itemIds = items.map((i) => i.item.id);
    const analyses =
      itemIds.length > 0
        ? await this.db
          .select()
          .from(failureAnalyses)
          .where(inArray(failureAnalyses.executionItemId, itemIds))
        : [];
    const analysisMap = new Map(analyses.map((a) => [a.executionItemId, a]));

    const pass = items.filter((i) => i.item.outcome === 'pass').length;
    const fail = items.filter((i) => i.item.outcome === 'fail').length;
    const inconclusive = items.filter((i) => i.item.outcome === 'inconclusive').length;
    const skipped = items.filter((i) => i.item.outcome === 'skipped').length;
    const passRate = pass + fail > 0 ? Math.round((pass / (pass + fail)) * 1000) / 10 : null;

    const summary = {
      projectName: project.name,
      environmentName: runRow.env.name,
      baseUrl: runRow.env.baseUrl,
      executionRunId: runRow.run.id,
      runType: runRow.run.runType,
      runStatus: runRow.run.status,
      generatedAt: new Date().toISOString(),
      metrics: {
        total: items.length,
        pass,
        fail,
        inconclusive,
        skipped,
        passRate,
        passRateFormula: 'PASS / (PASS + FAIL)',
      },
    };

    const reportId = crypto.randomUUID();
    let content = '';
    let contentType = 'application/json; charset=utf-8';
    let ext = 'json';

    if (body.format === 'json') {
      content = JSON.stringify(
        {
          summary,
          items: items.map((i) => {
            const fa = analysisMap.get(i.item.id);
            return {
              caseKey: i.caseKey,
              versionNumber: i.versionNumber,
              title: i.title,
              category: i.category,
              priority: i.priority,
              roleName: i.roleName ?? 'Guest',
              outcome: i.item.outcome,
              durationMs: i.item.durationMs,
              classification: fa?.classification ?? null,
              likelyRootCause: fa?.likelyRootCause ?? null,
            };
          }),
        },
        null,
        2,
      );
    } else if (body.format === 'csv') {
      contentType = 'text/csv; charset=utf-8';
      ext = 'csv';
      const header = [
        'case_key',
        'version',
        'title',
        'category',
        'priority',
        'role',
        'outcome',
        'duration_ms',
        'failure_classification',
        'likely_root_cause',
      ].join(',');
      const lines = items.map((i) => {
        const fa = analysisMap.get(i.item.id);
        return [
          escapeCsv(i.caseKey),
          String(i.versionNumber),
          escapeCsv(i.title),
          escapeCsv(i.category),
          escapeCsv(i.priority),
          escapeCsv(i.roleName ?? 'Guest'),
          escapeCsv(i.item.outcome ?? 'inconclusive'),
          String(i.item.durationMs ?? 0),
          escapeCsv(fa?.classification ?? ''),
          escapeCsv(fa?.likelyRootCause ?? ''),
        ].join(',');
      });
      content = [header, ...lines].join('\n');
    } else {
      contentType = 'text/html; charset=utf-8';
      ext = 'html';
      const rowsHtml = items
        .map((i) => {
          const fa = analysisMap.get(i.item.id);
          return `<tr>
            <td><code>${escapeHtml(i.caseKey)}</code> (v${i.versionNumber})</td>
            <td>${escapeHtml(i.title)}</td>
            <td>${escapeHtml(i.category)}</td>
            <td>${escapeHtml(i.priority)}</td>
            <td>${escapeHtml(i.roleName ?? 'Guest')}</td>
            <td><strong>${escapeHtml((i.item.outcome ?? 'inconclusive').toUpperCase())}</strong></td>
            <td>${i.item.durationMs ?? 0} ms</td>
            <td>${fa ? `<strong>${escapeHtml(fa.classification ?? '')}</strong>: ${escapeHtml(fa.likelyRootCause ?? '')}` : '-'}</td>
          </tr>`;
        })
        .join('\n');

      content = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>QA Report - ${escapeHtml(project.name)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #16181D; background: #F7F6F2; margin: 0; padding: 32px; line-height: 1.5; }
    .sheet { max-width: 1120px; margin: 0 auto; background: #FFFFFF; border: 1px solid #E2E0D8; border-radius: 8px; padding: 28px; }
    h1 { margin-top: 0; font-size: 24px; }
    .meta { color: #525866; font-size: 14px; margin-bottom: 20px; }
    .metrics { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; margin-bottom: 24px; }
    .metric { border: 1px solid #E2E0D8; border-radius: 6px; padding: 12px; background: #FAF9F6; }
    .metric .label { font-size: 12px; color: #525866; text-transform: uppercase; }
    .metric .val { font-size: 22px; font-weight: 700; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { border-bottom: 1px solid #E2E0D8; text-align: left; padding: 10px 8px; vertical-align: top; }
    th { background: #F7F6F2; font-weight: 600; }
    code { font-family: monospace; background: #F0EFEA; padding: 2px 5px; border-radius: 4px; }
  </style>
</head>
<body>
  <div class="sheet">
    <h1>Laporan QA Blackbox: ${escapeHtml(project.name)}</h1>
    <div class="meta">
      Environment: <strong>${escapeHtml(runRow.env.name)}</strong> (${escapeHtml(runRow.env.baseUrl)}) |
      Run ID: <code>${escapeHtml(runRow.run.id)}</code> |
      Dibuat pada: ${escapeHtml(summary.generatedAt)}
    </div>
    <div class="metrics">
      <div class="metric"><div class="label">Pass Rate (PASS / PASS+FAIL)</div><div class="val">${passRate !== null ? `${passRate}%` : 'N/A'}</div></div>
      <div class="metric"><div class="label">Pass</div><div class="val">${pass}</div></div>
      <div class="metric"><div class="label">Fail</div><div class="val">${fail}</div></div>
      <div class="metric"><div class="label">Inconclusive</div><div class="val">${inconclusive}</div></div>
      <div class="metric"><div class="label">Total Kasus</div><div class="val">${items.length}</div></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Kode</th>
          <th>Judul Pengujian</th>
          <th>Kategori</th>
          <th>Prioritas</th>
          <th>Role</th>
          <th>Outcome</th>
          <th>Durasi</th>
          <th>Diagnostik Kegagalan (Indikatif)</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  </div>
</body>
</html>`;
    }

    const savedArtifact = await this.artifactsService.writeArtifact({
      projectId,
      executionRunId: body.executionRunId,
      artifactType: 'report_file',
      relativeSubPath: `reports/${projectId}/${reportId}.${ext}`,
      contentType,
      content,
      retentionDays: 90,
    });

    await this.db.insert(qaReports).values({
      id: reportId,
      projectId,
      executionRunId: body.executionRunId,
      reportType: body.reportType,
      format: body.format,
      storageArtifactId: savedArtifact.id,
      summary,
      generatedBy: userId,
    });

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId,
      eventType: 'report.generated',
      resourceType: 'qa_report',
      resourceId: reportId,
      metadataRedacted: { format: body.format, reportType: body.reportType },
    });

    return okResponse({
      id: reportId,
      projectId,
      executionRunId: body.executionRunId,
      reportType: body.reportType,
      format: body.format,
      storageArtifactId: savedArtifact.id,
      summary,
    });
  }

  @Get('projects/:projectId/reports')
  @RequirePermissions('report:read')
  async listReports(@Param('projectId') projectId: string, @Req() req: RequestWithSession) {
    await this.verifyProject(projectId, req.qaSession!.workspaceId!);
    const rows = await this.db
      .select()
      .from(qaReports)
      .where(eq(qaReports.projectId, projectId))
      .orderBy(desc(qaReports.createdAt));
    return okResponse({ projectId, reports: rows });
  }

  @Get('reports/:reportId')
  @RequirePermissions('report:read')
  async getReport(@Param('reportId') reportId: string, @Req() req: RequestWithSession) {
    const rows = await this.db
      .select({ report: qaReports })
      .from(qaReports)
      .innerJoin(projects, eq(qaReports.projectId, projects.id))
      .where(and(eq(qaReports.id, reportId), eq(projects.workspaceId, req.qaSession!.workspaceId!)))
      .limit(1);
    if (!rows[0]) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Report not found.' });
    }
    return okResponse(rows[0].report);
  }

  @Get('reports/:reportId/download')
  @RequirePermissions('report:read')
  async downloadReport(
    @Param('reportId') reportId: string,
    @Req() req: RequestWithSession,
    @Res() res: Response,
  ) {
    const rows = await this.db
      .select({ report: qaReports, artifact: artifacts })
      .from(qaReports)
      .innerJoin(projects, eq(qaReports.projectId, projects.id))
      .innerJoin(artifacts, eq(qaReports.storageArtifactId, artifacts.id))
      .where(and(eq(qaReports.id, reportId), eq(projects.workspaceId, req.qaSession!.workspaceId!)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Report not found.' });
    }

    const fullPath = this.artifactsService.resolveSafePath(row.artifact.storageKey);
    if (!fsSync.existsSync(fullPath)) {
      throw new GoneException({ code: 'ARTIFACT_EXPIRED', message: 'Report file expired.' });
    }

    const fileName = `qa-report-${row.report.id.slice(0, 8)}${path.extname(fullPath)}`;
    res.setHeader('Content-Type', row.artifact.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    fsSync.createReadStream(fullPath).pipe(res);
  }
}

@Module({
  imports: [ArtifactsModule],
  controllers: [ReportsController],
})
export class ReportsModule { }

