import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { invokeAiCompletion } from '@qa-platform/ai-provider-adapter';
import { redactSecretsFromText } from '@qa-platform/browser-core';
import {
  aiModelProfiles,
  aiProviderConnections,
  aiTaskBindings,
  artifacts,
  assertionResults,
  executionItems,
  executionRuns,
  failureAnalyses,
  projects,
  type QaDatabase,
  stepResults,
  testCaseVersions,
  testCases,
} from '@qa-platform/db';
import type { AiProviderType } from '@qa-platform/shared-types';
import {
  type FailureAnalysisOutputV1,
  validateFailureAnalysisOutput,
} from '@qa-platform/test-step-schema';
import { AuditService, CryptoService, QA_DB } from '../../common/db.module';
import {
  CsrfGuard,
  RequirePermissions,
  type RequestWithSession,
  SessionAuthGuard,
  WorkspaceRbacGuard,
} from '../../common/guards';
import { okResponse } from '../../common/http';
import { ArtifactsModule, ArtifactsService } from '../artifacts/artifacts.module';

interface StoredMetaEnvelope {
  mode: 'ai_byok' | 'deterministic_heuristic';
  summary: string;
  confirmedFacts: string[];
  alternativeExplanations: string[];
  suggestedInvestigationSteps: string[];
  limitations: string[];
  evidenceRefs: FailureAnalysisOutputV1['evidenceRefs'];
}

@Injectable()
export class FailureAnalysisService {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(ArtifactsService) private readonly artifactsService: ArtifactsService,
  ) { }

  private async readTextArtifactExcerpt(storageKey: string, maxChars = 1500): Promise<string> {
    try {
      const fullPath = this.artifactsService.resolveSafePath(storageKey);
      const text = await fs.readFile(fullPath, 'utf8');
      return text.slice(0, maxChars);
    } catch {
      return '';
    }
  }

  private buildDeterministicAnalysis(input: {
    caseKey: string;
    caseTitle: string;
    outcome: string | null;
    failureCode: string | null;
    steps: Array<{
      id: string;
      sequence: number;
      status: string;
      errorCode: string | null;
      errorMessageSafe: string | null;
      safeOutput: Record<string, unknown>;
    }>;
    assertions: Array<{
      id: string;
      status: string;
      assertionSnapshot: Record<string, unknown>;
      expectedRedacted: Record<string, unknown>;
      actualRedacted: Record<string, unknown>;
    }>;
    itemArtifacts: Array<{
      id: string;
      artifactType: string;
      storageKey: string;
    }>;
    consoleExcerpt: string;
    networkExcerpt: string;
    limitationNote: string;
  }): FailureAnalysisOutputV1 {
    const failedSteps = input.steps.filter((s) => s.status === 'failed');
    const failedAssertions = input.assertions.filter((a) => a.status === 'failed');

    const confirmedFacts: string[] = [];
    const evidenceRefs: FailureAnalysisOutputV1['evidenceRefs'] = [];

    for (const st of failedSteps) {
      const msg = (st.errorMessageSafe ?? 'Langkah gagal dieksekusi').slice(0, 320);
      confirmedFacts.push(`Langkah #${st.sequence} gagal: ${msg}`);
      evidenceRefs.push({
        refType: 'step',
        refId: st.id,
        excerpt: `Step #${st.sequence}: ${msg}`.slice(0, 480),
      });
    }

    for (const asrt of failedAssertions) {
      const typeName = String(asrt.assertionSnapshot.type ?? asrt.assertionSnapshot.assertionType ?? 'assertion');
      const exp = JSON.stringify(asrt.expectedRedacted).slice(0, 140);
      const act = JSON.stringify(asrt.actualRedacted).slice(0, 140);
      confirmedFacts.push(`Assertion ${typeName} tidak terpenuhi (expected=${exp}, actual=${act}).`);
      evidenceRefs.push({
        refType: 'assertion',
        refId: asrt.id,
        excerpt: `${typeName}: expected ${exp}, got ${act}`.slice(0, 480),
      });
    }

    const screenshotArt = input.itemArtifacts.find((a) => a.artifactType === 'screenshot');
    if (screenshotArt) {
      evidenceRefs.push({
        refType: 'screenshot',
        refId: screenshotArt.id,
        excerpt: 'Tangkapan layar saat akhir eksekusi item tersedia.',
      });
    }

    const consoleArt = input.itemArtifacts.find((a) => a.artifactType === 'console_log');
    if (consoleArt && input.consoleExcerpt.trim()) {
      evidenceRefs.push({
        refType: 'console_log',
        refId: consoleArt.id,
        excerpt: input.consoleExcerpt.slice(0, 480),
      });
      if (/error|exception|uncaught|typeerror|referenceerror/i.test(input.consoleExcerpt)) {
        confirmedFacts.push('Terdapat log error pada browser console selama eksekusi.');
      }
    }

    const networkArt = input.itemArtifacts.find((a) => a.artifactType === 'network_log');
    if (networkArt && input.networkExcerpt.trim()) {
      evidenceRefs.push({
        refType: 'network_log',
        refId: networkArt.id,
        excerpt: input.networkExcerpt.slice(0, 480),
      });
      if (/"status":5\d\d/.test(input.networkExcerpt)) {
        confirmedFacts.push('Terdapat respons HTTP 5xx dari endpoint aplikasi target.');
      } else if (/"status":40[13]/.test(input.networkExcerpt)) {
        confirmedFacts.push('Terdapat respons HTTP 401/403 pada jaringan aplikasi target.');
      }
    }

    if (confirmedFacts.length === 0) {
      confirmedFacts.push(
        `Eksekusi berakhir dengan outcome "${input.outcome ?? 'inconclusive'}" (${input.failureCode ?? 'tanpa kode spesifik'}).`,
      );
    }

    let classification: FailureAnalysisOutputV1['classification'] = 'unknown';
    let likelyRootCause =
      'Terjadi ketidaksesuaian perilaku halaman target terhadap langkah atau ekspektasi pengujian.';
    const recommendations: string[] = [];
    const alternativeExplanations: string[] = [];

    const combinedStepError = failedSteps.map((s) => s.errorMessageSafe ?? '').join(' ');

    if (input.outcome === 'inconclusive' || /ECONNREFUSED|ERR_NAME_NOT_RESOLVED|blockedbyclient|DNS/i.test(combinedStepError)) {
      classification = 'infrastructure_error';
      likelyRootCause =
        'Target staging tidak dapat dijangkau, koneksi terputus, atau domain diblokir oleh kebijakan allowlist host.';
      recommendations.push('Periksa status server staging dan validasi Base URL serta Allowed Hosts pada pengaturan project.');
      alternativeExplanations.push('Server aplikasi sedang restart atau mengalami timeout jaringan sementara.');
    } else if (/401|403|unauthorized|forbidden/i.test(input.networkExcerpt) || /login|signin|masuk/i.test(JSON.stringify(failedAssertions.map((a) => a.actualRedacted)))) {
      classification = 'auth_authorization';
      likelyRootCause =
        'Sesi autentikasi role ditolak atau kredensial akun uji mengarahkan kembali pengguna ke halaman login/akses ditolak.';
      recommendations.push('Verifikasi ulang username, password, dan login path pada menu Target Roles & Credentials.');
      alternativeExplanations.push('Hak akses role pada aplikasi staging telah berubah.');
    } else if (/"status":5\d\d/.test(input.networkExcerpt) || /uncaught|typeerror|referenceerror/i.test(input.consoleExcerpt)) {
      classification = 'application_error';
      likelyRootCause =
        'Aplikasi target mengalami runtime error di sisi frontend atau kegagalan HTTP 5xx di sisi backend.';
      recommendations.push('Tinjau log jaringan dan console browser pada artefak item eksekusi serta periksa log backend aplikasi staging.');
      alternativeExplanations.push('Data uji (fixture) memicu kondisi edge-case yang belum ditangani backend.');
    } else if (/Timeout .* exceeded|waiting for locator|strict mode violation/i.test(combinedStepError)) {
      classification = 'locator_failure';
      likelyRootCause =
        'Elemen UI yang dituju oleh langkah pengujian tidak ditemukan atau berubah struktur/labelnya pada halaman target.';
      recommendations.push('Bandingkan screenshot bukti kegagalan dengan locator langkah, lalu buat versi revisi test case atau jalankan ulang Discovery.');
      alternativeExplanations.push('Halaman membutuhkan waktu render asinkron lebih lama dari batas timeout langkah.');
    } else if (failedAssertions.length > 0) {
      classification = 'assertion_failure';
      likelyRootCause =
        'Seluruh langkah navigasi/interaksi selesai, tetapi kondisi akhir UI/URL/API berbeda dari nilai assertion yang disetujui.';
      recommendations.push('Tinjau perbandingan nilai Expected vs Actual pada panel Assertion dan screenshot akhir.');
      alternativeExplanations.push('Perubahan copy teks atau alur redirect baru di staging belum tercermin di versi test case.');
    }

    return {
      schemaVersion: '1.0',
      classification,
      summary: `Diagnostik untuk ${input.caseKey} (${input.caseTitle}): klasifikasi ${classification}.`,
      confirmedFacts,
      likelyRootCause,
      alternativeExplanations,
      evidenceRefs,
      suggestedInvestigationSteps: [
        'Buka tangkapan layar (screenshot) pada bukti eksekusi untuk melihat kondisi visual halaman saat gagal.',
        'Periksa detail Expected vs Actual pada daftar langkah dan assertion.',
        'Tinjau log console dan jaringan yang telah diredaksi bila berkaitan dengan API.',
      ],
      suggestedRecommendations: recommendations,
      limitations: [
        'Analisis dilakukan secara blackbox tanpa akses ke source code atau database internal aplikasi target.',
        input.limitationNote,
      ],
      indicativeConfidence: failedAssertions.length > 0 || failedSteps.length > 0 ? 'medium' : 'low',
    };
  }

  async analyzeExecutionItem(executionItemId: string) {
    const itemRows = await this.db
      .select({
        item: executionItems,
        run: executionRuns,
        project: projects,
        version: testCaseVersions,
        testCase: testCases,
      })
      .from(executionItems)
      .innerJoin(executionRuns, eq(executionItems.executionRunId, executionRuns.id))
      .innerJoin(projects, eq(executionRuns.projectId, projects.id))
      .innerJoin(testCaseVersions, eq(executionItems.testCaseVersionId, testCaseVersions.id))
      .innerJoin(testCases, eq(executionItems.testCaseId, testCases.id))
      .where(eq(executionItems.id, executionItemId))
      .limit(1);

    const row = itemRows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Execution item not found.',
      });
    }

    const steps = await this.db
      .select()
      .from(stepResults)
      .where(eq(stepResults.executionItemId, executionItemId))
      .orderBy(asc(stepResults.sequence));

    const assertions = await this.db
      .select()
      .from(assertionResults)
      .where(eq(assertionResults.executionItemId, executionItemId));

    const itemArtifacts = await this.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.executionItemId, executionItemId));

    const consoleArt = itemArtifacts.find((a) => a.artifactType === 'console_log');
    const networkArt = itemArtifacts.find((a) => a.artifactType === 'network_log');
    const consoleExcerpt = consoleArt ? await this.readTextArtifactExcerpt(consoleArt.storageKey) : '';
    const networkExcerpt = networkArt ? await this.readTextArtifactExcerpt(networkArt.storageKey) : '';

    // Check workspace AI binding for failure_analysis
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
          eq(aiTaskBindings.workspaceId, row.project.workspaceId),
          eq(aiTaskBindings.taskType, 'failure_analysis'),
          eq(aiTaskBindings.isEnabled, true),
          eq(aiModelProfiles.isEnabled, true),
          eq(aiProviderConnections.status, 'active'),
        ),
      )
      .limit(1);

    const activeBinding = bindings[0];
    let output: FailureAnalysisOutputV1 | null = null;
    let mode: 'ai_byok' | 'deterministic_heuristic' = 'deterministic_heuristic';
    let usedProviderConnectionId: string | null = null;
    let usedModelProfileId: string | null = null;
    let fallbackReason =
      'Binding model AI untuk tugas failure_analysis belum dikonfigurasi pada workspace ini; menggunakan heuristik deterministik berbasis bukti.';

    if (activeBinding) {
      try {
        const apiKey = this.crypto.decrypt(activeBinding.connection.apiKeyCiphertext);
        const evidencePrompt = redactSecretsFromText(
          JSON.stringify(
            {
              caseKey: row.testCase.caseKey,
              title: row.version.title,
              category: row.version.category,
              outcome: row.item.outcome,
              failureCode: row.item.failureCode,
              failedSteps: steps
                .filter((s) => s.status === 'failed')
                .map((s) => ({
                  id: s.id,
                  sequence: s.sequence,
                  error: s.errorMessageSafe,
                })),
              failedAssertions: assertions
                .filter((a) => a.status === 'failed')
                .map((a) => ({
                  id: a.id,
                  snapshot: a.assertionSnapshot,
                  expected: a.expectedRedacted,
                  actual: a.actualRedacted,
                })),
              artifacts: itemArtifacts.map((a) => ({ id: a.id, type: a.artifactType })),
              consoleExcerpt: consoleExcerpt.slice(0, 900),
              networkExcerpt: networkExcerpt.slice(0, 900),
            },
            null,
            2,
          ),
          [apiKey],
        );

        const aiRes = await invokeAiCompletion(
          {
            provider: activeBinding.connection.provider as AiProviderType,
            apiKey,
            baseUrl: activeBinding.connection.baseUrl,
            modelIdentifier: activeBinding.model.modelIdentifier,
            timeoutMs: 30000,
          },
          {
            temperature: 0.1,
            maxTokens: 2048,
            messages: [
              {
                role: 'system',
                content:
                  'Anda adalah analis QA blackbox. Kembalikan HANYA objek JSON valid sesuai FailureAnalysisOutputV1Schema: ' +
                  '{"schemaVersion":"1.0","classification":"application_error|ui_regression|locator_failure|assertion_failure|network_failure|auth_authorization|test_data_issue|infrastructure_error|flaky_timing|unknown","summary":"...","confirmedFacts":["..."],"likelyRootCause":"...","alternativeExplanations":["..."],"evidenceRefs":[{"refType":"assertion|step|screenshot|trace|console_log|network_log","refId":"...","excerpt":"..."}],"suggestedInvestigationSteps":["..."],"suggestedRecommendations":["..."],"limitations":["..."],"indicativeConfidence":"low|medium|high"}. Pisahkan fakta bukti terkonfirmasi dari hipotesis akar masalah. Jangan gunakan simbol em dash.',
              },
              {
                role: 'user',
                content: `Analisis bukti kegagalan pengujian berikut dalam Bahasa Indonesia:\n${evidencePrompt}`,
              },
            ],
          },
        );

        const cleanedJson = aiRes.text
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '');
        const parsed = validateFailureAnalysisOutput(JSON.parse(cleanedJson));
        if (parsed.success) {
          output = parsed.data;
          mode = 'ai_byok';
          usedProviderConnectionId = activeBinding.connection.id;
          usedModelProfileId = activeBinding.model.id;
        } else {
          fallbackReason = 'Respons model AI tidak memenuhi skema kontrak FailureAnalysisOutputV1; menggunakan heuristik deterministik.';
        }
      } catch (err) {
        fallbackReason = `Pemanggilan model AI gagal (${err instanceof Error ? err.message.slice(0, 120) : 'provider error'}); menggunakan heuristik deterministik.`;
      }
    }

    if (!output) {
      output = this.buildDeterministicAnalysis({
        caseKey: row.testCase.caseKey,
        caseTitle: row.version.title,
        outcome: row.item.outcome,
        failureCode: row.item.failureCode,
        steps,
        assertions,
        itemArtifacts,
        consoleExcerpt,
        networkExcerpt,
        limitationNote: fallbackReason,
      });
    }

    const metaEnvelope: StoredMetaEnvelope = {
      mode,
      summary: output.summary,
      confirmedFacts: output.confirmedFacts,
      alternativeExplanations: output.alternativeExplanations,
      suggestedInvestigationSteps: output.suggestedInvestigationSteps,
      limitations: output.limitations,
      evidenceRefs: output.evidenceRefs,
    };

    const existing = await this.db
      .select({ id: failureAnalyses.id })
      .from(failureAnalyses)
      .where(eq(failureAnalyses.executionItemId, executionItemId))
      .limit(1);

    const analysisId = existing[0]?.id ?? crypto.randomUUID();
    if (existing[0]) {
      await this.db
        .update(failureAnalyses)
        .set({
          providerConnectionId: usedProviderConnectionId,
          modelProfileId: usedModelProfileId,
          analysisStatus: 'completed',
          classification: output.classification,
          likelyRootCause: output.likelyRootCause,
          evidenceRefs: [metaEnvelope as unknown as Record<string, unknown>],
          recommendations: output.suggestedRecommendations,
          confidence: output.indicativeConfidence,
          createdAt: new Date(),
        })
        .where(eq(failureAnalyses.id, analysisId));
    } else {
      await this.db.insert(failureAnalyses).values({
        id: analysisId,
        executionItemId,
        providerConnectionId: usedProviderConnectionId,
        modelProfileId: usedModelProfileId,
        analysisStatus: 'completed',
        classification: output.classification,
        likelyRootCause: output.likelyRootCause,
        evidenceRefs: [metaEnvelope as unknown as Record<string, unknown>],
        recommendations: output.suggestedRecommendations,
        confidence: output.indicativeConfidence,
      });
    }

    return this.formatStoredAnalysis({
      id: analysisId,
      executionItemId,
      providerConnectionId: usedProviderConnectionId,
      modelProfileId: usedModelProfileId,
      analysisStatus: 'completed',
      classification: output.classification,
      likelyRootCause: output.likelyRootCause,
      evidenceRefs: [metaEnvelope as unknown as Record<string, unknown>],
      recommendations: output.suggestedRecommendations,
      confidence: output.indicativeConfidence,
      createdAt: new Date(),
    });
  }

  formatStoredAnalysis(record: typeof failureAnalyses.$inferSelect) {
    const firstRef = record.evidenceRefs[0] as Partial<StoredMetaEnvelope> | undefined;
    const isEnvelope = firstRef && Array.isArray(firstRef.confirmedFacts);

    return {
      id: record.id,
      executionItemId: record.executionItemId,
      analysisStatus: record.analysisStatus,
      mode: isEnvelope ? (firstRef.mode ?? 'deterministic_heuristic') : record.providerConnectionId ? 'ai_byok' : 'deterministic_heuristic',
      providerConnectionId: record.providerConnectionId,
      modelProfileId: record.modelProfileId,
      classification: record.classification ?? 'unknown',
      summary: isEnvelope ? (firstRef.summary ?? '') : '',
      confirmedFacts: isEnvelope ? (firstRef.confirmedFacts ?? []) : [],
      likelyRootCause: record.likelyRootCause ?? '',
      alternativeExplanations: isEnvelope ? (firstRef.alternativeExplanations ?? []) : [],
      evidenceRefs: isEnvelope ? (firstRef.evidenceRefs ?? []) : record.evidenceRefs,
      recommendations: record.recommendations ?? [],
      suggestedInvestigationSteps: isEnvelope ? (firstRef.suggestedInvestigationSteps ?? []) : [],
      limitations: isEnvelope ? (firstRef.limitations ?? []) : [],
      confidence: record.confidence ?? 'low',
      createdAt: record.createdAt,
    };
  }
}

@Controller('api/v1/execution-items/:itemId/failure-analysis')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class FailureAnalysisController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(FailureAnalysisService) private readonly analysisService: FailureAnalysisService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) { }

  private async verifyItemInWorkspace(itemId: string, workspaceId: string) {
    const rows = await this.db
      .select({
        item: executionItems,
        projectId: projects.id,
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
        message: 'Execution item not found in active workspace.',
      });
    }
    return row;
  }

  @Get()
  @RequirePermissions('failure_analysis:read')
  async getAnalysis(@Param('itemId') itemId: string, @Req() req: RequestWithSession) {
    await this.verifyItemInWorkspace(itemId, req.qaSession!.workspaceId!);
    const rows = await this.db
      .select()
      .from(failureAnalyses)
      .where(eq(failureAnalyses.executionItemId, itemId))
      .limit(1);

    return okResponse({
      itemId,
      analysis: rows[0] ? this.analysisService.formatStoredAnalysis(rows[0]) : null,
    });
  }

  @Post()
  @RequirePermissions('failure_analysis:trigger')
  async triggerAnalysis(@Param('itemId') itemId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const verified = await this.verifyItemInWorkspace(itemId, workspaceId);
    const analysis = await this.analysisService.analyzeExecutionItem(itemId);

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      projectId: verified.projectId,
      eventType: 'failure_analysis.triggered',
      resourceType: 'execution_item',
      resourceId: itemId,
      metadataRedacted: { mode: analysis.mode, classification: analysis.classification },
    });

    return okResponse({ itemId, analysis });
  }
}

@Module({
  imports: [ArtifactsModule],
  controllers: [FailureAnalysisController],
  providers: [FailureAnalysisService],
  exports: [FailureAnalysisService],
})
export class FailureAnalysisModule { }

