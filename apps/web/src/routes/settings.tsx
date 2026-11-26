import { createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { WorkspaceRole } from '@qa-platform/shared-types';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth-context';
import { FeedbackBanner, StatePanel, StatusTag } from '../components/ui';

export const Route = createFileRoute('/settings')({
  component: SettingsPage,
});

interface MemberRow {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
}

const RBAC_SUMMARY: Array<{ role: WorkspaceRole; summary: string }> = [
  {
    role: 'owner',
    summary: 'Kontrol penuh workspace, promosi admin, audit log, AI keys, dan seluruh workflow QA.',
  },
  {
    role: 'admin',
    summary: 'Mengelola anggota member/viewer, API key BYOK, arsip project, serta seluruh workflow QA.',
  },
  {
    role: 'member',
    summary: 'Membuat project, mengatur Base URL/role/fixtures, menjalankan discovery, review/approve test, dan execution.',
  },
  {
    role: 'viewer',
    summary: 'Akses baca untuk dashboard, temuan discovery, test cases, hasil eksekusi, dan laporan.',
  },
];

function SettingsPage() {
  const { activeWorkspace, refreshSession, switchWorkspace } = useAuth();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [newWsName, setNewWsName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [memberRole, setMemberRole] = useState<'admin' | 'member' | 'viewer'>('member');

  const canManageMembers =
    activeWorkspace?.role === 'owner' || activeWorkspace?.role === 'admin';

  const loadMembers = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest<MemberRow[]>(
        `/api/v1/workspaces/${activeWorkspace.workspaceId}/members`,
      );
      setMembers(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat anggota workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  async function handleCreateWorkspace(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const ws = await apiRequest<{ id: string; name: string }>('/api/v1/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name: newWsName }),
      });
      setNewWsName('');
      setNotice(`Workspace "${ws.name}" dibuat dan diaktifkan.`);
      await switchWorkspace(ws.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat workspace baru.');
    }
  }

  async function handleAddMember(e: FormEvent) {
    e.preventDefault();
    if (!activeWorkspace) return;
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/v1/workspaces/${activeWorkspace.workspaceId}/members`, {
        method: 'POST',
        body: JSON.stringify({
          email: memberEmail,
          displayName: memberName || undefined,
          password: memberPassword || undefined,
          role: memberRole,
        }),
      });
      setMemberEmail('');
      setMemberName('');
      setMemberPassword('');
      setNotice('Anggota workspace berhasil ditambahkan atau diperbarui.');
      await Promise.all([loadMembers(), refreshSession(activeWorkspace.workspaceId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambahkan anggota workspace.');
    }
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>Workspace Settings &amp; RBAC</h1>
          <p className="muted" style={{ margin: 0 }}>
            Kelola workspace, anggota tim, dan batas hak akses internal platform (terpisah dari role
            aplikasi target).
          </p>
        </div>
        <StatusTag>{`Role Anda: ${activeWorkspace?.role ?? 'member'}`}</StatusTag>
      </div>

      <FeedbackBanner tone="error" message={error} onDismiss={() => setError('')} />
      <FeedbackBanner tone="ok" message={notice} onDismiss={() => setNotice('')} />

      <div className="split-grid">
        <div className="stack">
          <section className="panel stack" aria-label="Daftar anggota workspace">
            <h2>Anggota Workspace ({members.length})</h2>
            {loading ? (
              <StatePanel
                kind="loading"
                title="Memuat anggota workspace"
                message="Mengambil daftar anggota dan role."
              />
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Nama</th>
                      <th>Email</th>
                      <th>Role</th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((m) => (
                      <tr key={m.id}>
                        <td>
                          <strong>{m.displayName}</strong>
                        </td>
                        <td>{m.email}</td>
                        <td>
                          <StatusTag>{m.role}</StatusTag>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel stack" aria-label="Referensi matriks RBAC">
            <h2>Referensi Izin Role Workspace</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Role</th>
                    <th>Cakupan Hak Akses</th>
                  </tr>
                </thead>
                <tbody>
                  {RBAC_SUMMARY.map((row) => (
                    <tr key={row.role}>
                      <td>
                        <StatusTag>{row.role}</StatusTag>
                      </td>
                      <td className="muted">{row.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="panel stack" aria-label="Buat workspace baru">
            <h3>Buat Workspace Baru</h3>
            <form onSubmit={handleCreateWorkspace} className="stack">
              <label className="field">
                <span className="field-label">Nama Workspace</span>
                <input
                  required
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  placeholder="Misalnya: Divisi Produk Staging"
                />
              </label>
              <button type="submit" className="btn btn-primary">
                Buat dan Pindah ke Workspace Baru
              </button>
            </form>
          </section>

          <section className="panel stack" aria-label="Tambah anggota workspace">
            <h3>Tambah atau Ubah Role Anggota</h3>
            {!canManageMembers ? (
              <StatePanel
                kind="empty"
                title="Izin terbatas"
                message="Hanya Owner atau Admin workspace yang dapat menambahkan atau mengubah anggota."
              />
            ) : (
              <form onSubmit={handleAddMember} className="stack" autoComplete="off">
                <label className="field">
                  <span className="field-label">Email Anggota</span>
                  <input
                    type="email"
                    required
                    autoComplete="off"
                    value={memberEmail}
                    onChange={(e) => setMemberEmail(e.target.value)}
                    placeholder="rekan@perusahaan.com"
                  />
                </label>
                <label className="field">
                  <span className="field-label">Role Workspace</span>
                  <select
                    value={memberRole}
                    onChange={(e) => setMemberRole(e.target.value as 'admin' | 'member' | 'viewer')}
                  >
                    <option value="member">member (QA Engineer)</option>
                    <option value="viewer">viewer (Developer read-only)</option>
                    {activeWorkspace?.role === 'owner' && <option value="admin">admin</option>}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Nama Tampilan (jika akun baru)</span>
                  <input
                    autoComplete="off"
                    value={memberName}
                    onChange={(e) => setMemberName(e.target.value)}
                    placeholder="Nama anggota tim"
                  />
                </label>
                <label className="field">
                  <span className="field-label">Password Awal (min. 8 karakter jika akun baru)</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={memberPassword}
                    onChange={(e) => setMemberPassword(e.target.value)}
                    placeholder="Password awal akun baru"
                  />
                </label>
                <button type="submit" className="btn btn-primary">
                  Simpan Anggota Workspace
                </button>
              </form>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
