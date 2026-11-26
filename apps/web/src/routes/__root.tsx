import { HeadContent, Link, Outlet, Scripts, createRootRoute } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import appCss from '../styles/app.css?url';
import { AuthProvider, useAuth } from '../lib/auth-context';
import { ThemeProvider, useTheme } from '../lib/theme-context';
import { BrandMarkIcon, CloseIcon, MenuIcon, MoonIcon, SunIcon } from '../components/icons';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'QA Automation Workbench' },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
  component: RootLayout,
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="id" data-theme="light">
      <head>
        <HeadContent />
      </head>
      <body>
        <a href="#main-content" className="skip-link">
          Langsung ke konten utama
        </a>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { user, workspaces, activeWorkspace, switchWorkspace, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();

  return (
    <>
      <div>
        <div className="brand-block">
          <div className="brand-mark">
            <BrandMarkIcon />
          </div>
          <div>
            <div className="brand-title">QA Workbench</div>
            <div className="brand-sub">Blackbox Staging QA</div>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <label className="field">
            <span className="field-label">Workspace Aktif</span>
            <select
              aria-label="Pilih workspace aktif"
              value={activeWorkspace?.workspaceId ?? ''}
              onChange={(e) => void switchWorkspace(e.target.value)}
            >
              {workspaces.map((ws) => (
                <option key={ws.workspaceId} value={ws.workspaceId}>
                  {ws.name} ({ws.role})
                </option>
              ))}
            </select>
          </label>
        </div>

        <nav className="nav-list" aria-label="Navigasi utama">
          <Link to="/" className="nav-item" onClick={onNavigate}>
            Dashboard
          </Link>
          <Link to="/projects" className="nav-item" onClick={onNavigate}>
            Projects &amp; Target
          </Link>
          <Link to="/history" className="nav-item" onClick={onNavigate}>
            Execution History
          </Link>
          <Link to="/ai-config" className="nav-item" onClick={onNavigate}>
            AI Configuration
          </Link>
          <Link to="/settings" className="nav-item" onClick={onNavigate}>
            Workspace Settings
          </Link>
        </nav>
      </div>

      <div className="stack-sm" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
        <div>
          <div style={{ fontSize: '0.875rem', fontWeight: 600 }}>{user?.displayName}</div>
          <div className="muted">{user?.email}</div>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ flex: 1 }}
            onClick={toggleTheme}
            aria-label={`Ubah ke mode ${theme === 'light' ? 'gelap' : 'terang'}`}
          >
            {theme === 'light' ? <MoonIcon /> : <SunIcon />}
            <span>{theme === 'light' ? 'Dark' : 'Light'}</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ flex: 1 }}
            onClick={() => void logout()}
          >
            Keluar
          </button>
        </div>
      </div>
    </>
  );
}

function AuthenticatedShell() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  return (
    <div className="app-shell">
      <header className="mobile-topbar">
        <div className="row">
          <div className="brand-mark">
            <BrandMarkIcon />
          </div>
          <span className="brand-title">QA Workbench</span>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-expanded={mobileMenuOpen}
          aria-label="Buka menu navigasi"
          onClick={() => setMobileMenuOpen(true)}
        >
          <MenuIcon />
          <span>Menu</span>
        </button>
      </header>

      {mobileMenuOpen && (
        <div
          className="mobile-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Menu navigasi mobile"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <aside className="mobile-drawer">
            <div>
              <div className="between" style={{ marginBottom: 12 }}>
                <span className="muted">Navigasi</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="Tutup menu"
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <CloseIcon />
                  <span>Tutup</span>
                </button>
              </div>
              <SidebarContent onNavigate={() => setMobileMenuOpen(false)} />
            </div>
          </aside>
        </div>
      )}

      <aside className="sidebar" aria-label="Sidebar workspace">
        <SidebarContent />
      </aside>

      <main id="main-content" className="main-area">
        <Outlet />
      </main>
    </div>
  );
}

function RootLayout() {
  return (
    <RootDocument>
      <ThemeProvider>
        <AuthProvider>
          <AuthenticatedShell />
        </AuthProvider>
      </ThemeProvider>
    </RootDocument>
  );
}
