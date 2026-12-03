import React, { useCallback, useEffect, useState } from 'react';
import type { AdminApiClient } from '../api/client';
import { Icon } from '../components/Icons';
import type { AdminAttendanceItem, AdminSummaryResponse, HealthStatus } from '../types/api';
import {
  attendanceStatusMeta,
  formatWitaDateHeader,
  formatWitaTime,
  getAvatarTone,
  getInitials,
} from '../utils/format';

interface RingkasanPageProps {
  api: AdminApiClient;
  onNavigate: (view: 'ringkasan' | 'presensi' | 'logbook' | 'asisten' | 'lab', filter?: string) => void;
  onSelectAttendance: (item: AdminAttendanceItem) => void;
}

export const RingkasanPage: React.FC<RingkasanPageProps> = ({
  api,
  onNavigate,
  onSelectAttendance,
}) => {
  const [summary, setSummary] = useState<AdminSummaryResponse | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, healthRes] = await Promise.all([
        api.getSummary(),
        api.getHealth().catch(() => null),
      ]);
      setSummary(sumRes);
      setHealth(healthRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat ringkasan presensi.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const maxLabCount = Math.max(
    1,
    ...(summary?.lab_activity.map((l) => l.session_count) ?? [1]),
  );

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Ringkasan presensi</h1>
          <p className="page-context">
            <Icon name="calendar" />
            {formatWitaDateHeader()}
          </p>
        </div>
        <div className="heading-actions">
          <button
            type="button"
            className="button"
            onClick={() => void load()}
            disabled={loading}
          >
            <Icon name="refresh" />
            Muat ulang
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => onNavigate('presensi')}
          >
            Lihat riwayat <Icon name="arrow" />
          </button>
        </div>
      </div>

      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}

      <section className="stats" aria-label="Ringkasan sesi hari ini">
        <div className="stat">
          <span className="stat-name">
            <Icon name="clock" />
            Sesi hari ini
          </span>
          <strong className="stat-value">{summary ? summary.stats.total_sessions : '—'}</strong>
          <span className="stat-note">
            Di {summary ? summary.stats.total_labs : '—'} laboratorium
          </span>
        </div>

        <div className="stat">
          <span className="stat-name">
            <Icon name="users" />
            Sedang di lab
          </span>
          <strong className="stat-value">{summary ? summary.stats.active_count : '—'}</strong>
          <span className="stat-note">Sudah scan masuk</span>
        </div>

        <div className="stat pending">
          <span className="stat-name">
            <Icon name="book" />
            Menunggu logbook
          </span>
          <strong className="stat-value">
            {summary ? summary.stats.pending_logbook_count : '—'}
          </strong>
          <span className="stat-note">Sudah scan pulang</span>
        </div>

        <div className="stat">
          <span className="stat-name">
            <Icon name="check" />
            Selesai
          </span>
          <strong className="stat-value">{summary ? summary.stats.completed_count : '—'}</strong>
          <span className="stat-note">Logbook dikonfirmasi</span>
        </div>
      </section>

      <div className="dashboard-grid">
        <section className="panel" aria-labelledby="recent-title">
          <div className="panel-header">
            <h2 id="recent-title">Presensi terbaru</h2>
            <button
              type="button"
              className="panel-link"
              onClick={() => onNavigate('presensi')}
            >
              Lihat semua <Icon name="arrow" />
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Daftar presensi terbaru</caption>
              <thead>
                <tr>
                  <th scope="col">Asisten</th>
                  <th scope="col" className="optional-column">
                    Laboratorium
                  </th>
                  <th scope="col" className="optional-column">
                    Masuk
                  </th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="sr-only">Detail</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {loading && !summary ? (
                  <tr>
                    <td className="empty" colSpan={5}>
                      Memuat data presensi...
                    </td>
                  </tr>
                ) : !summary || summary.recent_sessions.length === 0 ? (
                  <tr>
                    <td className="empty" colSpan={5}>
                      Belum ada sesi presensi tercatat hari ini.
                    </td>
                  </tr>
                ) : (
                  summary.recent_sessions.map((entry) => {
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
                        <td className="optional-column">{entry.lab_name || entry.lab_code || '—'}</td>
                        <td className="optional-column mono">
                          {formatWitaTime(entry.checked_in_at)}
                        </td>
                        <td>
                          <span className={`badge ${st.tone}`}>{st.label}</span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="row-action"
                            aria-label={`Lihat detail ${fullName}`}
                            onClick={() => onSelectAttendance(entry)}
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
          <div className="panel-footer">
            <span>
              {summary
                ? summary.recent_sessions.length <= summary.stats.total_sessions
                  ? `${summary.recent_sessions.length} dari ${summary.stats.total_sessions} sesi hari ini · Diurutkan berdasarkan waktu masuk`
                  : `${summary.recent_sessions.length} sesi terbaru (${summary.stats.total_sessions} hari ini) · Diurutkan berdasarkan waktu masuk`
                : 'Memuat ringkasan...'}
            </span>
          </div>
        </section>

        <aside className="side-panels">
          <section className="panel" aria-labelledby="lab-title">
            <div className="panel-header">
              <div>
                <h2 id="lab-title">Aktivitas per lab</h2>
                <p className="panel-subtitle">Jumlah sesi hari ini</p>
              </div>
            </div>
            <div className="lab-list">
              {summary && summary.lab_activity.length > 0 ? (
                summary.lab_activity.map((lab) => {
                  const pct = Math.round((100 * lab.session_count) / maxLabCount);
                  const isMax = lab.session_count > 0 && lab.session_count === maxLabCount;
                  return (
                    <div key={lab.lab_id}>
                      <div className="lab-line">
                        <span>{lab.lab_name}</span>
                        <strong className="mono">{lab.session_count}</strong>
                      </div>
                      <div className="track" aria-hidden="true">
                        <span
                          className={isMax ? 'highlight' : ''}
                          style={{ width: `${Math.max(pct, lab.session_count > 0 ? 8 : 0)}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              ) : (
                <p className="panel-subtitle">Belum ada aktivitas laboratorium.</p>
              )}
            </div>
          </section>

          <section className="panel" aria-labelledby="queue-title">
            <div className="panel-header">
              <div>
                <h2 id="queue-title">Logbook tertunda</h2>
                <p className="panel-subtitle">
                  {summary ? summary.stats.pending_logbook_count : 0} menunggu konfirmasi
                </p>
              </div>
            </div>
            <div className="queue">
              {summary && summary.pending_queue.length > 0 ? (
                summary.pending_queue.slice(0, 3).map((entry) => {
                  const fullName = entry.assistant?.full_name || entry.user_id;
                  return (
                    <button
                      key={entry.attendance_id}
                      type="button"
                      className="queue-item"
                      onClick={() => onSelectAttendance(entry)}
                    >
                      <span>
                        <strong>{fullName}</strong>
                        <span className="secondary">
                          {entry.lab_name || entry.lab_code} · Pulang{' '}
                          {formatWitaTime(entry.checkout_scanned_at)}
                        </span>
                      </span>
                      <Icon name="chevron" />
                    </button>
                  );
                })
              ) : (
                <p className="panel-subtitle" style={{ paddingBottom: 14 }}>
                  Tidak ada logbook tertunda saat ini.
                </p>
              )}
            </div>
            <button
              type="button"
              className="panel-link right-link"
              onClick={() => onNavigate('logbook', 'READY_REVIEW')}
            >
              Lihat antrean <Icon name="arrow" />
            </button>
          </section>

          <section className="panel" aria-labelledby="system-title">
            <div className="panel-header">
              <div>
                <h2 id="system-title">Status sistem</h2>
                <p className="panel-subtitle">Backend &amp; penyimpanan terdistribusi</p>
              </div>
              <Icon name="server" />
            </div>
            <div className="health-body">
              <div className="health-row">
                <span>Node API</span>
                <strong className="mono">
                  {health?.instance_id || summary?.system_status?.instance_id || '—'}
                </strong>
              </div>
              <div className="health-row">
                <span>MySQL Cluster</span>
                <span
                  className={`badge ${
                    (health?.db || summary?.system_status?.db_status) === 'ok' ? '' : 'pending'
                  }`}
                >
                  {(health?.db || summary?.system_status?.db_status) === 'ok'
                    ? 'Terhubung'
                    : 'Terdegradasi'}
                </span>
              </div>
              <div className="health-row">
                <span>MinIO Primary / Secondary</span>
                <span className="mono">
                  {health?.minio?.primary ?? summary?.system_status?.minio_primary ?? '—'} /{' '}
                  {health?.minio?.secondary ?? summary?.system_status?.minio_secondary ?? '—'}
                </span>
              </div>
              {summary?.system_status && (
                <div className="health-row">
                  <span>Antrean STT / Replikasi</span>
                  <strong className="mono">
                    {summary.system_status.queued_stt_jobs} /{' '}
                    {summary.system_status.queued_replication_jobs}
                  </strong>
                </div>
              )}
            </div>
          </section>
        </aside>
      </div>
    </>
  );
};
