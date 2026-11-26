import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { useLiveResourceEvents } from '../../lib/sse';
import { ModalDialog, StatePanel, StatusTag } from '../ui';

interface RunListItem {
  id: string;
  runType: string;
  status: string;
  environmentName: string;
  suiteName: string | null;
  createdAt: string;
  completedAt: string | null;
  outcomeSummary: {
    total?: number;
    pass?: number;
    fail?: number;
    inconclusive?: number;
    skipped?: number;
    passRate?: number | null;
  };
}

interface RunDetailItem {
  id: string;
  caseKey: string;
  title: string;
  category: string;
  priority: string;
  versionNumber: number;
  roleName: string | null;
  status: string;
  outcome: 'pass' | 'fail' | 'inconclusive' | 'skipped' | null;
  durationMs: number | null;
  failureCode: string | null;
}

interface RunDetailResponse extends RunListItem {
  items: RunDetailItem[];
}

interface ExecutionItemDetail {
  id: string;
  caseKey: string;
  title: string;
  versionNumber: number;
  roleName: string | null;
  status: string;
  outcome: string | null;
  durationMs: number | null;
  failureCode: string | null;
  steps: Array<{
    id: string;
    sequence: number;
    actionType: string;
    description: string | null;
    status: string;
    durationMs: number | null;
    errorMessageSafe: string | null;
  }>;
  assertions: Array<{
    id: string;
    status: string;
    assertionSnapshot: Record<string, unknown>;
    expectedRedacted: Record<string, unknown>;
    actualRedacted: Record<string, unknown>;
  }>;
  artifacts: Array<{
    id: string;
    artifactType: string;
    contentType: string;
    sizeBytes: number;
  }>;
  failureAnalysis: {
    id: string;
    mode: 'ai_byok' | 'deterministic_heuristic';
    classification: string;
    summary: string;
    confirmedFacts: string[];
    likelyRootCause: string;
    alternativeExplanations: string[];
    recommendations: string[];
    limitations: string[];
    confidence: string;
  } | null;
}

interface CompareResponse {
  summary: {
    regressionsCount: number;
    fixedCount: number;
    persistentFailuresCount: number;
    unchangedPassCount: number;
  };
  regressions: Array<{ caseKey: string; title: string; baseOutcome: string; targetOutcome: string }>;
  fixed: Array<{ caseKey: string; title: string; baseOutcome: string; targetOutcome: string }>;
  persistentFailures: Array<{ caseKey: string; title: string }>;
}

const ACTIVE_RUN_STATUSES = ['queued', 'preparing', 'running', 'validating'];

export function ExecutionsTab({
  projectId,
  environments,
  focusedExecutionId,
  onClearFocusedExecution,
  onError,
  onNotice,
}: {
  projectId: string;
  environments: Array<{ id: string; name: string; baseUrl: string; isDefault: boolean }>;
  focusedExecutionId?: string;
  onClearFocusedExecution?: () => void;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}) {
  const [runs, setRuns] = useState<RunListItem[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [runDetail, setRunDetail] = useState<RunDetailResponse | null>(null);
  const [selectedItemDetail, setSelectedItemDetail] = useState<ExecutionItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [reanalyzing, setReanalyzing] = useState(false);

  const [envOverrideId, setEnvOverrideId] = useState('');

  // Compare modal
  const [compareOpen, setCompareOpen] = useState(false);
  const [baseRunId, setBaseRunId] = useState('');
  const [targetRunId, setTargetRunId] = useState('');
  const [compareData, setCompareData] = useState<CompareResponse | null>(null);

  const loadRuns = useCallback(async () => {
    try {
      const res = await apiRequest<{ executions: RunListItem[] }>(
        `/api/v1/projects/${projectId}/executions`,
      );
      setRuns(res.executions);
      if (focusedExecutionId) {
        setSelectedRunId(focusedExecutionId);
        onClearFocusedExecution?.();
      } else if (res.executions[0] && !selectedRunId) {
        setSelectedRunId(res.executions[0].id);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat daftar eksekusi.');
    } finally {
      setLoading(false);
    }
  }, [projectId, focusedExecutionId, selectedRunId, onClearFocusedExecution, onError]);

  const loadSelectedRunDetail = useCallback(
    async (executionId: string) => {
      if (!executionId) return;
      try {
        const detail = await apiRequest<RunDetailResponse>(`/api/v1/executions/${executionId}`);
        setRunDetail(detail);
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Gagal memuat rincian eksekusi.');
      }
    },
    [onError],
  );

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    if (selectedRunId) {
      void loadSelectedRunDetail(selectedRunId);
    }
  }, [selectedRunId, loadSelectedRunDetail]);

  const activeRun = runs.find((r) => ACTIVE_RUN_STATUSES.includes(r.status)) ?? null;

  useLiveResourceEvents('execution', activeRun?.id ?? selectedRunId ?? null, () => {
    void loadRuns();
    if (selectedRunId) {
      void loadSelectedRunDetail(selectedRunId);
    }
  });

  useEffect(() => {
    if (!activeRun) return;
    const timer = setInterval(() => {
      void loadRuns();
      if (selectedRunId) void loadSelectedRunDetail(selectedRunId);
    }, 2500);
    return () => clearInterval(timer);
  }, [activeRun, selectedRunId, loadRuns, loadSelectedRunDetail]);

  async function handleRunAllApproved() {
    try {
      const res = await apiRequest<{ id: string }>(`/api/v1/projects/${projectId}/executions`, {
        method: 'POST',
        body: JSON.stringify({
          runType: 'all',
          ...(envOverrideId ? { environmentId: envOverrideId } : {}),
        }),
      });
      setSelectedRunId(res.id);
      onNotice('Seluruh test case berstatus Approved telah dijadwalkan untuk dieksekusi.');
      await loadRuns();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memulai eksekusi.');
    }
  }

  async function handleCancelRun(executionId: string) {
    try {
      await apiRequest(`/api/v1/executions/${executionId}/cancel`, { method: 'POST' });
      onNotice('Eksekusi dibatalkan.');
      await loadRuns();
      if (selectedRunId === executionId) await loadSelectedRunDetail(executionId);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal membatalkan eksekusi.');
    }
  }

  async function openItemInspector(itemId: string) {
    try {
      const detail = await apiRequest<ExecutionItemDetail>(`/api/v1/execution-items/${itemId}`);
      setSelectedItemDetail(detail);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat detail bukti item eksekusi.');
    }
  }

  async function handleTriggerFailureAnalysis(itemId: string) {
    setReanalyzing(true);
    try {
      await apiRequest(`/api/v1/execution-items/${itemId}/failure-analysis`, { method: 'POST' });
      await openItemInspector(itemId);
      onNotice('Analisis kegagalan selesai diperbarui.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menjalankan analisis kegagalan.');
    } finally {
      setReanalyzing(false);
    }
  }

  async function handleRetryItem(itemId: string) {
    try {
      const res = await apiRequest<{ id: string }>(`/api/v1/execution-items/${itemId}/retry`, {
        method: 'POST',
      });
      setSelectedItemDetail(null);
      setSelectedRunId(res.id);
      onNotice('Retry eksekusi item telah dijadwalkan sebagai run tertaut baru.');
      await loadRuns();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal melakukan retry item.');
    }
  }

  async function handleCompareRuns() {
    if (!baseRunId || !targetRunId) return;
    try {
      const res = await apiRequest<CompareResponse>(
        `/api/v1/executions/${baseRunId}/compare/${targetRunId}`,
      );
      setCompareData(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal membandingkan dua eksekusi.');
    }
  }

  if (loading) {
    return (
      <StatePanel
        kind="loading"
        title="Memuat Execution Engine & Bukti Pengujian"
        message="Mengambil riwayat eksekusi Playwright dan hasil verifikasi."
      />
    );
  }

  return (
    <div className="stack-lg">
      <section className="panel stack">
        <div className="between">
          <div>
            <h2>Playwright Test Execution &amp; Failure Analysis</h2>
            <p className="muted" style={{ margin: 0 }}>
              Setiap test case dijalankan pada browser context terisolasi dengan perekaman langkah,
              assertion Expected vs Actual, screenshot, dan analisis kegagalan.
            </p>
          </div>
          <div className="row">
            {environments.length > 1 && (
              <select
                aria-label="Pilih environment eksekusi"
                value={envOverrideId}
                onChange={(e) => setEnvOverrideId(e.target.value)}
                style={{ width: 'auto', minWidth: 180 }}
              >
                <option value="">Default Environment</option>
                {environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            )}
            {runs.length >= 2 && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setBaseRunId(runs[1]?.id ?? '');
                  setTargetRunId(runs[0]?.id ?? '');
                  setCompareData(null);
                  setCompareOpen(true);
                }}
              >
                Bandingkan 2 Run
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={environments.length === 0}
              onClick={() => void handleRunAllApproved()}
            >
              Jalankan Semua Test Approved
            </button>
          </div>
        </div>

        {activeRun && (
          <div className="alert alert-info">
            <div className="row">
              <strong>Execution Run sedang berlangsung</strong>
              <StatusTag tone="warn">{activeRun.status}</StatusTag>
              <span className="muted">({activeRun.environmentName})</span>
            </div>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => void handleCancelRun(activeRun.id)}
            >
              Batalkan Run
            </button>
          </div>
        )}

        {runs.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Belum ada eksekusi pengujian"
            message="Setujui minimal satu Test Case pada tab Test Cases, lalu klik Jalankan Semua Test Approved."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Waktu</th>
                  <th>Cakupan</th>
                  <th>Status</th>
                  <th>Pass Rate (PASS / PASS+FAIL)</th>
                  <th>Rincian Outcome</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice(0, 12).map((r) => (
                  <tr
                    key={r.id}
                    style={
                      selectedRunId === r.id ? { background: 'var(--accent-tint)' } : undefined
                    }
                  >
                    <td>{new Date(r.createdAt).toLocaleString('id-ID')}</td>
                    <td>
                      <strong>{r.suiteName ? `Suite: ${r.suiteName}` : r.runType}</strong>
                      <div className="muted">{r.environmentName}</div>
                    </td>
                    <td>
                      <StatusTag
                        tone={
                          r.status === 'completed'
                            ? 'ok'
                            : r.status === 'cancelled' || r.status === 'failed_to_start'
                              ? 'err'
                              : 'warn'
                        }
                      >
                        {r.status}
                      </StatusTag>
                    </td>
                    <td>
                      <strong>
                        {r.outcomeSummary?.passRate !== null &&
                          r.outcomeSummary?.passRate !== undefined
                          ? `${r.outcomeSummary.passRate}%`
                          : '-'}
                      </strong>
                    </td>
                    <td>
                      {r.outcomeSummary?.pass ?? 0} pass | {r.outcomeSummary?.fail ?? 0} fail |{' '}
                      {r.outcomeSummary?.inconclusive ?? 0} inconclusive
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setSelectedRunId(r.id)}
                      >
                        Lihat Item
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {runDetail && (
        <section className="panel stack">
          <div className="between">
            <div>
              <h3>
                Rincian Item Eksekusi ({new Date(runDetail.createdAt).toLocaleString('id-ID')})
              </h3>
              <div className="muted">
                Run ID: <span className="mono">{runDetail.id}</span>
              </div>
            </div>
            <StatusTag tone={runDetail.status === 'completed' ? 'ok' : 'warn'}>
              {runDetail.status}
            </StatusTag>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kode</th>
                  <th>Judul &amp; Role</th>
                  <th>Outcome</th>
                  <th>Durasi</th>
                  <th>Bukti &amp; Diagnostik</th>
                </tr>
              </thead>
              <tbody>
                {runDetail.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <span className="mono">{item.caseKey}</span> (v{item.versionNumber})
                    </td>
                    <td>
                      <strong>{item.title}</strong>
                      <div className="muted">
                        Role: {item.roleName ?? 'Guest'} | Kategori: {item.category}
                      </div>
                    </td>
                    <td>
                      <StatusTag
                        tone={
                          item.outcome === 'pass'
                            ? 'ok'
                            : item.outcome === 'fail'
                              ? 'err'
                              : 'warn'
                        }
                      >
                        {(item.outcome ?? item.status).toUpperCase()}
                      </StatusTag>
                    </td>
                    <td>{item.durationMs !== null ? `${item.durationMs} ms` : '-'}</td>
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void openItemInspector(item.id)}
                        >
                          Inspeksi Bukti &amp; Analisis
                        </button>
                        {(item.outcome === 'fail' || item.outcome === 'inconclusive') && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void handleRetryItem(item.id)}
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <ModalDialog
        open={Boolean(selectedItemDetail)}
        wide
        title={
          selectedItemDetail
            ? `Bukti Eksekusi ${selectedItemDetail.caseKey}: ${selectedItemDetail.title}`
            : 'Bukti Eksekusi'
        }
        description="Rincian langkah, evaluasi assertion Expected vs Actual, artefak tangkapan layar, dan analisis kegagalan."
        onClose={() => setSelectedItemDetail(null)}
      >
        {selectedItemDetail && (
          <div className="stack">
            <div className="between panel-inset">
              <div className="row">
                <StatusTag
                  tone={
                    selectedItemDetail.outcome === 'pass'
                      ? 'ok'
                      : selectedItemDetail.outcome === 'fail'
                        ? 'err'
                        : 'warn'
                  }
                >
                  Outcome: {(selectedItemDetail.outcome ?? selectedItemDetail.status).toUpperCase()}
                </StatusTag>
                <span className="muted">
                  Role: {selectedItemDetail.roleName ?? 'Guest'} | Durasi:{' '}
                  {selectedItemDetail.durationMs ?? 0} ms
                </span>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={reanalyzing}
                  onClick={() => void handleTriggerFailureAnalysis(selectedItemDetail.id)}
                >
                  {reanalyzing
                    ? 'Menganalisis...'
                    : selectedItemDetail.failureAnalysis
                      ? 'Analisis Ulang'
                      : 'Jalankan Analisis Kegagalan'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleRetryItem(selectedItemDetail.id)}
                >
                  Retry Item Ini
                </button>
              </div>
            </div>

            {selectedItemDetail.failureAnalysis && (
              <div className="panel stack-sm" style={{ borderColor: 'var(--border-strong)' }}>
                <div className="between">
                  <h3>Diagnostik Kegagalan</h3>
                  <div className="row">
                    <StatusTag
                      tone={
                        selectedItemDetail.failureAnalysis.mode === 'ai_byok' ? 'ok' : 'neutral'
                      }
                    >
                      {selectedItemDetail.failureAnalysis.mode === 'ai_byok'
                        ? 'Sumber: AI BYOK'
                        : 'Sumber: Heuristik Deterministik'}
                    </StatusTag>
                    <StatusTag tone="warn">
                      Klasifikasi: {selectedItemDetail.failureAnalysis.classification}
                    </StatusTag>
                    <StatusTag>
                      Confidence Indikatif: {selectedItemDetail.failureAnalysis.confidence}
                    </StatusTag>
                  </div>
                </div>

                <div className="panel-inset stack-sm">
                  <strong>Fakta Bukti Terkonfirmasi (Observed Evidence)</strong>
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {selectedItemDetail.failureAnalysis.confirmedFacts.map((fact, idx) => (
                      <li key={idx}>{fact}</li>
                    ))}
                  </ul>
                </div>

                <div className="panel-inset stack-sm">
                  <strong>Indikasi Akar Masalah (Hipotesis Blackbox)</strong>
                  <div>{selectedItemDetail.failureAnalysis.likelyRootCause}</div>
                </div>

                {selectedItemDetail.failureAnalysis.recommendations.length > 0 && (
                  <div className="stack-sm">
                    <strong>Rekomendasi Tindak Lanjut</strong>
                    <ul style={{ margin: 0, paddingLeft: 20 }}>
                      {selectedItemDetail.failureAnalysis.recommendations.map((rec, idx) => (
                        <li key={idx}>{rec}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {selectedItemDetail.failureAnalysis.limitations.length > 0 && (
                  <div className="muted">
                    Batasan: {selectedItemDetail.failureAnalysis.limitations.join(' ')}
                  </div>
                )}
              </div>
            )}

            <div className="stack-sm">
              <h3>Hasil Eksekusi Langkah ({selectedItemDetail.steps.length})</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Aksi</th>
                      <th>Status</th>
                      <th>Durasi</th>
                      <th>Catatan / Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedItemDetail.steps.map((st) => (
                      <tr key={st.id}>
                        <td>{st.sequence}</td>
                        <td>
                          <strong>{st.actionType}</strong>
                          {st.description && <div className="muted">{st.description}</div>}
                        </td>
                        <td>
                          <StatusTag
                            tone={
                              st.status === 'passed'
                                ? 'ok'
                                : st.status === 'failed'
                                  ? 'err'
                                  : 'neutral'
                            }
                          >
                            {st.status}
                          </StatusTag>
                        </td>
                        <td>{st.durationMs ?? 0} ms</td>
                        <td className="muted">{st.errorMessageSafe ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="stack-sm">
              <h3>Evaluasi Assertions ({selectedItemDetail.assertions.length})</h3>
              {selectedItemDetail.assertions.length === 0 ? (
                <div className="muted">
                  Assertion tidak dievaluasi karena langkah prasyarat atau navigasi terhenti lebih
                  awal.
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Tipe Assertion</th>
                        <th>Status</th>
                        <th>Expected</th>
                        <th>Actual</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedItemDetail.assertions.map((asrt) => (
                        <tr key={asrt.id}>
                          <td>
                            <strong>{String(asrt.assertionSnapshot.type ?? 'assertion')}</strong>
                          </td>
                          <td>
                            <StatusTag tone={asrt.status === 'passed' ? 'ok' : 'err'}>
                              {asrt.status}
                            </StatusTag>
                          </td>
                          <td>
                            <span className="mono">{JSON.stringify(asrt.expectedRedacted)}</span>
                          </td>
                          <td>
                            <span className="mono">{JSON.stringify(asrt.actualRedacted)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {selectedItemDetail.artifacts.length > 0 && (
              <div className="stack-sm">
                <h3>Bukti Artefak Terekan</h3>
                <div className="row">
                  {selectedItemDetail.artifacts.map((art) => (
                    <a
                      key={art.id}
                      href={`/api/v1/artifacts/${art.id}/download`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-secondary btn-sm"
                    >
                      Buka {art.artifactType} ({Math.max(1, Math.round(art.sizeBytes / 1024))} KB)
                    </a>
                  ))}
                </div>

                {selectedItemDetail.artifacts
                  .filter((a) => a.artifactType === 'screenshot')
                  .map((sc) => (
                    <div key={sc.id} className="stack-sm">
                      <img
                        className="evidence-img"
                        src={`/api/v1/artifacts/${sc.id}/download`}
                        alt={`Screenshot bukti eksekusi ${selectedItemDetail.caseKey}`}
                      />
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}
      </ModalDialog>

      <ModalDialog
        open={compareOpen}
        wide
        title="Bandingkan Dua Execution Runs (Regression Diff)"
        description="Identifikasi test case yang mengalami regresi baru (PASS menjadi FAIL) maupun perbaikan (FAIL menjadi PASS)."
        onClose={() => setCompareOpen(false)}
      >
        <div className="stack">
          <div className="builder-grid">
            <label className="field">
              <span className="field-label">Run Sebelumnya (Baseline)</span>
              <select value={baseRunId} onChange={(e) => setBaseRunId(e.target.value)}>
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {new Date(r.createdAt).toLocaleString('id-ID')} ({r.runType})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Run Terbaru (Target)</span>
              <select value={targetRunId} onChange={(e) => setTargetRunId(e.target.value)}>
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {new Date(r.createdAt).toLocaleString('id-ID')} ({r.runType})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleCompareRuns()}
            >
              Hitung Perbandingan
            </button>
          </div>

          {compareData && (
            <div className="stack">
              <div className="metric-strip">
                <div className="metric-box">
                  <div className="metric-label">Regresi Baru (PASS ke FAIL)</div>
                  <div className="metric-value">{compareData.summary.regressionsCount}</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Perbaikan (FAIL ke PASS)</div>
                  <div className="metric-value">{compareData.summary.fixedCount}</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Gagal Berulang</div>
                  <div className="metric-value">{compareData.summary.persistentFailuresCount}</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Stabil Lulus</div>
                  <div className="metric-value">{compareData.summary.unchangedPassCount}</div>
                </div>
              </div>

              {compareData.regressions.length > 0 && (
                <div className="stack-sm">
                  <h3>Daftar Regresi Baru</h3>
                  {compareData.regressions.map((reg) => (
                    <div key={reg.caseKey} className="alert alert-error">
                      <span>
                        <strong>{reg.caseKey}:</strong> {reg.title} ({reg.baseOutcome} menjadi{' '}
                        {reg.targetOutcome})
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {compareData.fixed.length > 0 && (
                <div className="stack-sm">
                  <h3>Daftar Kasus yang Telah Diperbaiki</h3>
                  {compareData.fixed.map((fx) => (
                    <div key={fx.caseKey} className="alert alert-ok">
                      <span>
                        <strong>{fx.caseKey}:</strong> {fx.title} ({fx.baseOutcome} menjadi{' '}
                        {fx.targetOutcome})
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </ModalDialog>
    </div>
  );
}

