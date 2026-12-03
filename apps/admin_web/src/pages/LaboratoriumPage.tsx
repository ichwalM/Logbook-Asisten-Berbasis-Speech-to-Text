import React, { useCallback, useEffect, useState } from 'react';
import type { AdminApiClient } from '../api/client';
import { Drawer } from '../components/Drawer';
import { Icon } from '../components/Icons';
import { QrPreview } from '../components/QrPreview';
import type { AccountStatus, LaboratoryDetail } from '../types/api';
import { formatWitaDateTime } from '../utils/format';

interface LaboratoriumPageProps {
  api: AdminApiClient;
}

export const LaboratoriumPage: React.FC<LaboratoriumPageProps> = ({ api }) => {
  const [labs, setLabs] = useState<LaboratoryDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [drawerMode, setDrawerMode] = useState<'create' | 'detail' | null>(null);
  const [selectedLab, setSelectedLab] = useState<LaboratoryDetail | null>(null);

  const [labCode, setLabCode] = useState('');
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [status, setStatus] = useState<AccountStatus>('ACTIVE');
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listLaboratories({ limit: 100 });
      setLabs(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar laboratorium.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setDrawerMode('create');
    setSelectedLab(null);
    setLabCode('');
    setName('');
    setRoom('');
    setStatus('ACTIVE');
    setFormError(null);
    setConfirmRotate(false);
  };

  const openDetail = (lab: LaboratoryDetail) => {
    setDrawerMode('detail');
    setSelectedLab(lab);
    setLabCode(lab.lab_code);
    setName(lab.name);
    setRoom(lab.room || '');
    setStatus(lab.status);
    setFormError(null);
    setConfirmRotate(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      if (drawerMode === 'create') {
        const created = await api.createLaboratory({
          lab_code: labCode.trim().toUpperCase(),
          name: name.trim(),
          room: room.trim() || undefined,
        });
        setNotice(`Laboratorium ${created.name} berhasil ditambahkan dengan QR v${created.qr_version}.`);
        await load();
        openDetail(created);
      } else if (drawerMode === 'detail' && selectedLab) {
        const updated = await api.updateLaboratory(selectedLab.lab_id, {
          name: name.trim(),
          room: room.trim(),
          status,
        });
        setSelectedLab(updated);
        setNotice(`Perubahan ${updated.name} berhasil disimpan.`);
        await load();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal menyimpan laboratorium.');
    } finally {
      setSaving(false);
    }
  };

  const handleRotateQr = async () => {
    if (!selectedLab) return;
    setRotating(true);
    setFormError(null);
    try {
      const rotated = await api.rotateLaboratoryQr(selectedLab.lab_id);
      setSelectedLab(rotated);
      setConfirmRotate(false);
      setNotice(
        `QR ${rotated.name} berhasil dirotasi ke versi v${rotated.qr_version}. QR lama langsung tidak berlaku.`,
      );
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal merotasi kode QR.');
    } finally {
      setRotating(false);
    }
  };

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Laboratorium &amp; QR</h1>
          <p className="page-context">{labs.length} laboratorium</p>
        </div>
        <button type="button" className="button primary" onClick={openCreate}>
          <Icon name="plus" />
          Tambah lab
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

      <section className="panel" aria-label="Daftar laboratorium dan QR">
        <div className="table-wrap">
          <table>
            <caption className="sr-only">Daftar laboratorium dan status QR</caption>
            <thead>
              <tr>
                <th scope="col">Laboratorium</th>
                <th scope="col">Kode lab</th>
                <th scope="col" className="optional-column">
                  Versi QR
                </th>
                <th scope="col">Status QR</th>
                <th scope="col">
                  <span className="sr-only">Detail</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td className="empty" colSpan={5}>
                    Memuat daftar laboratorium...
                  </td>
                </tr>
              ) : labs.length === 0 ? (
                <tr>
                  <td className="empty" colSpan={5}>
                    Belum ada laboratorium terdaftar.
                  </td>
                </tr>
              ) : (
                labs.map((lab) => (
                  <tr key={lab.lab_id}>
                    <td>
                      <strong>{lab.name}</strong>
                      <span className="secondary">{lab.room || 'Lokasi belum diatur'}</span>
                    </td>
                    <td className="mono">{lab.lab_code}</td>
                    <td className="optional-column mono">v{lab.qr_version}</td>
                    <td>
                      <span className={`badge ${lab.status === 'ACTIVE' ? '' : 'pending'}`}>
                        {lab.status === 'ACTIVE' ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="row-action"
                        aria-label={`Lihat detail dan QR ${lab.name}`}
                        onClick={() => openDetail(lab)}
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
        title={drawerMode === 'create' ? 'Tambah laboratorium' : selectedLab?.name || 'Detail lab'}
        onClose={() => setDrawerMode(null)}
      >
        {formError && (
          <div className="alert error" role="alert">
            {formError}
          </div>
        )}

        {drawerMode === 'detail' && selectedLab && (
          <>
            <div className="badge-row">
              <span className={`badge ${selectedLab.status === 'ACTIVE' ? '' : 'pending'}`}>
                {selectedLab.status === 'ACTIVE' ? 'QR aktif' : 'Lab nonaktif'}
              </span>
              <span className="source-pill">QR v{selectedLab.qr_version}</span>
            </div>

            <dl>
              <dt>Kode lab</dt>
              <dd className="mono">{selectedLab.lab_code}</dd>
              <dt>Lokasi</dt>
              <dd>{selectedLab.room || '—'}</dd>
              <dt>Rotasi terakhir</dt>
              <dd className="mono">{formatWitaDateTime(selectedLab.qr_rotated_at)}</dd>
            </dl>

            <section>
              <h3>Kode QR laboratorium</h3>
              <p style={{ fontSize: 12.5, color: 'var(--muted)', marginBottom: 12 }}>
                Pindai QR ini melalui aplikasi Flutter untuk mencatat scan masuk dan scan pulang.
              </p>

              <QrPreview
                payload={selectedLab.qr_payload}
                labName={selectedLab.name}
                labCode={selectedLab.lab_code}
              />

              <div style={{ marginTop: 14 }}>
                {!confirmRotate ? (
                  <button
                    type="button"
                    className="button small danger"
                    onClick={() => setConfirmRotate(true)}
                  >
                    <Icon name="refresh" />
                    Rotasi QR sekarang
                  </button>
                ) : (
                  <div className="alert error" style={{ marginBottom: 0 }}>
                    <p style={{ marginBottom: 10 }}>
                      Rotasi akan langsung menonaktifkan QR v{selectedLab.qr_version} dan membuat
                      token QR baru. Lanjutkan?
                    </p>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="button small primary"
                        disabled={rotating}
                        onClick={() => void handleRotateQr()}
                      >
                        {rotating ? 'Merotasi...' : 'Ya, rotasi QR'}
                      </button>
                      <button
                        type="button"
                        className="button small"
                        disabled={rotating}
                        onClick={() => setConfirmRotate(false)}
                      >
                        Batal
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </>
        )}

        <section style={drawerMode === 'create' ? { borderTop: 0, marginTop: 0, paddingTop: 0 } : undefined}>
          {drawerMode === 'detail' && <h3>Ubah data laboratorium</h3>}
          <form className="form-stack" onSubmit={(e) => void handleSave(e)}>
            {drawerMode === 'create' && (
              <div className="field">
                <label htmlFor="lab-code">Kode lab</label>
                <input
                  id="lab-code"
                  type="text"
                  placeholder="Contoh: LAB-AI"
                  value={labCode}
                  onChange={(e) => setLabCode(e.target.value)}
                  minLength={2}
                  maxLength={32}
                  required
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="lab-name">Nama laboratorium</label>
              <input
                id="lab-name"
                type="text"
                placeholder="Contoh: Lab Kecerdasan Buatan"
                value={name}
                onChange={(e) => setName(e.target.value)}
                minLength={2}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="lab-room">Ruangan / lokasi</label>
              <input
                id="lab-room"
                type="text"
                placeholder="Contoh: Ruang C.03"
                value={room}
                onChange={(e) => setRoom(e.target.value)}
              />
            </div>

            {drawerMode === 'detail' && (
              <div className="field">
                <label htmlFor="lab-status">Status laboratorium</label>
                <select
                  id="lab-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as AccountStatus)}
                >
                  <option value="ACTIVE">Aktif (ACTIVE)</option>
                  <option value="DISABLED">Nonaktif (DISABLED)</option>
                </select>
              </div>
            )}

            <div className="form-actions">
              <button type="button" className="button" onClick={() => setDrawerMode(null)}>
                Tutup
              </button>
              <button type="submit" className="button primary" disabled={saving}>
                {saving
                  ? 'Menyimpan...'
                  : drawerMode === 'create'
                    ? 'Buat laboratorium'
                    : 'Simpan perubahan'}
              </button>
            </div>
          </form>
        </section>
      </Drawer>
    </>
  );
};
