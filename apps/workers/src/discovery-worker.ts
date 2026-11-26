import crypto from 'node:crypto';
import os from 'node:os';
import { Worker, type Job } from 'bullmq';
import { chromium } from 'playwright';
import { isHostAllowed, redactSecretsFromText, redactUrl } from '@qa-platform/browser-core';
import { QUEUE_NAMES } from '@qa-platform/shared-types';
import { performRoleLogin } from './auth-helper';
import { attachEgressAllowlistGuard } from './egress-guard';
import { InternalWorkerApiClient } from './internal-api-client';

interface DiscoveryJobPayload {
  discoveryId: string;
}

const workerId = `discovery-${os.hostname()}-${process.pid}`;
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const concurrency = Number(process.env.DISCOVERY_CONCURRENCY ?? 1);
const apiClient = new InternalWorkerApiClient();
let activeJobs = 0;

const DESTRUCTIVE_KEYWORDS = /\b(delete|hapus|remove|destroy|drop|reset|pay|bayar|checkout|purchase|revoke|terminate)\b/i;

export function normalizeDynamicPath(pathname: string): string {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return '/';
  return clean
    .split('/')
    .map((seg) => {
      if (!seg) return '';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) {
        return ':uuid';
      }
      if (/^\d+$/.test(seg)) {
        return ':id';
      }
      if (/^[0-9a-f]{24,}$/i.test(seg)) {
        return ':hash';
      }
      return seg;
    })
    .join('/');
}

async function processDiscoveryJob(job: Job<DiscoveryJobPayload>): Promise<void> {
  activeJobs += 1;
  const { discoveryId } = job.data;

  let ctx;
  try {
    ctx = await apiClient.fetchDiscoveryContext(discoveryId);
  } catch (err) {
    console.error(`[${workerId}] failed to fetch discovery context:`, err);
    activeJobs -= 1;
    return;
  }

  if (ctx.cancelRequested) {
    activeJobs -= 1;
    return;
  }

  const baseUrl = ctx.environment.baseUrl;
  const allowedHosts = ctx.environment.allowedHosts;
  const maxPages = ctx.configSnapshot.limits?.maxPages ?? 30;
  const maxDepth = ctx.configSnapshot.limits?.maxDepth ?? 3;
  const maxDurationMs = (ctx.configSnapshot.limits?.maxDurationSeconds ?? 300) * 1000;
  const seedPaths =
    ctx.configSnapshot.seedPaths && ctx.configSnapshot.seedPaths.length > 0
      ? ctx.configSnapshot.seedPaths
      : ['/'];

  const startedMs = Date.now();
  const knownSecrets = ctx.roles
    .map((r) => r.targetAccount?.password)
    .filter((p): p is string => Boolean(p));

  const routesMap = new Map<
    string,
    {
      tempKey: string;
      normalizedPath: string;
      exampleUrl: string;
      routeType: string;
      firstSeenRoleId: string | null;
      visitStatus: string;
      source: string;
      confidence: number;
      metadata: Record<string, unknown>;
    }
  >();

  const pagesList: Array<{
    tempKey: string;
    routeTempKey: string;
    roleProfileId: string;
    title: string | null;
    pageFingerprint: string;
    screenshotArtifactId: string | null;
    metadata: Record<string, unknown>;
  }> = [];

  const uiElementsList: Array<{
    pageTempKey: string;
    elementType: string;
    accessibleName: string | null;
    textExcerptRedacted: string | null;
    locatorHint: Record<string, unknown>;
    visualMetadata: Record<string, unknown>;
    source: string;
    confidence: number;
  }> = [];

  const apiEndpointsMap = new Map<
    string,
    {
      method: string;
      normalizedPath: string;
      host: string;
      contentType: string | null;
      observedStatusCodes: Set<number>;
      initiatingRouteTempKey: string | null;
      roleProfileId: string | null;
      occurrenceCount: number;
      redactedSample: Record<string, unknown>;
    }
  >();

  const roleAccessList: Array<{
    roleProfileId: string;
    routeTempKey: string | null;
    actionKey: string | null;
    accessObservation: string;
    evidenceArtifactId: string | null;
  }> = [];

  const unexploredItems: Array<{ target: string; reason: string }> = [];
  const blockedRequests: Array<{ url: string; reason: string }> = [];
  const roleResults: Array<{
    roleRunId: string;
    targetAccountId: string | null;
    status: string;
    pagesVisited: number;
    actionsAttempted: number;
    actionsBlocked: number;
    authOutcome: 'verified' | 'invalid_credentials' | 'mfa_or_captcha_blocked' | 'not_applicable';
    summary: Record<string, unknown>;
  }> = [];

  const ensureRouteRecord = (
    concreteUrl: string,
    roleProfileId: string,
    visitStatus: 'visited' | 'discovered',
  ) => {
    const parsed = new URL(concreteUrl, baseUrl);
    const normPath = normalizeDynamicPath(parsed.pathname);
    const existing = routesMap.get(normPath);
    if (existing) {
      if (visitStatus === 'visited' && existing.visitStatus !== 'visited') {
        existing.visitStatus = 'visited';
        existing.exampleUrl = redactUrl(parsed.toString());
      }
      return existing;
    }
    const created = {
      tempKey: `rt_${routesMap.size + 1}`,
      normalizedPath: normPath,
      exampleUrl: redactUrl(parsed.toString()),
      routeType: 'page',
      firstSeenRoleId: roleProfileId,
      visitStatus,
      source: 'dom',
      confidence: 1,
      metadata: { concretePath: parsed.pathname },
    };
    routesMap.set(normPath, created);
    return created;
  };

  // Run authenticated roles first so protected routes they discover are also boundary-checked by Guest!
  const orderedRoles = [...ctx.roles].sort((a, b) => {
    if (a.roleType === 'authenticated' && b.roleType !== 'authenticated') return -1;
    if (a.roleType !== 'authenticated' && b.roleType === 'authenticated') return 1;
    return 0;
  });

  const sharedDiscoveredConcretePaths = new Set<string>(seedPaths);
  let totalVisitedAcrossRoles = 0;
  let hasWarnings = false;
  let cancelRequested = false;

  const browser = await chromium.launch({ headless: true });

  try {
    await apiClient.reportDiscoveryProgress(discoveryId, {
      status: 'exploring',
      eventType: 'discovery.status.changed',
    });

    for (const role of orderedRoles) {
      if (cancelRequested || Date.now() - startedMs > maxDurationMs) {
        hasWarnings = true;
        break;
      }

      const context = await browser.newContext({ viewport: { width: 1366, height: 820 } });
      let roleActionsBlocked = 0;
      let rolePagesVisited = 0;
      let roleActionsAttempted = 0;
      let currentRouteTempKey: string | null = null;

      await attachEgressAllowlistGuard(context, allowedHosts, (blocked) => {
        roleActionsBlocked += 1;
        if (blockedRequests.length < 50) {
          blockedRequests.push({ url: redactUrl(blocked.url), reason: blocked.reason });
        }
      });

      context.on('response', (response) => {
        try {
          const req = response.request();
          const resType = req.resourceType();
          const rawUrl = response.url();
          const parsed = new URL(rawUrl);
          if (!isHostAllowed(parsed.hostname, allowedHosts)) return;

          const contentType = response.headers()['content-type'] ?? null;
          const isApiCall =
            resType === 'xhr' ||
            resType === 'fetch' ||
            parsed.pathname.startsWith('/api/') ||
            (contentType?.includes('application/json') && resType !== 'document');

          if (!isApiCall) return;

          const method = req.method().toUpperCase();
          const normPath = normalizeDynamicPath(parsed.pathname);
          const mapKey = `${method}:${ parsed.hostname }:${normPath}`;
          const existing = apiEndpointsMap.get(mapKey);
          if (existing) {
            existing.observedStatusCodes.add(response.status());
            existing.occurrenceCount += 1;
          } else {
            apiEndpointsMap.set(mapKey, {
              method,
              normalizedPath: normPath,
              host: parsed.hostname,
              contentType,
              observedStatusCodes: new Set([response.status()]),
              initiatingRouteTempKey: currentRouteTempKey,
              roleProfileId: role.roleProfileId,
              occurrenceCount: 1,
              redactedSample: {
                exampleUrl: redactUrl(rawUrl),
              },
            });
          }
        } catch {
          // Ignore malformed response URLs
        }
      });

      const page = await context.newPage();
      let authOutcome: 'verified' | 'invalid_credentials' | 'mfa_or_captcha_blocked' | 'not_applicable' =
        'not_applicable';

      if (role.roleType === 'authenticated') {
        if (!role.targetAccount) {
          hasWarnings = true;
          unexploredItems.push({
            target: `Role ${role.roleName}`,
            reason: 'Role bertipe authenticated belum memiliki kredensial Target Account.',
          });
          roleResults.push({
            roleRunId: role.roleRunId,
            targetAccountId: null,
            status: 'skipped_no_credentials',
            pagesVisited: 0,
            actionsAttempted: 0,
            actionsBlocked: 0,
            authOutcome: 'not_applicable',
            summary: { warning: 'Kredensial belum dikonfigurasi' },
          });
          await context.close();
          continue;
        }

        await apiClient.reportDiscoveryProgress(discoveryId, {
          status: 'authenticating',
          eventType: 'discovery.role.started',
          roleRunId: role.roleRunId,
          roleStatus: 'authenticating',
        });

        roleActionsAttempted += 1;
        const loginRes = await performRoleLogin(page, baseUrl, role.targetAccount);
        authOutcome = loginRes.outcome;
        if (!loginRes.ok) {
          hasWarnings = true;
          unexploredItems.push({
            target: `Login Role ${role.roleName}`,
            reason: loginRes.reason ?? 'Autentikasi gagal.',
          });
          roleResults.push({
            roleRunId: role.roleRunId,
            targetAccountId: role.targetAccount.id,
            status: 'auth_failed',
            pagesVisited: 0,
            actionsAttempted: roleActionsAttempted,
            actionsBlocked: roleActionsBlocked,
            authOutcome,
            summary: { reason: loginRes.reason },
          });
          await context.close();
          continue;
        }
      }

      // Build BFS queue from seedPaths + any concrete paths already found by previous roles
      const queue: Array<{ pathOrUrl: string; depth: number }> = Array.from(
        sharedDiscoveredConcretePaths,
      ).map((p) => ({ pathOrUrl: p, depth: 0 }));
      const visitedNormPathsForRole = new Set<string>();

      while (queue.length > 0 && rolePagesVisited < maxPages) {
        if (Date.now() - startedMs > maxDurationMs) {
          hasWarnings = true;
          unexploredItems.push({
            target: `Sisa antrean (${queue.length} route)`,
            reason: 'Batas durasi maksimum Discovery tercapai.',
          });
          break;
        }

        const nextItem = queue.shift()!;
        let targetUrl: URL;
        try {
          targetUrl = new URL(nextItem.pathOrUrl, baseUrl);
        } catch {
          continue;
        }

        if (!isHostAllowed(targetUrl.hostname, allowedHosts)) {
          continue;
        }

        const requestedNormPath = normalizeDynamicPath(targetUrl.pathname);
        if (visitedNormPathsForRole.has(requestedNormPath)) {
          continue;
        }
        visitedNormPathsForRole.add(requestedNormPath);

        const requestedRoute = ensureRouteRecord(
          targetUrl.toString(),
          role.roleProfileId,
          'discovered',
        );
        currentRouteTempKey = requestedRoute.tempKey;

        try {
          roleActionsAttempted += 1;
          const navResponse = await page.goto(targetUrl.toString(), {
            waitUntil: 'domcontentloaded',
            timeout: 15000,
          });
          await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => undefined);

          const finalUrl = new URL(page.url());
          const finalNormPath = normalizeDynamicPath(finalUrl.pathname);
          const httpStatus = navResponse?.status() ?? 200;

          if (finalNormPath !== requestedNormPath) {
            // Redirected (e.g. Guest redirected from /admin to /login)
            roleAccessList.push({
              roleProfileId: role.roleProfileId,
              routeTempKey: requestedRoute.tempKey,
              actionKey: `redirect_to:${finalNormPath}`,
              accessObservation: 'redirected',
              evidenceArtifactId: null,
            });
          }

          const finalRoute = ensureRouteRecord(finalUrl.toString(), role.roleProfileId, 'visited');
          currentRouteTempKey = finalRoute.tempKey;
          rolePagesVisited += 1;
          totalVisitedAcrossRoles += 1;

          // Extract DOM elements & links safely inside browser
          const domSnapshot = await page.evaluate(() => {
            const elements: Array<{
              elementType: string;
              accessibleName: string;
              textExcerpt: string;
              locatorHint: Record<string, unknown>;
              visualMetadata: Record<string, unknown>;
            }> = [];

            const links: string[] = [];

            const buildHint = (el: Element, roleName: string, labelText: string): Record<string, unknown> => {
              const testId = el.getAttribute('data-testid') || el.getAttribute('data-test');
              if (testId) return { kind: 'test_id', value: testId };

              const id = el.getAttribute('id');
              if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') {
                if (id) {
                  const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
                  if (lbl?.textContent?.trim()) {
                    return { kind: 'label', value: lbl.textContent.trim().slice(0, 80) };
                  }
                }
                const placeholder = el.getAttribute('placeholder');
                if (placeholder) return { kind: 'placeholder', value: placeholder.slice(0, 80) };
                const name = el.getAttribute('name');
                if (name) return { kind: 'css', value: `${el.tagName.toLowerCase()}[name="${name}"]` };
              }

              if (labelText && (roleName === 'button' || roleName === 'link' || roleName === 'heading')) {
                return { kind: 'role', role: roleName, name: labelText.slice(0, 80) };
              }

              if (id) return { kind: 'css', value: `#${id}` };
              return { kind: 'css', value: el.tagName.toLowerCase() };
            };

            // Headings
            document.querySelectorAll('h1, h2, h3').forEach((h) => {
              const txt = (h.textContent ?? '').trim().replace(/\s+/g, ' ');
              if (!txt) return;
              elements.push({
                elementType: 'heading',
                accessibleName: txt.slice(0, 140),
                textExcerpt: txt.slice(0, 200),
                locatorHint: buildHint(h, 'heading', txt),
                visualMetadata: { tag: h.tagName.toLowerCase() },
              });
            });

            // Links
            document.querySelectorAll('a[href]').forEach((a) => {
              const href = a.getAttribute('href') ?? '';
              if (href && !href.startsWith('javascript:') && !href.startsWith('mailto:') && !href.startsWith('tel:') && !href.startsWith('#')) {
                links.push(href);
              }
              const txt = (a.textContent || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
              if (txt && elements.length < 80) {
                elements.push({
                  elementType: 'link',
                  accessibleName: txt.slice(0, 140),
                  textExcerpt: txt.slice(0, 200),
                  locatorHint: buildHint(a, 'link', txt),
                  visualMetadata: { href: href.slice(0, 200) },
                });
              }
            });

            // Buttons
            document.querySelectorAll('button, input[type="submit"], [role="button"]').forEach((btn) => {
              const txt = (
                btn.textContent ||
                btn.getAttribute('aria-label') ||
                btn.getAttribute('value') ||
                ''
              )
                .trim()
                .replace(/\s+/g, ' ');
              if (!txt || elements.length >= 100) return;
              elements.push({
                elementType: 'button',
                accessibleName: txt.slice(0, 140),
                textExcerpt: txt.slice(0, 200),
                locatorHint: buildHint(btn, 'button', txt),
                visualMetadata: {
                  type: btn.getAttribute('type') ?? 'button',
                  disabled: (btn as HTMLButtonElement).disabled ?? false,
                },
              });
            });

            // Inputs & Selects
            document.querySelectorAll('input, select, textarea').forEach((inp) => {
              const inputType = inp.getAttribute('type') ?? inp.tagName.toLowerCase();
              if (inputType === 'hidden' || elements.length >= 120) return;
              const id = inp.getAttribute('id');
              const explicitLabel = id
                ? document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim()
                : undefined;
              const label = (
                explicitLabel ||
                inp.getAttribute('aria-label') ||
                inp.getAttribute('placeholder') ||
                inp.getAttribute('name') ||
                inputType
              )
                .trim()
                .replace(/\s+/g, ' ');

              elements.push({
                elementType: inp.tagName === 'SELECT' ? 'select' : 'input',
                accessibleName: label.slice(0, 140),
                textExcerpt: '',
                locatorHint: buildHint(inp, 'textbox', label),
                visualMetadata: { inputType },
              });
            });

            const bodyTextSample = (document.body?.innerText ?? '').slice(0, 400);
            return {
              title: document.title || null,
              elements,
              links,
              bodyTextSample,
            };
          });

          const isForbiddenBody =
            httpStatus === 401 ||
            httpStatus === 403 ||
            /\b(403\s+forbidden|akses\s+ditolak|unauthorized|access\s+denied)\b/i.test(
              domSnapshot.bodyTextSample,
            );

          roleAccessList.push({
            roleProfileId: role.roleProfileId,
            routeTempKey: finalRoute.tempKey,
            actionKey: isForbiddenBody ? '403' : 'view',
            accessObservation: isForbiddenBody ? 'forbidden' : 'allowed',
            evidenceArtifactId: null,
          });

          // Capture screenshot checkpoint (up to first 12 pages per discovery run to keep storage lean)
          let screenshotArtifactId: string | null = null;
          if (pagesList.length < 12) {
            const pngBuf = await page.screenshot({ fullPage: false }).catch(() => null);
            if (pngBuf) {
              const prog = await apiClient
                .reportDiscoveryProgress(discoveryId, {
                  status: 'exploring',
                  eventType: 'discovery.page.visited',
                  roleRunId: role.roleRunId,
                  roleStatus: 'exploring',
                  pagesVisited: rolePagesVisited,
                  actionsAttempted: roleActionsAttempted,
                  actionsBlocked: roleActionsBlocked,
                  screenshotBase64: pngBuf.toString('base64'),
                  screenshotKey: `${role.roleName}_${pagesList.length + 1}`,
                  summary: {
                    visitedPages: totalVisitedAcrossRoles,
                    totalRoutes: routesMap.size,
                    lastVisitedUrl: redactUrl(finalUrl.toString()),
                  },
                })
                .catch(() => null);

              if (prog?.cancelRequested) {
                cancelRequested = true;
                break;
              }
              screenshotArtifactId = prog?.screenshotArtifactId ?? null;
            }
          } else {
            const prog = await apiClient
              .reportDiscoveryProgress(discoveryId, {
                status: 'exploring',
                eventType: 'discovery.page.visited',
                roleRunId: role.roleRunId,
                roleStatus: 'exploring',
                pagesVisited: rolePagesVisited,
                actionsAttempted: roleActionsAttempted,
                actionsBlocked: roleActionsBlocked,
                summary: {
                  visitedPages: totalVisitedAcrossRoles,
                  totalRoutes: routesMap.size,
                },
              })
              .catch(() => null);
            if (prog?.cancelRequested) {
              cancelRequested = true;
              break;
            }
          }

          const fingerprint = crypto
            .createHash('sha256')
            .update(
              `${finalNormPath}|${domSnapshot.title ?? ''}|${domSnapshot.elements.map((e) => `${e.elementType}:${e.accessibleName}`).join(',')}`,
            )
            .digest('hex')
            .slice(0, 32);

          const pageTempKey = `pg_${pagesList.length + 1}`;
          pagesList.push({
            tempKey: pageTempKey,
            routeTempKey: finalRoute.tempKey,
            roleProfileId: role.roleProfileId,
            title: domSnapshot.title,
            pageFingerprint: fingerprint,
            screenshotArtifactId,
            metadata: {
              httpStatus,
              concretePath: finalUrl.pathname,
            },
          });

          for (const el of domSnapshot.elements) {
            if (el.elementType === 'button' && DESTRUCTIVE_KEYWORDS.test(el.accessibleName)) {
              if (unexploredItems.length < 40) {
                unexploredItems.push({
                  target: `Tombol "${el.accessibleName}" pada ${finalUrl.pathname}`,
                  reason: 'Dilewati otomatis sesuai kebijakan keselamatan (aksi destruktif/finansial).',
                });
              }
            }
            uiElementsList.push({
              pageTempKey,
              elementType: el.elementType,
              accessibleName: redactSecretsFromText(el.accessibleName, knownSecrets),
              textExcerptRedacted: el.textExcerpt
                ? redactSecretsFromText(el.textExcerpt, knownSecrets)
                : null,
              locatorHint: el.locatorHint,
              visualMetadata: el.visualMetadata,
              source: 'accessibility_tree',
              confidence: 1,
            });
          }

          // Enqueue internal links if within depth limit
          if (nextItem.depth < maxDepth) {
            for (const rawHref of domSnapshot.links) {
              try {
                const resolved = new URL(rawHref, finalUrl.toString());
                if (!['http:', 'https:'].includes(resolved.protocol)) continue;
                if (!isHostAllowed(resolved.hostname, allowedHosts)) continue;
                if (/\.(pdf|zip|png|jpg|jpeg|svg|webp|csv|xlsx|mp4)$/i.test(resolved.pathname)) {
                  continue;
                }
                if (/logout|signout|keluar/i.test(resolved.pathname)) {
                  unexploredItems.push({
                    target: resolved.pathname,
                    reason: 'Link logout tidak diklik selama eksplorasi agar sesi role tetap utuh.',
                  });
                  continue;
                }
                sharedDiscoveredConcretePaths.add(resolved.pathname);
                ensureRouteRecord(resolved.toString(), role.roleProfileId, 'discovered');
                const norm = normalizeDynamicPath(resolved.pathname);
                if (!visitedNormPathsForRole.has(norm)) {
                  queue.push({ pathOrUrl: resolved.pathname + resolved.search, depth: nextItem.depth + 1 });
                }
              } catch {
                // Skip invalid href
              }
            }
          }
        } catch (navErr) {
          hasWarnings = true;
          unexploredItems.push({
            target: redactUrl(targetUrl.toString()),
            reason: redactSecretsFromText(
              navErr instanceof Error ? navErr.message.slice(0, 180) : 'Gagal memuat halaman',
              knownSecrets,
            ),
          });
        }
      }

      roleResults.push({
        roleRunId: role.roleRunId,
        targetAccountId: role.targetAccount?.id ?? null,
        status: cancelRequested ? 'cancelled' : 'completed',
        pagesVisited: rolePagesVisited,
        actionsAttempted: roleActionsAttempted,
        actionsBlocked: roleActionsBlocked,
        authOutcome,
        summary: {
          roleName: role.roleName,
          visitedPages: rolePagesVisited,
        },
      });

      await context.close();
    }

    if (cancelRequested) {
      return;
    }

    const finalStatus =
      totalVisitedAcrossRoles === 0
        ? 'failed'
        : hasWarnings || blockedRequests.length > 0
          ? 'completed_with_warnings'
          : 'completed';

    await apiClient.completeDiscovery(discoveryId, {
      finalStatus,
      ...(finalStatus === 'failed'
        ? {
            errorCode: 'TARGET_UNREACHABLE',
            errorMessageSafe: 'Tidak ada halaman pada target staging yang berhasil dikunjungi.',
          }
        : {}),
      summary: {
        visitedPages: totalVisitedAcrossRoles,
        totalRoutes: routesMap.size,
        visitedRoutes: Array.from(routesMap.values()).filter((r) => r.visitStatus === 'visited').length,
        totalUiElements: uiElementsList.length,
        totalApiEndpoints: apiEndpointsMap.size,
        blockedRequestsCount: blockedRequests.length,
        blockedRequests: blockedRequests.slice(0, 20),
        unexplored: unexploredItems.slice(0, 30),
        durationMs: Date.now() - startedMs,
      },
      roleResults,
      routes: Array.from(routesMap.values()),
      pages: pagesList,
      uiElements: uiElementsList,
      apiEndpoints: Array.from(apiEndpointsMap.values()).map((ep) => ({
        ...ep,
        observedStatusCodes: Array.from(ep.observedStatusCodes),
      })),
      roleAccess: roleAccessList,
    });
  } catch (err) {
    console.error(`[${workerId}] discovery job error:`, err);
    await apiClient
      .completeDiscovery(discoveryId, {
        finalStatus: 'failed',
        errorCode: 'INTERNAL_ERROR',
        errorMessageSafe: redactSecretsFromText(
          err instanceof Error ? err.message.slice(0, 240) : 'Worker error',
          knownSecrets,
        ),
        summary: { visitedPages: totalVisitedAcrossRoles },
        roleResults,
        routes: [],
        pages: [],
        uiElements: [],
        apiEndpoints: [],
        roleAccess: [],
      })
      .catch(() => undefined);
  } finally {
    activeJobs -= 1;
    await browser.close();
  }
}

async function main() {
  const worker = new Worker<DiscoveryJobPayload>(QUEUE_NAMES.DISCOVERY, processDiscoveryJob, {
    connection: { url: redisUrl },
    concurrency,
  });

  const heartbeatMs = Number(process.env.WORKER_HEARTBEAT_INTERVAL_MS ?? 10000);
  const timer = setInterval(() => {
    const memoryMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    void apiClient
      .sendHeartbeat({ workerId, workerKind: 'discovery', activeJobs, memoryMb })
      .catch(() => undefined);
  }, heartbeatMs);

  const shutdown = async () => {
    clearInterval(timer);
    await worker.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  console.log(`[${workerId}] discovery worker started (concurrency=${concurrency})`);
}

if (require.main === module) {
  void main();
}
