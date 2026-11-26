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
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { invokeAiCompletion } from '@qa-platform/ai-provider-adapter';
import {
  aiModelProfiles,
  aiProviderConnections,
  aiTaskBindings,
  discoveredPages,
  discoveredRoutes,
  discoveredUiElements,
  knowledgeBaseVersions,
  observedApiEndpoints,
  projects,
  type QaDatabase,
  roleAccessObservations,
  targetAccounts,
  targetRoleProfiles,
  testAssertions,
  testCaseGenerations,
  testCaseVersions,
  testCases,
  testSteps,
} from '@qa-platform/db';
import type { AiProviderType } from '@qa-platform/shared-types';
import {
  type TargetLocator,
  type TestCaseDslV1,
  TestCaseDslV1Schema,
  validateTestCaseDsl,
} from '@qa-platform/test-step-schema';
import { AuditService, CryptoService, QA_DB } from '../../common/db.module';
import {
  CsrfGuard,
  RequirePermissions,
  type RequestWithSession,
  SessionAuthGuard,
  WorkspaceRbacGuard,
} from '../../common/guards';
import { okResponse, parseOrThrow } from '../../common/http';
import { QueueService } from '../../common/queue.module';

const GenerateCasesSchema = z.object({
  knowledgeBaseVersionId: z.string().uuid().optional(),
  mode: z.enum(['auto', 'ai', 'grounded_baseline']).default('auto'),
  categories: z
    .array(
      z.enum([
        'functional',
        'validation',
        'crud',
        'authentication',
        'authorization',
        'navigation',
        'negative',
        'boundary',
        'search_filter',
        'error_state',
      ]),
    )
    .optional(),
  maxCases: z.number().int().min(1).max(40).default(15),
});

const UpsertCasePayloadSchema = z.object({
  dsl: TestCaseDslV1Schema,
  roleProfileId: z.string().uuid().nullable().optional(),
  changeSummary: z.string().max(500).optional(),
});

const ReviewDecisionSchema = z.object({
  versionId: z.string().uuid().optional(),
  comment: z.string().max(1000).optional(),
});

@Controller('api/v1')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class TestCasesController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(QueueService) private readonly queueService: QueueService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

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

  private async verifyTestCase(testCaseId: string, workspaceId: string) {
    const rows = await this.db
      .select({
        testCase: testCases,
        project: projects,
      })
      .from(testCases)
      .innerJoin(projects, eq(testCases.projectId, projects.id))
      .where(and(eq(testCases.id, testCaseId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Test case not found in active workspace.',
      });
    }
    return row;
  }

  private async nextCaseSequenceNumber(projectId: string): Promise<number> {
    const rows = await this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(testCases)
      .where(eq(testCases.projectId, projectId));
    return Number(rows[0]?.count ?? 0) + 1;
  }

  private formatCaseKey(num: number): string {
    return `TC-${String(num).padStart(3, '0')}`;
  }

  private async persistVersionStepsAndAssertions(versionId: string, dsl: TestCaseDslV1) {
    await this.db.delete(testSteps).where(eq(testSteps.testCaseVersionId, versionId));
    await this.db.delete(testAssertions).where(eq(testAssertions.testCaseVersionId, versionId));

    for (let idx = 0; idx < dsl.steps.length; idx++) {
      const st = dsl.steps[idx]!;
      await this.db.insert(testSteps).values({
        id: crypto.randomUUID(),
        testCaseVersionId: versionId,
        sequence: idx + 1,
        actionType: st.action,
        target: (st.target as Record<string, unknown> | undefined) ?? null,
        input: (st.input as Record<string, unknown> | undefined) ?? null,
        safetyClass: st.safetyClass ?? 'read_only',
        timeoutMs: st.timeoutMs ?? 10000,
        failurePolicy: st.failurePolicy ?? 'abort_test',
        description: st.description ?? null,
      });
    }

    for (let idx = 0; idx < dsl.assertions.length; idx++) {
      const asrt = dsl.assertions[idx]!;
      await this.db.insert(testAssertions).values({
        id: crypto.randomUUID(),
        testCaseVersionId: versionId,
        sequence: idx + 1,
        assertionType: asrt.type,
        target: asrt.target as Record<string, unknown>,
        expected: asrt.expected as Record<string, unknown>,
        required: asrt.required ?? true,
        description: asrt.description ?? null,
      });
    }
  }

  private buildGroundedBaselineCandidates(input: {
    kbVersionNumber: number;
    routes: Array<typeof discoveredRoutes.$inferSelect>;
    pages: Array<typeof discoveredPages.$inferSelect>;
    uiElements: Array<typeof discoveredUiElements.$inferSelect>;
    apis: Array<typeof observedApiEndpoints.$inferSelect>;
    roleObs: Array<typeof roleAccessObservations.$inferSelect>;
    roles: Array<typeof targetRoleProfiles.$inferSelect>;
    accounts: Array<typeof targetAccounts.$inferSelect>;
    maxCases: number;
    allowedCategories?: Set<string>;
  }): Array<{ dsl: TestCaseDslV1; roleProfileId: string | null }> {
    const results: Array<{ dsl: TestCaseDslV1; roleProfileId: string | null }> = [];
    const roleMap = new Map(input.roles.map((r) => [r.id, r]));
    const guestRole = input.roles.find((r) => r.roleType === 'guest') ?? null;

    const pushIfValid = (raw: TestCaseDslV1, roleProfileId: string | null) => {
      if (results.length >= input.maxCases) return;
      if (input.allowedCategories && !input.allowedCategories.has(raw.category)) return;
      const parsed = validateTestCaseDsl(raw);
      if (parsed.success) {
        results.push({ dsl: parsed.data, roleProfileId });
      }
    };

    // 1. Authentication positive & negative cases for authenticated roles with accounts
    for (const role of input.roles.filter((r) => r.roleType === 'authenticated' && r.isEnabled)) {
      const acc = input.accounts.find((a) => a.roleProfileId === role.id && a.status !== 'disabled');
      if (!acc) continue;
      const strategy = acc.loginStrategy as {
        loginPath?: string;
        usernameLocator?: { kind?: string; value?: string };
        passwordLocator?: { kind?: string; value?: string };
        submitLocator?: { kind?: string; role?: string; name?: string; value?: string };
      };
      const loginPath = strategy.loginPath || '/login';

      const userTarget: TargetLocator =
        strategy.usernameLocator?.kind === 'test_id' && strategy.usernameLocator.value
          ? { kind: 'test_id', value: strategy.usernameLocator.value }
          : strategy.usernameLocator?.kind === 'placeholder' && strategy.usernameLocator.value
            ? { kind: 'placeholder', value: strategy.usernameLocator.value }
            : strategy.usernameLocator?.kind === 'css' && strategy.usernameLocator.value
              ? { kind: 'css', value: strategy.usernameLocator.value }
              : strategy.usernameLocator?.value
                ? { kind: 'label', value: strategy.usernameLocator.value }
                : { kind: 'css', value: 'input[name="username"], input[name="email"], input[type="email"], input[type="text"]' };

      const passTarget: TargetLocator =
        strategy.passwordLocator?.kind === 'test_id' && strategy.passwordLocator.value
          ? { kind: 'test_id', value: strategy.passwordLocator.value }
          : strategy.passwordLocator?.kind === 'placeholder' && strategy.passwordLocator.value
            ? { kind: 'placeholder', value: strategy.passwordLocator.value }
            : strategy.passwordLocator?.kind === 'css' && strategy.passwordLocator.value
              ? { kind: 'css', value: strategy.passwordLocator.value }
              : strategy.passwordLocator?.value
                ? { kind: 'label', value: strategy.passwordLocator.value }
                : { kind: 'css', value: 'input[type="password"]' };

      const submitTarget: TargetLocator =
        strategy.submitLocator?.kind === 'test_id' && strategy.submitLocator.value
          ? { kind: 'test_id', value: strategy.submitLocator.value }
          : strategy.submitLocator?.kind === 'css' && strategy.submitLocator.value
            ? { kind: 'css', value: strategy.submitLocator.value }
            : strategy.submitLocator?.kind === 'role' && strategy.submitLocator.name
              ? { kind: 'role', role: strategy.submitLocator.role || 'button', name: strategy.submitLocator.name }
              : { kind: 'css', value: 'button[type="submit"], input[type="submit"], form button' };

      pushIfValid(
        {
          schemaVersion: '1.0',
          title: `Autentikasi login valid untuk role ${role.name}`,
          description: `Memastikan akun uji role ${role.name} dapat masuk melalui ${loginPath} dan tidak tertahan di form login.`,
          category: 'authentication',
          priority: 'critical',
          riskRationale: 'Kegagalan login memblokir seluruh alur fitur terproteksi untuk role ini.',
          role: role.name,
          expectedSummary: `Pengguna berhasil masuk dan beralih dari halaman ${loginPath}.`,
          preconditions: [
            { type: 'authenticated_state', value: 'logged_out' },
            { type: 'role_profile', value: role.name },
          ],
          steps: [
            {
              sequence: 1,
              action: 'navigate',
              target: { kind: 'path', value: loginPath },
              safetyClass: 'read_only',
              timeoutMs: 12000,
              failurePolicy: 'abort_test',
              description: `Buka halaman login ${loginPath}`,
            },
            {
              sequence: 2,
              action: 'fill',
              target: userTarget,
              input: { kind: 'target_account', field: 'username' },
              safetyClass: 'read_only',
              timeoutMs: 8000,
              failurePolicy: 'abort_test',
              description: 'Isi username akun uji',
            },
            {
              sequence: 3,
              action: 'fill',
              target: passTarget,
              input: { kind: 'target_account', field: 'password' },
              safetyClass: 'read_only',
              timeoutMs: 8000,
              failurePolicy: 'abort_test',
              description: 'Isi password akun uji',
            },
            {
              sequence: 4,
              action: 'click',
              target: submitTarget,
              safetyClass: 'read_only',
              timeoutMs: 10000,
              failurePolicy: 'abort_test',
              description: 'Kirim form login',
            },
          ],
          assertions: [
            {
              sequence: 1,
              type: 'element_hidden',
              target: { kind: 'css', value: 'input[type="password"]' },
              expected: { value: true },
              required: true,
              description: 'Field password login sudah tidak tampil setelah autentikasi berhasil',
            },
          ],
        },
        role.id,
      );

      pushIfValid(
        {
          schemaVersion: '1.0',
          title: `Penolakan login kredensial salah pada ${loginPath}`,
          description: 'Memastikan kredensial tidak valid ditolak dan pengguna tetap berada pada halaman login.',
          category: 'negative',
          priority: 'high',
          riskRationale: 'Mencegah bypass autentikasi pada endpoint login.',
          role: guestRole?.name ?? 'Guest',
          expectedSummary: `Pengguna tetap berada di ${loginPath} dan form password masih tampil.`,
          preconditions: [{ type: 'authenticated_state', value: 'logged_out' }],
          steps: [
            {
              sequence: 1,
              action: 'navigate',
              target: { kind: 'path', value: loginPath },
              safetyClass: 'read_only',
              timeoutMs: 12000,
              failurePolicy: 'abort_test',
              description: `Buka halaman login ${loginPath}`,
            },
            {
              sequence: 2,
              action: 'fill',
              target: userTarget,
              input: { kind: 'literal', value: 'invalid-qa-probe@staging.example.test' },
              safetyClass: 'read_only',
              timeoutMs: 8000,
              failurePolicy: 'abort_test',
              description: 'Masukkan username yang tidak terdaftar',
            },
            {
              sequence: 3,
              action: 'fill',
              target: passTarget,
              input: { kind: 'literal', value: 'WrongPassword!999' },
              safetyClass: 'read_only',
              timeoutMs: 8000,
              failurePolicy: 'abort_test',
              description: 'Masukkan password tidak valid',
            },
            {
              sequence: 4,
              action: 'click',
              target: submitTarget,
              safetyClass: 'read_only',
              timeoutMs: 10000,
              failurePolicy: 'abort_test',
              description: 'Klik tombol masuk',
            },
          ],
          assertions: [
            {
              sequence: 1,
              type: 'url_contains',
              target: { kind: 'page_url' },
              expected: { value: loginPath },
              required: true,
              description: `URL tetap mengandung ${loginPath}`,
            },
          ],
        },
        guestRole?.id ?? null,
      );
    }

    // 2. Route navigation & UI verification cases per visited page
    const elemsByPage = new Map<string, Array<typeof discoveredUiElements.$inferSelect>>();
    for (const el of input.uiElements) {
      const list = elemsByPage.get(el.discoveredPageId) ?? [];
      list.push(el);
      elemsByPage.set(el.discoveredPageId, list);
    }

    const routeById = new Map(input.routes.map((r) => [r.id, r]));
    const seenRoleRoute = new Set<string>();

    for (const page of input.pages) {
      const route = routeById.get(page.routeId);
      const role = roleMap.get(page.roleProfileId);
      if (!route || !role) continue;

      let concretePath = '/';
      try {
        concretePath = new URL(route.exampleUrl).pathname || '/';
      } catch {
        concretePath = route.normalizedPath;
      }
      if (concretePath.includes('/:')) continue;

      const dedupKey = `${role.id}:${concretePath}`;
      if (seenRoleRoute.has(dedupKey)) continue;
      seenRoleRoute.add(dedupKey);

      const pageMeta = page.metadata as { redirectedFrom?: string; httpStatus?: number };
      if (pageMeta.httpStatus && pageMeta.httpStatus >= 400) continue;

      const pageElements = elemsByPage.get(page.id) ?? [];
      const headingElem = pageElements.find(
        (e) => e.elementType === 'heading' && e.accessibleName && e.accessibleName.length >= 2,
      );

      const assertions: TestCaseDslV1['assertions'] = [
        {
          sequence: 1,
          type: 'url_contains',
          target: { kind: 'page_url' },
          expected: { value: concretePath },
          required: true,
          description: `Halaman berada pada path ${concretePath}`,
        },
      ];

      if (headingElem?.accessibleName) {
        assertions.push({
          sequence: 2,
          type: 'text_contains',
          target: { kind: 'css', value: 'h1, h2, h3, main, body' },
          expected: { value: headingElem.accessibleName.slice(0, 80) },
          required: true,
          description: `Heading utama "${headingElem.accessibleName.slice(0, 60)}" tampil di halaman`,
        });
      }

      const routeApis = input.apis.filter(
        (a) =>
          a.initiatingRouteId === route.id &&
          a.method === 'GET' &&
          a.observedStatusCodes.includes(200) &&
          !a.normalizedPath.includes('/:'),
      );
      if (routeApis[0]) {
        assertions.push({
          sequence: assertions.length + 1,
          type: 'api_response_status',
          target: {
            kind: 'api_request',
            method: 'GET',
            pathPattern: routeApis[0].normalizedPath,
          },
          expected: { statusCode: 200 },
          required: false,
          description: `Endpoint ${routeApis[0].normalizedPath} merespons HTTP 200`,
        });
      }

      pushIfValid(
        {
          schemaVersion: '1.0',
          title: `Verifikasi pemuatan halaman ${concretePath} sebagai ${role.name}`,
          description: `Memastikan route ${concretePath}${page.title ? ` (${page.title})` : ''} dapat diakses dan merender komponen utama untuk role ${role.name}.`,
          category: concretePath === '/' ? 'navigation' : 'functional',
          priority: concretePath === '/' ? 'high' : 'medium',
          riskRationale: `Berdasarkan temuan AKB v${input.kbVersionNumber} pada route ${route.normalizedPath}.`,
          role: role.name,
          expectedSummary: `Halaman ${concretePath} berhasil dimuat tanpa redirect error.`,
          provenanceRefs: [
            { entityType: 'route', entityId: route.id },
            { entityType: 'page', entityId: page.id },
          ],
          preconditions: [
            { type: 'role_profile', value: role.name },
            ...(role.roleType === 'authenticated'
              ? [{ type: 'authenticated_state' as const, value: 'logged_in' }]
              : [{ type: 'authenticated_state' as const, value: 'logged_out' }]),
          ],
          steps: [
            {
              sequence: 1,
              action: 'navigate',
              target: { kind: 'path', value: concretePath },
              safetyClass: 'read_only',
              timeoutMs: 12000,
              failurePolicy: 'abort_test',
              description: `Buka halaman ${concretePath}`,
            },
          ],
          assertions,
        },
        role.id,
      );
    }

    // 3. Authorization boundary cases where Guest or lower role was redirected or forbidden
    for (const obs of input.roleObs) {
      if (obs.accessObservation !== 'redirected' && obs.accessObservation !== 'forbidden') continue;
      if (!obs.routeId) continue;
      const route = routeById.get(obs.routeId);
      const role = roleMap.get(obs.roleProfileId);
      if (!route || !role) continue;

      let concretePath = '/';
      try {
        concretePath = new URL(route.exampleUrl).pathname || '/';
      } catch {
        concretePath = route.normalizedPath;
      }
      if (concretePath === '/' || concretePath.includes('/:')) continue;

      pushIfValid(
        {
          schemaVersion: '1.0',
          title: `Pembatasan akses ${concretePath} untuk role ${role.name}`,
          description: `Memastikan role ${role.name} tidak dapat mengakses langsung halaman terproteksi ${concretePath} (${obs.accessObservation}).`,
          category: 'authorization',
          priority: 'critical',
          riskRationale: 'Mencegah kebocoran akses halaman antar role (broken access control).',
          role: role.name,
          expectedSummary: `Akses ke ${concretePath} oleh ${role.name} dialihkan atau ditolak.`,
          provenanceRefs: [
            { entityType: 'route', entityId: route.id },
            { entityType: 'role_access', entityId: obs.id },
          ],
          preconditions: [
            { type: 'role_profile', value: role.name },
            ...(role.roleType === 'authenticated'
              ? [{ type: 'authenticated_state' as const, value: 'logged_in' }]
              : [{ type: 'authenticated_state' as const, value: 'logged_out' }]),
          ],
          steps: [
            {
              sequence: 1,
              action: 'navigate',
              target: { kind: 'path', value: concretePath },
              safetyClass: 'read_only',
              timeoutMs: 12000,
              failurePolicy: 'abort_test',
              description: `Coba akses path terproteksi ${concretePath}`,
            },
          ],
          assertions:
            obs.accessObservation === 'redirected'
              ? [
                  {
                    sequence: 1,
                    type: 'url_matches',
                    target: { kind: 'page_url' },
                    expected: { pattern: '(login|signin|unauthorized|forbidden|\\/$)' },
                    required: true,
                    description: 'Pengguna dialihkan keluar dari halaman terproteksi',
                  },
                ]
              : [
                  {
                    sequence: 1,
                    type: 'text_contains',
                    target: { kind: 'css', value: 'body' },
                    expected: { value: obs.actionKey || '403' },
                    required: true,
                    description: 'Pesan penolakan akses tampil pada halaman',
                  },
                ],
        },
        role.id,
      );
    }

    return results;
  }

  @Post('projects/:projectId/test-case-generations')
  @HttpCode(201)
  @RequirePermissions('test_generation:trigger')
  async generateTestCases(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    const body = parseOrThrow(GenerateCasesSchema, rawBody ?? {});
    await this.verifyProject(projectId, workspaceId);

    // Find target KB version (specified or latest ready)
    const kbs = await this.db
      .select()
      .from(knowledgeBaseVersions)
      .where(eq(knowledgeBaseVersions.projectId, projectId))
      .orderBy(desc(knowledgeBaseVersions.versionNumber));

    const kb = body.knowledgeBaseVersionId
      ? kbs.find((k) => k.id === body.knowledgeBaseVersionId)
      : kbs[0];

    if (!kb) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Belum ada Application Knowledge Base (AKB). Jalankan Discovery pada project ini terlebih dahulu.',
      });
    }

    const [routes, pages, apis, roleObs, roles] = await Promise.all([
      this.db.select().from(discoveredRoutes).where(eq(discoveredRoutes.knowledgeBaseVersionId, kb.id)),
      this.db.select().from(discoveredPages).where(eq(discoveredPages.knowledgeBaseVersionId, kb.id)),
      this.db.select().from(observedApiEndpoints).where(eq(observedApiEndpoints.knowledgeBaseVersionId, kb.id)),
      this.db.select().from(roleAccessObservations).where(eq(roleAccessObservations.knowledgeBaseVersionId, kb.id)),
      this.db.select().from(targetRoleProfiles).where(eq(targetRoleProfiles.projectId, projectId)),
    ]);

    const pageIds = pages.map((p) => p.id);
    const uiElements =
      pageIds.length > 0
        ? await this.db
            .select()
            .from(discoveredUiElements)
            .where(inArray(discoveredUiElements.discoveredPageId, pageIds))
        : [];

    const roleIds = roles.map((r) => r.id);
    const accounts =
      roleIds.length > 0
        ? await this.db
            .select()
            .from(targetAccounts)
            .where(inArray(targetAccounts.roleProfileId, roleIds))
        : [];

    // Check AI binding if mode is 'auto' or 'ai'
    const bindings = await this.db
      .select({
        binding: aiTaskBindings,
        model: aiModelProfiles,
        connection: aiProviderConnections,
      })
      .from(aiTaskBindings)
      .innerJoin(aiModelProfiles, eq(aiTaskBindings.modelProfileId, aiModelProfiles.id))
      .innerJoin(
        aiProviderConnections,
        eq(aiModelProfiles.providerConnectionId, aiProviderConnections.id),
      )
      .where(
        and(
          eq(aiTaskBindings.workspaceId, workspaceId),
          eq(aiTaskBindings.taskType, 'test_generation'),
          eq(aiTaskBindings.isEnabled, true),
          eq(aiModelProfiles.isEnabled, true),
          eq(aiProviderConnections.status, 'active'),
        ),
      )
      .limit(1);

    const activeBinding = bindings[0];
    if (body.mode === 'ai' && !activeBinding) {
      throw new BadRequestException({
        code: 'AI_PROVIDER_NOT_CONFIGURED',
        message: 'Mode AI dipilih tetapi belum ada binding model AI aktif untuk tugas test_generation di halaman AI Configuration.',
      });
    }

    const generationId = crypto.randomUUID();
    await this.db.insert(testCaseGenerations).values({
      id: generationId,
      projectId,
      knowledgeBaseVersionId: kb.id,
      requestedBy: userId,
      providerConnectionId: activeBinding && body.mode !== 'grounded_baseline' ? activeBinding.connection.id : null,
      modelProfileId: activeBinding && body.mode !== 'grounded_baseline' ? activeBinding.model.id : null,
      scope: 'all_discovered_features',
      categories: body.categories ?? [],
      prioritization: 'risk_based',
      status: 'running',
      startedAt: new Date(),
    });

    let candidates: Array<{ dsl: TestCaseDslV1; roleProfileId: string | null }> = [];
    let rejectedInvalidCount = 0;
    let usedMode: 'ai_byok' | 'grounded_baseline' = 'grounded_baseline';

    if (activeBinding && body.mode !== 'grounded_baseline') {
      try {
        const apiKey = this.crypto.decrypt(activeBinding.connection.apiKeyCiphertext);
        const akbDigest = {
          roles: roles.map((r) => ({ name: r.name, roleType: r.roleType })),
          routes: routes.slice(0, 30).map((r) => ({
            id: r.id,
            path: r.normalizedPath,
            exampleUrl: r.exampleUrl,
            visitStatus: r.visitStatus,
          })),
          pages: pages.slice(0, 25).map((p) => ({
            id: p.id,
            title: p.title,
            roleName: roles.find((r) => r.id === p.roleProfileId)?.name,
          })),
          uiElements: uiElements.slice(0, 45).map((e) => ({
            type: e.elementType,
            name: e.accessibleName,
            locatorHint: e.locatorHint,
          })),
          apiEndpoints: apis.slice(0, 20).map((a) => ({
            method: a.method,
            path: a.normalizedPath,
            statuses: a.observedStatusCodes,
          })),
        };

        const aiRes = await invokeAiCompletion(
          {
            provider: activeBinding.connection.provider as AiProviderType,
            apiKey,
            baseUrl: activeBinding.connection.baseUrl,
            modelIdentifier: activeBinding.model.modelIdentifier,
            timeoutMs: 45000,
          },
          {
            temperature: 0.15,
            maxTokens: 4096,
            messages: [
              {
                role: 'system',
                content:
                  'Anda adalah perancang QA Automation blackbox. Buat array JSON berisi objek TestCaseDslV1 valid dalam Bahasa Indonesia (tanpa simbol em dash): ' +
                  '{"cases":[{"schemaVersion":"1.0","title":"...","description":"...","category":"functional|validation|crud|authentication|authorization|navigation|negative|boundary|search_filter|error_state","priority":"critical|high|medium|low","role":"...","expectedSummary":"...","preconditions":[{"type":"role_profile|authenticated_state","value":"..."}],"steps":[{"sequence":1,"action":"navigate|click|fill|select_option|check|uncheck|press|hover|wait_for_visible|screenshot_checkpoint","target":{"kind":"path|test_id|role|label|text|placeholder|css","value":"..."},"safetyClass":"read_only","timeoutMs":10000,"failurePolicy":"abort_test"}],"assertions":[{"sequence":1,"type":"url_contains|url_equals|url_matches|element_visible|element_hidden|text_contains|text_equals|api_response_status","target":{"kind":"page_url|css|text|role|test_id|api_request","value":"..."},"expected":{"value":"..."},"required":true}]}]}. Hanya gunakan route dan elemen yang benar-benar ada di AKB.',
              },
              {
                role: 'user',
                content: `Hasilkan maksimal ${body.maxCases} test case dari Application Knowledge Base berikut:\n${JSON.stringify(akbDigest)}`,
              },
            ],
          },
        );

        const cleaned = aiRes.text
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '');
        const parsedJson = JSON.parse(cleaned) as { cases?: unknown[] } | unknown[];
        const rawList = Array.isArray(parsedJson)
          ? parsedJson
          : Array.isArray(parsedJson.cases)
            ? parsedJson.cases
            : [];

        for (const item of rawList.slice(0, body.maxCases)) {
          const check = validateTestCaseDsl(item);
          if (check.success) {
            const matchedRole = check.data.role
              ? roles.find((r) => r.name.toLowerCase() === check.data.role!.toLowerCase())
              : undefined;
            candidates.push({
              dsl: check.data,
              roleProfileId: matchedRole?.id ?? null,
            });
          } else {
            rejectedInvalidCount += 1;
          }
        }

        if (candidates.length > 0) {
          usedMode = 'ai_byok';
        }
      } catch (err) {
        if (body.mode === 'ai') {
          await this.db
            .update(testCaseGenerations)
            .set({
              status: 'failed',
              errorCode: 'AI_PROVIDER_ERROR',
              errorMessageSafe: err instanceof Error ? err.message.slice(0, 300) : 'AI call failed',
              completedAt: new Date(),
            })
            .where(eq(testCaseGenerations.id, generationId));
          throw new BadRequestException({
            code: 'AI_PROVIDER_NOT_CONFIGURED',
            message: `Pemanggilan AI gagal: ${err instanceof Error ? err.message.slice(0, 200) : 'Unknown error'}`,
          });
        }
      }
    }

    if (candidates.length === 0) {
      candidates = this.buildGroundedBaselineCandidates({
        kbVersionNumber: kb.versionNumber,
        routes,
        pages,
        uiElements,
        apis,
        roleObs,
        roles,
        accounts,
        maxCases: body.maxCases,
        allowedCategories: body.categories ? new Set(body.categories) : undefined,
      });
      usedMode = 'grounded_baseline';
    }

    let nextSeq = await this.nextCaseSequenceNumber(projectId);
    const createdCaseIds: string[] = [];

    for (const cand of candidates) {
      const caseId = crypto.randomUUID();
      const versionId = crypto.randomUUID();
      const caseKey = this.formatCaseKey(nextSeq++);

      await this.db.insert(testCases).values({
        id: caseId,
        projectId,
        caseKey,
        source: 'ai',
        generationId,
        knowledgeBaseVersionId: kb.id,
        createdBy: userId,
      });

      await this.db.insert(testCaseVersions).values({
        id: versionId,
        testCaseId: caseId,
        versionNumber: 1,
        title: cand.dsl.title,
        description: cand.dsl.description ?? null,
        category: cand.dsl.category,
        priority: cand.dsl.priority,
        roleProfileId: cand.roleProfileId,
        preconditions: cand.dsl.preconditions,
        expectedSummary: cand.dsl.expectedSummary ?? null,
        changeSummary:
          usedMode === 'ai_byok'
            ? `Dihasilkan oleh model AI BYOK dari AKB v${kb.versionNumber}`
            : `Dihasilkan dari Grounded Baseline AKB v${kb.versionNumber}`,
        status: 'draft',
        createdBy: userId,
      });

      await this.persistVersionStepsAndAssertions(versionId, cand.dsl);
      await this.db
        .update(testCases)
        .set({ latestVersionId: versionId, updatedAt: new Date() })
        .where(eq(testCases.id, caseId));

      createdCaseIds.push(caseId);
    }

    await this.db
      .update(testCaseGenerations)
      .set({
        status: 'completed',
        generatedCount: createdCaseIds.length,
        rejectedInvalidCount,
        completedAt: new Date(),
      })
      .where(eq(testCaseGenerations.id, generationId));

    await this.queueService.publishEvent({
      resourceType: 'generation',
      resourceId: generationId,
      eventType: 'generation.completed',
      data: {
        projectId,
        mode: usedMode,
        generatedCount: createdCaseIds.length,
      },
    });

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId,
      eventType: 'test_cases.generated',
      resourceType: 'test_case_generation',
      resourceId: generationId,
      metadataRedacted: {
        knowledgeBaseVersionId: kb.id,
        mode: usedMode,
        generatedCount: createdCaseIds.length,
        rejectedInvalidCount,
      },
    });

    return okResponse({
      id: generationId,
      projectId,
      knowledgeBaseVersionId: kb.id,
      mode: usedMode,
      status: 'completed',
      generatedCount: createdCaseIds.length,
      rejectedInvalidCount,
      createdCaseIds,
    });
  }

  @Get('test-case-generations/:generationId')
  @RequirePermissions('test_case:read')
  async getGeneration(
    @Param('generationId') generationId: string,
    @Req() req: RequestWithSession,
  ) {
    const rows = await this.db
      .select({ gen: testCaseGenerations })
      .from(testCaseGenerations)
      .innerJoin(projects, eq(testCaseGenerations.projectId, projects.id))
      .where(
        and(
          eq(testCaseGenerations.id, generationId),
          eq(projects.workspaceId, req.qaSession!.workspaceId!),
        ),
      )
      .limit(1);

    if (!rows[0]) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Generation record not found.',
      });
    }
    return okResponse(rows[0].gen);
  }

  @Get('projects/:projectId/test-cases')
  @RequirePermissions('test_case:read')
  async listTestCases(
    @Param('projectId') projectId: string,
    @Query('status') statusFilter: string | undefined,
    @Query('priority') priorityFilter: string | undefined,
    @Query('category') categoryFilter: string | undefined,
    @Query('includeDeprecated') includeDeprecated: string | undefined,
    @Req() req: RequestWithSession,
  ) {
    await this.verifyProject(projectId, req.qaSession!.workspaceId!);

    const cases = await this.db
      .select()
      .from(testCases)
      .where(eq(testCases.projectId, projectId))
      .orderBy(asc(testCases.caseKey));

    const versionIds = Array.from(
      new Set(
        cases
          .flatMap((c) => [c.latestVersionId, c.currentApprovedVersionId])
          .filter((id): id is string => Boolean(id)),
      ),
    );

    const versions =
      versionIds.length > 0
        ? await this.db
            .select()
            .from(testCaseVersions)
            .where(inArray(testCaseVersions.id, versionIds))
        : [];
    const versionMap = new Map(versions.map((v) => [v.id, v]));

    const roles = await this.db
      .select()
      .from(targetRoleProfiles)
      .where(eq(targetRoleProfiles.projectId, projectId));
    const roleMap = new Map(roles.map((r) => [r.id, r.name]));

    const items = cases
      .filter((c) => (includeDeprecated === 'true' ? true : !c.isDeprecated))
      .map((c) => {
        const latest = c.latestVersionId ? versionMap.get(c.latestVersionId) ?? null : null;
        const approved = c.currentApprovedVersionId
          ? versionMap.get(c.currentApprovedVersionId) ?? null
          : null;
        const displayVer = latest ?? approved;
        return {
          ...c,
          latestVersion: latest
            ? {
                ...latest,
                roleName: latest.roleProfileId ? (roleMap.get(latest.roleProfileId) ?? null) : null,
              }
            : null,
          approvedVersion: approved
            ? {
                id: approved.id,
                versionNumber: approved.versionNumber,
                title: approved.title,
                approvedAt: approved.approvedAt,
              }
            : null,
          effectiveStatus: c.isDeprecated ? 'deprecated' : (displayVer?.status ?? 'draft'),
          effectivePriority: displayVer?.priority ?? 'medium',
          effectiveCategory: displayVer?.category ?? 'functional',
        };
      })
      .filter((item) => {
        if (statusFilter && statusFilter !== 'all') {
          if (statusFilter === 'approved' && !item.currentApprovedVersionId) return false;
          if (statusFilter !== 'approved' && item.effectiveStatus !== statusFilter) return false;
        }
        if (priorityFilter && priorityFilter !== 'all' && item.effectivePriority !== priorityFilter) {
          return false;
        }
        if (categoryFilter && categoryFilter !== 'all' && item.effectiveCategory !== categoryFilter) {
          return false;
        }
        return true;
      });

    return okResponse({ projectId, items });
  }

  @Post('projects/:projectId/test-cases/validate-dsl')
  @RequirePermissions('test_case:write')
  validateDsl(@Body() body: unknown) {
    return okResponse(validateTestCaseDsl(body));
  }

  @Post('projects/:projectId/test-cases')
  @HttpCode(201)
  @RequirePermissions('test_case:write')
  async createManualTestCase(
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    await this.verifyProject(projectId, workspaceId);
    const body = parseOrThrow(UpsertCasePayloadSchema, rawBody);

    const seqNum = await this.nextCaseSequenceNumber(projectId);
    const caseKey = body.dsl.testCaseKey ?? this.formatCaseKey(seqNum);
    const caseId = crypto.randomUUID();
    const versionId = crypto.randomUUID();

    await this.db.insert(testCases).values({
      id: caseId,
      projectId,
      caseKey,
      source: 'manual',
      createdBy: userId,
    });

    await this.db.insert(testCaseVersions).values({
      id: versionId,
      testCaseId: caseId,
      versionNumber: 1,
      title: body.dsl.title,
      description: body.dsl.description ?? null,
      category: body.dsl.category,
      priority: body.dsl.priority,
      roleProfileId: body.roleProfileId ?? null,
      preconditions: body.dsl.preconditions,
      expectedSummary: body.dsl.expectedSummary ?? null,
      changeSummary: body.changeSummary ?? 'Versi manual awal (v1)',
      status: 'draft',
      createdBy: userId,
    });

    await this.persistVersionStepsAndAssertions(versionId, body.dsl);
    await this.db
      .update(testCases)
      .set({ latestVersionId: versionId, updatedAt: new Date() })
      .where(eq(testCases.id, caseId));

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId,
      eventType: 'test_case.created',
      resourceType: 'test_case',
      resourceId: caseId,
      metadataRedacted: { caseKey, versionNumber: 1 },
    });

    return okResponse({ id: caseId, caseKey, latestVersionId: versionId });
  }

  @Get('test-cases/:testCaseId')
  @RequirePermissions('test_case:read')
  async getTestCaseDetail(
    @Param('testCaseId') testCaseId: string,
    @Query('versionId') requestedVersionId: string | undefined,
    @Req() req: RequestWithSession,
  ) {
    const { testCase } = await this.verifyTestCase(testCaseId, req.qaSession!.workspaceId!);

    const versions = await this.db
      .select()
      .from(testCaseVersions)
      .where(eq(testCaseVersions.testCaseId, testCaseId))
      .orderBy(desc(testCaseVersions.versionNumber));

    const activeVer =
      (requestedVersionId ? versions.find((v) => v.id === requestedVersionId) : undefined) ??
      versions.find((v) => v.id === testCase.latestVersionId) ??
      versions[0] ??
      null;

    const [steps, assertions, roles] = await Promise.all([
      activeVer
        ? this.db
            .select()
            .from(testSteps)
            .where(eq(testSteps.testCaseVersionId, activeVer.id))
            .orderBy(asc(testSteps.sequence))
        : Promise.resolve([]),
      activeVer
        ? this.db
            .select()
            .from(testAssertions)
            .where(eq(testAssertions.testCaseVersionId, activeVer.id))
            .orderBy(asc(testAssertions.sequence))
        : Promise.resolve([]),
      this.db
        .select()
        .from(targetRoleProfiles)
        .where(eq(targetRoleProfiles.projectId, testCase.projectId)),
    ]);

    const roleName = activeVer?.roleProfileId
      ? (roles.find((r) => r.id === activeVer.roleProfileId)?.name ?? undefined)
      : undefined;

    const dsl: TestCaseDslV1 | null = activeVer
      ? {
          schemaVersion: '1.0',
          testCaseKey: testCase.caseKey,
          title: activeVer.title,
          description: activeVer.description ?? undefined,
          category: activeVer.category as TestCaseDslV1['category'],
          priority: activeVer.priority as TestCaseDslV1['priority'],
          role: roleName,
          expectedSummary: activeVer.expectedSummary ?? undefined,
          preconditions: activeVer.preconditions as TestCaseDslV1['preconditions'],
          steps: steps.map((s) => ({
            sequence: s.sequence,
            action: s.actionType as TestCaseDslV1['steps'][number]['action'],
            target: (s.target as TargetLocator | null) ?? undefined,
            input: (s.input as TestCaseDslV1['steps'][number]['input']) ?? undefined,
            safetyClass: s.safetyClass as TestCaseDslV1['steps'][number]['safetyClass'],
            timeoutMs: s.timeoutMs,
            failurePolicy: s.failurePolicy as TestCaseDslV1['steps'][number]['failurePolicy'],
            description: s.description ?? undefined,
          })),
          assertions: assertions.map((a) => ({
            sequence: a.sequence,
            type: a.assertionType as TestCaseDslV1['assertions'][number]['type'],
            target: a.target as TargetLocator,
            expected: a.expected as TestCaseDslV1['assertions'][number]['expected'],
            required: a.required,
            description: a.description ?? undefined,
          })),
        }
      : null;

    return okResponse({
      testCase,
      versions,
      selectedVersion: activeVer,
      steps,
      assertions,
      dsl,
    });
  }

  @Put('test-cases/:testCaseId/versions/:versionId')
  @RequirePermissions('test_case:write')
  async updateDraftVersion(
    @Param('testCaseId') testCaseId: string,
    @Param('versionId') versionId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const { testCase } = await this.verifyTestCase(testCaseId, workspaceId);
    const body = parseOrThrow(UpsertCasePayloadSchema, rawBody);

    const verRows = await this.db
      .select()
      .from(testCaseVersions)
      .where(and(eq(testCaseVersions.id, versionId), eq(testCaseVersions.testCaseId, testCaseId)))
      .limit(1);

    const ver = verRows[0];
    if (!ver) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Test case version not found.',
      });
    }

    if (ver.status === 'approved' || ver.status === 'superseded') {
      throw new ConflictException({
        code: 'VALIDATION_ERROR',
        message: 'Versi yang sudah Approved adalah immutable. Buat versi revisi baru untuk mengubah langkah.',
      });
    }

    await this.db
      .update(testCaseVersions)
      .set({
        title: body.dsl.title,
        description: body.dsl.description ?? null,
        category: body.dsl.category,
        priority: body.dsl.priority,
        roleProfileId:
          body.roleProfileId !== undefined ? body.roleProfileId : ver.roleProfileId,
        preconditions: body.dsl.preconditions,
        expectedSummary: body.dsl.expectedSummary ?? null,
        changeSummary: body.changeSummary ?? ver.changeSummary,
        status: 'draft',
        updatedAt: new Date(),
      })
      .where(eq(testCaseVersions.id, versionId));

    await this.persistVersionStepsAndAssertions(versionId, body.dsl);

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId: testCase.projectId,
      eventType: 'test_case_version.updated',
      resourceType: 'test_case_version',
      resourceId: versionId,
      metadataRedacted: { testCaseId, versionNumber: ver.versionNumber },
    });

    return okResponse({ testCaseId, versionId, versionNumber: ver.versionNumber, status: 'draft' });
  }

  @Post('test-cases/:testCaseId/versions')
  @HttpCode(201)
  @RequirePermissions('test_case:write')
  async createNewDraftVersion(
    @Param('testCaseId') testCaseId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    const { testCase } = await this.verifyTestCase(testCaseId, workspaceId);
    const body = parseOrThrow(UpsertCasePayloadSchema, rawBody);

    const maxRows = await this.db
      .select({ maxVer: sql<number>`COALESCE(MAX(${testCaseVersions.versionNumber}), 0)` })
      .from(testCaseVersions)
      .where(eq(testCaseVersions.testCaseId, testCaseId));

    const nextVer = Number(maxRows[0]?.maxVer ?? 0) + 1;
    const newVersionId = crypto.randomUUID();

    await this.db.insert(testCaseVersions).values({
      id: newVersionId,
      testCaseId,
      versionNumber: nextVer,
      title: body.dsl.title,
      description: body.dsl.description ?? null,
      category: body.dsl.category,
      priority: body.dsl.priority,
      roleProfileId: body.roleProfileId ?? null,
      preconditions: body.dsl.preconditions,
      expectedSummary: body.dsl.expectedSummary ?? null,
      changeSummary: body.changeSummary ?? `Revisi v${nextVer}`,
      status: 'draft',
      createdBy: userId,
    });

    await this.persistVersionStepsAndAssertions(newVersionId, body.dsl);
    await this.db
      .update(testCases)
      .set({ latestVersionId: newVersionId, updatedAt: new Date() })
      .where(eq(testCases.id, testCaseId));

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId: testCase.projectId,
      eventType: 'test_case_version.created',
      resourceType: 'test_case_version',
      resourceId: newVersionId,
      metadataRedacted: { testCaseId, versionNumber: nextVer },
    });

    return okResponse({ testCaseId, versionId: newVersionId, versionNumber: nextVer, status: 'draft' });
  }

  @Post('test-cases/:testCaseId/submit-review')
  @RequirePermissions('test_case:write')
  async submitForReview(
    @Param('testCaseId') testCaseId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const { testCase } = await this.verifyTestCase(testCaseId, workspaceId);
    const body = parseOrThrow(ReviewDecisionSchema, rawBody ?? {});
    const targetVersionId = body.versionId ?? testCase.latestVersionId;
    if (!targetVersionId) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'No version found.' });
    }

    await this.db
      .update(testCaseVersions)
      .set({ status: 'in_review', reviewComment: body.comment ?? null, updatedAt: new Date() })
      .where(and(eq(testCaseVersions.id, targetVersionId), eq(testCaseVersions.testCaseId, testCaseId)));

    return okResponse({ testCaseId, versionId: targetVersionId, status: 'in_review' });
  }

  @Post('test-cases/:testCaseId/approve')
  @RequirePermissions('test_case:approve')
  async approveTestCaseVersion(
    @Param('testCaseId') testCaseId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const userId = req.qaSession!.userId;
    const { testCase } = await this.verifyTestCase(testCaseId, workspaceId);
    const body = parseOrThrow(ReviewDecisionSchema, rawBody ?? {});

    const targetVersionId = body.versionId ?? testCase.latestVersionId;
    if (!targetVersionId) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Test case belum memiliki versi untuk disetujui.',
      });
    }

    if (testCase.isDeprecated) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Test case yang sudah deprecated tidak dapat disetujui.',
      });
    }

    const [stepsCountRows, assertionsCountRows] = await Promise.all([
      this.db
        .select({ count: sql<number>`COUNT(*)` })
        .from(testSteps)
        .where(eq(testSteps.testCaseVersionId, targetVersionId)),
      this.db
        .select({ count: sql<number>`COUNT(*)` })
        .from(testAssertions)
        .where(eq(testAssertions.testCaseVersionId, targetVersionId)),
    ]);

    if (Number(stepsCountRows[0]?.count ?? 0) === 0 || Number(assertionsCountRows[0]?.count ?? 0) === 0) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Versi test case wajib memiliki minimal 1 langkah dan 1 assertion sebelum disetujui.',
      });
    }

    if (
      testCase.currentApprovedVersionId &&
      testCase.currentApprovedVersionId !== targetVersionId
    ) {
      await this.db
        .update(testCaseVersions)
        .set({ status: 'superseded', updatedAt: new Date() })
        .where(eq(testCaseVersions.id, testCase.currentApprovedVersionId));
    }

    await this.db
      .update(testCaseVersions)
      .set({
        status: 'approved',
        reviewComment: body.comment ?? null,
        approvedBy: userId,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(testCaseVersions.id, targetVersionId), eq(testCaseVersions.testCaseId, testCaseId)));

    await this.db
      .update(testCases)
      .set({
        currentApprovedVersionId: targetVersionId,
        updatedAt: new Date(),
      })
      .where(eq(testCases.id, testCaseId));

    await this.audit.log({
      workspaceId,
      actorUserId: userId,
      projectId: testCase.projectId,
      eventType: 'test_case.approved',
      resourceType: 'test_case',
      resourceId: testCaseId,
      metadataRedacted: { approvedVersionId: targetVersionId },
    });

    return okResponse({
      testCaseId,
      approvedVersionId: targetVersionId,
      status: 'approved',
    });
  }

  @Post('test-cases/:testCaseId/reject')
  @RequirePermissions('test_case:approve')
  async rejectTestCaseVersion(
    @Param('testCaseId') testCaseId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const { testCase } = await this.verifyTestCase(testCaseId, workspaceId);
    const body = parseOrThrow(ReviewDecisionSchema, rawBody ?? {});
    const targetVersionId = body.versionId ?? testCase.latestVersionId;
    if (!targetVersionId) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'No version found.' });
    }

    await this.db
      .update(testCaseVersions)
      .set({
        status: 'rejected',
        reviewComment: body.comment ?? 'Perlu perbaikan langkah/assertion.',
        updatedAt: new Date(),
      })
      .where(and(eq(testCaseVersions.id, targetVersionId), eq(testCaseVersions.testCaseId, testCaseId)));

    return okResponse({ testCaseId, versionId: targetVersionId, status: 'rejected' });
  }

  @Post('test-cases/:testCaseId/deprecate')
  @RequirePermissions('test_case:approve')
  async deprecateTestCase(@Param('testCaseId') testCaseId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const { testCase } = await this.verifyTestCase(testCaseId, workspaceId);

    await this.db
      .update(testCases)
      .set({
        isDeprecated: true,
        deprecatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(testCases.id, testCaseId));

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId: testCase.projectId,
      eventType: 'test_case.deprecated',
      resourceType: 'test_case',
      resourceId: testCaseId,
    });

    return okResponse({ testCaseId, isDeprecated: true });
  }
}

@Module({
  controllers: [TestCasesController],
})
export class TestCasesModule {}

