import { createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AI_PROVIDER_TYPES,
  AI_TASK_TYPES,
  type AiProviderType,
  type AiTaskType,
} from '@qa-platform/shared-types';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth-context';
import { FeedbackBanner, ModalDialog, StatePanel, StatusTag } from '../components/ui';

export const Route = createFileRoute('/ai-config')({
  component: AiConfigPage,
});

interface ModelProfile {
  id: string;
  modelIdentifier: string;
  displayName: string;
  capabilities: { text: boolean; vision: boolean; structuredOutput: boolean };
}

interface AiConnection {
  id: string;
  provider: AiProviderType;
  name: string;
  maskedKey: string;
  baseUrl: string | null;
  status: string;
  lastConnectionStatus: string | null;
  models: ModelProfile[];
}

interface TaskBinding {
  id: string;
  taskType: AiTaskType;
  modelProfileId: string;
  modelIdentifier: string;
  displayName: string;
}

const TASK_LABELS: Record<AiTaskType, { title: string; need: string }> = {
  exploration: {
    title: 'Application Exploration',
    need: 'Menilai konteks halaman dan memilih interaksi aman (reasoning + vision opsional).',
  },
  test_generation: {
    title: 'Test Case Generation',
    need: 'Menghasilkan Test Step DSL v1 terstruktur dari Knowledge Base.',
  },
  failure_analysis: {
    title: 'Failure Analysis',
    need: 'Membaca assertion gagal, console/network log ter-redact, dan menyusun hipotesis.',
  },
  test_repair: {
    title: 'Test Repair Proposal',
    need: 'Mengusulkan perbaikan locator pada revisi Draft baru (tidak mengubah baseline otomatis).',
  },
};

function AiConfigPage() {
  const { activeWorkspace } = useAuth();
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [bindings, setBindings] = useState<TaskBinding[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Connection modal (create or rotate key)
  const [connModalOpen, setConnModalOpen] = useState(false);
  const [editingConn, setEditingConn] = useState<AiConnection | null>(null);
  const [provider, setProvider] = useState<AiProviderType>('openai');
  const [connName, setConnName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [savingConn, setSavingConn] = useState(false);

  // Model input per connection
  const [modelInputs, setModelInputs] = useState<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [c, b] = await Promise.all([
        apiRequest<AiConnection[]>('/api/v1/ai-connections'),
        apiRequest<TaskBinding[]>('/api/v1/ai-task-bindings'),
      ]);
      setConnections(c);
      setBindings(b);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat konfigurasi AI.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, activeWorkspace?.workspaceId]);

  function openNewConnModal() {
    setEditingConn(null);
    setProvider('openai');
    setConnName('');
    setApiKey('');
    setBaseUrl('');
    setConnModalOpen(true);
  }

  function openRotateKeyModal(conn: AiConnection) {
    setEditingConn(conn);
    setProvider(conn.provider);
    setConnName(conn.name);
    setApiKey('');
    setBaseUrl(conn.baseUrl ?? '');
    setConnModalOpen(true);
  }

  async function handleSaveConnection(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setSavingConn(true);
    try {
      if (editingConn) {
        await apiRequest(`/api/v1/ai-connections/${editingConn.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: connName,
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
            baseUrl: baseUrl.trim() ? baseUrl.trim() : null,
          }),
        });
        setNotice(`Koneksi "${connName}" diperbarui.`);
      } else {
        await apiRequest('/api/v1/ai-connections', {
          method: 'POST',
          body: JSON.stringify({
            provider,
            name: connName,
            apiKey,
            baseUrl: baseUrl.trim() ? baseUrl.trim() : null,
          }),
        });
        setNotice('API Key provider dienkripsi AES-256-GCM dan disimpan di database.');
      }
      setConnModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan koneksi provider.');
    } finally {
      setSavingConn(false);
    }
  }

  async function handleTestConnection(id: string) {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ ok: boolean; status: string; safeMessage: string }>(
        `/api/v1/ai-connections/${id}/test`,
        { method: 'POST' },
      );
      if (res.ok) {
        setNotice(`Uji koneksi berhasil: ${res.safeMessage}`);
      } else {
        setError(`Uji koneksi (${res.status}): ${res.safeMessage}`);
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Uji koneksi gagal dijalankan.');
    }
  }

  async function handleDeleteConnection(conn: AiConnection) {
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/ai-connections/${conn.id}`, { method: 'DELETE' });
      setNotice(`Koneksi "${conn.name}" dihapus.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus koneksi provider.');
    }
  }

  async function handleAddModel(e: FormEvent, connectionId: string) {
    e.preventDefault();
    const modelId = (modelInputs[connectionId] ?? '').trim();
    if (!modelId) return;
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/ai-connections/${connectionId}/models`, {
        method: 'POST',
        body: JSON.stringify({ modelIdentifier: modelId, displayName: modelId }),
      });
      setModelInputs((prev) => ({ ...prev, [connectionId]: '' }));
      setNotice(`Model "${modelId}" ditambahkan.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah model.');
    }
  }

  async function handleDeleteModel(modelId: string) {
    setError('');
    try {
      await apiRequest(`/api/v1/ai-models/${modelId}`, { method: 'DELETE' });
      setNotice('Model dihapus.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Model tidak dapat dihapus (mungkin sedang dipakai task binding).');
    }
  }

  async function handleCapabilityCheck(modelId: string) {
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{
        text: boolean;
        vision: boolean;
        structuredOutput: boolean;
        notes: string[];
      }>(`/api/v1/ai-models/${modelId}/capability-check`, { method: 'POST' });
      setNotice(
        `Hasil Capability Check: text=${String(res.text)}, structuredOutput=${String(res.structuredOutput)}. ${res.notes.join(' ')}`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Capability check gagal.');
    }
  }

  async function handleSetBinding(taskType: AiTaskType, modelProfileId: string) {
    if (!modelProfileId) return;
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/ai-task-bindings/${taskType}`, {
        method: 'PUT',
        body: JSON.stringify({ modelProfileId, isEnabled: true }),
      });
      setNotice(`Model untuk task "${TASK_LABELS[taskType].title}" disimpan.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan task binding.');
    }
  }

  const allModels = connections.flatMap((c) =>
    c.models.map((m) => ({ ...m, connectionName: c.name, provider: c.provider })),
  );

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>BYOK AI Configuration</h1>
          <p className="muted" style={{ margin: 0 }}>
            Kelola API key provider AI pada level workspace dan petakan model untuk setiap tugas QA.
            Key dienkripsi AES-256-GCM di backend.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openNewConnModal}>
          Tambah Provider API Key
        </button>
      </div>

      <FeedbackBanner tone="error" message={error} onDismiss={() => setError('')} />
      <FeedbackBanner tone="ok" message={notice} onDismiss={() => setNotice('')} />

      {loading ? (
        <StatePanel
          kind="loading"
          title="Memuat konfigurasi AI"
          message="Mengambil daftar provider terhubung dan pemetaan model."
        />
      ) : (
        <>
          {/* Zone 1: Task Bindings Table */}
          <section className="panel stack" aria-label="Pemetaan model per task AI">
            <div>
              <h2>Pemetaan Model per AI Task</h2>
              <p className="muted" style={{ margin: 0 }}>
                Pilih model aktif untuk masing-masing tugas. Tambahkan minimal satu model pada
                provider connection di bawah terlebih dahulu.
              </p>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>AI Task</th>
                    <th>Kebutuhan</th>
                    <th>Model Terpasang</th>
                  </tr>
                </thead>
                <tbody>
                  {AI_TASK_TYPES.map((task) => {
                    const current = bindings.find((b) => b.taskType === task);
                    return (
                      <tr key={task}>
                        <td>
                          <strong>{TASK_LABELS[task].title}</strong>
                          <div className="muted">{task}</div>
                        </td>
                        <td className="muted">{TASK_LABELS[task].need}</td>
                        <td style={{ minWidth: 260 }}>
                          <select
                            aria-label={`Model untuk ${TASK_LABELS[task].title}`}
                            value={current?.modelProfileId ?? ''}
                            onChange={(e) => void handleSetBinding(task, e.target.value)}
                          >
                            <option value="">Belum dipilih</option>
                            {allModels.map((m) => (
                              <option key={m.id} value={m.id}>
                                [{m.provider}] {m.connectionName}: {m.modelIdentifier}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Zone 2: Provider Connections */}
          <section className="panel stack" aria-label="Daftar koneksi provider BYOK">
            <div className="between">
              <h2>Provider Connections &amp; Model Profiles ({connections.length})</h2>
              <button type="button" className="btn btn-secondary btn-sm" onClick={openNewConnModal}>
                Tambah Provider Baru
              </button>
            </div>

            {connections.length === 0 ? (
              <StatePanel
                kind="empty"
                title="Belum ada provider AI terhubung"
                message="Tambahkan API key OpenAI, Gemini, Anthropic, atau OpenAI-compatible gateway untuk mengaktifkan discovery semantik, generasi test, dan analisis kegagalan."
                action={
                  <button type="button" className="btn btn-primary btn-sm" onClick={openNewConnModal}>
                    Hubungkan Provider Pertama
                  </button>
                }
              />
            ) : (
              <div className="stack">
                {connections.map((conn) => (
                  <div key={conn.id} className="panel-inset stack">
                    <div className="between">
                      <div className="stack-sm" style={{ gap: 4 }}>
                        <div className="row">
                          <strong>{conn.name}</strong>
                          <StatusTag>{conn.provider}</StatusTag>
                          <span className="mono">{conn.maskedKey}</span>
                          {conn.lastConnectionStatus && (
                            <StatusTag
                              tone={conn.lastConnectionStatus === 'valid' ? 'ok' : 'warn'}
                            >
                              {conn.lastConnectionStatus}
                            </StatusTag>
                          )}
                        </div>
                        {conn.baseUrl && (
                          <div className="muted">
                            Endpoint: <span className="mono">{conn.baseUrl}</span>
                          </div>
                        )}
                      </div>

                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void handleTestConnection(conn.id)}
                        >
                          Uji Koneksi
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => openRotateKeyModal(conn)}
                        >
                          Ganti API Key
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void handleDeleteConnection(conn)}
                        >
                          Hapus
                        </button>
                      </div>
                    </div>

                    <div className="stack-sm">
                      <div className="field-label">Model Terdaftar ({conn.models.length})</div>
                      {conn.models.length === 0 ? (
                        <div className="muted">
                          Belum ada model. Tambahkan identifier model (misalnya gpt-4o atau
                          gemini-2.5-pro) di bawah.
                        </div>
                      ) : (
                        <div className="table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>Model Identifier</th>
                                <th>Kapabilitas Terverifikasi</th>
                                <th>Tindakan</th>
                              </tr>
                            </thead>
                            <tbody>
                              {conn.models.map((m) => (
                                <tr key={m.id}>
                                  <td>
                                    <span className="mono">{m.modelIdentifier}</span>
                                  </td>
                                  <td>
                                    <div className="row">
                                      <StatusTag tone={m.capabilities.text ? 'ok' : 'neutral'}>
                                        Text: {m.capabilities.text ? 'Ya' : 'Belum'}
                                      </StatusTag>
                                      <StatusTag
                                        tone={m.capabilities.structuredOutput ? 'ok' : 'neutral'}
                                      >
                                        JSON Schema: {m.capabilities.structuredOutput ? 'Ya' : 'Belum'}
                                      </StatusTag>
                                      <StatusTag tone={m.capabilities.vision ? 'ok' : 'neutral'}>
                                        Vision: {m.capabilities.vision ? 'Ya' : 'Belum'}
                                      </StatusTag>
                                    </div>
                                  </td>
                                  <td>
                                    <div className="row">
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={() => void handleCapabilityCheck(m.id)}
                                      >
                                        Cek Kapabilitas
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-danger btn-sm"
                                        onClick={() => void handleDeleteModel(m.id)}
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

                      <form
                        onSubmit={(e) => void handleAddModel(e, conn.id)}
                        className="row"
                        style={{ marginTop: 6 }}
                      >
                        <input
                          aria-label={`Identifier model baru untuk ${conn.name}`}
                          style={{ maxWidth: 320 }}
                          value={modelInputs[conn.id] ?? ''}
                          onChange={(e) =>
                            setModelInputs((prev) => ({ ...prev, [conn.id]: e.target.value }))
                          }
                          placeholder="gpt-4o, gemini-2.5-pro, claude-sonnet-4-5"
                        />
                        <button type="submit" className="btn btn-secondary btn-sm">
                          Tambah Model
                        </button>
                      </form>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <ModalDialog
        open={connModalOpen}
        title={
          editingConn
            ? `Perbarui Koneksi: ${editingConn.name}`
            : 'Tambah BYOK Provider Connection'
        }
        description="API key Anda dienkripsi di backend dan tidak pernah dikirim ulang ke browser atau disimpan di .env."
        onClose={() => setConnModalOpen(false)}
      >
        <form onSubmit={handleSaveConnection} className="stack" autoComplete="off">
          {!editingConn && (
            <label className="field">
              <span className="field-label">Provider</span>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value as AiProviderType)}
              >
                {AI_PROVIDER_TYPES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span className="field-label">Nama Koneksi</span>
            <input
              required
              value={connName}
              onChange={(e) => setConnName(e.target.value)}
              placeholder="Misalnya: OpenAI QA Staging"
            />
          </label>
          <label className="field">
            <span className="field-label">
              API Key {editingConn ? '(kosongkan jika hanya mengubah nama/endpoint)' : ''}
            </span>
            <input
              type="password"
              required={!editingConn}
              autoComplete="new-password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Masukkan API key provider Anda"
            />
          </label>
          <label className="field">
            <span className="field-label">
              Base URL {provider === 'openai_compatible' ? '(Wajib)' : '(Opsional)'}
            </span>
            <input
              type="url"
              required={provider === 'openai_compatible'}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1 atau URL gateway Anda"
            />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setConnModalOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingConn}>
              {savingConn ? 'Menyimpan...' : 'Simpan Koneksi Terenkripsi'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
