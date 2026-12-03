import React, { useCallback, useEffect, useState } from 'react';
import type { AdminApiClient } from '../api/client';
import { Drawer } from '../components/Drawer';
import { Icon } from '../components/Icons';
import { PrivateAudioPlayer } from '../components/PrivateAudioPlayer';
import type {
  AdminAttendanceDetail,
  AdminAttendanceItem,
  AttendanceStatus,
  LaboratoryDetail,
  PaginationMeta,
} from '../types/api';
import {
  attendanceStatusMeta,
  formatWitaDateHeader,
  formatWitaDateTime,
  formatWitaTime,
  getAvatarTone,
  getInitials,
  logbookSourceMeta,
  logbookStatusMeta,
} from '../utils/format';

interface PresensiPageProps {
  api: AdminApiClient;
  initialAttendance?: AdminAttendanceItem | null;
  onClearInitialAttendance?: () => void;
}

export const PresensiPage: React.FC<PresensiPageProps> = ({
  api,
  initialAttendance,
  onClearInitialAttendance,
}) => {
  const [items, setItems] = useState<AdminAttendanceItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    total_items: 0,
    total_pages: 1,
  });
  const [labs, setLabs] = useState<LaboratoryDetail[]>([]);
  const [search, setSearch] = useState('');
  const [labCode, setLabCode] = useState('');
  const [status, setStatus] = useState<AttendanceStatus | ''>('');
  const [date, setDate] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<AdminAttendanceDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);
  const [voidFeedback, setVoidFeedback] = useState<string | null>(null);

  useEffect(() => {
    void api
      .listLaboratories({ limit: 100 })
      .then((res) => setLabs(res.items))
      .catch(() => {});
  }, [api]);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listAttendance({
        search: search || undefined,
        lab_code: labCode || undefined,
        status: status || undefined,
        date: date || undefined,
        page,
        limit: 20,
      });
      setItems(res.items);
      setPagination(res.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat presensi.');
    } finally {
      setLoading(false);
    }
  }, [api, search, labCode, status, date, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openDetail = useCallback(
    async (item: AdminAttendanceItem) => {
      setSelected(item);
      setVoidReason('');
      setVoidFeedback(null);
      setDetailLoading(true);
      try {
        const full = await api.getAttendanceDetail(item.attendance_id);
        setSelected(full);
      } catch {
        // Keep summary fields visible if detail fetch fails
      } finally {
        setDetailLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (initialAttendance) {
      void openDetail(initialAttendance);
      onClearInitialAttendance?.();
    }
  }, [initialAttendance, openDetail, onClearInitialAttendance]);

  const handleVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || voidReason.trim().length < 3) return;
    setVoiding(true);
    setVoidFeedback(null);
    try {
      await api.voidAttendance(selected.attendance_id, voidReason.trim());
      setVoidFeedback('Sesi presensi berhasil dibatalkan (VOIDED).');
      await loadList();
      const refreshed = await api.getAttendanceDetail(selected.attendance_id);
      setSelected(refreshed);
    } catch (err) {
      setVoidFeedback(err instanceof Error ? err.message : 'Gagal membatalkan sesi.');
    } finally {
      setVoiding(false);
    }
  };

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Riwayat presensi</h1>
          <p className="page-context">
            <Icon name="calendar" />
            {formatWitaDateHeader()}
          </p>
        </div>
        <button type="button" className="button" onClick={() => void loadList()} disabled={loading}>
          <Icon name="refresh" />
          Muat ulang
        </button>
      </div>

      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}

      <section className="panel" aria-label="Daftar presensi">
        <form className="filters" onSubmit={(e) => e.preventDefault()}>
          <label className="grow">
            Asisten
            <input
              type="search"
              placeholder="Cari nama atau NIM"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            Laboratorium
            <select
              value={labCode}
              onChange={(e) => {
                setLabCode(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Semua lab</option>
              {labs.map((lab) => (
                <option key={lab.lab_id} value={lab.lab_code}>
                  {lab.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as AttendanceStatus | '');
                setPage(1);
              }}
            >
              <option value="">Semua status</option>
              <option value="CHECKED_IN">Sedang di lab</option>
              <option value="PENDING_LOGBOOK">Menunggu logbook</option>
              <option value="COMPLETED">Selesai</option>
              <option value="VOIDED">Dibatalkan</option>
            </select>
          </label>
          <label>
            Tanggal (WITA)
            <input
              type="date"
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setPage(1);
              }}
            />
          </label>
        </form>

        <div className="table-wrap">
          <table>
            <caption className="sr-only">Daftar presensi</caption>
            <thead>
              <tr>
                <th scope="col">Asisten</th>
                <th scope="col" className="optional-column">
                  Laboratorium
                </th>
                <th scope="col" className="optional-column">
                  Masuk
                </th>
                <th scope="col" className="optional-column">
                  Scan pulang
                </th>
                <th scope="col" className="optional-column">
                  Konfirmasi
                </th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Detail</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td className="empty" colSpan={7}>
                    Memuat data presensi...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td className="empty" colSpan={7}>
                    Tidak ada sesi presensi yang cocok.
                  </td>
                </tr>
              ) : (
                items.map((entry) => {
                  const st = attendanceStatusMeta(entry.status);
                  const fullName = entry.assistant?.full_name || entry.user_id;
                  const nim = entry.assistant?.nim || '—';
                  return (
                    <tr key={entry.attendance_id}>
                      <td>
                        <div className="person">
                          <span
                            className="avatar"
                            data-tone={getAvatarTone(nim)}
                            aria-hidden="true"
                          >
                            {getInitials(fullName)}
                          </span>
                          <span>
                            <span className="person-name">{fullName}</span>
                            <span className="secondary mono">{nim}</span>
                          </span>
                        </div>
                      </td>
                      <td className="optional-column">
                        {entry.lab_name || entry.lab_code || '—'}
                        {entry.room && <span className="secondary">{entry.room}</span>}
                      </td>
                      <td className="optional-column mono">
                        {formatWitaTime(entry.checked_in_at)}
                      </td>
                      <td className="optional-column mono">
                        {formatWitaTime(entry.checkout_scanned_at)}
                      </td>
                      <td className="optional-column mono">
                        {formatWitaTime(entry.completed_at)}
                      </td>
                      <td>
                        <span className={`badge ${st.tone}`}>{st.label}</span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="row-action"
                          aria-label={`Lihat detail ${fullName}`}
                          onClick={() => void openDetail(entry)}
                        >
                          <Icon name="chevron" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="panel-footer" role="status">
          <span>
            Menampilkan {items.length} dari {pagination.total_items} sesi presensi
          </span>
          <div className="pagination">
            <button
              type="button"
              className="button small"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Sebelumnya
            </button>
            <span className="mono">
              Hal {pagination.page} / {pagination.total_pages}
            </span>
            <button
              type="button"
              className="button small"
              disabled={page >= pagination.total_pages}
              onClick={() => setPage((p) => p + 1)}
            >
              Berikutnya
            </button>
          </div>
        </div>
      </section>

      <Drawer
        open={selected !== null}
        title={selected?.assistant?.full_name || 'Detail presensi'}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <>
            <div className="badge-row">
              <span className={`badge ${attendanceStatusMeta(selected.status).tone}`}>
                {attendanceStatusMeta(selected.status).label}
              </span>
              {selected.logbook?.source && (
                <span className={`source-pill ${logbookSourceMeta(selected.logbook.source).kind}`}>
                  {logbookSourceMeta(selected.logbook.source).label}
                </span>
              )}
            </div>

            <dl>
              <dt>NIM</dt>
              <dd className="mono">{selected.assistant?.nim || '—'}</dd>
              <dt>Laboratorium</dt>
              <dd>
                {selected.lab_name || selected.lab_code}{' '}
                {selected.room ? `(${selected.room})` : ''}
              </dd>
              <dt>Tanggal bisnis</dt>
              <dd className="mono">{selected.business_date}</dd>
              <dt>Scan masuk</dt>
              <dd className="mono">{formatWitaDateTime(selected.checked_in_at)}</dd>
              <dt>Scan pulang</dt>
              <dd className="mono">{formatWitaDateTime(selected.checkout_scanned_at)}</dd>
              <dt>Konfirmasi selesai</dt>
              <dd className="mono">
                {formatWitaDateTime(selected.completed_at || selected.logbook?.confirmed_at)}
              </dd>
            </dl>

            <section>
              <h3>Logbook</h3>
              {detailLoading ? (
                <p>Memuat detail logbook...</p>
              ) : !selected.logbook ? (
                <p>Sesi masih berlangsung — belum ada logbook.</p>
              ) : (
                <div className="form-stack">
                  <div className="badge-row" style={{ marginBottom: 0 }}>
                    <span className={`badge ${logbookStatusMeta(selected.logbook.status).tone}`}>
                      {logbookStatusMeta(selected.logbook.status).label}
                    </span>
                  </div>

                  {selected.logbook.final_text || selected.logbook.ai_formatted_text ? (
                    <div>
                      <strong style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                        {selected.logbook.final_text
                          ? 'Isi logbook terkonfirmasi'
                          : 'Draf AI terstruktur'}
                      </strong>
                      <div className="logbook-box">
                        {selected.logbook.final_text || selected.logbook.ai_formatted_text}
                      </div>
                    </div>
                  ) : (
                    <p>Asisten sudah scan pulang dan masih perlu melengkapi logbook.</p>
                  )}

                  {selected.logbook.raw_transcript && (
                    <div>
                      <strong style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                        Transkrip mentah (STT)
                      </strong>
                      <div className="transcript-box">{selected.logbook.raw_transcript}</div>
                    </div>
                  )}

                  {selected.logbook.has_audio && (
                    <PrivateAudioPlayer
                      api={api}
                      logbookId={selected.logbook.logbook_id}
                      contentType={selected.logbook.audio_content_type}
                      sizeBytes={selected.logbook.audio_size_bytes}
                    />
                  )}
                </div>
              )}
            </section>

            {selected.audit_logs && selected.audit_logs.length > 0 && (
              <section>
                <h3>Jejak audit</h3>
                <dl>
                  {selected.audit_logs.map((log) => (
                    <React.Fragment key={log.audit_id}>
                      <dt className="mono">{formatWitaTime(log.created_at)}</dt>
                      <dd className="mono">{log.event_type}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              </section>
            )}

            {(selected.status === 'CHECKED_IN' || selected.status === 'PENDING_LOGBOOK') && (
              <section>
                <h3>Batalkan sesi (Void)</h3>
                {voidFeedback && <div className="alert success">{voidFeedback}</div>}
                <form className="form-stack" onSubmit={(e) => void handleVoid(e)}>
                  <div className="field">
                    <label htmlFor="void-reason">Alasan pembatalan</label>
                    <input
                      id="void-reason"
                      type="text"
                      placeholder="Contoh: Salah scan ruang lab"
                      value={voidReason}
                      onChange={(e) => setVoidReason(e.target.value)}
                      minLength={3}
                      required
                    />
                  </div>
                  <div>
                    <button
                      type="submit"
                      className="button small danger"
                      disabled={voiding || voidReason.trim().length < 3}
                    >
                      {voiding ? 'Memproses...' : 'Batalkan sesi presensi'}
                    </button>
                  </div>
                </form>
              </section>
            )}
          </>
        )}
      </Drawer>
    </>
  );
};
