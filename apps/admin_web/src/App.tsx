import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { authStorage } from './api/authStorage';
import { getApiClient, type AdminApiClient } from './api/client';
import { BrandMark } from './components/BrandMark';
import { Icon, type IconName } from './components/Icons';
import { LoginScreen } from './components/LoginScreen';
import { AsistenPage } from './pages/AsistenPage';
import { HomePage } from './pages/HomePage';
import type { UseLiveStatusOptions } from './hooks/useLiveStatus';
import { LaboratoriumPage } from './pages/LaboratoriumPage';
import { LogbookPage } from './pages/LogbookPage';
import { PresensiPage } from './pages/PresensiPage';
import { RingkasanPage } from './pages/RingkasanPage';
import type { AdminAttendanceItem, HealthStatus, UserProfile } from './types/api';
import { getInitials, isAdminRole } from './utils/format';

export type NavView = 'ringkasan' | 'presensi' | 'logbook' | 'asisten' | 'lab';

const NAV_ITEMS: Array<{ id: NavView; label: string; icon: IconName }> = [
  { id: 'ringkasan', label: 'Ringkasan', icon: 'grid' },
  { id: 'presensi', label: 'Presensi', icon: 'clock' },
  { id: 'logbook', label: 'Logbook', icon: 'book' },
  { id: 'asisten', label: 'Asisten', icon: 'users' },
  { id: 'lab', label: 'Laboratorium & QR', icon: 'qr' },
];

function parseHash(): { view: NavView; statusFilter: string } {
  const raw = window.location.hash.replace(/^#/, '');
  const [page, query = ''] = raw.split('?');
  const view = NAV_ITEMS.find(({ id }) => id === page)?.id ?? 'ringkasan';
  const params = new URLSearchParams(query);
  return { view, statusFilter: params.get('status') || '' };
}

function isAdminRoute() {
  const path = window.location.pathname.replace(/\/$/, '');
  const [hashView] = window.location.hash.slice(1).split('?');
  return path === '/admin' || path === '/login' || (path === '' && NAV_ITEMS.some(({ id }) => id === hashView));
}

interface AppProps {
  apiClient?: AdminApiClient;
  statusOptions?: UseLiveStatusOptions;
}

export const App: React.FC<AppProps> = ({ apiClient, statusOptions }) => {
  const api = useMemo(() => apiClient ?? getApiClient(), [apiClient]);

  const [user, setUser] = useState<UserProfile | null>(() => {
    const stored = authStorage.getUser();
    const token = authStorage.getAccessToken();
    return stored && token && isAdminRole(stored.role) ? stored : null;
  });
  const [checkingSession, setCheckingSession] = useState<boolean>(() => {
    return Boolean(authStorage.getAccessToken());
  });
  const [health, setHealth] = useState<HealthStatus | null>(null);

  const [route, setRoute] = useState<{ view: NavView; statusFilter: string }>(() => parseHash());
  const [pendingDetail, setPendingDetail] = useState<AdminAttendanceItem | null>(null);

  useEffect(() => {
    const onHashChange = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    let active = true;
    const token = authStorage.getAccessToken();
    if (!token) {
      setCheckingSession(false);
      return;
    }

    api
      .getMe()
      .then((profile) => {
        if (!active) return;
        if (!isAdminRole(profile.role)) {
          authStorage.clear();
          setUser(null);
        } else {
          setUser(profile);
        }
      })
      .catch(() => {
        if (!active) return;
        authStorage.clear();
        setUser(null);
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });

    return () => {
      active = false;
    };
  }, [api]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    api
      .getHealth()
      .then((h) => {
        if (active) setHealth(h);
      })
      .catch(() => {
        if (active) setHealth(null);
      });
    return () => {
      active = false;
    };
  }, [api, user]);

  const navigate = useCallback((view: NavView, statusFilter?: string) => {
    const nextHash = statusFilter ? `#${view}?status=${encodeURIComponent(statusFilter)}` : `#${view}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    setRoute({ view, statusFilter: statusFilter || '' });
  }, []);

  const handleSelectAttendanceFromSummary = useCallback(
    (item: AdminAttendanceItem) => {
      setPendingDetail(item);
      navigate('presensi');
    },
    [navigate],
  );

  const handleLogout = async () => {
    await api.logout();
    window.history.replaceState(null, '', '/login');
    setRoute(parseHash());
    setUser(null);
  };

  if (!isAdminRoute()) {
    return (
      <HomePage
        signedIn={!checkingSession && Boolean(user)}
        statusOptions={statusOptions}
      />
    );
  }

  if (checkingSession) {
    return (
      <div className="public-site site-session">
        <p role="status">Memverifikasi sesi administrator…</p>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen api={api} onAuthenticated={(profile) => {
      if (window.location.pathname.replace(/\/$/, '') === '/login') {
        window.history.replaceState(null, '', '/admin');
      }
      setUser(profile);
    }} />;
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <button type="button" className="brand" onClick={() => navigate('ringkasan')}>
          <span className="brand-icon">
            <BrandMark size={42} />
          </span>
          <span>
            <strong>ICLABS</strong>
            <small>Presensi asisten lab</small>
          </span>
        </button>

        <nav className="nav" aria-label="Navigasi admin">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={route.view === item.id ? 'page' : undefined}
              onClick={() => navigate(item.id)}
            >
              <Icon name={item.icon} />
              {item.label}
            </button>
          ))}
        </nav>

        <div className="account">
          <span className="avatar" aria-hidden="true">
            {getInitials(user.full_name)}
          </span>
          <div className="account-meta">
            <strong>{user.full_name}</strong>
            <small className="mono">{user.nim}</small>
          </div>
          <button
            type="button"
            className="logout-btn"
            aria-label="Keluar dari panel admin"
            title="Keluar"
            onClick={() => void handleLogout()}
          >
            <Icon name="logout" />
          </button>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <strong>Panel admin</strong>
          <div className="topbar-right">
            <a className="public-home-link" href="/">Beranda publik</a>
            {api.isMock ? (
              <span className="demo-tag">Data contoh</span>
            ) : health && health.status === 'ok' ? (
              <span className="demo-tag live">
                API aktif · <span className="mono">{health.instance_id}</span>
              </span>
            ) : (
              <span className="demo-tag degraded">API live</span>
            )}
          </div>
        </header>

        <main>
          {route.view === 'ringkasan' && (
            <RingkasanPage
              api={api}
              onNavigate={navigate}
              onSelectAttendance={handleSelectAttendanceFromSummary}
            />
          )}
          {route.view === 'presensi' && (
            <PresensiPage
              api={api}
              initialAttendance={pendingDetail}
              onClearInitialAttendance={() => setPendingDetail(null)}
            />
          )}
          {route.view === 'logbook' && (
            <LogbookPage api={api} initialStatus={route.statusFilter} />
          )}
          {route.view === 'asisten' && <AsistenPage api={api} />}
          {route.view === 'lab' && <LaboratoriumPage api={api} />}
        </main>
      </div>
    </div>
  );
};

export default App;
