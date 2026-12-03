import net from 'node:net';

/**
 * Exact 26 canonical public component IDs matching contracts/openapi.yaml (PublicComponentId)
 * and ADR-006. Order is preserved in GET /status/v1 responses.
 */
export const PUBLIC_COMPONENT_IDS = Object.freeze([
  // Host (5)
  'vm-master',
  'vm1',
  'vm2',
  'vm-router-a',
  'vm-router-b',
  // Akses (5)
  'public-ingress',
  'caddy-master',
  'caddy-vm2',
  'tunnel-master',
  'tunnel-vm2',
  // Aplikasi (6)
  'api-1',
  'api-2',
  'worker-1',
  'worker-2',
  'router-a',
  'router-b',
  // Data (7)
  'mysql-node1',
  'mysql-node2',
  'mysql-node3',
  'mysql-router-1',
  'mysql-router-2',
  'minio-1',
  'minio-2',
  // Pemantauan (3)
  'monitor-master',
  'monitor-vm1',
  'monitor-vm2',
]);

export const UNMONITORED_COMPONENT_IDS = Object.freeze(new Set(['vm-router-a', 'vm-router-b']));

export const MANAGED_VM_IDS = Object.freeze(['vm-master', 'vm1', 'vm2']);

export const VM_MONITOR_ID = Object.freeze({
  'vm-master': 'monitor-master',
  vm1: 'monitor-vm1',
  vm2: 'monitor-vm2',
});

export const VM_CHILDREN = Object.freeze({
  'vm-master': Object.freeze(['caddy-master', 'tunnel-master', 'mysql-node3', 'monitor-master']),
  vm1: Object.freeze(['api-1', 'worker-1', 'mysql-node1', 'mysql-router-1', 'minio-1', 'monitor-vm1']),
  vm2: Object.freeze([
    'caddy-vm2',
    'tunnel-vm2',
    'api-2',
    'worker-2',
    'mysql-node2',
    'mysql-router-2',
    'minio-2',
    'monitor-vm2',
  ]),
});

export const COMPONENT_METADATA = Object.freeze({
  'vm-master': {
    id: 'vm-master',
    name: 'VM_MASTER',
    hostId: 'vm-master',
    category: 'host',
    impactNote: 'Ingress #1 (Caddy & Tunnel), MySQL Node 3 (kuorum), dan Monitor VM_MASTER pada VM_MASTER terpengaruh.',
  },
  vm1: {
    id: 'vm1',
    name: 'VM1',
    hostId: 'vm1',
    category: 'host',
    impactNote: 'API #1, Worker #1, MySQL Node 1, MySQL Router 1, MinIO #1, dan Monitor VM1 pada VM1 terpengaruh.',
  },
  vm2: {
    id: 'vm2',
    name: 'VM2',
    hostId: 'vm2',
    category: 'host',
    impactNote: 'Ingress #2 (Caddy & Tunnel), API #2, Worker #2, MySQL Node 2, MySQL Router 2, MinIO #2, dan Monitor VM2 pada VM2 terpengaruh.',
  },
  'vm-router-a': {
    id: 'vm-router-a',
    name: 'VM 9Router A',
    hostId: 'vm-router-a',
    category: 'host',
    impactNote: 'Host pihak ketiga tidak dipantau langsung.',
  },
  'vm-router-b': {
    id: 'vm-router-b',
    name: 'VM 9Router B',
    hostId: 'vm-router-b',
    category: 'host',
    impactNote: 'Host pihak ketiga tidak dipantau langsung.',
  },
  'public-ingress': {
    id: 'public-ingress',
    name: 'Akses Publik (staging.farming403.my.id)',
    hostId: null,
    category: 'access',
    impactNote: 'Akses HTTPS publik ke dashboard dan API presensi terganggu.',
  },
  'caddy-master': {
    id: 'caddy-master',
    name: 'Caddy Ingress #1 (VM_MASTER)',
    hostId: 'vm-master',
    category: 'access',
    impactNote: 'Reverse proxy utama pada VM_MASTER tidak merespons /caddy-health; trafik dialihkan ke VM2 jika aktif.',
  },
  'caddy-vm2': {
    id: 'caddy-vm2',
    name: 'Caddy Ingress #2 (VM2)',
    hostId: 'vm2',
    category: 'access',
    impactNote: 'Reverse proxy cadangan pada VM2 tidak merespons /caddy-health; redundansi ingress berkurang.',
  },
  'tunnel-master': {
    id: 'tunnel-master',
    name: 'Cloudflare Tunnel #1 (VM_MASTER)',
    hostId: 'vm-master',
    category: 'access',
    impactNote: 'Konektor Cloudflare Tunnel pada VM_MASTER tidak siap (/ready); akses publik bergantung pada konektor VM2.',
  },
  'tunnel-vm2': {
    id: 'tunnel-vm2',
    name: 'Cloudflare Tunnel #2 (VM2)',
    hostId: 'vm2',
    category: 'access',
    impactNote: 'Konektor Cloudflare Tunnel pada VM2 tidak siap (/ready); redundansi konektor berkurang.',
  },
  'api-1': {
    id: 'api-1',
    name: 'API #1 (VM1)',
    hostId: 'vm1',
    category: 'app',
    impactNote: 'Backend API pada VM1 tidak sehat (/api/v1/health); permintaan dialihkan ke API #2 jika sehat.',
  },
  'api-2': {
    id: 'api-2',
    name: 'API #2 (VM2)',
    hostId: 'vm2',
    category: 'app',
    impactNote: 'Backend API pada VM2 tidak sehat (/api/v1/health); permintaan dialihkan ke API #1 jika sehat.',
  },
  'worker-1': {
    id: 'worker-1',
    name: 'Worker STT #1 (VM1)',
    hostId: 'vm1',
    category: 'app',
    impactNote: 'Worker STT & replikasi audio pada VM1 tidak merespons /health/live; antrean diproses oleh Worker #2.',
  },
  'worker-2': {
    id: 'worker-2',
    name: 'Worker STT #2 (VM2)',
    hostId: 'vm2',
    category: 'app',
    impactNote: 'Worker STT & replikasi audio pada VM2 tidak merespons /health/live; antrean diproses oleh Worker #1.',
  },
  'router-a': {
    id: 'router-a',
    name: '9Router A (STT & Formatter Utama)',
    hostId: 'vm-router-a',
    category: 'app',
    impactNote: 'Endpoint HTTPS 9Router A gagal dijangkau; pemrosesan STT/formatter beralih ke 9Router B jika aktif.',
  },
  'router-b': {
    id: 'router-b',
    name: '9Router B (STT & Formatter Cadangan)',
    hostId: 'vm-router-b',
    category: 'app',
    impactNote: 'Endpoint HTTPS 9Router B gagal dijangkau; failover STT/formatter cadangan tidak tersedia.',
  },
  'mysql-node1': {
    id: 'mysql-node1',
    name: 'MySQL Node 1 (VM1)',
    hostId: 'vm1',
    category: 'data',
    impactNote: 'Port SQL MySQL Node 1 tidak dapat dijangkau; InnoDB Cluster mengandalkan kuorum node tersisa.',
  },
  'mysql-node2': {
    id: 'mysql-node2',
    name: 'MySQL Node 2 (VM2)',
    hostId: 'vm2',
    category: 'data',
    impactNote: 'Port SQL MySQL Node 2 tidak dapat dijangkau; InnoDB Cluster mengandalkan kuorum node tersisa.',
  },
  'mysql-node3': {
    id: 'mysql-node3',
    name: 'MySQL Node 3 (VM_MASTER)',
    hostId: 'vm-master',
    category: 'data',
    impactNote: 'Port SQL MySQL Node 3 (kuorum) tidak dapat dijangkau; toleransi gangguan cluster berkurang.',
  },
  'mysql-router-1': {
    id: 'mysql-router-1',
    name: 'MySQL Router 1 (VM1)',
    hostId: 'vm1',
    category: 'data',
    impactNote: 'Port RW MySQL Router 1 tidak dapat dijangkau; API #1 dan Worker #1 dapat kehilangan akses database.',
  },
  'mysql-router-2': {
    id: 'mysql-router-2',
    name: 'MySQL Router 2 (VM2)',
    hostId: 'vm2',
    category: 'data',
    impactNote: 'Port RW MySQL Router 2 tidak dapat dijangkau; API #2 dan Worker #2 dapat kehilangan akses database.',
  },
  'minio-1': {
    id: 'minio-1',
    name: 'MinIO #1 Primary (VM1)',
    hostId: 'vm1',
    category: 'data',
    impactNote: 'Storage audio MinIO #1 tidak merespons /minio/health/live; unggahan beralih ke MinIO #2.',
  },
  'minio-2': {
    id: 'minio-2',
    name: 'MinIO #2 Secondary (VM2)',
    hostId: 'vm2',
    category: 'data',
    impactNote: 'Storage audio MinIO #2 tidak merespons /minio/health/live; replikasi sekunder tertunda.',
  },
  'monitor-master': {
    id: 'monitor-master',
    name: 'Monitor VM_MASTER',
    hostId: 'vm-master',
    category: 'monitor',
    impactNote: 'Agen pemantauan pada VM_MASTER tidak mengirim snapshot; status komponen lokal VM_MASTER belum diketahui.',
  },
  'monitor-vm1': {
    id: 'monitor-vm1',
    name: 'Monitor VM1',
    hostId: 'vm1',
    category: 'monitor',
    impactNote: 'Agen pemantauan pada VM1 tidak mengirim snapshot; status komponen lokal VM1 belum diketahui.',
  },
  'monitor-vm2': {
    id: 'monitor-vm2',
    name: 'Monitor VM2',
    hostId: 'vm2',
    category: 'monitor',
    impactNote: 'Agen pemantauan pada VM2 tidak mengirim snapshot; status komponen lokal VM2 belum diketahui.',
  },
});

/**
 * Single-sender Telegram ownership per ADR-006:
 *  - monitor-master (VM_MASTER): VM1 (+ children), VM2 (+ children)
 *  - monitor-vm1 (VM1): VM_MASTER (+ children), public-ingress
 *  - monitor-vm2 (VM2): NONE (never sends Telegram)
 */
export const TELEGRAM_OWNER_BY_COMPONENT = Object.freeze({
  'vm-master': 'monitor-vm1',
  'caddy-master': 'monitor-vm1',
  'tunnel-master': 'monitor-vm1',
  'mysql-node3': 'monitor-vm1',
  'monitor-master': 'monitor-vm1',
  'public-ingress': 'monitor-vm1',

  vm1: 'monitor-master',
  'api-1': 'monitor-master',
  'worker-1': 'monitor-master',
  'mysql-node1': 'monitor-master',
  'mysql-router-1': 'monitor-master',
  'minio-1': 'monitor-master',
  'monitor-vm1': 'monitor-master',

  vm2: 'monitor-master',
  'caddy-vm2': 'monitor-master',
  'tunnel-vm2': 'monitor-master',
  'api-2': 'monitor-master',
  'worker-2': 'monitor-master',
  'mysql-node2': 'monitor-master',
  'mysql-router-2': 'monitor-master',
  'minio-2': 'monitor-master',
  'monitor-vm2': 'monitor-master',

  'router-a': null,
  'router-b': null,
  'vm-router-a': null,
  'vm-router-b': null,
});

export function getComponentName(id) {
  return COMPONENT_METADATA[id]?.name || id;
}

export function getComponentImpactNote(id) {
  return COMPONENT_METADATA[id]?.impactNote || `Komponen ${getComponentName(id)} mengalami gangguan.`;
}

export function buildVmGroupedImpact(vmId) {
  const vmName = getComponentName(vmId);
  const children = VM_CHILDREN[vmId] || [];
  const childNames = children.map((id) => getComponentName(id)).join(', ');
  return `${vmName} tidak dapat dijangkau (probe SSH dan monitor lokal gagal). Layanan terdampak: ${childNames}.`;
}

export function isOwnedByNode(componentId, nodeId, ownershipOverride = null) {
  if (UNMONITORED_COMPONENT_IDS.has(componentId)) return false;
  if (nodeId === 'monitor-vm2') return false;
  if (Array.isArray(ownershipOverride)) {
    return ownershipOverride.includes(componentId);
  }
  return TELEGRAM_OWNER_BY_COMPONENT[componentId] === nodeId;
}

/**
 * Restrict internal snapshot endpoints strictly to loopback, Docker RFC1918
 * bridge networks, and Tailscale CGNAT (100.64.0.0/10) / ULA IPv6 ranges.
 */
export function isPrivateOrTailscaleAddress(rawAddress) {
  if (!rawAddress || typeof rawAddress !== 'string') return false;
  let addr = rawAddress.trim();
  if (addr.startsWith('::ffff:')) {
    addr = addr.slice(7);
  }
  if (addr === '::1' || addr === 'localhost') return true;

  if (net.isIPv4(addr)) {
    const parts = addr.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
    const [a, b] = parts;
    // Loopback 127.0.0.0/8
    if (a === 127) return true;
    // RFC1918: 10.0.0.0/8
    if (a === 10) return true;
    // RFC1918: 172.16.0.0/12 (Docker bridge networks)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // RFC1918: 192.168.0.0/16
    if (a === 192 && b === 168) return true;
    // Tailscale CGNAT: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (net.isIPv6(addr)) {
    const lower = addr.toLowerCase();
    // Tailscale ULA fd7a:115c:a1e0::/48 or generic ULA fc00::/7 or link-local fe80::/10
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
      return true;
    }
    return false;
  }

  return false;
}
