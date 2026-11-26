import os from 'node:os';
import { Worker, type Job } from 'bullmq';
import { chromium } from 'playwright';
import { redactSecretsFromText, redactUrl } from '@qa-platform/browser-core';
import { QUEUE_NAMES } from '@qa-platform/shared-types';
import { type TestAssertion, type TestStep, TestStepSchema, TestAssertionSchema } from '@qa-platform/test-step-schema';
import { performRoleLogin } from './auth-helper';
import { attachEgressAllowlistGuard } from './egress-guard';
import { InternalWorkerApiClient } from './internal-api-client';
import {
  type ObservedNetworkEntry,
  evaluateDslAssertion,
  executeDslStep,
} from './step-executor';

interface ExecutionJobPayload {
  executionId: string;
}

const workerId = `execution-${os.hostname()}-${process.pid}`;
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const concurrency = Number(process.env.EXECUTION_CONCURRENCY ?? 1);
const apiClient = new InternalWorkerApiClient();
let activeJobs = 0;

async function processExecutionJob(job: Job<ExecutionJobPayload>): Promise<void> {
  activeJobs += 1;
  const { executionId } = job.data;

  let execCtx;
  try {
    execCtx = await apiClient.fetchExecutionContext(executionId, workerId);
  } catch (err) {
    console.error(`[${workerId}] failed to fetch execution context:`, err);
    activeJobs -= 1;
    return;
  }

  if (execCtx.cancelRequested) {
    activeJobs -= 1;
    return;
  }

  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();

  try {
    for (const item of execCtx.items) {
      if (item.status === 'cancelled') continue;

      const startProg = await apiClient
        .reportExecutionProgress(executionId, {
          executionItemId: item.executionItemId,
          status: 'running',
          eventType: 'execution.item.started',
        })
        .catch(() => null);

      if (startProg?.cancelRequested) {
        break;
      }

      const itemStartMs = Date.now();
      const knownSecrets = [
        ...(item.targetAccount?.password ? [item.targetAccount.password] : []),
        ...Object.values(execCtx.fixtures).filter((v) => v.length >= 6),
      ];

      const context = await browser.newContext({ viewport: { width: 1366, height: 820 } });
      const consoleLogs: string[] = [];
      const observedNetwork: ObservedNetworkEntry[] = [];
      const redactedNetworkLogs: Array<Record<string, unknown>> = [];
      let egressBlockedReason: string | null = null;

      await attachEgressAllowlistGuard(context, execCtx.allowedHosts, (blocked) => {
        egressBlockedReason = blocked.reason;
        redactedNetworkLogs.push({
          type: 'blocked_egress',
          url: redactUrl(blocked.url),
          reason: blocked.reason,
          occurredAt: blocked.occurredAt,
        });
      });

      const page = await context.newPage();

      page.on('console', (msg) => {
        if (consoleLogs.length < 150) {
          consoleLogs.push(
            `[${msg.type().toUpperCase()}] ${redactSecretsFromText(msg.text(), knownSecrets)}`,
          );
        }
      });

      page.on('pageerror', (err) => {
        if (consoleLogs.length < 150) {
          consoleLogs.push(`[PAGEERROR] ${redactSecretsFromText(err.message, knownSecrets)}`);
        }
      });

      page.on('response', (res) => {
        try {
          const parsedUrl = new URL(res.url());
          const method = res.request().method().toUpperCase();
          observedNetwork.push({
            method,
            url: redactUrl(res.url()),
            pathname: parsedUrl.pathname,
            status: res.status(),
          });
          if (redactedNetworkLogs.length < 200) {
            redactedNetworkLogs.push({
              method,
              url: redactUrl(res.url()),
              resourceType: res.request().resourceType(),
              status: res.status(),
            });
          }
        } catch {
          // Ignore non-standard URLs
        }
      });

      // Validate steps & assertions from DB snapshot
      const parsedSteps: TestStep[] = [];
      const parsedAssertions: Array<{ id?: string; assertion: TestAssertion }> = [];
      let schemaValid = true;

      for (const rawStep of item.steps) {
        const check = TestStepSchema.safeParse(rawStep);
        if (!check.success) {
          schemaValid = false;
          break;
        }
        parsedSteps.push(check.data);
      }

      for (const rawAssertion of item.assertions) {
        const check = TestAssertionSchema.safeParse(rawAssertion);
        if (!check.success) {
          schemaValid = false;
          break;
        }
        parsedAssertions.push({
          id: typeof rawAssertion.id === 'string' ? rawAssertion.id : undefined,
          assertion: check.data,
        });
      }

      if (!schemaValid || parsedSteps.length === 0 || parsedAssertions.length === 0) {
        await apiClient.completeExecutionItem(executionId, {
          executionItemId: item.executionItemId,
          status: 'failed_to_start',
          outcome: 'inconclusive',
          durationMs: Date.now() - itemStartMs,
          failureCode: 'DSL_SCHEMA_INVALID',
          summary: { reason: 'Definisi langkah atau assertion tidak valid.' },
          steps: [],
          assertions: [],
          consoleLogs,
          networkLogs: redactedNetworkLogs,
        });
        await context.close();
        continue;
      }

      // Automatic role precondition login when needed
      const wantsLoggedOut = item.preconditions.some(
        (p) => p.type === 'authenticated_state' && p.value === 'logged_out',
      );
      const loginPath =
        typeof item.targetAccount?.loginStrategy?.loginPath === 'string'
          ? item.targetAccount.loginStrategy.loginPath
          : '/login';
      const firstStepIsLoginNav =
        parsedSteps[0]?.action === 'navigate' &&
        parsedSteps[0].target?.kind === 'path' &&
        parsedSteps[0].target.value === loginPath;

      let preconditionFailedReason: string | null = null;
      if (
        item.roleProfile?.roleType === 'authenticated' &&
        !wantsLoggedOut &&
        !firstStepIsLoginNav
      ) {
        if (!item.targetAccount) {
          preconditionFailedReason = `Role "${item.roleProfile.name}" memerlukan login tetapi belum memiliki kredensial Target Account.`;
        } else {
          const authRes = await performRoleLogin(page, execCtx.baseUrl, item.targetAccount);
          if (!authRes.ok) {
            preconditionFailedReason =
              authRes.reason ?? `Gagal autentikasi awal untuk role ${item.roleProfile.name}.`;
          }
        }
      }

      if (preconditionFailedReason) {
        const pngBuf = await page.screenshot({ fullPage: false }).catch(() => null);
        await apiClient.completeExecutionItem(executionId, {
          executionItemId: item.executionItemId,
          status: 'completed',
          outcome: 'inconclusive',
          durationMs: Date.now() - itemStartMs,
          failureCode: 'PRECONDITION_AUTH_FAILED',
          summary: { reason: preconditionFailedReason },
          steps: [
            {
              sequence: 0,
              status: 'failed',
              durationMs: Date.now() - itemStartMs,
              errorCode: 'PRECONDITION_AUTH_FAILED',
              errorMessageSafe: preconditionFailedReason,
            },
          ],
          assertions: [],
          screenshotBase64: pngBuf ? pngBuf.toString('base64') : null,
          consoleLogs,
          networkLogs: redactedNetworkLogs,
        });
        await context.close();
        continue;
      }

      const recordedSteps: Array<{
        sequence: number;
        status: 'passed' | 'failed' | 'skipped';
        durationMs: number;
        safeOutput?: Record<string, unknown>;
        errorCode?: string | null;
        errorMessageSafe?: string | null;
      }> = [];

      let stepAborted = false;
      let infraUnreachable = false;

      for (const step of parsedSteps) {
        if (stepAborted) {
          recordedSteps.push({
            sequence: step.sequence,
            status: 'skipped',
            durationMs: 0,
          });
          continue;
        }

        const stepStart = Date.now();
        const res = await executeDslStep(page, step, {
          baseUrl: execCtx.baseUrl,
          targetAccount: item.targetAccount,
          fixtures: execCtx.fixtures,
          runId: executionId,
          observedNetwork,
        });
        const stepDuration = Date.now() - stepStart;

        await apiClient
          .reportExecutionProgress(executionId, {
            executionItemId: item.executionItemId,
            eventType: 'execution.step.completed',
            stepSequence: step.sequence,
            stepStatus: res.status,
          })
          .catch(() => undefined);

        if (res.status === 'failed') {
          if (
            res.safeError &&
            /ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|blockedbyclient/i.test(res.safeError)
          ) {
            infraUnreachable = true;
          }
          recordedSteps.push({
            sequence: step.sequence,
            status: 'failed',
            durationMs: stepDuration,
            errorCode: infraUnreachable ? 'TARGET_UNREACHABLE' : 'STEP_FAILED',
            errorMessageSafe: res.safeError ?? 'Langkah gagal.',
          });
          if (step.failurePolicy === 'abort_test') {
            stepAborted = true;
          }
        } else {
          recordedSteps.push({
            sequence: step.sequence,
            status: 'passed',
            durationMs: stepDuration,
            safeOutput: { currentUrl: redactUrl(page.url()) },
          });
        }
      }

      const recordedAssertions: Array<{
        assertionId?: string | null;
        assertionSnapshot: Record<string, unknown>;
        status: 'passed' | 'failed';
        expectedRedacted: Record<string, unknown>;
        actualRedacted: Record<string, unknown>;
      }> = [];

      let requiredAssertionFailed = false;
      if (!infraUnreachable) {
        for (const { id, assertion } of parsedAssertions) {
          const evalRes = await evaluateDslAssertion(page, assertion, observedNetwork);
          if (assertion.required && evalRes.status === 'failed') {
            requiredAssertionFailed = true;
          }
          recordedAssertions.push({
            assertionId: id ?? null,
            assertionSnapshot: assertion as unknown as Record<string, unknown>,
            status: evalRes.status,
            expectedRedacted: assertion.expected as Record<string, unknown>,
            actualRedacted: evalRes.actual,
          });
        }
      }

      const screenshotBuf = await page.screenshot({ fullPage: false }).catch(() => null);
      const outcome: 'pass' | 'fail' | 'inconclusive' = infraUnreachable
        ? 'inconclusive'
        : stepAborted || requiredAssertionFailed
          ? 'fail'
          : 'pass';

      const itemCompleteRes = await apiClient.completeExecutionItem(executionId, {
        executionItemId: item.executionItemId,
        status: 'completed',
        outcome,
        durationMs: Date.now() - itemStartMs,
        failureCode:
          outcome === 'pass'
            ? null
            : infraUnreachable
              ? 'TARGET_UNREACHABLE'
              : stepAborted
                ? 'STEP_EXECUTION_FAILED'
                : 'ASSERTION_MISMATCH',
        summary: {
          finalUrl: redactUrl(page.url()),
          egressBlockedReason,
          stepsPassed: recordedSteps.filter((s) => s.status === 'passed').length,
          stepsTotal: recordedSteps.length,
          assertionsPassed: recordedAssertions.filter((a) => a.status === 'passed').length,
          assertionsTotal: recordedAssertions.length,
        },
        steps: recordedSteps,
        assertions: recordedAssertions,
        screenshotBase64: screenshotBuf ? screenshotBuf.toString('base64') : null,
        consoleLogs,
        networkLogs: redactedNetworkLogs,
      });

      await context.close();

      if (itemCompleteRes.cancelRequested) {
        break;
      }
    }

    await apiClient.completeExecution(executionId, {
      browserVersion,
      workerId,
    });
  } catch (err) {
    console.error(`[${workerId}] execution job error:`, err);
    await apiClient
      .completeExecution(executionId, {
        browserVersion,
        workerId,
      })
      .catch(() => undefined);
  } finally {
    activeJobs -= 1;
    await browser.close();
  }
}

async function main() {
  const worker = new Worker<ExecutionJobPayload>(QUEUE_NAMES.EXECUTION, processExecutionJob, {
    connection: { url: redisUrl },
    concurrency,
  });

  const heartbeatMs = Number(process.env.WORKER_HEARTBEAT_INTERVAL_MS ?? 10000);
  const timer = setInterval(() => {
    const memoryMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    void apiClient
      .sendHeartbeat({ workerId, workerKind: 'execution', activeJobs, memoryMb })
      .catch(() => undefined);
  }, heartbeatMs);

  const shutdown = async () => {
    clearInterval(timer);
    await worker.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  console.log(`[${workerId}] execution worker started (concurrency=${concurrency})`);
}

if (require.main === module) {
  void main();
}
