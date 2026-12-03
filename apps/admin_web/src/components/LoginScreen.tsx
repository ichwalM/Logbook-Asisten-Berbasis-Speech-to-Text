import React, { useState } from 'react';
import type { AdminApiClient } from '../api/client';
import type { UserProfile } from '../types/api';
import { isAdminRole } from '../utils/format';
import { BrandMark } from './BrandMark';
import { Icon } from './Icons';
import { SiteHeader } from './SiteHeader';

interface LoginScreenProps {
  api: AdminApiClient;
  onAuthenticated: (user: UserProfile) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ api, onAuthenticated }) => {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!login.trim() || !password) {
      setError('Email atau NIM serta kata sandi wajib diisi.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await api.login(login.trim(), password);
      if (!isAdminRole(res.user.role)) {
        await api.logout();
        setError('Akses ditolak: akun asisten tidak dapat masuk ke dashboard admin.');
        return;
      }
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke dashboard admin.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="public-site public-login">
      <SiteHeader />
      <main className="site-width site-login-layout">
        <div className="site-login-intro">
          <BrandMark size={64} className="site-login-mark" />
          <h1>Panel<br /><span>administrator</span></h1>
          <p>Kelola presensi, logbook, dan QR laboratorium ICLABS.</p>
        </div>
        <section className="site-login-card" aria-labelledby="login-title">
          <h2 id="login-title">Masuk ke panel admin</h2>

          {error && (
            <div className="site-login-error" role="alert">
              {error}
            </div>
          )}

          <form className="site-login-form" onSubmit={(e) => void handleSubmit(e)}>
            <div className="site-login-field">
              <label htmlFor="admin-login">Email atau NIM</label>
              <input
                id="admin-login"
                type="text"
                autoComplete="username"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                disabled={submitting}
                required
              />
            </div>

            <div className="site-login-field">
              <label htmlFor="admin-password">Kata sandi</label>
              <input
                id="admin-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                required
              />
            </div>

            <button type="submit" className="site-action site-action-primary" disabled={submitting}>
              {submitting ? 'Memeriksa kredensial...' : 'Masuk ke panel admin'}
              {!submitting && <Icon name="arrow" />}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
};
