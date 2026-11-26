import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { ModalDialog, StatePanel, StatusTag } from '../ui';

interface SuiteSummary {
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  status: string;
  totalCases: number;
  runnableApprovedCases: number;
  testCaseIds: string[];
}

interface CaseOption {
  id: string;
  caseKey: string;
  effectiveStatus: string;
  effectivePriority: string;
  currentApprovedVersionId: string | null;
  latestVersion: { title: string } | null;
}

export function SuitesTab({
  projectId,
  onError,
  onNotice,
  onRunStarted,
}: {
  projectId: string;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  onRunStarted: (executionId: string) => void;
}) {
  const [suites, setSuites] = useState<SuiteSummary[]>([]);
  const [cases, setCases] = useState<CaseOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingSuite, setEditingSuite] = useState<SuiteSummary | null>(null);
  const [suiteName, setSuiteName] = useState('');
  const [suiteDesc, setSuiteDesc] = useState('');
  const [suiteTags, setSuiteTags] = useState('');
  const [selectedCaseIds, setSelectedCaseIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const loadSuites = useCallback(async () => {
    setLoading(true);
    try {
      const [suitesRes, casesRes] = await Promise.all([
        apiRequest<{ suites: SuiteSummary[] }>(`/api/v1/projects/${projectId}/test-suites`),
        apiRequest<{ items: CaseOption[] }>(`/api/v1/projects/${projectId}/test-cases`),
      ]);
      setSuites(suitesRes.suites);
      setCases(casesRes.items);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat daftar Test Suites.');
    } finally {
      setLoading(false);
    }
  }, [projectId, onError]);

  useEffect(() => {
    void loadSuites();
  }, [loadSuites]);

  function openCreateModal() {
    setEditingSuite(null);
    setSuiteName('');
    setSuiteDesc('');
    setSuiteTags('regression, smoke');
    setSelectedCaseIds(
      cases.filter((c) => Boolean(c.currentApprovedVersionId)).map((c) => c.id),
    );
    setModalOpen(true);
  }

  function openEditModal(suite: SuiteSummary) {
    setEditingSuite(suite);
    setSuiteName(suite.name);
    setSuiteDesc(suite.description ?? '');
    setSuiteTags(suite.tags.join(', '));
    setSelectedCaseIds(suite.testCaseIds);
    setModalOpen(true);
  }

  function toggleCase(caseId: string) {
    setSelectedCaseIds((prev) =>
      prev.includes(caseId) ? prev.filter((id) => id !== caseId) : [...prev, caseId],
    );
  }

  async function handleSaveSuite(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const tags = suiteTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      if (editingSuite) {
        await apiRequest(`/api/v1/test-suites/${editingSuite.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: suiteName, description: suiteDesc || null, tags }),
        });
        await apiRequest(`/api/v1/test-suites/${editingSuite.id}/items`, {
          method: 'PUT',
          body: JSON.stringify({ testCaseIds: selectedCaseIds }),
        });
        onNotice(`Suite "${suiteName}" berhasil diperbarui.`);
      } else {
        await apiRequest(`/api/v1/projects/${projectId}/test-suites`, {
          method: 'POST',
          body: JSON.stringify({
            name: suiteName,
            description: suiteDesc || undefined,
            tags,
            testCaseIds: selectedCaseIds,
          }),
        });
        onNotice(`Suite "${suiteName}" berhasil dibuat.`);
      }
      setModalOpen(false);
      await loadSuites();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menyimpan Test Suite.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRunSuite(suite: SuiteSummary) {
    try {
      const res = await apiRequest<{ id: string }>(`/api/v1/projects/${projectId}/executions`, {
        method: 'POST',
        body: JSON.stringify({ runType: 'suite', suiteId: suite.id }),
      });
      onNotice(`Eksekusi suite "${suite.name}" dijadwalkan.`);
      onRunStarted(res.id);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menjalankan Test Suite.');
    }
  }

  async function handleDeleteSuite(suite: SuiteSummary) {
    try {
      await apiRequest(`/api/v1/test-suites/${suite.id}`, { method: 'DELETE' });
      onNotice(`Suite "${suite.name}" dihapus.`);
      await loadSuites();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menghapus suite.');
    }
  }

  if (loading) {
    return (
      <StatePanel
        kind="loading"
        title="Memuat Test Suites"
        message="Mengambil pengelompokan skenario pengujian project."
      />
    );
  }

  return (
    <section className="panel stack">
      <div className="between">
        <div>
          <h2>Test Suites</h2>
          <p className="muted" style={{ margin: 0 }}>
            Kelompokkan test case ke dalam paket pengujian terarah seperti Smoke Test, Auth &amp;
            RBAC, atau Full Regression.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreateModal}>
          Buat Test Suite
        </button>
      </div>

      {suites.length === 0 ? (
        <StatePanel
          kind="empty"
          title="Belum ada Test Suite"
          message="Buat Test Suite untuk mengeksekusi sekumpulan test case yang sudah disetujui secara berurutan."
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={openCreateModal}>
              Buat Suite Pertama
            </button>
          }
        />
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Nama Suite</th>
                <th>Tags</th>
                <th>Kesiapan Kasus</th>
                <th>Tindakan</th>
              </tr>
            </thead>
            <tbody>
              {suites.map((suite) => (
                <tr key={suite.id}>
                  <td>
                    <strong>{suite.name}</strong>
                    {suite.description && <div className="muted">{suite.description}</div>}
                  </td>
                  <td>
                    <div className="row">
                      {suite.tags.length === 0 ? (
                        <span className="muted">-</span>
                      ) : (
                        suite.tags.map((t) => <StatusTag key={t}>{t}</StatusTag>)
                      )}
                    </div>
                  </td>
                  <td>
                    <StatusTag tone={suite.runnableApprovedCases > 0 ? 'ok' : 'warn'}>
                      {suite.runnableApprovedCases} Approved / {suite.totalCases} Total
                    </StatusTag>
                  </td>
                  <td>
                    <div className="row">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={suite.runnableApprovedCases === 0}
                        onClick={() => void handleRunSuite(suite)}
                      >
                        Jalankan Suite
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => openEditModal(suite)}
                      >
                        Edit Anggota
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => void handleDeleteSuite(suite)}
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

      <ModalDialog
        open={modalOpen}
        wide
        title={editingSuite ? `Edit Suite: ${editingSuite.name}` : 'Buat Test Suite Baru'}
        description="Pilih test case dari project ini yang akan dimasukkan ke dalam suite."
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSaveSuite} className="stack">
          <div className="builder-grid">
            <label className="field">
              <span className="field-label">Nama Suite</span>
              <input
                required
                value={suiteName}
                onChange={(e) => setSuiteName(e.target.value)}
                placeholder="Smoke Release Staging"
              />
            </label>
            <label className="field">
              <span className="field-label">Tags (pisahkan dengan koma)</span>
              <input
                value={suiteTags}
                onChange={(e) => setSuiteTags(e.target.value)}
                placeholder="smoke, critical"
              />
            </label>
          </div>

          <label className="field">
            <span className="field-label">Deskripsi</span>
            <input
              value={suiteDesc}
              onChange={(e) => setSuiteDesc(e.target.value)}
              placeholder="Cakupan pengujian inti sebelum rilis"
            />
          </label>

          <div className="field">
            <span className="field-label">
              Pilih Test Cases ({selectedCaseIds.length} dipilih; hanya berstatus Approved yang akan
              dieksekusi worker)
            </span>
            {cases.length === 0 ? (
              <div className="muted">Belum ada test case di project ini.</div>
            ) : (
              <div className="panel-inset stack-sm" style={{ maxHeight: 280, overflowY: 'auto' }}>
                {cases.map((c) => (
                  <label key={c.id} className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={selectedCaseIds.includes(c.id)}
                      onChange={() => toggleCase(c.id)}
                    />
                    <span className="mono">{c.caseKey}</span>
                    <span>{c.latestVersion?.title ?? c.caseKey}</span>
                    <StatusTag tone={c.currentApprovedVersionId ? 'ok' : 'warn'}>
                      {c.currentApprovedVersionId ? 'approved' : c.effectiveStatus}
                    </StatusTag>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setModalOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Menyimpan...' : 'Simpan Suite'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </section>
  );
}

