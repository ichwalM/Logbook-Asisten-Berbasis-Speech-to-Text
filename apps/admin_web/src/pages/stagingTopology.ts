export const publicHost = 'staging.farming403.my.id';

export type ComponentCategory = 'host' | 'akses' | 'aplikasi' | 'data' | 'pemantauan';

export type ComponentId =
  // Host (5)
  | 'vm-master'
  | 'vm1'
  | 'vm2'
  | 'vm-router-a'
  | 'vm-router-b'
  // Akses (5)
  | 'public-ingress'
  | 'caddy-master'
  | 'caddy-vm2'
  | 'tunnel-master'
  | 'tunnel-vm2'
  // Aplikasi (6)
  | 'api-1'
  | 'api-2'
  | 'worker-1'
  | 'worker-2'
  | 'router-a'
  | 'router-b'
  // Data (7)
  | 'mysql-node1'
  | 'mysql-node2'
  | 'mysql-node3'
  | 'mysql-router-1'
  | 'mysql-router-2'
  | 'minio-1'
  | 'minio-2'
  // Pemantauan (3)
  | 'monitor-master'
  | 'monitor-vm1'
  | 'monitor-vm2';

export type VmHostId = 'vm-master' | 'vm1' | 'vm2' | 'vm-router-a' | 'vm-router-b';

export type FlowLayer = 'public' | 'api' | 'database' | 'storage' | 'ai' | 'monitoring';

export interface TopologyComponentMeta {
  id: ComponentId;
  name: string;
  shortName: string;
  category: ComponentCategory;
  flow: FlowLayer;
  vmId: VmHostId | null;
  vmLabel: string;
  ip: string;
  container: string;
  port: string;
  secondaryPort?: string;
  probeMeaning: string;
  description: string;
  unmonitoredNote?: string;
}

export interface VmDefinition {
  id: VmHostId;
  name: string;
  ip: string;
  kind: 'app' | 'external';
  role: string;
  unmonitoredReason?: string;
  childIds: ComponentId[];
}

export const VM_IPS = {
  master: '100.118.113.122',
  vm1: '100.125.42.2',
  vm2: '100.110.1.65',
} as const;

export const STABLE_COMPONENT_IDS: readonly ComponentId[] = [
  'vm-master',
  'vm1',
  'vm2',
  'vm-router-a',
  'vm-router-b',
  'public-ingress',
  'caddy-master',
  'caddy-vm2',
  'tunnel-master',
  'tunnel-vm2',
  'api-1',
  'api-2',
  'worker-1',
  'worker-2',
  'router-a',
  'router-b',
  'mysql-node1',
  'mysql-node2',
  'mysql-node3',
  'mysql-router-1',
  'mysql-router-2',
  'minio-1',
  'minio-2',
  'monitor-master',
  'monitor-vm1',
  'monitor-vm2',
] as const;

export const UNMONITORED_HOST_IDS: readonly ComponentId[] = ['vm-router-a', 'vm-router-b'] as const;

export const CATEGORY_LABELS: Record<ComponentCategory, string> = {
  host: 'Host',
  akses: 'Akses',
  aplikasi: 'Aplikasi',
  data: 'Data',
  pemantauan: 'Pemantauan',
};

export const COMPONENTS_BY_ID: Record<ComponentId, TopologyComponentMeta> = {
  // === HOST ===
  'vm-master': {
    id: 'vm-master',
    name: 'Host VM_MASTER',
    shortName: 'VM_MASTER',
    category: 'host',
    flow: 'public',
    vmId: 'vm-master',
    vmLabel: 'VM_MASTER',
    ip: VM_IPS.master,
    container: 'Host Linux (Tailscale)',
    port: 'SSH :22 · Tailscale',
    probeMeaning: 'SSH :22 + kesegaran probe lokal (SSH gagal & lokal segar = Terganggu)',
    description: 'Node ingress pertama, anggota kuorum MySQL ketiga, dan pengirim monitor utama.',
  },
  vm1: {
    id: 'vm1',
    name: 'Host VM1',
    shortName: 'VM1',
    category: 'host',
    flow: 'api',
    vmId: 'vm1',
    vmLabel: 'VM1',
    ip: VM_IPS.vm1,
    container: 'Host Linux (Tailscale)',
    port: 'SSH :22 · Tailscale',
    probeMeaning: 'SSH :22 + kesegaran probe lokal (SSH gagal & lokal segar = Terganggu)',
    description: 'Node aplikasi & data pertama: API 1, Worker 1, MySQL Node 1, MinIO 1, dan Monitor VM1.',
  },
  vm2: {
    id: 'vm2',
    name: 'Host VM2',
    shortName: 'VM2',
    category: 'host',
    flow: 'api',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'Host Linux (Tailscale)',
    port: 'SSH :22 · Tailscale',
    probeMeaning: 'SSH :22 + kesegaran probe lokal (SSH gagal & lokal segar = Terganggu)',
    description: 'Node ingress kedua, API 2, Worker 2, MySQL Node 2, MinIO 2, dan Monitor lokal VM2.',
  },
  'vm-router-a': {
    id: 'vm-router-a',
    name: 'Host VM_9ROUTER_A',
    shortName: 'VM_9ROUTER_A',
    category: 'host',
    flow: 'ai',
    vmId: 'vm-router-a',
    vmLabel: 'VM_9ROUTER_A',
    ip: 'Eksternal (HTTPS)',
    container: 'Host eksternal 9Router A',
    port: 'HTTPS :443 (tanpa SSH/Tailscale)',
    probeMeaning: 'Host belum dipantau — akses tersedia hanya HTTPS',
    description: 'Mesin penyedia layanan 9Router A. Tidak memiliki akses agen/SSH; hanya endpoint HTTPS yang diperiksa.',
    unmonitoredNote: 'Host belum dipantau — akses yang tersedia hanya HTTPS',
  },
  'vm-router-b': {
    id: 'vm-router-b',
    name: 'Host VM_9ROUTER_B',
    shortName: 'VM_9ROUTER_B',
    category: 'host',
    flow: 'ai',
    vmId: 'vm-router-b',
    vmLabel: 'VM_9ROUTER_B',
    ip: 'Eksternal (HTTPS)',
    container: 'Host eksternal 9Router B',
    port: 'HTTPS :443 (tanpa SSH/Tailscale)',
    probeMeaning: 'Host belum dipantau — akses tersedia hanya HTTPS',
    description: 'Mesin penyedia layanan 9Router B (cadangan failover). Tidak memiliki akses agen/SSH; hanya endpoint HTTPS yang diperiksa.',
    unmonitoredNote: 'Host belum dipantau — akses yang tersedia hanya HTTPS',
  },

  // === AKSES ===
  'public-ingress': {
    id: 'public-ingress',
    name: 'Akses Publik HTTPS',
    shortName: 'Akses Publik',
    category: 'akses',
    flow: 'public',
    vmId: null,
    vmLabel: 'Cloudflare Tunnel',
    ip: publicHost,
    container: 'Cloudflare Tunnel (2 konektor)',
    port: 'HTTPS :443',
    probeMeaning: `HTTPS GET https://${publicHost}/caddy-health dari monitor`,
    description: 'Hostname publik yang meneruskan trafik browser & Flutter Android lewat dua konektor Cloudflare Tunnel ke Caddy VM_MASTER dan VM2.',
  },
  'caddy-master': {
    id: 'caddy-master',
    name: 'Caddy Ingress Master',
    shortName: 'Caddy Master',
    category: 'akses',
    flow: 'public',
    vmId: 'vm-master',
    vmLabel: 'VM_MASTER',
    ip: VM_IPS.master,
    container: 'presensi-caddy-master',
    port: '127.0.0.1:8080 → :8080',
    probeMeaning: 'HTTP /caddy-health (jaringan Docker)',
    description: 'Melayani beranda status, panel admin, reverse proxy /status/v1 ke kedua monitor, dan load balancer /api/v1/* ke API 1 & API 2.',
  },
  'caddy-vm2': {
    id: 'caddy-vm2',
    name: 'Caddy Ingress VM2',
    shortName: 'Caddy VM2',
    category: 'akses',
    flow: 'public',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-caddy-vm2',
    port: '127.0.0.1:18080 → caddy:8080',
    probeMeaning: 'HTTP /caddy-health (jaringan Docker)',
    description: 'Ingress cadangan aktif di VM2. Mendengarkan internal caddy:8080 untuk cloudflared sambil menghindari bentrok port 8080 host.',
  },
  'tunnel-master': {
    id: 'tunnel-master',
    name: 'Cloudflare Tunnel Master',
    shortName: 'Tunnel Master',
    category: 'akses',
    flow: 'public',
    vmId: 'vm-master',
    vmLabel: 'VM_MASTER',
    ip: VM_IPS.master,
    container: 'presensi-cloudflared-master',
    port: 'Outbound → caddy:8080',
    secondaryPort: 'Metrics internal :2000/ready',
    probeMeaning: 'HTTP /ready pada endpoint metrik internal :2000',
    description: 'Konektor Cloudflare Tunnel #1 yang menghubungkan hostname publik ke presensi-caddy-master.',
  },
  'tunnel-vm2': {
    id: 'tunnel-vm2',
    name: 'Cloudflare Tunnel VM2',
    shortName: 'Tunnel VM2',
    category: 'akses',
    flow: 'public',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-cloudflared-vm2',
    port: 'Outbound → caddy:8080',
    secondaryPort: 'Metrics internal :2000/ready',
    probeMeaning: 'HTTP /ready pada endpoint metrik internal :2000',
    description: 'Konektor Cloudflare Tunnel #2 yang menghubungkan hostname publik ke presensi-caddy-vm2.',
  },

  // === APLIKASI ===
  'api-1': {
    id: 'api-1',
    name: 'Backend API 1',
    shortName: 'API 1',
    category: 'aplikasi',
    flow: 'api',
    vmId: 'vm1',
    vmLabel: 'VM1',
    ip: VM_IPS.vm1,
    container: 'presensi-api-1',
    port: `${VM_IPS.vm1}:3100 → :3000`,
    probeMeaning: 'HTTP /api/v1/health (API + konektivitas DB & MinIO)',
    description: 'Instance NestJS #1 untuk autentikasi, presensi QR idempoten, upload M4A, dan API admin.',
  },
  'api-2': {
    id: 'api-2',
    name: 'Backend API 2',
    shortName: 'API 2',
    category: 'aplikasi',
    flow: 'api',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-api-2',
    port: `${VM_IPS.vm2}:3100 → :3000`,
    probeMeaning: 'HTTP /api/v1/health (API + konektivitas DB & MinIO)',
    description: 'Instance NestJS #2 untuk load balancing aktif dan failover otomatis bersama API 1.',
  },
  'worker-1': {
    id: 'worker-1',
    name: 'Worker STT & Replikasi 1',
    shortName: 'Worker 1',
    category: 'aplikasi',
    flow: 'ai',
    vmId: 'vm1',
    vmLabel: 'VM1',
    ip: VM_IPS.vm1,
    container: 'presensi-worker-1',
    port: '127.0.0.1:3200 → :3100',
    probeMeaning: 'HTTP /health/live (liveness proses worker)',
    description: 'Memproses antrean transkripsi M4A & perapian logbook via 9Router (prioritas A, failover B) serta replikasi S3 asinkron.',
  },
  'worker-2': {
    id: 'worker-2',
    name: 'Worker STT & Replikasi 2',
    shortName: 'Worker 2',
    category: 'aplikasi',
    flow: 'ai',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-worker-2',
    port: '127.0.0.1:3200 → :3100',
    probeMeaning: 'HTTP /health/live (liveness proses worker)',
    description: 'Worker paralel #2 berbasis lease MySQL untuk pemulihan job otomatis dan replikasi audio antar-MinIO.',
  },
  'router-a': {
    id: 'router-a',
    name: 'Layanan 9Router A',
    shortName: '9Router A',
    category: 'aplikasi',
    flow: 'ai',
    vmId: 'vm-router-a',
    vmLabel: 'VM_9ROUTER_A',
    ip: 'HTTPS eksternal',
    container: 'Endpoint HTTPS 9Router A',
    port: 'HTTPS :443 · prioritas utama',
    probeMeaning: 'Probe HTTPS berkala tervalidasi dari jaringan worker',
    description: 'Penyedia utama transkripsi bahasa Indonesia (STT) dan perapian teks logbook yang diakses Worker 1 & Worker 2 lewat HTTPS.',
  },
  'router-b': {
    id: 'router-b',
    name: 'Layanan 9Router B',
    shortName: '9Router B',
    category: 'aplikasi',
    flow: 'ai',
    vmId: 'vm-router-b',
    vmLabel: 'VM_9ROUTER_B',
    ip: 'HTTPS eksternal',
    container: 'Endpoint HTTPS 9Router B',
    port: 'HTTPS :443 · failover',
    probeMeaning: 'Probe HTTPS berkala tervalidasi dari jaringan worker',
    description: 'Penyedia cadangan yang digunakan jika kedua tahap sudah tervalidasi dan konfigurasi worker mengaktifkannya.',
  },

  // === DATA ===
  'mysql-node1': {
    id: 'mysql-node1',
    name: 'MySQL Node 1',
    shortName: 'MySQL 1',
    category: 'data',
    flow: 'database',
    vmId: 'vm1',
    vmLabel: 'VM1',
    ip: VM_IPS.vm1,
    container: 'presensi-mysql-node1',
    port: `${VM_IPS.vm1}:3307`,
    secondaryPort: 'X Protocol :33062',
    probeMeaning: 'TCP :3307 (port SQL terjangkau)',
    description: 'Anggota 1 MySQL 8.0 InnoDB Cluster (communication_stack=MYSQL pada port SQL 3307).',
  },
  'mysql-node2': {
    id: 'mysql-node2',
    name: 'MySQL Node 2',
    shortName: 'MySQL 2',
    category: 'data',
    flow: 'database',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-mysql-node2',
    port: `${VM_IPS.vm2}:3307`,
    secondaryPort: 'X Protocol :33062',
    probeMeaning: 'TCP :3307 (port SQL terjangkau)',
    description: 'Anggota 2 MySQL 8.0 InnoDB Cluster; siap dipromosikan otomatis menjadi primary jika primary aktif gagal.',
  },
  'mysql-node3': {
    id: 'mysql-node3',
    name: 'MySQL Node 3 (Kuorum)',
    shortName: 'MySQL 3',
    category: 'data',
    flow: 'database',
    vmId: 'vm-master',
    vmLabel: 'VM_MASTER',
    ip: VM_IPS.master,
    container: 'presensi-mysql-node3',
    port: `${VM_IPS.master}:3307`,
    secondaryPort: 'X Protocol :33062',
    probeMeaning: 'TCP :3307 (port SQL terjangkau)',
    description: 'Anggota 3 MySQL 8.0 InnoDB Cluster (batas memori 512 MiB) untuk menjaga kuorum 2 dari 3 node.',
  },
  'mysql-router-1': {
    id: 'mysql-router-1',
    name: 'MySQL Router 1',
    shortName: 'Router DB 1',
    category: 'data',
    flow: 'database',
    vmId: 'vm1',
    vmLabel: 'VM1',
    ip: VM_IPS.vm1,
    container: 'presensi-mysql-router-1',
    port: '127.0.0.1:6446 RW / :6447 RO',
    probeMeaning: 'TCP :6446 (port baca-tulis MySQL Router)',
    description: 'Mengarahkan koneksi tulis/baca API 1 & Worker 1 secara otomatis ke primary aktif InnoDB Cluster.',
  },
  'mysql-router-2': {
    id: 'mysql-router-2',
    name: 'MySQL Router 2',
    shortName: 'Router DB 2',
    category: 'data',
    flow: 'database',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-mysql-router-2',
    port: '127.0.0.1:6446 RW / :6447 RO',
    probeMeaning: 'TCP :6446 (port baca-tulis MySQL Router)',
    description: 'Mengarahkan koneksi tulis/baca API 2 & Worker 2 secara otomatis ke primary aktif InnoDB Cluster.',
  },
  'minio-1': {
    id: 'minio-1',
    name: 'MinIO Audio 1',
    shortName: 'MinIO 1',
    category: 'data',
    flow: 'storage',
    vmId: 'vm1',
    vmLabel: 'VM1',
    ip: VM_IPS.vm1,
    container: 'presensi-minio-1',
    port: `${VM_IPS.vm1}:9100 → :9000`,
    secondaryPort: 'Konsol 127.0.0.1:9101 → :9001',
    probeMeaning: 'HTTP /minio/health/live',
    description: 'Penyimpanan objek S3 privat utama (bucket presensi-audio) dengan replikasi asinkron SHA-256 ke MinIO 2.',
  },
  'minio-2': {
    id: 'minio-2',
    name: 'MinIO Audio 2',
    shortName: 'MinIO 2',
    category: 'data',
    flow: 'storage',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-minio-2',
    port: `${VM_IPS.vm2}:9100 → :9000`,
    secondaryPort: 'Konsol 127.0.0.1:9101 → :9001',
    probeMeaning: 'HTTP /minio/health/live',
    description: 'Penyimpanan objek S3 privat cadangan; menerima upload failover saat MinIO 1 terganggu dan menyinkronkan ulang saat pulih.',
  },

  // === PEMANTAUAN ===
  'monitor-master': {
    id: 'monitor-master',
    name: 'Monitor Master',
    shortName: 'Monitor Master',
    category: 'pemantauan',
    flow: 'monitoring',
    vmId: 'vm-master',
    vmLabel: 'VM_MASTER',
    ip: VM_IPS.master,
    container: 'presensi-monitor-master',
    port: `${VM_IPS.master}:3210 → :3200`,
    probeMeaning: 'Snapshot /status/v1 + penanggung jawab Telegram untuk VM1 dan VM2',
    description: 'Menyajikan snapshot /status/v1 ke Caddy dan menangani notifikasi untuk VM1 dan VM2.',
  },
  'monitor-vm1': {
    id: 'monitor-vm1',
    name: 'Monitor VM1',
    shortName: 'Monitor VM1',
    category: 'pemantauan',
    flow: 'monitoring',
    vmId: 'vm1',
    vmLabel: 'VM1',
    ip: VM_IPS.vm1,
    container: 'presensi-monitor-vm1',
    port: `${VM_IPS.vm1}:3210 → :3200`,
    probeMeaning: 'Snapshot /status/v1 + penanggung jawab Telegram untuk VM_MASTER dan akses publik',
    description: 'Menyajikan snapshot /status/v1 cadangan ke Caddy dan menangani notifikasi untuk VM_MASTER dan akses publik.',
  },
  'monitor-vm2': {
    id: 'monitor-vm2',
    name: 'Monitor Lokal VM2',
    shortName: 'Monitor VM2',
    category: 'pemantauan',
    flow: 'monitoring',
    vmId: 'vm2',
    vmLabel: 'VM2',
    ip: VM_IPS.vm2,
    container: 'presensi-monitor-vm2',
    port: `${VM_IPS.vm2}:3210 → :3200`,
    probeMeaning: 'Probe lokal VM2 (tanpa pengiriman Telegram)',
    description: 'Melakukan pemeriksaan lokal container VM2 dan bertukar snapshot dengan Monitor Master & Monitor VM1 lewat Tailscale.',
  },
};

export const ALL_COMPONENTS: readonly TopologyComponentMeta[] = STABLE_COMPONENT_IDS.map(
  (id) => COMPONENTS_BY_ID[id],
);

export const APP_VMS: readonly VmDefinition[] = [
  {
    id: 'vm-master',
    name: 'VM_MASTER',
    ip: VM_IPS.master,
    kind: 'app',
    role: 'Ingress #1, kuorum MySQL & monitor',
    childIds: ['tunnel-master', 'caddy-master', 'mysql-node3', 'monitor-master'],
  },
  {
    id: 'vm1',
    name: 'VM1',
    ip: VM_IPS.vm1,
    kind: 'app',
    role: 'API #1, Worker #1, MySQL, MinIO & monitor',
    childIds: ['api-1', 'worker-1', 'mysql-router-1', 'mysql-node1', 'minio-1', 'monitor-vm1'],
  },
  {
    id: 'vm2',
    name: 'VM2',
    ip: VM_IPS.vm2,
    kind: 'app',
    role: 'Ingress #2, API #2, Worker #2, data & monitor lokal',
    childIds: ['tunnel-vm2', 'caddy-vm2', 'api-2', 'worker-2', 'mysql-router-2', 'mysql-node2', 'minio-2', 'monitor-vm2'],
  },
];

export const EXTERNAL_VMS: readonly VmDefinition[] = [
  {
    id: 'vm-router-a',
    name: 'VM_9ROUTER_A',
    ip: 'HTTPS eksternal',
    kind: 'external',
    role: 'Penyedia utama STT & Formatter',
    unmonitoredReason: 'Akses yang tersedia hanya HTTPS; host tidak dipantau dan tidak dihitung sebagai gangguan.',
    childIds: ['router-a'],
  },
  {
    id: 'vm-router-b',
    name: 'VM_9ROUTER_B',
    ip: 'HTTPS eksternal',
    kind: 'external',
    role: 'Penyedia failover STT & Formatter',
    unmonitoredReason: 'Akses yang tersedia hanya HTTPS; host tidak dipantau dan tidak dihitung sebagai gangguan.',
    childIds: ['router-b'],
  },
];

export const ALL_VMS: readonly VmDefinition[] = [...APP_VMS, ...EXTERNAL_VMS];
