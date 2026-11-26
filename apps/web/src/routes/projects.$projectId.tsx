import { Link, createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { DiscoveryTab } from '../components/project/discovery-tab';
import { ExecutionsTab } from '../components/project/executions-tab';
import { ReportsTab } from '../components/project/reports-tab';
import { SuitesTab } from '../components/project/suites-tab';
import { TestCasesTab } from '../components/project/test-cases-tab';
import { FeedbackBanner, ModalDialog, StatePanel, StatusTag } from '../components/ui';
import { apiRequest } from '../lib/api';

export const Route = createFileRoute('/projects/$projectId')({
  component: ProjectDetailPage,
});

interface EnvironmentItem {
  id: string;
  name: string;
  environmentType: 'staging' | 'testing';
  baseUrl: string;
  allowedHosts: string[];
  isDefault: boolean;
}

interface RoleAccountItem {
  id: string;
  label: string;
  status: string;
  usernameMasked: string;
  passwordMasked: string;
  loginStrategy: {
    loginPath?: string;
    usernameLocator?: { kind?: string; value?: string };
    passwordLocator?: { kind?: string; value?: string };
    submitLocator?: { kind?: string; name?: string };
  };
}

interface RoleProfileItem {
  id: string;
  name: string;
  roleType: 'authenticated' | 'guest';
  description: string | null;
  isEnabled: boolean;
  accounts: RoleAccountItem[];
}

interface FixtureItem {
  id: string;
  fixtureKey: string;
  valueType: 'static_safe' | 'synthetic_template' | 'encrypted_secret';
  valuePreview: string | null;
  description: string | null;
}

interface ProjectAggregate {
  id: string;
  name: string;
  description: string | null;
  status: string;
  environments: EnvironmentItem[];
  roles: RoleProfileItem[];
  fixtures: FixtureItem[];
}

interface ProjectDashboardSummary {
  totals: {
    testCases: number;
    approvedTestCases: number;
    draftOrReviewCases: number;
    testSuites: number;
    discoveryRuns: number;
    executionRuns: number;
  };
  latestKnowledgeBase: {
    id: string;
    versionNumber: number;
    generatedAt: string;
  } | null;
  latestExecution: {
    id: string;
    status: string;
    createdAt: string;
    outcomeSummary: {
      pass?: number;
      fail?: number;
      inconclusive?: number;
      passRate?: number | null;
    };
  } | null;
}

type ProjectTab =
  | 'overview'
  | 'discovery'
  | 'cases'
  | 'suites'
  | 'executions'
  | 'reports'
  | 'settings';

function ProjectDetailPage() {
  const { projectId } = Route.useParams();
  const [tab, setTab] = useState<ProjectTab>('overview');
  const [project, setProject] = useState<ProjectAggregate | null>(null);
  const [summary, setSummary] = useState<ProjectDashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Cross-tab workflow handoffs
  const [preselectedKbId, setPreselectedKbId] = useState<string | undefined>(undefined);
  const [focusedExecutionId, setFocusedExecutionId] = useState<string | undefined>(undefined);

  // Environment modals
  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [editingEnv, setEditingEnv] = useState<EnvironmentItem | null>(null);
  const [envName, setEnvName] = useState('');
  const [envType, setEnvType] = useState<'staging' | 'testing'>('staging');
  const [envUrl, setEnvUrl] = useState('');
  const [envHosts, setEnvHosts] = useState('');
  const [envDefault, setEnvDefault] = useState(false);
  const [envSaving, setEnvSaving] = useState(false);

  // Role modal
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [roleName, setRoleName] = useState('');
  const [roleType, setRoleType] = useState<'authenticated' | 'guest'>('authenticated');
  const [roleDesc, setRoleDesc] = useState('');

  // Account modal
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<{
    roleId: string;
    account: RoleAccountItem;
  } | null>(null);
  const [targetRoleId, setTargetRoleId] = useState('');
  const [accLabel, setAccLabel] = useState('');
  const [accUsername, setAccUsername] = useState('');
  const [accPassword, setAccPassword] = useState('');
  const [accLoginPath, setAccLoginPath] = useState('/login');
  const [accEmailField, setAccEmailField] = useState('');
  const [accPassField, setAccPassField] = useState('');
  const [accSubmitName, setAccSubmitName] = useState('');

  // Fixture form
  const [fixKey, setFixKey] = useState('');
  const [fixType, setFixType] = useState<'static_safe' | 'synthetic_template' | 'encrypted_secret'>(
    'static_safe',
  );
  const [fixVal, setFixVal] = useState('');
  const [fixDesc, setFixDesc] = useState('');

  const loadProject = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [data, dash] = await Promise.all([
        apiRequest<ProjectAggregate>(`/api/v1/projects/${projectId}`),
        apiRequest<ProjectDashboardSummary>(`/api/v1/projects/${projectId}/dashboard`),
      ]);
      setProject(data);
      setSummary(dash);
      const firstAuthRole = data.roles.find((r) => r.roleType === 'authenticated');
      if (firstAuthRole && !targetRoleId) {
        setTargetRoleId(firstAuthRole.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat konfigurasi project.');
    } finally {
      setLoading(false);
    }
  }, [projectId, targetRoleId]);

  useEffect(() => {
    void loadProject();
  }, [loadProject]);

  function openNewEnvModal() {
    setEditingEnv(null);
    setEnvName('');
    setEnvType('staging');
    setEnvUrl('');
    setEnvHosts('');
    setEnvDefault(false);
    setEnvModalOpen(true);
  }

  function openEditEnvModal(env: EnvironmentItem) {
    setEditingEnv(env);
    setEnvName(env.name);
    setEnvType(env.environmentType);
    setEnvUrl(env.baseUrl);
    setEnvHosts(env.allowedHosts.join(', '));
    setEnvDefault(env.isDefault);
    setEnvModalOpen(true);
  }

  async function handleSaveEnv(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setEnvSaving(true);
    try {
      const payload = {
        name: envName,
        environmentType: envType,
        baseUrl: envUrl,
        allowedHosts: envHosts
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean),
        isDefault: envDefault,
      };
      if (editingEnv) {
        await apiRequest(`/api/v1/projects/${projectId}/environments/${editingEnv.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice(`Environment "${envName}" berhasil diperbarui.`);
      } else {
        await apiRequest(`/api/v1/projects/${projectId}/environments`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice(`Environment "${envName}" berhasil ditambahkan.`);
      }
      setEnvModalOpen(false);
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan environment.');
    } finally {
      setEnvSaving(false);
    }
  }

  async function handleValidateEnv(envId: string) {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{
        valid: boolean;
        reachable: boolean;
        statusCode?: number;
        resolvedIps?: string[];
        reason?: string;
      }>(`/api/v1/projects/${projectId}/environments/${envId}/validate`, { method: 'POST' });
      if (res.valid && res.reachable) {
        setNotice(
          `URL valid dan dapat dijangkau (HTTP ${res.statusCode ?? 'OK'}, IP tervalidasi: ${(res.resolvedIps ?? []).join(', ')}).`,
        );
      } else {
        setError(res.reason ?? 'Target gagal validasi atau tidak terjangkau.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validasi URL gagal dijalankan.');
    }
  }

  async function handleSetDefaultEnv(envId: string) {
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/projects/${projectId}/environments/${envId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isDefault: true }),
      });
      setNotice('Default environment berhasil diperbarui.');
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah default environment.');
    }
  }

  async function handleAddRole(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const created = await apiRequest<RoleProfileItem>(`/api/v1/projects/${projectId}/roles`, {
        method: 'POST',
        body: JSON.stringify({ name: roleName, roleType, description: roleDesc || undefined }),
      });
      setRoleName('');
      setRoleDesc('');
      setRoleModalOpen(false);
      if (created.roleType === 'authenticated') {
        setTargetRoleId(created.id);
      }
      setNotice(`Role profile "${created.name}" ditambahkan.`);
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat role profile.');
    }
  }

  async function handleDeleteRole(role: RoleProfileItem) {
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/projects/${projectId}/roles/${role.id}`, { method: 'DELETE' });
      setNotice(`Role "${role.name}" dihapus.`);
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus role.');
    }
  }

  function openNewAccountModal(presetRoleId?: string) {
    setEditingAccount(null);
    if (presetRoleId) setTargetRoleId(presetRoleId);
    setAccLabel('');
    setAccUsername('');
    setAccPassword('');
    setAccLoginPath('/login');
    setAccEmailField('');
    setAccPassField('');
    setAccSubmitName('');
    setAccountModalOpen(true);
  }

  function openEditAccountModal(roleId: string, account: RoleAccountItem) {
    setEditingAccount({ roleId, account });
    setTargetRoleId(roleId);
    setAccLabel(account.label);
    setAccUsername('');
    setAccPassword('');
    setAccLoginPath(account.loginStrategy?.loginPath ?? '/login');
    setAccEmailField(account.loginStrategy?.usernameLocator?.value ?? '');
    setAccPassField(account.loginStrategy?.passwordLocator?.value ?? '');
    setAccSubmitName(account.loginStrategy?.submitLocator?.name ?? '');
    setAccountModalOpen(true);
  }

  async function handleSaveAccount(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const strategy: Record<string, unknown> = {
        type: 'form',
        loginPath: accLoginPath || '/login',
      };
      if (accEmailField.trim()) {
        strategy.usernameLocator = { kind: 'label', value: accEmailField.trim() };
      }
      if (accPassField.trim()) {
        strategy.passwordLocator = { kind: 'label', value: accPassField.trim() };
      }
      if (accSubmitName.trim()) {
        strategy.submitLocator = { kind: 'role', role: 'button', name: accSubmitName.trim() };
      }

      if (editingAccount) {
        await apiRequest(
          `/api/v1/projects/${projectId}/roles/${editingAccount.roleId}/accounts/${editingAccount.account.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              label: accLabel,
              ...(accUsername ? { username: accUsername } : {}),
              ...(accPassword ? { password: accPassword } : {}),
              loginStrategy: strategy,
            }),
          },
        );
        setNotice(`Akun "${accLabel}" diperbarui.`);
      } else {
        if (!targetRoleId) {
          setError('Pilih role terautentikasi terlebih dahulu.');
          return;
        }
        await apiRequest(`/api/v1/projects/${projectId}/roles/${targetRoleId}/accounts`, {
          method: 'POST',
          body: JSON.stringify({
            label: accLabel,
            username: accUsername,
            password: accPassword,
            loginStrategy: strategy,
          }),
        });
        setNotice(`Kredensial akun "${accLabel}" dienkripsi AES-256-GCM dan disimpan.`);
      }
      setAccountModalOpen(false);
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan akun testing.');
    }
  }

  async function handleVerifyAccount(roleId: string, accountId: string) {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ status: string; note: string }>(
        `/api/v1/projects/${projectId}/roles/${roleId}/accounts/${accountId}/verify`,
        { method: 'POST' },
      );
      setNotice(`Status integritas akun: ${res.status}. ${res.note}`);
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memverifikasi akun.');
    }
  }

  async function handleDeleteAccount(roleId: string, accountId: string) {
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/projects/${projectId}/roles/${roleId}/accounts/${accountId}`, {
        method: 'DELETE',
      });
      setNotice('Akun testing dihapus.');
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus akun.');
    }
  }

  async function handleAddFixture(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/projects/${projectId}/fixtures`, {
        method: 'POST',
        body: JSON.stringify({
          fixtureKey: fixKey,
          valueType: fixType,
          value: fixVal,
          description: fixDesc || undefined,
        }),
      });
      setFixKey('');
      setFixVal('');
      setFixDesc('');
      setNotice(`Fixture "${fixKey}" berhasil disimpan.`);
      await loadProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah fixture.');
    }
  }

  async function handleDeleteFixture(fixtureId: string) {
    setError('');
    await apiRequest(`/api/v1/projects/${projectId}/fixtures/${fixtureId}`, { method: 'DELETE' });
    setNotice('Fixture dihapus.');
    await loadProject();
  }

  if (loading && !project) {
    return (
      <StatePanel
        kind="loading"
        title="Memuat detail project"
        message="Mengambil environment, role profile, dan ringkasan pengujian."
      />
    );
  }
  if (!project) {
    return (
      <StatePanel
        kind="error"
        title="Project tidak dapat dimuat"
        message={error || 'Project tidak ditemukan dalam workspace aktif.'}
        action={
          <Link to="/projects" className="btn btn-secondary btn-sm">
            Kembali ke Daftar Project
          </Link>
        }
      />
    );
  }

  const authRoles = project.roles.filter((r) => r.roleType === 'authenticated');

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <Link to="/projects" className="link-accent">
            Kembali ke Projects
          </Link>
          <div className="row" style={{ marginTop: 8 }}>
            <h1 style={{ margin: 0 }}>{project.name}</h1>
            <StatusTag tone={project.status === 'active' ? 'ok' : 'warn'}>
              {project.status}
            </StatusTag>
          </div>
          {project.description && (
            <p className="muted" style={{ margin: '6px 0 0' }}>
              {project.description}
            </p>
          )}
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setTab('discovery')}
          >
            Buka Discovery
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setTab('executions')}
          >
            Buka Executions
          </button>
        </div>
      </div>

      <FeedbackBanner tone="error" message={error} onDismiss={() => setError('')} />
      <FeedbackBanner tone="ok" message={notice} onDismiss={() => setNotice('')} />

      <div className="tab-bar" role="tablist" aria-label="Modul kerja project">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          className="tab-btn"
          onClick={() => {
            setTab('overview');
            void loadProject();
          }}
        >
          Ringkasan
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'discovery'}
          className="tab-btn"
          onClick={() => setTab('discovery')}
        >
          Discovery &amp; AKB
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'cases'}
          className="tab-btn"
          onClick={() => setTab('cases')}
        >
          Test Cases ({summary?.totals.testCases ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'suites'}
          className="tab-btn"
          onClick={() => setTab('suites')}
        >
          Test Suites ({summary?.totals.testSuites ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'executions'}
          className="tab-btn"
          onClick={() => setTab('executions')}
        >
          Executions &amp; Analisis ({summary?.totals.executionRuns ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'reports'}
          className="tab-btn"
          onClick={() => setTab('reports')}
        >
          QA Reports
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'settings'}
          className="tab-btn"
          onClick={() => setTab('settings')}
        >
          Target Settings ({project.environments.length} URL / {project.roles.length} Role)
        </button>
      </div>

      {tab === 'overview' && (
        <div className="stack-lg">
          <div className="metric-strip">
            <div className="metric-box">
              <div className="metric-label">Versi AKB Terbaru</div>
              <div className="metric-value">
                {summary?.latestKnowledgeBase
                  ? `v${summary.latestKnowledgeBase.versionNumber}`
                  : 'Belum ada'}
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">Test Cases Siap Jalan</div>
              <div className="metric-value">
                {summary?.totals.approvedTestCases ?? 0} / {summary?.totals.testCases ?? 0}
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">Test Suites</div>
              <div className="metric-value">{summary?.totals.testSuites ?? 0}</div>
            </div>
            <div className="metric-box">
              <div className="metric-label">Pass Rate Terakhir</div>
              <div className="metric-value">
                {summary?.latestExecution?.outcomeSummary?.passRate !== null &&
                summary?.latestExecution?.outcomeSummary?.passRate !== undefined
                  ? `${summary.latestExecution.outcomeSummary.passRate}%`
                  : 'Belum diuji'}
              </div>
            </div>
          </div>

          <section className="panel stack-sm">
            <h2>Alur Kerja End-to-End QA Blackbox</h2>
            <div className="step-row">
              <div className="step-index">01</div>
              <div>
                <strong>Atur Target Base URL, Role, &amp; Kredensial</strong>
                <div className="muted">
                  {project.environments.length} environment aktif dan {project.roles.length} profil
                  role terdaftar.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setTab('settings')}
              >
                Target Settings
              </button>
            </div>

            <div className="step-row">
              <div className="step-index">02</div>
              <div>
                <strong>Jalankan Autonomous Discovery</strong>
                <div className="muted">
                  Petakan rute halaman, elemen form/tombol, endpoint API, dan batas hak akses antar
                  role ke dalam Application Knowledge Base.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setTab('discovery')}
              >
                Mulai Discovery
              </button>
            </div>

            <div className="step-row">
              <div className="step-index">03</div>
              <div>
                <strong>Generate, Tinjau, &amp; Approve Test Cases</strong>
                <div className="muted">
                  Hasilkan kandidat test case dari AKB (dengan AI BYOK atau Grounded Baseline),
                  sesuaikan langkah bila perlu, lalu berikan persetujuan (Approve).
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setTab('cases')}
              >
                Kelola Test Cases
              </button>
            </div>

            <div className="step-row">
              <div className="step-index">04</div>
              <div>
                <strong>Eksekusi Pengujian, Diagnostik Kegagalan, &amp; Laporan</strong>
                <div className="muted">
                  Jalankan test case di Playwright Chromium, inspeksi screenshot &amp; analisis
                  kegagalan, lalu ekspor laporan HTML/CSV/JSON.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setTab('executions')}
              >
                Buka Executions
              </button>
            </div>
          </section>
        </div>
      )}

      {tab === 'discovery' && (
        <DiscoveryTab
          projectId={projectId}
          environments={project.environments}
          roles={project.roles}
          onError={setError}
          onNotice={setNotice}
          onJumpToGenerateCases={(kbId) => {
            setPreselectedKbId(kbId);
            setTab('cases');
          }}
        />
      )}

      {tab === 'cases' && (
        <TestCasesTab
          projectId={projectId}
          roles={project.roles}
          preselectedKbId={preselectedKbId}
          onClearPreselectedKb={() => setPreselectedKbId(undefined)}
          onError={setError}
          onNotice={setNotice}
          onRunStarted={(execId) => {
            setFocusedExecutionId(execId);
            setTab('executions');
          }}
        />
      )}

      {tab === 'suites' && (
        <SuitesTab
          projectId={projectId}
          onError={setError}
          onNotice={setNotice}
          onRunStarted={(execId) => {
            setFocusedExecutionId(execId);
            setTab('executions');
          }}
        />
      )}

      {tab === 'executions' && (
        <ExecutionsTab
          projectId={projectId}
          environments={project.environments}
          focusedExecutionId={focusedExecutionId}
          onClearFocusedExecution={() => setFocusedExecutionId(undefined)}
          onError={setError}
          onNotice={setNotice}
        />
      )}

      {tab === 'reports' && (
        <ReportsTab projectId={projectId} onError={setError} onNotice={setNotice} />
      )}

      {tab === 'settings' && (
        <div className="stack-lg">
          <section className="panel stack" aria-label="Konfigurasi environments dan Base URL">
            <div className="between">
              <div>
                <h2>Target Environments &amp; Host Allowlist</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Browser worker hanya diizinkan membuka Base URL dan host yang terdaftar di bawah
                  ini.
                </p>
              </div>
              <button type="button" className="btn btn-primary" onClick={openNewEnvModal}>
                Tambah Environment
              </button>
            </div>

            {project.environments.length === 0 ? (
              <StatePanel
                kind="empty"
                title="Belum ada environment"
                message="Tambahkan minimal satu URL staging atau testing agar discovery dan pengujian dapat dijalankan."
                action={
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={openNewEnvModal}
                  >
                    Tambah Environment Pertama
                  </button>
                }
              />
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Environment</th>
                      <th>Base URL</th>
                      <th>Allowed Hosts</th>
                      <th>Tindakan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {project.environments.map((env) => (
                      <tr key={env.id}>
                        <td>
                          <div className="row">
                            <strong>{env.name}</strong>
                            {env.isDefault && <StatusTag tone="ok">Default</StatusTag>}
                          </div>
                          <div className="muted">{env.environmentType}</div>
                        </td>
                        <td>
                          <span className="mono">{env.baseUrl}</span>
                        </td>
                        <td>
                          <div className="row">
                            {env.allowedHosts.map((host) => (
                              <span key={host} className="mono">
                                {host}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td>
                          <div className="row">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void handleValidateEnv(env.id)}
                            >
                              Validasi URL
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => openEditEnvModal(env)}
                            >
                              Edit
                            </button>
                            {!env.isDefault && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => void handleSetDefaultEnv(env.id)}
                              >
                                Jadikan Default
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
          </section>

          <section className="panel stack" aria-label="Konfigurasi role dan akun testing">
            <div className="between">
              <div>
                <h2>Role Aplikasi Target &amp; Kredensial Terenkripsi</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Tambahkan role pada aplikasi yang diuji (misalnya Admin, Staff, Customer) beserta
                  akun login testing. Password dienkripsi AES-256-GCM di backend.
                </p>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setRoleModalOpen(true)}
                >
                  Tambah Role Profile
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={authRoles.length === 0}
                  onClick={() => openNewAccountModal()}
                >
                  Tambah Akun Login
                </button>
              </div>
            </div>

            <div className="stack">
              {project.roles.map((role) => (
                <div key={role.id} className="panel-inset stack">
                  <div className="between">
                    <div className="row">
                      <strong>{role.name}</strong>
                      <StatusTag tone={role.roleType === 'guest' ? 'neutral' : 'ok'}>
                        {role.roleType === 'guest' ? 'Guest (Tanpa Login)' : 'Authenticated'}
                      </StatusTag>
                      {role.description && <span className="muted">{role.description}</span>}
                    </div>
                    <div className="row">
                      {role.roleType === 'authenticated' && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => openNewAccountModal(role.id)}
                        >
                          Tambah Akun untuk {role.name}
                        </button>
                      )}
                      {role.roleType !== 'guest' && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void handleDeleteRole(role)}
                        >
                          Hapus Role
                        </button>
                      )}
                    </div>
                  </div>

                  {role.roleType === 'guest' ? (
                    <div className="muted">
                      Profil bawaan untuk mengeksplorasi halaman publik dan menguji batas otorisasi
                      tanpa login.
                    </div>
                  ) : role.accounts.length === 0 ? (
                    <div className="muted">
                      Belum ada akun login untuk role {role.name}. Tambahkan akun agar worker dapat
                      login saat discovery atau test execution.
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Label Akun</th>
                            <th>Strategi Login</th>
                            <th>Status</th>
                            <th>Tindakan</th>
                          </tr>
                        </thead>
                        <tbody>
                          {role.accounts.map((acc) => (
                            <tr key={acc.id}>
                              <td>
                                <strong>{acc.label}</strong>
                                <div className="muted">
                                  Kredensial terenkripsi ({acc.passwordMasked})
                                </div>
                              </td>
                              <td>
                                <span className="mono">
                                  {acc.loginStrategy?.loginPath ?? '/login'}
                                </span>
                                <div className="muted">
                                  {acc.loginStrategy?.usernameLocator?.value
                                    ? `Label khusus: ${acc.loginStrategy.usernameLocator.value}`
                                    : 'Deteksi otomatis input login standar'}
                                </div>
                              </td>
                              <td>
                                <StatusTag
                                  tone={
                                    acc.status === 'active' || acc.status === 'verified'
                                      ? 'ok'
                                      : 'warn'
                                  }
                                >
                                  {acc.status}
                                </StatusTag>
                              </td>
                              <td>
                                <div className="row">
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => void handleVerifyAccount(role.id, acc.id)}
                                  >
                                    Verifikasi Secret
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => openEditAccountModal(role.id, acc)}
                                  >
                                    Edit / Ganti Password
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    onClick={() => void handleDeleteAccount(role.id, acc.id)}
                                  >
                                    Hapus
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="split-grid" aria-label="Konfigurasi test fixtures">
            <div className="panel stack">
              <div>
                <h2>Daftar Test Fixtures</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Dipakai oleh Step DSL saat test membutuhkan data sintetis atau nilai tetap.
                </p>
              </div>
              {project.fixtures.length === 0 ? (
                <StatePanel
                  kind="empty"
                  title="Belum ada test fixture"
                  message="Tambahkan key seperti customer.email di form sebelah agar dapat direferensikan oleh langkah pengujian."
                />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Key</th>
                        <th>Tipe</th>
                        <th>Nilai / Preview</th>
                        <th>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {project.fixtures.map((f) => (
                        <tr key={f.id}>
                          <td>
                            <span className="mono">{f.fixtureKey}</span>
                            {f.description && <div className="muted">{f.description}</div>}
                          </td>
                          <td>{f.valueType}</td>
                          <td>{f.valuePreview}</td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => void handleDeleteFixture(f.id)}
                            >
                              Hapus
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel stack">
              <h3>Tambah Test Fixture</h3>
              <form onSubmit={handleAddFixture} className="stack">
                <label className="field">
                  <span className="field-label">Fixture Key</span>
                  <input
                    required
                    value={fixKey}
                    onChange={(e) => setFixKey(e.target.value)}
                    placeholder="customer.email"
                  />
                </label>
                <label className="field">
                  <span className="field-label">Tipe Nilai</span>
                  <select
                    value={fixType}
                    onChange={(e) =>
                      setFixType(
                        e.target.value as
                          | 'static_safe'
                          | 'synthetic_template'
                          | 'encrypted_secret',
                      )
                    }
                  >
                    <option value="static_safe">static_safe (nilai biasa non-rahasia)</option>
                    <option value="synthetic_template">
                      synthetic_template (template data uji)
                    </option>
                    <option value="encrypted_secret">encrypted_secret (terenkripsi)</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Nilai atau Template</span>
                  <input
                    type={fixType === 'encrypted_secret' ? 'password' : 'text'}
                    required
                    autoComplete="new-password"
                    value={fixVal}
                    onChange={(e) => setFixVal(e.target.value)}
                    placeholder="qa-buyer@staging.example.test"
                  />
                </label>
                <label className="field">
                  <span className="field-label">Keterangan (opsional)</span>
                  <input
                    value={fixDesc}
                    onChange={(e) => setFixDesc(e.target.value)}
                    placeholder="Email pelanggan uji default"
                  />
                </label>
                <button type="submit" className="btn btn-primary">
                  Simpan Fixture
                </button>
              </form>
            </div>
          </section>
        </div>
      )}

      <ModalDialog
        open={envModalOpen}
        title={editingEnv ? 'Edit Environment' : 'Tambah Environment Baru'}
        description="Masukkan Base URL aplikasi staging atau testing yang diizinkan untuk diuji."
        onClose={() => setEnvModalOpen(false)}
      >
        <form onSubmit={handleSaveEnv} className="stack">
          <div className="builder-grid">
            <label className="field">
              <span className="field-label">Nama Environment</span>
              <input
                required
                value={envName}
                onChange={(e) => setEnvName(e.target.value)}
                placeholder="Staging Utama"
              />
            </label>
            <label className="field">
              <span className="field-label">Tipe</span>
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
            <span className="field-label">Base URL</span>
            <input
              type="url"
              required
              value={envUrl}
              onChange={(e) => setEnvUrl(e.target.value)}
              placeholder="https://staging.aplikasi-anda.com"
            />
          </label>
          <label className="field">
            <span className="field-label">
              Allowed Hosts Tambahan (opsional, pisahkan koma; kosongkan untuk otomatis dari Base
              URL)
            </span>
            <input
              value={envHosts}
              onChange={(e) => setEnvHosts(e.target.value)}
              placeholder="api-staging.aplikasi-anda.com"
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={envDefault}
              onChange={(e) => setEnvDefault(e.target.checked)}
            />
            <span>Jadikan default environment untuk project ini</span>
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setEnvModalOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary" disabled={envSaving}>
              {envSaving ? 'Menyimpan...' : 'Simpan Environment'}
            </button>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={roleModalOpen}
        title="Tambah Role Profile Aplikasi Target"
        description="Definisikan jenis peran pengguna yang ada pada aplikasi yang diuji."
        onClose={() => setRoleModalOpen(false)}
      >
        <form onSubmit={handleAddRole} className="stack">
          <label className="field">
            <span className="field-label">Nama Role</span>
            <input
              required
              value={roleName}
              onChange={(e) => setRoleName(e.target.value)}
              placeholder="Admin, Staff, Customer"
            />
          </label>
          <label className="field">
            <span className="field-label">Tipe Role</span>
            <select
              value={roleType}
              onChange={(e) => setRoleType(e.target.value as 'authenticated' | 'guest')}
            >
              <option value="authenticated">authenticated (Memerlukan Login)</option>
              <option value="guest">guest (Tanpa Login)</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Deskripsi (opsional)</span>
            <input
              value={roleDesc}
              onChange={(e) => setRoleDesc(e.target.value)}
              placeholder="Akses penuh ke panel manajemen"
            />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setRoleModalOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary">
              Simpan Role
            </button>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={accountModalOpen}
        title={editingAccount ? 'Edit Akun Testing' : 'Tambah Akun Login Testing'}
        description="Username dan password dienkripsi AES-256-GCM dan hanya didekripsi sementara saat worker menjalankan login."
        onClose={() => setAccountModalOpen(false)}
      >
        <form onSubmit={handleSaveAccount} className="stack" autoComplete="off">
          {!editingAccount && (
            <label className="field">
              <span className="field-label">Untuk Role Profile</span>
              <select
                value={targetRoleId}
                onChange={(e) => setTargetRoleId(e.target.value)}
                required
              >
                {authRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span className="field-label">Label Akun</span>
            <input
              required
              value={accLabel}
              onChange={(e) => setAccLabel(e.target.value)}
              placeholder="Akun Admin Staging #1"
            />
          </label>
          <div className="builder-grid">
            <label className="field">
              <span className="field-label">
                Username / Email {editingAccount ? '(kosongkan jika tidak diganti)' : ''}
              </span>
              <input
                required={!editingAccount}
                autoComplete="off"
                value={accUsername}
                onChange={(e) => setAccUsername(e.target.value)}
                placeholder="admin@staging.example.test"
              />
            </label>
            <label className="field">
              <span className="field-label">
                Password {editingAccount ? '(kosongkan jika tidak diganti)' : ''}
              </span>
              <input
                type="password"
                required={!editingAccount}
                autoComplete="new-password"
                value={accPassword}
                onChange={(e) => setAccPassword(e.target.value)}
                placeholder="********"
              />
            </label>
          </div>
          <label className="field">
            <span className="field-label">Path Halaman Login</span>
            <input
              value={accLoginPath}
              onChange={(e) => setAccLoginPath(e.target.value)}
              placeholder="/login"
            />
          </label>
          <div className="builder-grid">
            <label className="field">
              <span className="field-label">Label Input Username (opsional)</span>
              <input
                value={accEmailField}
                onChange={(e) => setAccEmailField(e.target.value)}
                placeholder="Otomatis jika dikosongkan"
              />
            </label>
            <label className="field">
              <span className="field-label">Label Input Password (opsional)</span>
              <input
                value={accPassField}
                onChange={(e) => setAccPassField(e.target.value)}
                placeholder="Otomatis jika dikosongkan"
              />
            </label>
            <label className="field">
              <span className="field-label">Teks Tombol Submit (opsional)</span>
              <input
                value={accSubmitName}
                onChange={(e) => setAccSubmitName(e.target.value)}
                placeholder="Otomatis jika dikosongkan"
              />
            </label>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setAccountModalOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary">
              Simpan Akun Terenkripsi
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
