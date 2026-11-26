import { Link, createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth-context';
import { FeedbackBanner, ModalDialog, StatePanel, StatusTag } from '../components/ui';

export const Route = createFileRoute('/projects/')({
  component: ProjectsListPage,
});

interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  status: string;
  environmentCount: number;
  roleCount: number;
  defaultEnvironment: {
    id: string;
    name: string;
    environmentType: string;
    baseUrl: string;
  } | null;
}

function ProjectsListPage() {
  const { activeWorkspace } = useAuth();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [envName, setEnvName] = useState('Staging');
  const [envType, setEnvType] = useState<'staging' | 'testing'>('staging');
  const [baseUrl, setBaseUrl] = useState('');
  const [allowedHostsRaw, setAllowedHostsRaw] = useState('');
  const [saving, setSaving] = useState(false);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest<ProjectSummary[]>('/api/v1/projects');
      setProjects(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar project.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects, activeWorkspace?.workspaceId]);

  async function handleCreateProject(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSaving(true);
    try {
      const allowedHosts = allowedHostsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      await apiRequest('/api/v1/projects', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: description || undefined,
          environment: {
            name: envName || 'Staging',
            environmentType: envType,
            baseUrl,
            allowedHosts: allowedHosts.length > 0 ? allowedHosts : undefined,
          },
        }),
      });
      setName('');
      setDescription('');
      setBaseUrl('');
      setAllowedHostsRaw('');
      setCreateOpen(false);
      setSuccess('Project, Base URL staging, dan profil Guest bawaan berhasil dibuat.');
      await loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan project baru.');
    } finally {
      setSaving(false);
    }
  }

  async function handleArchive(proj: ProjectSummary) {
    setError('');
    setSuccess('');
    try {
      await apiRequest(`/api/v1/projects/${proj.id}/archive`, { method: 'POST' });
      setSuccess(`Project "${proj.name}" diarsipkan.`);
      await loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengarsipkan project.');
    }
  }

  const filtered = projects.filter((p) => {
    if (statusFilter !== 'all' && p.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      (p.defaultEnvironment?.baseUrl ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>Projects &amp; Target Staging</h1>
          <p className="muted" style={{ margin: 0 }}>
            Kelola aplikasi target, validasi URL anti-SSRF, role akun testing, dan test fixtures.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
          Buat Project Baru
        </button>
      </div>

      <FeedbackBanner tone="error" message={error} onDismiss={() => setError('')} />
      <FeedbackBanner tone="ok" message={success} onDismiss={() => setSuccess('')} />

      <div className="panel stack">
        <div className="between">
          <label className="field" style={{ flex: '1 1 260px', maxWidth: 420 }}>
            <span className="field-label">Cari Project atau Base URL</span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ketik nama project atau domain staging..."
            />
          </label>
          <div className="field" style={{ minWidth: 180 }}>
            <span className="field-label">Filter Status</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'archived')}
            >
              <option value="all">Semua Status</option>
              <option value="active">Active</option>
              <option value="archived">Archived</option>
            </select>
          </div>
        </div>

        {loading ? (
          <StatePanel
            kind="loading"
            title="Memuat daftar project"
            message="Mengambil project dan konfigurasi environment default."
          />
        ) : projects.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Belum ada project di workspace ini"
            message="Buat project pertama Anda untuk mendaftarkan Base URL staging dan akun role testing."
            action={
              <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
                Buat Project Pertama
              </button>
            }
          />
        ) : filtered.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Tidak ada project yang cocok dengan filter"
            message="Ubah kata kunci pencarian atau filter status untuk melihat project lain."
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('all');
                }}
              >
                Reset Filter
              </button>
            }
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Default Base URL</th>
                  <th>Konfigurasi</th>
                  <th>Status</th>
                  <th>Tindakan</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((proj) => (
                  <tr key={proj.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{proj.name}</div>
                      {proj.description && <div className="muted">{proj.description}</div>}
                    </td>
                    <td>
                      {proj.defaultEnvironment ? (
                        <div className="stack-sm" style={{ gap: 4 }}>
                          <span className="mono">{proj.defaultEnvironment.baseUrl}</span>
                          <span className="muted">
                            {proj.defaultEnvironment.name} ({proj.defaultEnvironment.environmentType})
                          </span>
                        </div>
                      ) : (
                        <span className="muted">Belum diatur</span>
                      )}
                    </td>
                    <td>
                      <div>{proj.environmentCount} environment</div>
                      <div className="muted">{proj.roleCount} role profile</div>
                    </td>
                    <td>
                      <StatusTag tone={proj.status === 'active' ? 'ok' : 'warn'}>
                        {proj.status}
                      </StatusTag>
                    </td>
                    <td>
                      <div className="row">
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: proj.id }}
                          className="btn btn-primary btn-sm"
                        >
                          Kelola Project
                        </Link>
                        {proj.status === 'active' && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void handleArchive(proj)}
                          >
                            Arsipkan
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ModalDialog
        open={createOpen}
        title="Buat Project & Environment Awal"
        description="Target MVP hanya mengizinkan URL staging atau testing online (bukan localhost atau IP privat)."
        onClose={() => setCreateOpen(false)}
      >
        <form onSubmit={handleCreateProject} className="stack">
          <label className="field">
            <span className="field-label">Nama Project</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Misalnya: Portal Pelanggan Staging"
            />
          </label>
          <label className="field">
            <span className="field-label">Deskripsi (Opsional)</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Cakupan fitur yang diuji"
            />
          </label>
          <div className="auto-grid">
            <label className="field">
              <span className="field-label">Nama Environment</span>
              <input required value={envName} onChange={(e) => setEnvName(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Tipe Target</span>
              <select
                value={envType}
                onChange={(e) => setEnvType(e.target.value as 'staging' | 'testing')}
              >
                <option value="staging">staging</option>
                <option value="testing">testing</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">Base URL Target</span>
            <input
              type="url"
              required
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://staging.aplikasi-anda.test"
            />
            <span className="field-hint">
              Hostname dari URL ini otomatis masuk ke allowlist navigasi browser.
            </span>
          </label>
          <label className="field">
            <span className="field-label">Allowed Hosts Tambahan (Opsional)</span>
            <input
              value={allowedHostsRaw}
              onChange={(e) => setAllowedHostsRaw(e.target.value)}
              placeholder="api-staging.aplikasi-anda.test, cdn.aplikasi-anda.test"
            />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setCreateOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Menyimpan...' : 'Buat Project & Environment'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
