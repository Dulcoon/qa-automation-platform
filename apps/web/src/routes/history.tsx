import { Link, createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { FeedbackBanner, StatePanel, StatusTag } from '../components/ui';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth-context';

export const Route = createFileRoute('/history')({
  component: ExecutionHistoryPage,
});

interface HistoryRunItem {
  id: string;
  projectId: string;
  projectName: string;
  environmentName: string;
  suiteName: string | null;
  runType: string;
  status: string;
  createdAt: string;
  completedAt: string | null;
  outcomeSummary: {
    total?: number;
    pass?: number;
    fail?: number;
    inconclusive?: number;
    passRate?: number | null;
  };
}

interface ProjectOption {
  id: string;
  name: string;
}

function ExecutionHistoryPage() {
  const { activeWorkspace } = useAuth();
  const [items, setItems] = useState<HistoryRunItem[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectFilter, setProjectFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (projectFilter !== 'all') params.set('projectId', projectFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const [histRes, projRes] = await Promise.all([
        apiRequest<HistoryRunItem[]>(`/api/v1/execution-history?${params.toString()}`),
        apiRequest<ProjectOption[]>('/api/v1/projects'),
      ]);
      setItems(histRes);
      setProjects(projRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat eksekusi workspace.');
    } finally {
      setLoading(false);
    }
  }, [projectFilter, statusFilter]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, activeWorkspace?.workspaceId]);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>Execution History Lintas Project</h1>
          <p className="muted" style={{ margin: 0 }}>
            Jejak audit dan tren eksekusi pengujian otomatis di seluruh project dalam workspace{' '}
            {activeWorkspace?.name ?? ''}.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void loadHistory()}
        >
          Muat Ulang
        </button>
      </div>

      <FeedbackBanner tone="error" message={error} onDismiss={() => setError('')} />

      <section className="panel stack">
        <div className="row">
          <label className="row">
            <span className="field-label">Project:</span>
            <select
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              style={{ width: 'auto', minWidth: 200 }}
            >
              <option value="all">Semua Project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            <span className="field-label">Status Run:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ width: 'auto', minWidth: 180 }}
            >
              <option value="all">Semua Status</option>
              <option value="completed">completed</option>
              <option value="completed_with_warnings">completed_with_warnings</option>
              <option value="running">running</option>
              <option value="cancelled">cancelled</option>
            </select>
          </label>
        </div>

        {loading ? (
          <StatePanel
            kind="loading"
            title="Memuat riwayat eksekusi"
            message="Mengambil data eksekusi lintas project dari PostgreSQL."
          />
        ) : items.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Belum ada riwayat eksekusi"
            message="Jalankan pengujian pada salah satu project untuk melihat histori eksekusi di sini."
            action={
              <Link to="/projects" className="btn btn-primary btn-sm">
                Buka Projects
              </Link>
            }
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Waktu</th>
                  <th>Project &amp; Environment</th>
                  <th>Cakupan</th>
                  <th>Status</th>
                  <th>Pass Rate</th>
                  <th>Rincian Outcome</th>
                  <th>Navigasi</th>
                </tr>
              </thead>
              <tbody>
                {items.map((run) => (
                  <tr key={run.id}>
                    <td>{new Date(run.createdAt).toLocaleString('id-ID')}</td>
                    <td>
                      <strong>{run.projectName}</strong>
                      <div className="muted">{run.environmentName}</div>
                    </td>
                    <td>{run.suiteName ? `Suite: ${run.suiteName}` : run.runType}</td>
                    <td>
                      <StatusTag
                        tone={
                          run.status === 'completed'
                            ? 'ok'
                            : run.status === 'cancelled'
                              ? 'err'
                              : 'warn'
                        }
                      >
                        {run.status}
                      </StatusTag>
                    </td>
                    <td>
                      <strong>
                        {run.outcomeSummary?.passRate !== null &&
                          run.outcomeSummary?.passRate !== undefined
                          ? `${run.outcomeSummary.passRate}%`
                          : '-'}
                      </strong>
                    </td>
                    <td>
                      {run.outcomeSummary?.pass ?? 0} pass | {run.outcomeSummary?.fail ?? 0} fail |{' '}
                      {run.outcomeSummary?.inconclusive ?? 0} inconclusive
                    </td>
                    <td>
                      <Link
                        to="/projects/$projectId"
                        params={{ projectId: run.projectId }}
                        className="btn btn-secondary btn-sm"
                      >
                        Buka Project
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

