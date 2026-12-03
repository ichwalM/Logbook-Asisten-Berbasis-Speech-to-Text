import type { ComponentHealthStatus, PublicStatusSnapshot } from '../api/statusClient';
import {
  ALL_COMPONENTS,
  ALL_VMS,
  COMPONENTS_BY_ID,
  UNMONITORED_HOST_IDS,
  type ComponentId,
  type TopologyComponentMeta,
} from '../pages/stagingTopology';

export const STATUS_POLL_INTERVAL_MS = 10_000;
export const STATUS_STALE_THRESHOLD_MS = 45_000;

export const STATUS_TEXT_LABEL: Record<ComponentHealthStatus, string> = {
  UP: 'Normal',
  DEGRADED: 'Terganggu',
  DOWN: 'Down',
  UNKNOWN: 'Belum diketahui',
  UNMONITORED: 'Belum dipantau',
};

export const STATUS_SEVERITY_ORDER: Record<ComponentHealthStatus, number> = {
  DOWN: 0,
  DEGRADED: 1,
  UNKNOWN: 2,
  UP: 3,
  UNMONITORED: 4,
};

export interface ResolvedComponentStatus {
  meta: TopologyComponentMeta;
  status: ComponentHealthStatus;
  label: string;
  checkedAt: string | null;
  impactNote: string;
  groupedChildren?: ComponentId[];
}

export interface OperationalSummary {
  overallTone: 'normal' | 'degraded' | 'down' | 'unknown';
  overallHeadline: string;
  overallDescription: string;
  counts: {
    up: number;
    degraded: number;
    down: number;
    unknown: number;
    unmonitored: number;
    monitoredTotal: number;
  };
  byId: Record<ComponentId, ResolvedComponentStatus>;
  sortedAll: ResolvedComponentStatus[];
  incidents: ResolvedComponentStatus[];
}

const WITA_OFFSET_MS = 8 * 60 * 60 * 1000;
const ID_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

export function formatWitaTimestampFull(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const wita = new Date(parsed.getTime() + WITA_OFFSET_MS);
  const d = wita.getUTCDate();
  const m = ID_MONTHS[wita.getUTCMonth()];
  const y = wita.getUTCFullYear();
  const hh = String(wita.getUTCHours()).padStart(2, '0');
  const mm = String(wita.getUTCMinutes()).padStart(2, '0');
  const ss = String(wita.getUTCSeconds()).padStart(2, '0');
  return `${d} ${m} ${y}, ${hh}:${mm}:${ss} WITA`;
}

export function formatWitaClockSeconds(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const wita = new Date(parsed.getTime() + WITA_OFFSET_MS);
  const hh = String(wita.getUTCHours()).padStart(2, '0');
  const mm = String(wita.getUTCMinutes()).padStart(2, '0');
  const ss = String(wita.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} WITA`;
}

export function isSnapshotExpired(updatedAt: string | null | undefined, nowMs: number): boolean {
  if (!updatedAt) return false;
  const parsed = Date.parse(updatedAt);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > STATUS_STALE_THRESHOLD_MS;
}

function describeImpact(
  id: ComponentId,
  status: ComponentHealthStatus,
  rawStatusMap: Record<ComponentId, ComponentHealthStatus>,
): string {
  if (status === 'UNMONITORED') {
    return 'Akses tersedia hanya HTTPS; host belum dipantau dan tidak dihitung sebagai gangguan.';
  }
  if (status === 'UP') {
    return 'Beroperasi normal.';
  }
  if (status === 'UNKNOWN') {
    return 'Sinyal pemantauan belum diterima atau terputus sementara.';
  }

  switch (id) {
    case 'public-ingress':
      return 'Akses publik https://staging.farming403.my.id terganggu; periksa konektor Cloudflare Tunnel dan kedua Caddy.';
    case 'caddy-master':
    case 'tunnel-master': {
      const peerHealthy = rawStatusMap['caddy-vm2'] === 'UP' && rawStatusMap['tunnel-vm2'] === 'UP';
      return peerHealthy
        ? 'Ingress VM_MASTER terganggu; trafik publik dilayani oleh ingress cadangan di VM2.'
        : 'Kedua jalur ingress terdampak; akses publik terancam putus — pantau notifikasi Telegram.';
    }
    case 'caddy-vm2':
    case 'tunnel-vm2': {
      const peerHealthy = rawStatusMap['caddy-master'] === 'UP' && rawStatusMap['tunnel-master'] === 'UP';
      return peerHealthy
        ? 'Ingress VM2 terganggu; trafik publik dilayani oleh ingress utama di VM_MASTER.'
        : 'Kedua jalur ingress terdampak; akses publik terancam putus — pantau notifikasi Telegram.';
    }
    case 'api-1':
      return rawStatusMap['api-2'] === 'UP'
        ? 'Backend API 1 tidak sehat; Caddy mengalihkan trafik /api/v1/* ke API 2.'
        : 'Kedua backend API tidak sehat; presensi & panel admin tidak dapat memproses permintaan, halaman status tetap aktif via monitor.';
    case 'api-2':
      return rawStatusMap['api-1'] === 'UP'
        ? 'Backend API 2 tidak sehat; Caddy mengalihkan trafik /api/v1/* ke API 1.'
        : 'Kedua backend API tidak sehat; presensi & panel admin tidak dapat memproses permintaan, halaman status tetap aktif via monitor.';
    case 'worker-1':
      return rawStatusMap['worker-2'] === 'UP'
        ? 'Worker 1 terganggu; job STT & replikasi audio diambil alih Worker 2 setelah masa lease berakhir.'
        : 'Kedua worker tidak aktif; transkripsi audio dan replikasi S3 tertunda (asisten tetap dapat memakai input manual).';
    case 'worker-2':
      return rawStatusMap['worker-1'] === 'UP'
        ? 'Worker 2 terganggu; job STT & replikasi audio diproses oleh Worker 1.'
        : 'Kedua worker tidak aktif; transkripsi audio dan replikasi S3 tertunda (asisten tetap dapat memakai input manual).';
    case 'router-a':
      return rawStatusMap['router-b'] === 'UP'
        ? '9Router A terganggu. Worker dapat beralih ke B jika B sudah tervalidasi dan diaktifkan.'
        : '9Router A terganggu dan jalur B belum tersedia. Asisten dapat mengisi logbook secara manual.';
    case 'router-b':
      return rawStatusMap['router-a'] === 'UP'
        ? 'Cadangan 9Router B tidak tersedia; transkripsi tetap berjalan lewat 9Router A tanpa failover sekunder.'
        : 'Kedua penyedia 9Router tidak tersedia; logbook beralih ke fallback manual.';
    case 'mysql-node1':
    case 'mysql-node2':
    case 'mysql-node3': {
      const healthyNodes = (['mysql-node1', 'mysql-node2', 'mysql-node3'] as const).filter(
        (nid) => rawStatusMap[nid] === 'UP',
      ).length;
      return healthyNodes >= 2
        ? `Port SQL ${COMPONENTS_BY_ID[id].vmLabel} tidak terjangkau; kuorum InnoDB Cluster tetap terjaga (${healthyNodes}/3 node normal).`
        : `Kuorum MySQL InnoDB Cluster terancam (${healthyNodes}/3 node normal); penulisan data dapat gagal hingga 2 node pulih.`;
    }
    case 'mysql-router-1':
      return 'Koneksi baca-tulis (:6446) API 1 dan Worker 1 ke MySQL Cluster terganggu.';
    case 'mysql-router-2':
      return 'Koneksi baca-tulis (:6446) API 2 dan Worker 2 ke MySQL Cluster terganggu.';
    case 'minio-1':
      return rawStatusMap['minio-2'] === 'UP'
        ? 'MinIO 1 terganggu; upload audio dialihkan ke MinIO 2 dan akan disinkronkan ulang saat pulih.'
        : 'Kedua node MinIO terganggu; upload dan pemutaran audio privat tidak tersedia.';
    case 'minio-2':
      return rawStatusMap['minio-1'] === 'UP'
        ? 'MinIO 2 terganggu; upload audio dilayani MinIO 1 dan replikasi asinkron tertunda hingga pulih.'
        : 'Kedua node MinIO terganggu; upload dan pemutaran audio privat tidak tersedia.';
    case 'monitor-master':
      return rawStatusMap['monitor-vm1'] === 'UP'
        ? 'Monitor Master terganggu. Monitor VM1 melayani /status/v1 dan notifikasi untuk VM1 serta VM2 tertunda.'
        : 'Kedua monitor utama terganggu; snapshot /status/v1 tidak diperbarui dan dapat menjadi kedaluwarsa.';
    case 'monitor-vm1':
      return rawStatusMap['monitor-master'] === 'UP'
        ? 'Monitor VM1 terganggu. Monitor Master melayani /status/v1 dan notifikasi VM_MASTER serta akses publik tertunda.'
        : 'Kedua monitor utama terganggu; snapshot /status/v1 tidak diperbarui dan dapat menjadi kedaluwarsa.';
    case 'monitor-vm2':
      return 'Probe lokal VM2 terganggu; status container internal VM2 dapat menjadi belum diketahui.';
    case 'vm-master':
      return status === 'DEGRADED'
        ? 'SSH VM_MASTER gagal sementara probe lokal masih segar; pantau konektivitas host.'
        : 'VM tidak terjangkau (VM_MASTER); berdampak pada Caddy Master, Tunnel Master, MySQL 3, dan Monitor Master.';
    case 'vm1':
      return status === 'DEGRADED'
        ? 'SSH VM1 gagal sementara probe lokal masih segar; pantau konektivitas host.'
        : 'VM tidak terjangkau (VM1); berdampak pada API 1, Worker 1, MySQL 1, MySQL Router 1, MinIO 1, dan Monitor VM1.';
    case 'vm2':
      return status === 'DEGRADED'
        ? 'SSH VM2 gagal sementara probe lokal masih segar; pantau konektivitas host.'
        : 'VM tidak terjangkau (VM2); berdampak pada Caddy VM2, Tunnel VM2, API 2, Worker 2, MySQL 2, MySQL Router 2, MinIO 2, dan Monitor VM2.';
    default:
      return 'Komponen mengalami gangguan.';
  }
}

export function buildOperationalSummary(snapshot: PublicStatusSnapshot | null): OperationalSummary {
  const readingMap = new Map<string, { status: ComponentHealthStatus; checkedAt: string | null }>();
  if (snapshot) {
    for (const entry of snapshot.components) {
      readingMap.set(entry.id, { status: entry.status, checkedAt: entry.checkedAt });
    }
  }

  const rawStatusMap = {} as Record<ComponentId, ComponentHealthStatus>;
  for (const meta of ALL_COMPONENTS) {
    const isUnmonitoredHost = UNMONITORED_HOST_IDS.includes(meta.id);
    const reading = readingMap.get(meta.id);
    if (isUnmonitoredHost) {
      rawStatusMap[meta.id] = reading?.status ?? 'UNMONITORED';
    } else if (!snapshot || !reading) {
      rawStatusMap[meta.id] = 'UNKNOWN';
    } else {
      rawStatusMap[meta.id] = reading.status;
    }
  }

  const byId = {} as Record<ComponentId, ResolvedComponentStatus>;
  for (const meta of ALL_COMPONENTS) {
    const status = rawStatusMap[meta.id];
    const reading = readingMap.get(meta.id);
    byId[meta.id] = {
      meta,
      status,
      label: STATUS_TEXT_LABEL[status],
      checkedAt: status === 'UNMONITORED' ? null : (reading?.checkedAt ?? null),
      impactNote: describeImpact(meta.id, status, rawStatusMap),
    };
  }

  let up = 0;
  let degraded = 0;
  let down = 0;
  let unknown = 0;
  let unmonitored = 0;

  for (const meta of ALL_COMPONENTS) {
    const st = byId[meta.id].status;
    if (st === 'UNMONITORED') unmonitored += 1;
    else if (st === 'UP') up += 1;
    else if (st === 'DEGRADED') degraded += 1;
    else if (st === 'DOWN') down += 1;
    else unknown += 1;
  }

  const monitoredTotal = ALL_COMPONENTS.length - unmonitored;

  // Group child failures under DOWN app VMs in the top incident list so operators see root cause first
  const suppressedByDownVm = new Set<ComponentId>();
  const incidents: ResolvedComponentStatus[] = [];

  for (const vm of ALL_VMS) {
    if (vm.kind !== 'app') continue;
    const hostResolved = byId[vm.id];
    if (hostResolved.status === 'DOWN') {
      vm.childIds.forEach((cid) => suppressedByDownVm.add(cid));
      incidents.push({
        ...hostResolved,
        groupedChildren: vm.childIds,
      });
    }
  }

  for (const meta of ALL_COMPONENTS) {
    const item = byId[meta.id];
    if (item.status === 'UP' || item.status === 'UNMONITORED') continue;
    if (item.meta.category === 'host' && item.status === 'DOWN' && suppressedByDownVm.size > 0 && incidents.some((i) => i.meta.id === meta.id)) {
      continue;
    }
    if (suppressedByDownVm.has(meta.id)) continue;
    incidents.push(item);
  }

  incidents.sort((a, b) => {
    const diff = STATUS_SEVERITY_ORDER[a.status] - STATUS_SEVERITY_ORDER[b.status];
    if (diff !== 0) return diff;
    return a.meta.name.localeCompare(b.meta.name);
  });

  const sortedAll = ALL_COMPONENTS.map((m) => byId[m.id]).sort((a, b) => {
    const diff = STATUS_SEVERITY_ORDER[a.status] - STATUS_SEVERITY_ORDER[b.status];
    if (diff !== 0) return diff;
    return 0;
  });

  let overallTone: OperationalSummary['overallTone'] = 'unknown';
  let overallHeadline = 'Status layanan belum diketahui';
  let overallDescription = 'Menunggu snapshot /status/v1 · 2 host 9Router belum dipantau (HTTPS).';

  if (snapshot) {
    if (down > 0) {
      overallTone = 'down';
      overallHeadline = `${down} komponen mengalami Down`;
      overallDescription =
        degraded > 0
          ? `${down} Down · ${degraded} Terganggu dari ${monitoredTotal} komponen terpantau.`
          : `${down} dari ${monitoredTotal} komponen terpantau tidak terjangkau.`;
    } else if (degraded > 0) {
      overallTone = 'degraded';
      overallHeadline = `${degraded} komponen sedang terganggu`;
      overallDescription = `${up}/${monitoredTotal} terpantau normal · layanan terdampak di urutan teratas.`;
    } else if (unknown > 0) {
      overallTone = 'unknown';
      overallHeadline =
        up > 0 ? `Sebagian status belum diketahui (${unknown})` : 'Status layanan belum diketahui';
      overallDescription = `${up}/${monitoredTotal} normal · ${unknown} belum memiliki sinyal terbaru.`;
    } else {
      overallTone = 'normal';
      overallHeadline = 'Semua layanan beroperasi normal';
      overallDescription = `${up}/${monitoredTotal} komponen terpantau normal · ${unmonitored} host 9Router belum dipantau (HTTPS).`;
    }
  }

  return {
    overallTone,
    overallHeadline,
    overallDescription,
    counts: { up, degraded, down, unknown, unmonitored, monitoredTotal },
    byId,
    sortedAll,
    incidents,
  };
}
