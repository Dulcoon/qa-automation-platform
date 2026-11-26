import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { useLiveResourceEvents } from '../../lib/sse';
import { ModalDialog, StatePanel, StatusTag } from '../ui';

interface DiscoveryRunItem {
  id: string;
  environmentId: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  errorMessageSafe: string | null;
  summary: {
    visitedPages?: number;
    totalRoutes?: number;
    totalUiElements?: number;
    totalApiEndpoints?: number;
    blockedRequestsCount?: number;
  };
  knowledgeBaseVersion: {
    id: string;
    versionNumber: number;
    status: string;
  } | null;
}

interface KbVersionItem {
  id: string;
  versionNumber: number;
  status: string;
  generatedAt: string;
  coverageSummary: {
    visitedPages?: number;
    totalRoutes?: number;
    visitedRoutes?: number;
    totalUiElements?: number;
    totalApiEndpoints?: number;
    unexplored?: Array<{ target: string; reason: string }>;
  };
}

interface KbRouteItem {
  id: string;
  normalizedPath: string;
  exampleUrl: string;
  visitStatus: string;
  pages: Array<{
    id: string;
    title: string | null;
    roleName: string;
    screenshotArtifactId: string | null;
  }>;
}

interface KbUiElementItem {
  id: string;
  elementType: string;
  accessibleName: string | null;
  locatorHint: Record<string, unknown>;
  pageTitle: string | null;
  routePath: string;
  roleName: string;
}

interface KbApiItem {
  id: string;
  method: string;
  normalizedPath: string;
  host: string;
  observedStatusCodes: number[];
  occurrenceCount: number;
}

interface KbCoverageData {
  routeStats: {
    totalDiscovered: number;
    visited: number;
    unvisited: number;
  };
  roleAccessMatrix: Array<{
    id: string;
    roleName: string;
    routePath: string | null;
    actionKey: string | null;
    accessObservation: string;
  }>;
  screenshots: Array<{
    pageId: string;
    title: string | null;
    routePath: string;
    roleName: string;
    screenshotArtifactId: string;
  }>;
  summary: {
    unexplored?: Array<{ target: string; reason: string }>;
    blockedRequests?: Array<{ url: string; reason: string }>;
  };
}

const ACTIVE_STATUSES = ['queued', 'preparing', 'authenticating', 'exploring', 'processing'];

export function DiscoveryTab({
  projectId,
  environments,
  roles,
  onError,
  onNotice,
  onJumpToGenerateCases,
}: {
  projectId: string;
  environments: Array<{ id: string; name: string; baseUrl: string; isDefault: boolean }>;
  roles: Array<{ id: string; name: string; roleType: string; isEnabled: boolean }>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  onJumpToGenerateCases: (kbId: string) => void;
}) {
  const [runs, setRuns] = useState<DiscoveryRunItem[]>([]);
  const [kbs, setKbs] = useState<KbVersionItem[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<string>('');
  const [subView, setSubView] = useState<'coverage' | 'routes' | 'elements' | 'apis'>('coverage');
  const [loading, setLoading] = useState(true);

  const [coverage, setCoverage] = useState<KbCoverageData | null>(null);
  const [routes, setRoutes] = useState<KbRouteItem[]>([]);
  const [elements, setElements] = useState<KbUiElementItem[]>([]);
  const [apis, setApis] = useState<KbApiItem[]>([]);

  // Start discovery modal
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [selectedEnvId, setSelectedEnvId] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [maxPages, setMaxPages] = useState(25);
  const [maxDepth, setMaxDepth] = useState(3);
  const [seedPathsText, setSeedPathsText] = useState('/');
  const [starting, setStarting] = useState(false);

  const loadDiscoveryData = useCallback(async () => {
    try {
      const [runsRes, kbsRes] = await Promise.all([
        apiRequest<{ runs: DiscoveryRunItem[] }>(`/api/v1/projects/${projectId}/discoveries`),
        apiRequest<{ items: KbVersionItem[] }>(`/api/v1/projects/${projectId}/knowledge-bases`),
      ]);
      setRuns(runsRes.runs);
      setKbs(kbsRes.items);
      if (kbsRes.items[0] && !selectedKbId) {
        setSelectedKbId(kbsRes.items[0].id);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat data Discovery.');
    } finally {
      setLoading(false);
    }
  }, [projectId, selectedKbId, onError]);

  const loadKbDetails = useCallback(async (kbId: string) => {
    if (!kbId) return;
    try {
      const [covRes, rtRes, elRes, apiRes] = await Promise.all([
        apiRequest<KbCoverageData>(`/api/v1/knowledge-bases/${kbId}/coverage`),
        apiRequest<KbRouteItem[]>(`/api/v1/knowledge-bases/${kbId}/routes`),
        apiRequest<KbUiElementItem[]>(`/api/v1/knowledge-bases/${kbId}/ui-elements`),
        apiRequest<KbApiItem[]>(`/api/v1/knowledge-bases/${kbId}/api-endpoints`),
      ]);
      setCoverage(covRes);
      setRoutes(rtRes);
      setElements(elRes);
      setApis(apiRes);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat detail Knowledge Base.');
    }
  }, [onError]);

  useEffect(() => {
    void loadDiscoveryData();
  }, [loadDiscoveryData]);

  useEffect(() => {
    if (selectedKbId) {
      void loadKbDetails(selectedKbId);
    }
  }, [selectedKbId, loadKbDetails]);

  const activeRun = runs.find((r) => ACTIVE_STATUSES.includes(r.status)) ?? null;

  useLiveResourceEvents('discovery', activeRun?.id ?? null, () => {
    void loadDiscoveryData();
  });

  // Fallback poll while active run exists
  useEffect(() => {
    if (!activeRun) return;
    const timer = setInterval(() => {
      void loadDiscoveryData();
    }, 3000);
    return () => clearInterval(timer);
  }, [activeRun, loadDiscoveryData]);

  function openStartModal() {
    const defEnv = environments.find((e) => e.isDefault) ?? environments[0];
    setSelectedEnvId(defEnv?.id ?? '');
    setSelectedRoleIds(roles.filter((r) => r.isEnabled).map((r) => r.id));
    setStartModalOpen(true);
  }

  async function handleStartDiscovery(e: FormEvent) {
    e.preventDefault();
    setStarting(true);
    try {
      const seedPaths = seedPathsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await apiRequest(`/api/v1/projects/${projectId}/discoveries`, {
        method: 'POST',
        body: JSON.stringify({
          environmentId: selectedEnvId || undefined,
          roleProfileIds: selectedRoleIds.length > 0 ? selectedRoleIds : undefined,
          limits: {
            maxPages,
            maxDepth,
            maxDurationSeconds: 300,
            maxActions: 150,
          },
          seedPaths: seedPaths.length > 0 ? seedPaths : ['/'],
        }),
      });
      setStartModalOpen(false);
      onNotice('Proses Discovery otonom telah masuk antrean worker dan mulai berjalan.');
      await loadDiscoveryData();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memulai Discovery.');
    } finally {
      setStarting(false);
    }
  }

  async function handleCancelDiscovery(discoveryId: string) {
    try {
      await apiRequest(`/api/v1/discoveries/${discoveryId}/cancel`, { method: 'POST' });
      onNotice('Permintaan pembatalan Discovery dikirim.');
      await loadDiscoveryData();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal membatalkan Discovery.');
    }
  }

  function toggleRoleSelection(roleId: string) {
    setSelectedRoleIds((prev) =>
      prev.includes(roleId) ? prev.filter((id) => id !== roleId) : [...prev, roleId],
    );
  }

  if (loading) {
    return (
      <StatePanel
        kind="loading"
        title="Memuat modul Discovery & Knowledge Base"
        message="Mengambil riwayat penjelajahan dan versi Application Knowledge Base."
      />
    );
  }

  return (
    <div className="stack-lg">
      <section className="panel stack">
        <div className="between">
          <div>
            <h2>Autonomous Discovery &amp; Application Knowledge Base</h2>
            <p className="muted" style={{ margin: 0 }}>
              Worker Playwright menjelajahi route aplikasi target per role secara aman (tanpa klik
              tombol destruktif) untuk memetakan halaman, elemen UI, endpoint API, dan batas akses.
            </p>
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadDiscoveryData()}
            >
              Segarkan
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={Boolean(activeRun) || environments.length === 0}
              onClick={openStartModal}
            >
              Mulai Discovery Baru
            </button>
          </div>
        </div>

        {activeRun && (
          <div className="alert alert-info">
            <div className="stack-sm">
              <div className="row">
                <strong>Discovery sedang berjalan</strong>
                <StatusTag tone="warn">{activeRun.status}</StatusTag>
              </div>
              <div className="muted">
                Halaman dikunjungi: {activeRun.summary?.visitedPages ?? 0} | Route terdeteksi:{' '}
                {activeRun.summary?.totalRoutes ?? 0}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => void handleCancelDiscovery(activeRun.id)}
            >
              Batalkan
            </button>
          </div>
        )}

        {runs.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Belum ada penjelajahan (Discovery)"
            message={
              environments.length === 0
                ? 'Tambahkan Base URL staging pada tab Target Settings terlebih dahulu.'
                : 'Klik Mulai Discovery Baru agar sistem mengenali struktur halaman, form, dan API aplikasi target Anda.'
            }
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Waktu</th>
                  <th>Status</th>
                  <th>Halaman &amp; Route</th>
                  <th>Versi AKB</th>
                  <th>Catatan</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice(0, 6).map((r) => (
                  <tr key={r.id}>
                    <td>{new Date(r.createdAt).toLocaleString('id-ID')}</td>
                    <td>
                      <StatusTag
                        tone={
                          r.status === 'completed'
                            ? 'ok'
                            : r.status === 'failed'
                              ? 'err'
                              : 'warn'
                        }
                      >
                        {r.status}
                      </StatusTag>
                    </td>
                    <td>
                      {r.summary?.visitedPages ?? 0} halaman ({r.summary?.totalRoutes ?? 0} route,{' '}
                      {r.summary?.totalApiEndpoints ?? 0} API)
                    </td>
                    <td>
                      {r.knowledgeBaseVersion ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setSelectedKbId(r.knowledgeBaseVersion!.id)}
                        >
                          Buka AKB v{r.knowledgeBaseVersion.versionNumber}
                        </button>
                      ) : (
                        <span className="muted">-</span>
                      )}
                    </td>
                    <td className="muted">{r.errorMessageSafe ?? 'Selesai dicatat'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {kbs.length > 0 && (
        <section className="panel stack">
          <div className="between">
            <div className="row">
              <label className="row">
                <span className="field-label">Versi AKB:</span>
                <select
                  aria-label="Pilih versi Application Knowledge Base"
                  value={selectedKbId}
                  onChange={(e) => setSelectedKbId(e.target.value)}
                  style={{ width: 'auto', minWidth: 220 }}
                >
                  {kbs.map((kb) => (
                    <option key={kb.id} value={kb.id}>
                      AKB v{kb.versionNumber} ({new Date(kb.generatedAt).toLocaleString('id-ID')})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {selectedKbId && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onJumpToGenerateCases(selectedKbId)}
              >
                Generate Test Cases dari AKB Ini
              </button>
            )}
          </div>

          <div className="subtab-bar" role="tablist" aria-label="Tampilan detail Knowledge Base">
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'coverage'}
              className={subView === 'coverage' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              onClick={() => setSubView('coverage')}
            >
              Cakupan &amp; Akses Role
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'routes'}
              className={subView === 'routes' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              onClick={() => setSubView('routes')}
            >
              Routes &amp; Pages ({routes.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'elements'}
              className={subView === 'elements' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              onClick={() => setSubView('elements')}
            >
              UI Elements ({elements.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'apis'}
              className={subView === 'apis' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              onClick={() => setSubView('apis')}
            >
              Observed APIs ({apis.length})
            </button>
          </div>

          {subView === 'coverage' && coverage && (
            <div className="stack">
              <div className="metric-strip">
                <div className="metric-box">
                  <div className="metric-label">Route Dikunjungi</div>
                  <div className="metric-value">
                    {coverage.routeStats.visited} / {coverage.routeStats.totalDiscovered}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Elemen Interaktif</div>
                  <div className="metric-value">{elements.length}</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Endpoint API Teramati</div>
                  <div className="metric-value">{apis.length}</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Observasi Akses Role</div>
                  <div className="metric-value">{coverage.roleAccessMatrix.length}</div>
                </div>
              </div>

              {coverage.roleAccessMatrix.length > 0 && (
                <div className="stack-sm">
                  <h3>Matriks Observasi Akses Antar Role</h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Role</th>
                          <th>Route</th>
                          <th>Hasil Observasi</th>
                          <th>Detail Aksi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {coverage.roleAccessMatrix.map((obs) => (
                          <tr key={obs.id}>
                            <td>
                              <strong>{obs.roleName}</strong>
                            </td>
                            <td>
                              <span className="mono">{obs.routePath ?? '/'}</span>
                            </td>
                            <td>
                              <StatusTag
                                tone={
                                  obs.accessObservation === 'allowed'
                                    ? 'ok'
                                    : obs.accessObservation === 'forbidden'
                                      ? 'err'
                                      : 'warn'
                                }
                              >
                                {obs.accessObservation}
                              </StatusTag>
                            </td>
                            <td className="muted">{obs.actionKey ?? '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {coverage.screenshots.length > 0 && (
                <div className="stack-sm">
                  <h3>Tangkapan Layar Halaman Terpeta</h3>
                  <div className="auto-grid">
                    {coverage.screenshots.slice(0, 6).map((sc) => (
                      <div key={sc.pageId} className="panel-inset stack-sm">
                        <div className="between">
                          <span className="mono">{sc.routePath}</span>
                          <StatusTag>{sc.roleName}</StatusTag>
                        </div>
                        <a
                          href={`/api/v1/artifacts/${sc.screenshotArtifactId}/download`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <img
                            className="evidence-img"
                            src={`/api/v1/artifacts/${sc.screenshotArtifactId}/download`}
                            alt={`Halaman ${sc.routePath} untuk role ${sc.roleName}`}
                            loading="lazy"
                          />
                        </a>
                        {sc.title && <div className="muted">{sc.title}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(coverage.summary.unexplored?.length ?? 0) > 0 && (
                <div className="stack-sm">
                  <h3>Area yang Sengaja Dilewati / Diblokir Kebijakan Keselamatan</h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Target / Kontrol</th>
                          <th>Alasan Eksplisit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {coverage.summary.unexplored!.map((u, idx) => (
                          <tr key={`${u.target}-${idx}`}>
                            <td>
                              <strong>{u.target}</strong>
                            </td>
                            <td className="muted">{u.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {subView === 'routes' && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Normalized Path</th>
                    <th>Status Kunjungan</th>
                    <th>Contoh URL</th>
                    <th>Role &amp; Judul Halaman</th>
                  </tr>
                </thead>
                <tbody>
                  {routes.map((rt) => (
                    <tr key={rt.id}>
                      <td>
                        <span className="mono">{rt.normalizedPath}</span>
                      </td>
                      <td>
                        <StatusTag tone={rt.visitStatus === 'visited' ? 'ok' : 'neutral'}>
                          {rt.visitStatus}
                        </StatusTag>
                      </td>
                      <td>
                        <span className="mono">{rt.exampleUrl}</span>
                      </td>
                      <td>
                        {rt.pages.length === 0 ? (
                          <span className="muted">Belum dikunjungi</span>
                        ) : (
                          rt.pages.map((p) => (
                            <div key={p.id}>
                              <strong>{p.roleName}:</strong> {p.title || '(Tanpa judul)'}
                            </div>
                          ))
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {subView === 'elements' && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Route</th>
                    <th>Role</th>
                    <th>Tipe Elemen</th>
                    <th>Nama Aksesibel</th>
                    <th>Locator Hint</th>
                  </tr>
                </thead>
                <tbody>
                  {elements.slice(0, 120).map((el) => (
                    <tr key={el.id}>
                      <td>
                        <span className="mono">{el.routePath}</span>
                      </td>
                      <td>{el.roleName}</td>
                      <td>
                        <StatusTag>{el.elementType}</StatusTag>
                      </td>
                      <td>{el.accessibleName || '-'}</td>
                      <td>
                        <span className="mono">{JSON.stringify(el.locatorHint)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {subView === 'apis' && (
            <div className="table-wrap">
              {apis.length === 0 ? (
                <StatePanel
                  kind="empty"
                  title="Tidak ada panggilan XHR/Fetch JSON teramati"
                  message="Aplikasi mungkin merender HTML langsung di sisi server tanpa pemanggilan endpoint XHR tambahan."
                />
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Method</th>
                      <th>Normalized Endpoint</th>
                      <th>Host</th>
                      <th>Status HTTP Teramati</th>
                      <th>Frekuensi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {apis.map((api) => (
                      <tr key={api.id}>
                        <td>
                          <StatusTag>{api.method}</StatusTag>
                        </td>
                        <td>
                          <span className="mono">{api.normalizedPath}</span>
                        </td>
                        <td>
                          <span className="mono">{api.host}</span>
                        </td>
                        <td>{api.observedStatusCodes.join(', ')}</td>
                        <td>{api.occurrenceCount}x</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </section>
      )}

      <ModalDialog
        open={startModalOpen}
        title="Mulai Autonomous Discovery"
        description="Worker akan membuka browser terisolasi untuk setiap role yang dipilih dan memetakan aplikasi target."
        onClose={() => setStartModalOpen(false)}
      >
        <form onSubmit={handleStartDiscovery} className="stack">
          <label className="field">
            <span className="field-label">Environment Target</span>
            <select
              value={selectedEnvId}
              onChange={(e) => setSelectedEnvId(e.target.value)}
              required
            >
              {environments.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name} ({env.baseUrl})
                </option>
              ))}
            </select>
          </label>

          <div className="field">
            <span className="field-label">Role yang Dijelajahi</span>
            <div className="stack-sm">
              {roles.map((r) => (
                <label key={r.id} className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={selectedRoleIds.includes(r.id)}
                    onChange={() => toggleRoleSelection(r.id)}
                  />
                  <span>
                    {r.name} ({r.roleType})
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="builder-grid">
            <label className="field">
              <span className="field-label">Maksimal Halaman per Role</span>
              <input
                type="number"
                min={1}
                max={200}
                value={maxPages}
                onChange={(e) => setMaxPages(Number(e.target.value) || 25)}
              />
            </label>
            <label className="field">
              <span className="field-label">Kedalaman Link (Depth)</span>
              <input
                type="number"
                min={1}
                max={8}
                value={maxDepth}
                onChange={(e) => setMaxDepth(Number(e.target.value) || 3)}
              />
            </label>
          </div>

          <label className="field">
            <span className="field-label">Seed Paths Awal (pisahkan dengan koma)</span>
            <input
              value={seedPathsText}
              onChange={(e) => setSeedPathsText(e.target.value)}
              placeholder="/, /dashboard, /products"
            />
          </label>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setStartModalOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary" disabled={starting}>
              {starting ? 'Menjadwalkan...' : 'Jalankan Discovery'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}

