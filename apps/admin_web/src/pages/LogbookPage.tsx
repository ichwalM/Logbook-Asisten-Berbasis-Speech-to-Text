import React, { useCallback, useEffect, useState } from 'react';
import type { AdminApiClient } from '../api/client';
import { Drawer } from '../components/Drawer';
import { Icon } from '../components/Icons';
import { PrivateAudioPlayer } from '../components/PrivateAudioPlayer';
import type {
  AdminLogbookItem,
  LaboratoryDetail,
  LogbookSource,
  LogbookStatus,
  PaginationMeta,
} from '../types/api';
import {
  formatWitaDateHeader,
  formatWitaDateTime,
  formatWitaTime,
  getAvatarTone,
  getInitials,
  logbookSourceMeta,
  logbookStatusMeta,
} from '../utils/format';

interface LogbookPageProps {
  api: AdminApiClient;
  initialStatus?: string;
}

export const LogbookPage: React.FC<LogbookPageProps> = ({ api, initialStatus = '' }) => {
  const [items, setItems] = useState<AdminLogbookItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    total_items: 0,
    total_pages: 1,
  });
  const [labs, setLabs] = useState<LaboratoryDetail[]>([]);
  const [search, setSearch] = useState('');
  const [labCode, setLabCode] = useState('');
  const [status, setStatus] = useState<LogbookStatus | ''>(
    (initialStatus as LogbookStatus | '') || '',
  );
  const [source, setSource] = useState<LogbookSource | ''>('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<AdminLogbookItem | null>(null);

  useEffect(() => {
    setStatus((initialStatus as LogbookStatus | '') || '');
  }, [initialStatus]);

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
      const res = await api.listLogbooks({
        search: search || undefined,
        lab_code: labCode || undefined,
        status: status || undefined,
        source: source || undefined,
        page,
        limit: 20,
      });
      setItems(res.items);
      setPagination(res.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar logbook.');
    } finally {
      setLoading(false);
    }
  }, [api, search, labCode, status, source, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openDetail = async (item: AdminLogbookItem) => {
    setSelected(item);
    try {
      const full = await api.getLogbookDetail(item.logbook_id);
      setSelected(full);
    } catch {
      // Keep list item visible
    }
  };

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Logbook</h1>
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

      <section className="panel" aria-label="Daftar logbook">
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
            Status logbook
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as LogbookStatus | '');
                setPage(1);
              }}
            >
              <option value="">Semua status</option>
              <option value="DRAFT">Menunggu audio</option>
              <option value="PROCESSING">Memproses AI</option>
              <option value="READY_REVIEW">Siap ditinjau</option>
              <option value="MANUAL_REVIEW">Input manual</option>
              <option value="CONFIRMED">Terkonfirmasi</option>
            </select>
          </label>
          <label>
            Sumber
            <select
              value={source}
              onChange={(e) => {
                setSource(e.target.value as LogbookSource | '');
                setPage(1);
              }}
            >
              <option value="">Semua sumber</option>
              <option value="AI_REVIEWED">AI · Ditinjau</option>
              <option value="MANUAL_FALLBACK">Fallback Manual</option>
            </select>
          </label>
        </form>

        <div className="table-wrap">
          <table>
            <caption className="sr-only">Daftar logbook</caption>
            <thead>
              <tr>
                <th scope="col">Asisten</th>
                <th scope="col" className="optional-column">
                  Laboratorium
                </th>
                <th scope="col" className="optional-column">
                  Pulang
                </th>
                <th scope="col" className="optional-column">
                  Sumber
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
                  <td className="empty" colSpan={6}>
                    Memuat daftar logbook...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td className="empty" colSpan={6}>
                    Tidak ada logbook yang cocok.
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const st = logbookStatusMeta(item.status);
                  const src = logbookSourceMeta(item.source);
                  const fullName = item.assistant?.full_name || item.attendance_id;
                  const nim = item.assistant?.nim || '—';
                  return (
                    <tr key={item.logbook_id}>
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
                        {item.lab?.lab_name || item.lab?.lab_code || '—'}
                        {item.has_audio && (
                          <span className="secondary">Audio privat tersedia</span>
                        )}
                      </td>
                      <td className="optional-column mono">
                        {formatWitaTime(
                          item.attendance?.checkout_scanned_at || item.confirmed_at,
                        )}
                      </td>
                      <td className="optional-column">
                        <span className={`source-pill ${src.kind}`}>{src.label}</span>
                      </td>
                      <td>
                        <span className={`badge ${st.tone}`}>{st.label}</span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="row-action"
                          aria-label={`Lihat detail logbook ${fullName}`}
                          onClick={() => void openDetail(item)}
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
            Menampilkan {items.length} dari {pagination.total_items} logbook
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
        title={selected?.assistant?.full_name || 'Detail logbook'}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <>
            <div className="badge-row">
              <span className={`badge ${logbookStatusMeta(selected.status).tone}`}>
                {logbookStatusMeta(selected.status).label}
              </span>
              <span className={`source-pill ${logbookSourceMeta(selected.source).kind}`}>
                {logbookSourceMeta(selected.source).label}
              </span>
            </div>

            <dl>
              <dt>NIM</dt>
              <dd className="mono">{selected.assistant?.nim || '—'}</dd>
              <dt>Laboratorium</dt>
              <dd>{selected.lab?.lab_name || selected.lab?.lab_code || '—'}</dd>
              <dt>Scan pulang</dt>
              <dd className="mono">
                {formatWitaDateTime(selected.attendance?.checkout_scanned_at)}
              </dd>
              <dt>Konfirmasi</dt>
              <dd className="mono">{formatWitaDateTime(selected.confirmed_at)}</dd>
              <dt>Provider STT / AI</dt>
              <dd className="mono">
                {selected.stt_provider || '—'} / {selected.formatter_provider || '—'}
              </dd>
              <dt>Penyimpanan audio</dt>
              <dd className="mono">
                {selected.has_audio
                  ? `${selected.audio_primary_node || 'minio-1'} · ${
                      selected.replicated_to_secondary ? 'Tereplikasi' : 'Menunggu replikasi'
                    }`
                  : 'Tanpa audio'}
              </dd>
            </dl>

            <section>
              <h3>Isi logbook {selected.final_text ? '(Terkonfirmasi)' : '(Draf AI)'}</h3>
              {selected.final_text ? (
                <div className="logbook-box">{selected.final_text}</div>
              ) : selected.ai_formatted_text ? (
                <div className="logbook-box">{selected.ai_formatted_text}</div>
              ) : (
                <p>Belum ada teks logbook yang tersimpan.</p>
              )}

              {selected.final_text &&
                selected.ai_formatted_text &&
                selected.final_text !== selected.ai_formatted_text && (
                  <div style={{ marginTop: 14 }}>
                    <strong style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                      Draf AI sebelum disunting
                    </strong>
                    <div className="logbook-box">{selected.ai_formatted_text}</div>
                  </div>
                )}
            </section>

            <section>
              <h3>Transkrip mentah (STT)</h3>
              {selected.raw_transcript ? (
                <div className="transcript-box">{selected.raw_transcript}</div>
              ) : (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>
                  {selected.source === 'MANUAL_FALLBACK'
                    ? 'Tidak ada transkrip STT — asisten menggunakan input manual.'
                    : 'Transkrip mentah belum tersedia.'}
                </p>
              )}
            </section>

            <section>
              <h3>Rekaman suara privat</h3>
              {selected.has_audio ? (
                <>
                  <PrivateAudioPlayer
                    api={api}
                    logbookId={selected.logbook_id}
                    contentType={selected.audio_content_type}
                    sizeBytes={selected.audio_size_bytes}
                  />
                  {selected.audio_sha256 && (
                    <p
                      className="mono"
                      style={{
                        fontSize: 11,
                        color: 'var(--muted)',
                        marginTop: 8,
                        wordBreak: 'break-all',
                      }}
                    >
                      SHA-256: {selected.audio_sha256}
                    </p>
                  )}
                </>
              ) : (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>
                  Tidak ada berkas audio pada logbook ini.
                </p>
              )}
            </section>
          </>
        )}
      </Drawer>
    </>
  );
};
