import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { StatePanel, StatusTag } from '../ui';

interface ReportItem {
  id: string;
  executionRunId: string;
  reportType: string;
  format: 'html' | 'csv' | 'json';
  createdAt: string;
  summary: {
    environmentName?: string;
    metrics?: {
      total?: number;
      pass?: number;
      fail?: number;
      inconclusive?: number;
      passRate?: number | null;
    };
  };
}

interface RunOption {
  id: string;
  runType: string;
  status: string;
  environmentName: string;
  createdAt: string;
  outcomeSummary: {
    total?: number;
    pass?: number;
    fail?: number;
    passRate?: number | null;
  };
}

export function ReportsTab({
  projectId,
  onError,
  onNotice,
}: {
  projectId: string;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}) {
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [runs, setRuns] = useState<RunOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedRunId, setSelectedRunId] = useState('');
  const [reportType, setReportType] = useState<'run_summary' | 'executive_release' | 'technical_audit'>('run_summary');
  const [format, setFormat] = useState<'html' | 'csv' | 'json'>('html');
  const [generating, setGenerating] = useState(false);

  const loadReportsData = useCallback(async () => {
    setLoading(true);
    try {
      const [repRes, runRes] = await Promise.all([
        apiRequest<{ reports: ReportItem[] }>(`/api/v1/projects/${projectId}/reports`),
        apiRequest<{ executions: RunOption[] }>(`/api/v1/projects/${projectId}/executions`),
      ]);
      setReports(repRes.reports);
      setRuns(runRes.executions);
      if (runRes.executions[0] && !selectedRunId) {
        setSelectedRunId(runRes.executions[0].id);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat data laporan QA.');
    } finally {
      setLoading(false);
    }
  }, [projectId, selectedRunId, onError]);

  useEffect(() => {
    void loadReportsData();
  }, [loadReportsData]);

  async function handleGenerateReport(e: FormEvent) {
    e.preventDefault();
    if (!selectedRunId) return;
    setGenerating(true);
    try {
      await apiRequest(`/api/v1/projects/${projectId}/reports`, {
        method: 'POST',
        body: JSON.stringify({
          executionRunId: selectedRunId,
          reportType,
          format,
        }),
      });
      onNotice(`Laporan QA format ${format.toUpperCase()} berhasil dibuat.`);
      await loadReportsData();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal membuat laporan QA.');
    } finally {
      setGenerating(false);
    }
  }

  if (loading) {
    return (
      <StatePanel
        kind="loading"
        title="Memuat modul QA Reports"
        message="Mengambil riwayat eksekusi dan dokumen laporan yang tersimpan."
      />
    );
  }

  return (
    <div className="split-grid">
      <section className="panel stack">
        <div>
          <h2>Arsip Laporan QA ({reports.length})</h2>
          <p className="muted" style={{ margin: 0 }}>
            Semua metrik Pass Rate dihitung jujur dengan rumus PASS / (PASS + FAIL) dan memisahkan
            kasus Inconclusive.
          </p>
        </div>

        {reports.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Belum ada laporan dibuat"
            message="Pilih salah satu Execution Run di panel samping untuk mengekspor laporan HTML, CSV, atau JSON."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Dibuat</th>
                  <th>Tipe &amp; Format</th>
                  <th>Ringkasan Hasil</th>
                  <th>Unduh</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((rep) => (
                  <tr key={rep.id}>
                    <td>
                      <div>{new Date(rep.createdAt).toLocaleString('id-ID')}</div>
                      <div className="muted">{rep.summary?.environmentName ?? ''}</div>
                    </td>
                    <td>
                      <div className="row">
                        <StatusTag>{rep.format.toUpperCase()}</StatusTag>
                        <span>{rep.reportType}</span>
                      </div>
                    </td>
                    <td>
                      Pass Rate:{' '}
                      <strong>
                        {rep.summary?.metrics?.passRate !== null &&
                          rep.summary?.metrics?.passRate !== undefined
                          ? `${rep.summary.metrics.passRate}%`
                          : 'N/A'}
                      </strong>{' '}
                      ({rep.summary?.metrics?.pass ?? 0} pass, {rep.summary?.metrics?.fail ?? 0}{' '}
                      fail, {rep.summary?.metrics?.inconclusive ?? 0} inconclusive)
                    </td>
                    <td>
                      <a
                        href={`/api/v1/reports/${rep.id}/download`}
                        className="btn btn-secondary btn-sm"
                      >
                        Unduh {rep.format.toUpperCase()}
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel stack">
        <h3>Buat Laporan Baru</h3>
        {runs.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Belum ada Execution Run"
            message="Jalankan pengujian pada tab Executions terlebih dahulu sebelum membuat laporan."
          />
        ) : (
          <form onSubmit={handleGenerateReport} className="stack">
            <label className="field">
              <span className="field-label">Sumber Execution Run</span>
              <select
                value={selectedRunId}
                onChange={(e) => setSelectedRunId(e.target.value)}
                required
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {new Date(r.createdAt).toLocaleString('id-ID')} - {r.runType} ({r.status})
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span className="field-label">Jenis Laporan</span>
              <select
                value={reportType}
                onChange={(e) =>
                  setReportType(
                    e.target.value as 'run_summary' | 'executive_release' | 'technical_audit',
                  )
                }
              >
                <option value="run_summary">Run Summary (Ringkasan Eksekusi)</option>
                <option value="executive_release">Executive Release Readiness</option>
                <option value="technical_audit">Technical Audit &amp; Root Cause</option>
              </select>
            </label>

            <label className="field">
              <span className="field-label">Format Ekspor</span>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'html' | 'csv' | 'json')}
              >
                <option value="html">HTML Mandiri (Siap Cetak / Bagikan)</option>
                <option value="csv">CSV (Spreadsheet)</option>
                <option value="json">JSON Terstruktur</option>
              </select>
            </label>

            <button type="submit" className="btn btn-primary" disabled={generating}>
              {generating ? 'Menyusun Laporan...' : 'Buat & Simpan Laporan'}
            </button>
          </form>
        )}
      </section>
    </div>
  );
}

