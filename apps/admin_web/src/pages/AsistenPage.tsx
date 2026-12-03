import React, { useCallback, useEffect, useState } from 'react';
import type { AdminApiClient } from '../api/client';
import { Drawer } from '../components/Drawer';
import { Icon } from '../components/Icons';
import type { AccountStatus, UserProfile, UserRole } from '../types/api';
import { getAvatarTone, getInitials } from '../utils/format';

interface AsistenPageProps {
  api: AdminApiClient;
}

export const AsistenPage: React.FC<AsistenPageProps> = ({ api }) => {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<UserRole | ''>('');
  const [statusFilter, setStatusFilter] = useState<AccountStatus | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [drawerMode, setDrawerMode] = useState<'create' | 'edit' | null>(null);
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [fullName, setFullName] = useState('');
  const [nim, setNim] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('ASSISTANT');
  const [status, setStatus] = useState<AccountStatus>('ACTIVE');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listUsers({
        search: search || undefined,
        role: roleFilter || undefined,
        status: statusFilter || undefined,
        limit: 100,
      });
      setUsers(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar akun asisten.');
    } finally {
      setLoading(false);
    }
  }, [api, search, roleFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setDrawerMode('create');
    setEditingUser(null);
    setFullName('');
    setNim('');
    setEmail('');
    setRole('ASSISTANT');
    setStatus('ACTIVE');
    setPassword('');
    setFormError(null);
  };

  const openEdit = (user: UserProfile) => {
    setDrawerMode('edit');
    setEditingUser(user);
    setFullName(user.full_name);
    setNim(user.nim);
    setEmail(user.email);
    setRole(user.role);
    setStatus(user.status);
    setPassword('');
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      if (drawerMode === 'create') {
        await api.createUser({
          full_name: fullName.trim(),
          nim: nim.trim(),
          email: email.trim(),
          role,
          password,
        });
        setNotice(`Akun ${fullName.trim()} berhasil ditambahkan.`);
      } else if (drawerMode === 'edit' && editingUser) {
        await api.updateUser(editingUser.user_id, {
          full_name: fullName.trim(),
          nim: nim.trim(),
          email: email.trim(),
          role,
          status,
          ...(password.trim() ? { password } : {}),
        });
        setNotice(`Perubahan akun ${fullName.trim()} berhasil disimpan.`);
      }
      setDrawerMode(null);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal menyimpan data akun.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Asisten</h1>
          <p className="page-context">{users.length} akun terdaftar</p>
        </div>
        <button type="button" className="button primary" onClick={openCreate}>
          <Icon name="plus" />
          Tambah akun
        </button>
      </div>

      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="alert success" role="status">
          {notice}
        </div>
      )}

      <section className="panel" aria-label="Daftar akun asisten">
        <form className="filters" onSubmit={(e) => e.preventDefault()}>
          <label className="grow">
            Cari akun
            <input
              type="search"
              placeholder="Nama, NIM, atau email"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <label>
            Peran
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value as UserRole | '')}
            >
              <option value="">Semua peran</option>
              <option value="ASSISTANT">Asisten</option>
              <option value="ADMIN">Admin</option>
            </select>
          </label>
          <label>
            Status
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as AccountStatus | '')}
            >
              <option value="">Semua status</option>
              <option value="ACTIVE">Aktif</option>
              <option value="DISABLED">Nonaktif</option>
            </select>
          </label>
        </form>

        <div className="table-wrap">
          <table>
            <caption className="sr-only">Daftar akun asisten</caption>
            <thead>
              <tr>
                <th scope="col">Asisten</th>
                <th scope="col" className="optional-column">
                  Email
                </th>
                <th scope="col" className="optional-column">
                  Peran
                </th>
                <th scope="col">Status akun</th>
                <th scope="col">
                  <span className="sr-only">Detail</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td className="empty" colSpan={5}>
                    Memuat data akun...
                  </td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td className="empty" colSpan={5}>
                    Tidak ada akun yang cocok.
                  </td>
                </tr>
              ) : (
                users.map((user) => (
                  <tr key={user.user_id}>
                    <td>
                      <div className="person">
                        <span
                          className="avatar"
                          data-tone={getAvatarTone(user.nim)}
                          aria-hidden="true"
                        >
                          {getInitials(user.full_name)}
                        </span>
                        <span>
                          <span className="person-name">{user.full_name}</span>
                          <span className="secondary mono">{user.nim}</span>
                        </span>
                      </div>
                    </td>
                    <td className="optional-column mono">{user.email}</td>
                    <td className="optional-column">
                      <span className="source-pill">
                        {user.role === 'ADMIN' ? 'Admin' : 'Asisten'}
                      </span>
                    </td>
                    <td>
                      <span className={`badge ${user.status === 'ACTIVE' ? '' : 'pending'}`}>
                        {user.status === 'ACTIVE' ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="row-action"
                        aria-label={`Kelola akun ${user.full_name}`}
                        onClick={() => openEdit(user)}
                      >
                        <Icon name="chevron" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <Drawer
        open={drawerMode !== null}
        title={drawerMode === 'create' ? 'Tambah akun baru' : editingUser?.full_name || 'Ubah akun'}
        onClose={() => setDrawerMode(null)}
      >
        {formError && (
          <div className="alert error" role="alert">
            {formError}
          </div>
        )}

        <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
          <div className="field">
            <label htmlFor="user-name">Nama lengkap</label>
            <input
              id="user-name"
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              minLength={2}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="user-nim">NIM / Kode akun</label>
            <input
              id="user-nim"
              type="text"
              value={nim}
              onChange={(e) => setNim(e.target.value)}
              minLength={3}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="user-email">Email</label>
            <input
              id="user-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="user-role">Peran</label>
            <select
              id="user-role"
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
            >
              <option value="ASSISTANT">Asisten laboratorium (ASSISTANT)</option>
              <option value="ADMIN">Administrator (ADMIN)</option>
            </select>
          </div>

          {drawerMode === 'edit' && (
            <div className="field">
              <label htmlFor="user-status">Status akun</label>
              <select
                id="user-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as AccountStatus)}
              >
                <option value="ACTIVE">Aktif (ACTIVE)</option>
                <option value="DISABLED">Nonaktif (DISABLED)</option>
              </select>
            </div>
          )}

          <div className="field">
            <label htmlFor="user-password">
              {drawerMode === 'create' ? 'Kata sandi awal' : 'Kata sandi baru (opsional)'}
            </label>
            <input
              id="user-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={drawerMode === 'create' ? 8 : undefined}
              placeholder={drawerMode === 'create' ? 'Minimal 8 karakter' : 'Kosongkan jika tidak diubah'}
              required={drawerMode === 'create'}
            />
          </div>

          <div className="form-actions">
            <button type="button" className="button" onClick={() => setDrawerMode(null)}>
              Batal
            </button>
            <button type="submit" className="button primary" disabled={saving}>
              {saving ? 'Menyimpan...' : drawerMode === 'create' ? 'Buat akun' : 'Simpan perubahan'}
            </button>
          </div>
        </form>
      </Drawer>
    </>
  );
};
