import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from '../components/Icons';
import { SiteHeader } from '../components/SiteHeader';
import { StatusPill } from '../components/StatusPill';
import { TopologyMap } from '../components/TopologyMap';
import { useLiveStatus, type UseLiveStatusOptions } from '../hooks/useLiveStatus';
import {
  formatWitaClockSeconds,
  formatWitaTimestampFull,
  STATUS_TEXT_LABEL,
} from '../utils/statusSummary';
import {
  COMPONENTS_BY_ID,
  UNMONITORED_HOST_IDS,
  type ComponentCategory,
  type ComponentId,
} from './stagingTopology';

interface HomePageProps {
  signedIn?: boolean;
  statusOptions?: UseLiveStatusOptions;
}

type InventoryFilter = 'all' | 'issues' | ComponentCategory;

const INVENTORY_FILTERS: Array<{ id: InventoryFilter; label: string }> = [
  { id: 'all', label: 'Semua (26)' },
  { id: 'issues', label: 'Bermasalah' },
  { id: 'host', label: 'Host' },
  { id: 'akses', label: 'Akses' },
  { id: 'aplikasi', label: 'Aplikasi' },
  { id: 'data', label: 'Data' },
  { id: 'pemantauan', label: 'Pemantauan' },
];

const PLATFORM_PILLARS: Array<{
  icon: IconName;
  eyebrow: string;
  title: string;
  desc: string;
}> = [
  {
    icon: 'qr',
    eyebrow: 'PRESENSI',
    title: 'Presensi QR & Idempotency',
    desc: 'Rotasi QR berkala per laboratorium dengan kunci idempotensi anti-duplikasi pada koneksi seluler.',
  },
  {
    icon: 'audio',
    eyebrow: 'AI LOGBOOK',
    title: 'Logbook Suara AI 9Router',
    desc: 'Transkripsi audio M4A & pemformatan otomatis via dual-router A → B sebelum konfirmasi asisten.',
  },
  {
    icon: 'database',
    eyebrow: 'BASIS DATA',
    title: 'MySQL 8 InnoDB Cluster HA',
    desc: 'Tiga node kuorum lintas VM dengan MySQL Router baca-tulis terisolasi di jaringan privat Tailscale.',
  },
  {
    icon: 'server',
    eyebrow: 'INFRASTRUKTUR',
    title: 'Dual MinIO SHA-256 & Dual Ingress',
    desc: 'Audio privat bereplikasi asinkron di balik dual Cloudflare Tunnel dan failover Caddy otomatis.',
  },
];

const HEALTH_STRIP_IDS: Array<{ id: ComponentId; label: string }> = [
  { id: 'vm-master', label: 'VM_MASTER' },
  { id: 'vm1', label: 'VM1' },
  { id: 'vm2', label: 'VM2' },
  { id: 'router-a', label: '9Router A' },
  { id: 'router-b', label: '9Router B' },
];

export const HomePage: React.FC<HomePageProps> = ({ signedIn = false, statusOptions }) => {
  const { snapshot, summary, isStale, staleReason, consecutiveFailures, isRefreshing, refreshNow } =
    useLiveStatus(statusOptions);
  const [selectedId, setSelectedId] = useState<ComponentId | null>(null);
  const [inventoryFilter, setInventoryFilter] = useState<InventoryFilter>('all');
  const mainRef = useRef<HTMLElement | null>(null);

  // Progressive scroll-reveal via IntersectionObserver (keeps elements visible by default when IO unavailable or reduced motion)
  useEffect(() => {
    const root = mainRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const targets = Array.from(root.querySelectorAll<HTMLElement>('.reveal-section'));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.setAttribute('data-revealed', 'true');
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.05, rootMargin: '0px 0px -24px 0px' },
    );

    for (const el of targets) {
      el.setAttribute('data-revealed', 'true');
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, []);

  const issueCount =
    summary.counts.down + summary.counts.degraded + summary.counts.unknown;

  const inventoryRows = useMemo(() => {
    return summary.sortedAll.filter((entry) => {
      if (inventoryFilter === 'all') return true;
      if (inventoryFilter === 'issues') {
        return (
          entry.status === 'DOWN' ||
          entry.status === 'DEGRADED' ||
          entry.status === 'UNKNOWN'
        );
      }
      return entry.meta.category === inventoryFilter;
    });
  }, [inventoryFilter, summary.sortedAll]);

  const handleSelectComponent = (id: ComponentId) => {
    setSelectedId((current) => (current === id ? null : id));
  };

  return (
    <div className="public-site">
      <SiteHeader home signedIn={signedIn} />

      <main ref={mainRef} className="site-width ops-main">
        {/* SECTION 1: Official Platform Home (#beranda) */}
        <section
          id="beranda"
          className="home-section"
          aria-labelledby="platform-hero-heading"
        >
          <div className="home-hero-grid">
            {/* Left Column: Official Platform Identity & CTAs */}
            <div className="home-hero-copy">
              <a
                href="#arsitektur"
                className="home-live-pill hero-reveal-1"
                data-tone={isStale ? 'degraded' : summary.overallTone}
              >
                <span className="live-dot-wrap" aria-hidden="true">
                  <span className="live-dot-halo" />
                  <span className="live-dot-core" />
                </span>
                <span className="home-live-pill-text">
                  {isStale ? 'Kedaluwarsa · ' : ''}
                  {summary.overallHeadline}
                </span>
                <Icon name="arrow" />
              </a>

              <h1 id="platform-hero-heading" className="home-hero-title hero-reveal-2">
                Platform Presensi Asisten &amp; Logbook AI <span>ICLABS</span>
              </h1>

              <p className="home-hero-lead hero-reveal-3">
                Sistem presensi laboratorium terdistribusi dengan validasi QR, logbook suara AI
                dual-router, dan pemantauan infrastruktur 5 VM secara real-time.
              </p>

              <div className="home-hero-actions hero-reveal-3">
                <a className="site-action site-action-primary" href="#arsitektur">
                  Lihat Peta Arsitektur <Icon name="arrow" />
                </a>
                <a
                  className="site-action site-action-subtle"
                  href={signedIn ? '/admin' : '/login'}
                >
                  {signedIn ? 'Buka Panel Admin' : 'Masuk Panel Admin'}
                </a>
              </div>
            </div>

            {/* Right Column: Live Telemetry & Platform Status Card */}
            <div
              id="ringkasan-status"
              className="ops-summary hero-reveal-2"
              data-tone={summary.overallTone}
              data-stale={isStale ? 'true' : 'false'}
              aria-labelledby="status-summary-heading"
            >
              <div className="ops-summary-head">
                <div className="ops-eyebrow-row">
                  <span className="ops-eyebrow">TELEMETRI LANGSUNG · STAGING</span>
                  {isStale && (
                    <span className="status-pill status-pill-stale">
                      <span className="status-pill-mark" aria-hidden="true" />
                      Kedaluwarsa
                    </span>
                  )}
                </div>
                <h2 id="status-summary-heading" className="ops-card-headline">
                  {summary.overallHeadline}
                </h2>
                <p className="ops-summary-desc">{summary.overallDescription}</p>
              </div>

              <dl className="ops-metric-rail" aria-label="Ringkasan jumlah status komponen">
                <div>
                  <dt>Normal</dt>
                  <dd className="mono" data-tone="UP">
                    {summary.counts.up}
                    <small>/{summary.counts.monitoredTotal}</small>
                  </dd>
                </div>
                <div>
                  <dt>Terganggu</dt>
                  <dd className="mono" data-tone={summary.counts.degraded > 0 ? 'DEGRADED' : 'muted'}>
                    {summary.counts.degraded}
                  </dd>
                </div>
                <div>
                  <dt>Down</dt>
                  <dd className="mono" data-tone={summary.counts.down > 0 ? 'DOWN' : 'muted'}>
                    {summary.counts.down}
                  </dd>
                </div>
                <div>
                  <dt>Tdk diketahui</dt>
                  <dd className="mono" data-tone={summary.counts.unknown > 0 ? 'UNKNOWN' : 'muted'}>
                    {summary.counts.unknown}
                  </dd>
                </div>
                <div>
                  <dt>Tdk dipantau</dt>
                  <dd className="mono" data-tone="UNMONITORED">
                    {summary.counts.unmonitored}
                  </dd>
                </div>
              </dl>

              {/* Compact 3-VM + 9Router Live Health Strip */}
              <div className="home-cluster-strip" aria-label="Ringkasan kesehatan cluster">
                {HEALTH_STRIP_IDS.map((item) => {
                  const st = summary.byId[item.id]?.status ?? 'UNKNOWN';
                  return (
                    <a
                      key={item.id}
                      href="#arsitektur"
                      className="home-cluster-chip"
                      data-status={st}
                      onClick={() => setSelectedId(item.id)}
                    >
                      <span className="home-cluster-dot" aria-hidden="true" />
                      <span className="mono">{item.label}</span>
                      <span className="sr-only"> — {STATUS_TEXT_LABEL[st]}</span>
                    </a>
                  );
                })}
              </div>

              <div className="ops-card-footer">
                <div className="ops-timestamp-block">
                  <span className="ops-meta-label">Pemeriksaan terakhir</span>
                  <strong className="mono">
                    {snapshot ? formatWitaTimestampFull(snapshot.updatedAt) : 'Belum diketahui'}
                  </strong>
                  <span className="ops-meta-sub">Polling 10 dtk · WITA (UTC+8)</span>
                </div>
                <button
                  type="button"
                  className="site-action site-action-subtle"
                  onClick={() => void refreshNow()}
                  disabled={isRefreshing}
                >
                  <Icon name="refresh" />
                  {isRefreshing ? 'Memeriksa…' : 'Periksa'}
                </button>
              </div>
            </div>
          </div>

          {/* Stale Alert Banner (always surfaced before Section 2) */}
          {isStale && (
            <div className="ops-stale-banner" role="alert">
              <strong>Data status kedaluwarsa.</strong>{' '}
              {staleReason === 'http_error'
                ? consecutiveFailures >= 2
                  ? `Permintaan terbaru ke /status/v1 gagal berulang (${consecutiveFailures}x) — snapshot terakhir tetap ditampilkan dan animasi alur dijeda.`
                  : 'Permintaan terbaru ke /status/v1 gagal — snapshot terakhir tetap ditampilkan dan animasi alur dijeda.'
                : `Snapshot terakhir berumur lebih dari 45 detik (${formatWitaTimestampFull(
                    snapshot?.updatedAt,
                  )}) — animasi alur dijeda.`}
            </div>
          )}

          {/* Active Outages Panel (always surfaced prominently before Section 2) */}
          {summary.incidents.length > 0 && (
            <section className="ops-incidents" aria-labelledby="active-incidents-heading">
              <div className="ops-incidents-head">
                <div>
                  <h2 id="active-incidents-heading">Gangguan &amp; perhatian aktif</h2>
                  <p>Prioritas: Down → Terganggu → Belum diketahui</p>
                </div>
                <span className="ops-incident-count mono">
                  {summary.incidents.length} item
                </span>
              </div>

              <ul className="ops-incident-list">
                {summary.incidents.map((incident) => (
                  <li
                    key={incident.meta.id}
                    className="ops-incident-item"
                    data-status={incident.status}
                  >
                    <div className="ops-incident-main">
                      <div className="ops-incident-title-row">
                        <StatusPill status={incident.status} compact />
                        <strong>{incident.meta.name}</strong>
                        <code className="ops-inline-code mono">{incident.meta.id}</code>
                        <span className="ops-incident-vm">{incident.meta.vmLabel}</span>
                      </div>
                      <p className="ops-incident-impact">{incident.impactNote}</p>
                      {incident.groupedChildren && incident.groupedChildren.length > 0 && (
                        <div className="ops-grouped-children">
                          <span>Terdampak:</span>
                          {incident.groupedChildren.map((childId) => (
                            <code key={childId} className="mono">
                              {COMPONENTS_BY_ID[childId]?.shortName ?? childId}
                            </code>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="ops-incident-time mono">
                      <span>Cek</span>
                      <strong>{formatWitaClockSeconds(incident.checkedAt)}</strong>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Official Platform Pillars Row (4 capabilities) */}
          <div className="home-pillars-grid" aria-label="Pilar arsitektur platform ICLABS">
            {PLATFORM_PILLARS.map((pillar) => (
              <article key={pillar.title} className="home-pillar-card">
                <div className="home-pillar-top">
                  <span className="home-pillar-icon" aria-hidden="true">
                    <Icon name={pillar.icon} />
                  </span>
                  <span className="home-pillar-eyebrow mono">{pillar.eyebrow}</span>
                </div>
                <h3>{pillar.title}</h3>
                <p>{pillar.desc}</p>
              </article>
            ))}
          </div>
        </section>

        {/* SECTION 2: Enriched 3-Row Live Architecture Map (#arsitektur) */}
        <TopologyMap
          summary={summary}
          isStale={isStale}
          selectedId={selectedId}
          onSelect={handleSelectComponent}
        />

        {/* SECTION 3: Container & Port Inventory (#layanan) */}
        <section id="layanan" className="ops-section reveal-section" aria-labelledby="inventory-heading">
          <div className="ops-section-head">
            <div>
              <span className="section-kicker mono">BAGIAN 03 · DAFTAR TERVERIFIKASI</span>
              <h2 id="inventory-heading">Inventaris container &amp; port</h2>
              <p>26 komponen terverifikasi · gangguan tampil teratas</p>
            </div>

            <div className="ops-filter-bar" role="group" aria-label="Filter inventaris komponen">
              {INVENTORY_FILTERS.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  className="ops-filter-btn"
                  aria-pressed={inventoryFilter === filter.id}
                  onClick={() => setInventoryFilter(filter.id)}
                >
                  {filter.label}
                  {filter.id === 'issues' && issueCount > 0 && (
                    <span className="ops-filter-count">{issueCount}</span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="ops-table-panel">
            <div className="ops-table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th scope="col">Status</th>
                    <th scope="col">Komponen &amp; ID</th>
                    <th scope="col">Host / IP</th>
                    <th scope="col">Container &amp; Port</th>
                    <th scope="col">Probe</th>
                    <th scope="col">WITA</th>
                  </tr>
                </thead>
                <tbody>
                  {inventoryRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="ops-table-empty">
                        Tidak ada komponen pada filter ini.
                      </td>
                    </tr>
                  ) : (
                    inventoryRows.map((entry) => {
                      const isUnmonitored = UNMONITORED_HOST_IDS.includes(entry.meta.id);
                      return (
                        <tr
                          key={entry.meta.id}
                          data-status={entry.status}
                          data-selected={selectedId === entry.meta.id ? 'true' : 'false'}
                          onClick={() => handleSelectComponent(entry.meta.id)}
                        >
                          <td data-label="Status">
                            <StatusPill
                              status={entry.status}
                              compact
                              labelOverride={isUnmonitored ? 'Belum dipantau' : undefined}
                            />
                          </td>
                          <td data-label="Komponen">
                            <strong className="ops-cell-title">{entry.meta.name}</strong>
                            <span className="ops-cell-sub mono">{entry.meta.id}</span>
                          </td>
                          <td data-label="Host / IP">
                            <strong className="ops-cell-title">{entry.meta.vmLabel}</strong>
                            <span className="ops-cell-sub mono">{entry.meta.ip}</span>
                          </td>
                          <td data-label="Container & Port">
                            <code className="ops-cell-code mono">{entry.meta.container}</code>
                            <span className="ops-cell-sub mono">{entry.meta.port}</span>
                          </td>
                          <td data-label="Probe">
                            <span className="ops-cell-probe">{entry.meta.probeMeaning}</span>
                          </td>
                          <td data-label="Diperiksa" className="mono ops-cell-time">
                            {isUnmonitored ? '—' : formatWitaClockSeconds(entry.checkedAt)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="site-width site-footer-inner">
          <span>ICLABS · Platform Presensi Asisten Terdistribusi · WITA (UTC+8)</span>
          <div className="site-footer-links">
            <a href={signedIn ? '/admin' : '/login'}>
              {signedIn ? 'Panel admin' : 'Masuk admin'}
            </a>
            <a href="#beranda">
              Ke atas <Icon name="arrow" />
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};
