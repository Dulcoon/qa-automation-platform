import { Link, createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { FeedbackBanner, StatePanel, StatusTag } from '../components/ui';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth-context';

export const Route = createFileRoute('/')({
  component: DashboardPage,
});

interface WorkspaceDashboardStats {
  activeProjects: number;
  totalProjects: number;
  totalEnvironments: number;
  totalRoleProfiles: number;
  totalTargetAccounts: number;
  aiConnectionsConfigured: number;
  aiTaskBindingsConfigured: number;
  totalTestCases: number;
  approvedTestCases: number;
  executionMetrics: {
    totalRuns: number;
    pass: number;
    fail: number;
    inconclusive: number;
    passRate: number | null;
  };
  recentExecutions: Array<{
    id: string;
    projectId: string;
    projectName: string;
    runType: string;
    status: string;
    createdAt: string;
    outcomeSummary: {
      pass?: number;
      fail?: number;
      passRate?: number | null;
    };
  }>;
  recentFailures: Array<{
    itemId: string;
    projectId: string;
    projectName: string;
    caseKey: string;
    title: string;
    outcome: string;
  }>;
}

interface ProjectSummary {
  id: string;
  name: string;
  status: string;
  environmentCount: number;
  roleCount: number;
  defaultEnvironment: {
    baseUrl: string;
    environmentType: string;
  } | null;
}

function DashboardPage() {
  const { activeWorkspace } = useAuth();
  const [stats, setStats] = useState<WorkspaceDashboardStats | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [dash, projs] = await Promise.all([
        apiRequest<WorkspaceDashboardStats>('/api/v1/dashboard'),
        apiRequest<ProjectSummary[]>('/api/v1/projects'),
      ]);
      setStats(dash);
      setProjects(projs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat ringkasan workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard, activeWorkspace?.workspaceId]);

  const checklist = [
    {
      step: '01',
      title: 'Project & Base URL Staging',
      detail: stats
        ? `${stats.activeProjects} project aktif dengan ${stats.totalEnvironments} environment terdaftar`
        : 'Memeriksa project...',
      ready: Boolean(stats && stats.activeProjects > 0 && stats.totalEnvironments > 0),
      to: '/projects' as const,
      cta: 'Kelola Projects',
    },
    {
      step: '02',
      title: 'Akun & Role Aplikasi Target',
      detail: stats
        ? `${stats.totalRoleProfiles} role profile dan ${stats.totalTargetAccounts} akun login terenkripsi`
        : 'Memeriksa role...',
      ready: Boolean(stats && stats.totalRoleProfiles > 0),
      to: '/projects' as const,
      cta: 'Atur Akun Role',
    },
    {
      step: '03',
      title: 'Koneksi Provider AI (BYOK - Opsional)',
      detail: stats
        ? `${stats.aiConnectionsConfigured} koneksi tersimpan, ${stats.aiTaskBindingsConfigured} dari 4 task terpetakan (mode Grounded Baseline tetap siap tanpa AI)`
        : 'Memeriksa koneksi...',
      ready: Boolean(stats && stats.aiConnectionsConfigured > 0 && stats.aiTaskBindingsConfigured > 0),
      to: '/ai-config' as const,
      cta: 'Atur API Key AI',
    },
    {
      step: '04',
      title: 'Anggota & RBAC Workspace',
      detail: `Anda login sebagai ${activeWorkspace?.role ?? 'member'} pada workspace ${activeWorkspace?.name ?? ''}`,
      ready: true,
      to: '/settings' as const,
      cta: 'Kelola Anggota',
    },
  ];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <StatusTag>{activeWorkspace?.name ?? 'Workspace'}</StatusTag>
          <h1 style={{ marginTop: 10 }}>Ringkasan Operasional QA</h1>
          <p className="muted" style={{ margin: 0 }}>
            Pantau kesiapan target staging, cakupan test case yang telah disetujui, serta metrik
            eksekusi terbaru di seluruh project.
          </p>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadDashboard()}
          >
            Segarkan
          </button>
          <Link to="/projects" className="btn btn-primary">
            Buat atau Buka Project
          </Link>
        </div>
      </div>

      <FeedbackBanner tone="error" message={error} onDismiss={() => setError('')} />

      {loading ? (
        <StatePanel
          kind="loading"
          title="Memuat status workspace"
          message="Mengambil data project, metrik eksekusi, dan konfigurasi AI dari PostgreSQL."
        />
      ) : (
        <>
          {stats && (
            <div className="metric-strip">
              <div className="metric-box">
                <div className="metric-label">Project Aktif</div>
                <div className="metric-value">{stats.activeProjects}</div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Test Cases Approved</div>
                <div className="metric-value">
                  {stats.approvedTestCases} / {stats.totalTestCases}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Pass Rate (PASS / PASS+FAIL)</div>
                <div className="metric-value">
                  {stats.executionMetrics.passRate !== null
                    ? `${stats.executionMetrics.passRate}%`
                    : 'Belum diuji'}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Total Pass / Fail / Inconclusive</div>
                <div className="metric-value">
                  {stats.executionMetrics.pass} / {stats.executionMetrics.fail} /{' '}
                  {stats.executionMetrics.inconclusive}
                </div>
              </div>
            </div>
          )}

          <div className="split-grid">
            <section className="panel stack-sm" aria-label="Urutan kesiapan setup">
              <h2>Status Prasyarat Workspace</h2>
              {checklist.map((item) => (
                <div key={item.step} className="step-row">
                  <div className="step-index">{item.step}</div>
                  <div className="stack-sm" style={{ gap: 2 }}>
                    <div className="row">
                      <strong>{item.title}</strong>
                      <StatusTag tone={item.ready ? 'ok' : 'neutral'}>
                        {item.ready ? 'Aktif' : 'Opsional / Setup'}
                      </StatusTag>
                    </div>
                    <div className="muted">{item.detail}</div>
                  </div>
                  <Link to={item.to} className="btn btn-secondary btn-sm">
                    {item.cta}
                  </Link>
                </div>
              ))}
            </section>

            <section className="panel stack" aria-label="Daftar cepat project">
              <div className="between">
                <h2>Project Aktif ({projects.length})</h2>
                <Link to="/projects" className="link-accent">
                  Lihat semua
                </Link>
              </div>

              {projects.length === 0 ? (
                <StatePanel
                  kind="empty"
                  title="Belum ada project terdaftar"
                  message="Tambahkan project staging pertama Anda untuk memulai penjelajahan (Discovery) dan pengujian otomatis."
                  action={
                    <Link to="/projects" className="btn btn-primary btn-sm">
                      Tambah Project Pertama
                    </Link>
                  }
                />
              ) : (
                <div className="stack-sm">
                  {projects.slice(0, 6).map((p) => (
                    <div key={p.id} className="panel-inset between">
                      <div className="stack-sm" style={{ gap: 4 }}>
                        <div className="row">
                          <strong>{p.name}</strong>
                          <StatusTag tone={p.status === 'active' ? 'ok' : 'warn'}>
                            {p.status}
                          </StatusTag>
                        </div>
                        <div className="muted">
                          {p.defaultEnvironment ? (
                            <span className="mono">{p.defaultEnvironment.baseUrl}</span>
                          ) : (
                            'Environment belum ditambahkan'
                          )}
                        </div>
                      </div>
                      <Link
                        to="/projects/$projectId"
                        params={{ projectId: p.id }}
                        className="btn btn-secondary btn-sm"
                      >
                        Buka Workbench
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {stats && (stats.recentFailures.length > 0 || stats.recentExecutions.length > 0) && (
            <div className="split-grid">
              <section className="panel stack">
                <div className="between">
                  <h2>Eksekusi Terbaru</h2>
                  <Link to="/history" className="link-accent">
                    Semua riwayat
                  </Link>
                </div>
                {stats.recentExecutions.length === 0 ? (
                  <div className="muted">Belum ada eksekusi tercatat.</div>
                ) : (
                  <div className="stack-sm">
                    {stats.recentExecutions.map((ex) => (
                      <div key={ex.id} className="panel-inset between">
                        <div>
                          <strong>{ex.projectName}</strong> ({ex.runType})
                          <div className="muted">
                            {new Date(ex.createdAt).toLocaleString('id-ID')} | Pass:{' '}
                            {ex.outcomeSummary?.pass ?? 0}, Fail: {ex.outcomeSummary?.fail ?? 0}
                          </div>
                        </div>
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: ex.projectId }}
                          className="btn btn-secondary btn-sm"
                        >
                          Lihat
                        </Link>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel stack">
                <h2>Kegagalan Terbaru untuk Ditinjau</h2>
                {stats.recentFailures.length === 0 ? (
                  <div className="muted">Tidak ada item pengujian yang gagal pada run terakhir.</div>
                ) : (
                  <div className="stack-sm">
                    {stats.recentFailures.map((fl) => (
                      <div key={fl.itemId} className="panel-inset between">
                        <div>
                          <div className="row">
                            <span className="mono">{fl.caseKey}</span>
                            <StatusTag tone="err">{fl.outcome}</StatusTag>
                          </div>
                          <div>
                            <strong>{fl.title}</strong> ({fl.projectName})
                          </div>
                        </div>
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: fl.projectId }}
                          className="btn btn-secondary btn-sm"
                        >
                          Inspeksi
                        </Link>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
