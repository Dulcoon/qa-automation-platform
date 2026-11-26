import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import type { WorkspaceRole } from '@qa-platform/shared-types';
import { apiRequest, setApiAuthContext } from './api';
import { useTheme } from './theme-context';
import { BrandMarkIcon, MoonIcon, SunIcon } from '../components/icons';
import { FeedbackBanner } from '../components/ui';

export interface WorkspaceSummary {
  workspaceId: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

interface AuthMePayload {
  authenticated: boolean;
  csrfToken?: string;
  user: AuthUser | null;
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSummary | null;
}

interface AuthContextValue {
  loading: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSummary | null;
  refreshSession: (workspaceIdOverride?: string) => Promise<void>;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceSummary | null>(null);

  const applyPayload = useCallback((data: AuthMePayload) => {
    setAuthenticated(data.authenticated);
    setUser(data.user);
    setWorkspaces(data.workspaces ?? []);
    setActiveWorkspace(data.activeWorkspace ?? null);
    setApiAuthContext(data.csrfToken ?? '', data.activeWorkspace?.workspaceId ?? '');
  }, []);

  const refreshSession = useCallback(
    async (workspaceIdOverride?: string) => {
      try {
        if (workspaceIdOverride) {
          setApiAuthContext('', workspaceIdOverride);
        }
        const data = await apiRequest<AuthMePayload>('/api/v1/auth/me');
        applyPayload(data);
      } catch {
        applyPayload({ authenticated: false, user: null, workspaces: [], activeWorkspace: null });
      } finally {
        setLoading(false);
      }
    },
    [applyPayload],
  );

  useEffect(() => {
    const savedWs =
      typeof window !== 'undefined' ? window.localStorage.getItem('qa_ws_id') ?? undefined : undefined;
    void refreshSession(savedWs);
  }, [refreshSession]);

  const switchWorkspace = useCallback(
    async (workspaceId: string) => {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('qa_ws_id', workspaceId);
      }
      await refreshSession(workspaceId);
    },
    [refreshSession],
  );

  const logout = useCallback(async () => {
    await apiRequest('/api/v1/auth/logout', { method: 'POST' });
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem('qa_ws_id');
    }
    applyPayload({ authenticated: false, user: null, workspaces: [], activeWorkspace: null });
  }, [applyPayload]);

  if (loading) {
    return (
      <main className="main-area" style={{ margin: '48px auto' }}>
        <div className="panel">
          <strong>Memeriksa sesi workspace</strong>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            Menghubungkan ke server autentikasi lokal.
          </p>
        </div>
      </main>
    );
  }

  if (!authenticated) {
    return <AuthGate onSuccess={applyPayload} />;
  }

  return (
    <AuthContext.Provider
      value={{
        loading,
        authenticated,
        user,
        workspaces,
        activeWorkspace,
        refreshSession,
        switchWorkspace,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

function AuthGate({ onSuccess }: { onSuccess: (payload: AuthMePayload) => void }) {
  const { theme, toggleTheme } = useTheme();
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const endpoint = mode === 'register' ? '/api/v1/auth/register' : '/api/v1/auth/login';
      const payload =
        mode === 'register'
          ? { email, password, displayName, workspaceName: workspaceName || undefined }
          : { email, password };
      const data = await apiRequest<AuthMePayload>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onSuccess(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Autentikasi gagal. Periksa kembali input Anda.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="stack-lg">
        <div className="between">
          <div className="row">
            <div className="brand-mark">
              <BrandMarkIcon />
            </div>
            <div>
              <div className="brand-title">QA Automation Workbench</div>
              <div className="brand-sub">Blackbox Testing untuk Staging Web</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={toggleTheme}
            aria-label={`Ubah ke mode ${theme === 'light' ? 'gelap' : 'terang'}`}
          >
            {theme === 'light' ? <MoonIcon /> : <SunIcon />}
            <span>{theme === 'light' ? 'Dark' : 'Light'}</span>
          </button>
        </div>

        <div className="stack">
          <h1>Satu tempat untuk mengatur target staging, akun role, dan kunci AI Anda.</h1>
          <p className="muted">
            Semua konfigurasi aplikasi target (Base URL staging, host allowlist anti-SSRF, akun
            login tiap role, dan API key BYOK) disimpan terenkripsi AES-256-GCM di PostgreSQL dan
            dikelola dari workspace ini.
          </p>
        </div>

        <div className="panel stack-sm">
          <div className="step-row">
            <div className="step-index">01</div>
            <div>
              <strong>Target Staging &amp; Host Allowlist</strong>
              <div className="muted">Batasi navigasi browser hanya ke host staging yang diizinkan.</div>
            </div>
          </div>
          <div className="step-row">
            <div className="step-index">02</div>
            <div>
              <strong>Role Profiles &amp; Kredensial Terenkripsi</strong>
              <div className="muted">Pisahkan profil Guest dan akun login Admin, Staff, atau Customer.</div>
            </div>
          </div>
          <div className="step-row">
            <div className="step-index">03</div>
            <div>
              <strong>BYOK Provider &amp; Pemetaan Task</strong>
              <div className="muted">Hubungkan kunci OpenAI, Gemini, Anthropic, atau endpoint kompatibel.</div>
            </div>
          </div>
        </div>
      </div>

      <section className="panel stack" aria-label="Autentikasi workspace">
        <div className="tab-bar" role="tablist" aria-label="Pilih mode autentikasi">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className="tab-btn"
            onClick={() => {
              setMode('register');
              setError('');
            }}
          >
            Buat Akun &amp; Workspace
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className="tab-btn"
            onClick={() => {
              setMode('login');
              setError('');
            }}
          >
            Masuk ke Akun
          </button>
        </div>

        <FeedbackBanner tone="error" message={error} onDismiss={() => setError('')} />

        <form onSubmit={handleSubmit} className="stack">
          {mode === 'register' && (
            <>
              <label className="field">
                <span className="field-label">Nama Lengkap Anda</span>
                <input
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Nama lengkap Anda"
                />
              </label>
              <label className="field">
                <span className="field-label">Nama Workspace (Opsional)</span>
                <input
                  value={workspaceName}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                  placeholder="Misalnya: Tim QA Staging"
                />
              </label>
            </>
          )}

          <label className="field">
            <span className="field-label">Alamat Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@perusahaan.com"
            />
          </label>

          <div className="field">
            <div className="between">
              <label className="field-label" htmlFor="auth-password">
                Password {mode === 'register' ? '(minimal 8 karakter)' : ''}
              </label>
              <button
                type="button"
                className="link-accent"
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px 4px' }}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? 'Sembunyikan' : 'Tampilkan'}
              </button>
            </div>
            <input
              id="auth-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              minLength={mode === 'register' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Masukkan password"
            />
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? 'Memproses sesi...'
              : mode === 'register'
                ? 'Buat Workspace dan Masuk'
                : 'Masuk ke Workspace'}
          </button>
        </form>
      </section>
    </main>
  );
}
