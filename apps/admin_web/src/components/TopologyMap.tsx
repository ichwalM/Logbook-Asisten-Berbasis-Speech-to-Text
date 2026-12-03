import React, { useEffect, useMemo, useState } from 'react';
import type { ComponentHealthStatus } from '../api/statusClient';
import {
  type ComponentId,
  UNMONITORED_HOST_IDS,
  type VmHostId,
} from '../pages/stagingTopology';
import {
  formatWitaClockSeconds,
  STATUS_TEXT_LABEL,
  type OperationalSummary,
  type ResolvedComponentStatus,
} from '../utils/statusSummary';
import { StatusPill } from './StatusPill';

type FlowFilter = 'all' | 'public-api' | 'mysql' | 'minio' | 'stt';

interface TopologyMapProps {
  summary: OperationalSummary;
  isStale?: boolean;
  selectedId: ComponentId | null;
  onSelect: (id: ComponentId) => void;
}

interface CanvasNodeSpec {
  id: ComponentId;
  vmId: VmHostId | null;
  x: number;
  y: number;
  w: number;
  h: number;
  eyebrow: string;
  label: string;
  ipLabel: string;
  portLabel: string;
  accent: string;
  flows: FlowFilter[];
}

interface ConnectorSpec {
  key: string;
  d: string;
  flow: Exclude<FlowFilter, 'all'> | 'monitor';
  fromId: ComponentId | 'clients';
  toId: ComponentId;
  color: string;
  durationSec: number;
  dashed?: boolean;
  bidirectional?: boolean;
  badge?: { x: number; y: number; text: string };
}

const FLOW_TABS: Array<{ id: FlowFilter; label: string }> = [
  { id: 'all', label: 'Semua Topologi' },
  { id: 'public-api', label: 'Alur Publik & API' },
  { id: 'mysql', label: 'Replikasi DB MySQL' },
  { id: 'minio', label: 'Object Storage MinIO' },
  { id: 'stt', label: 'Pipeline STT 9Router' },
];

/**
 * Exact 3-row architectural layout (viewBox 1240 x 940):
 * - Row 1 (y=18..132): Klien + Cloudflare Tunnel
 * - Corridor A (y=132..178): Horizontal routing bus
 * - Row 2 (y=178..724): 3 horizontally aligned App VM groups (VM_MASTER | VM1 | VM2)
 *   separated by 58-60px vertical gutters (x=296..354 and x=776..836)
 * - Corridor B (y=724..806): Horizontal routing bus (InnoDB Sync, S3 Replikasi, HTTPS STT)
 * - Row 3 (y=806..924): 1 External 9Router group (VM_9ROUTER_A + VM_9ROUTER_B)
 *
 * Every node card clearly renders:
 *   1) Nama Node, 2) Informasi IP/Host, 3) Informasi Port, 4) Status live badge.
 */
const CANVAS_NODES: CanvasNodeSpec[] = [
  // Row 1: Edge Ingress
  {
    id: 'public-ingress',
    vmId: null,
    x: 640,
    y: 42,
    w: 460,
    h: 72,
    eyebrow: 'EDGE INGRESS',
    label: 'Cloudflare Tunnel',
    ipLabel: 'staging.farming403.my.id',
    portLabel: 'HTTPS :443',
    accent: '#52D1A0',
    flows: ['public-api'],
  },

  // Row 2 — VM_MASTER (x=26..296, y=178..724)
  {
    id: 'tunnel-master',
    vmId: 'vm-master',
    x: 42,
    y: 252,
    w: 238,
    h: 84,
    eyebrow: 'TUNNEL #1',
    label: 'Tunnel Master',
    ipLabel: '100.118.113.122',
    portLabel: 'outbound → caddy:8080',
    accent: '#52D1A0',
    flows: ['public-api'],
  },
  {
    id: 'caddy-master',
    vmId: 'vm-master',
    x: 42,
    y: 368,
    w: 238,
    h: 84,
    eyebrow: 'INGRESS #1',
    label: 'Caddy Master',
    ipLabel: '127.0.0.1',
    portLabel: ':8080 → :8080',
    accent: '#52D1A0',
    flows: ['public-api'],
  },
  {
    id: 'mysql-node3',
    vmId: 'vm-master',
    x: 42,
    y: 488,
    w: 238,
    h: 84,
    eyebrow: 'KUORUM DB',
    label: 'MySQL 3',
    ipLabel: '100.118.113.122',
    portLabel: ':3307 SQL',
    accent: '#5AA9E6',
    flows: ['mysql'],
  },
  {
    id: 'monitor-master',
    vmId: 'vm-master',
    x: 42,
    y: 612,
    w: 238,
    h: 84,
    eyebrow: 'MONITOR #1',
    label: 'Monitor Master',
    ipLabel: '100.118.113.122',
    portLabel: ':3210 → :3200',
    accent: '#8AA88B',
    flows: [],
  },

  // Row 2 — VM1 (x=354..776, y=178..724)
  {
    id: 'api-1',
    vmId: 'vm1',
    x: 370,
    y: 252,
    w: 188,
    h: 84,
    eyebrow: 'CORE API',
    label: 'Backend API 1',
    ipLabel: '100.125.42.2',
    portLabel: ':3100 → :3000',
    accent: '#52D1A0',
    flows: ['public-api', 'mysql', 'minio'],
  },
  {
    id: 'worker-1',
    vmId: 'vm1',
    x: 572,
    y: 252,
    w: 188,
    h: 84,
    eyebrow: 'WORKER STT',
    label: 'Worker 1',
    ipLabel: '127.0.0.1',
    portLabel: ':3200 → :3100',
    accent: '#E9B44C',
    flows: ['minio', 'stt'],
  },
  {
    id: 'mysql-router-1',
    vmId: 'vm1',
    x: 370,
    y: 368,
    w: 188,
    h: 84,
    eyebrow: 'DB ROUTER',
    label: 'MySQL Router 1',
    ipLabel: '127.0.0.1',
    portLabel: ':6446 RW / :6447 RO',
    accent: '#5AA9E6',
    flows: ['mysql'],
  },
  {
    id: 'minio-1',
    vmId: 'vm1',
    x: 572,
    y: 368,
    w: 188,
    h: 84,
    eyebrow: 'S3 PRIMARY',
    label: 'MinIO Audio 1',
    ipLabel: '100.125.42.2',
    portLabel: ':9100 → :9000 S3',
    accent: '#E07A5F',
    flows: ['minio'],
  },
  {
    id: 'mysql-node1',
    vmId: 'vm1',
    x: 370,
    y: 488,
    w: 188,
    h: 84,
    eyebrow: 'DB PRIMARY',
    label: 'MySQL 1',
    ipLabel: '100.125.42.2',
    portLabel: ':3307 SQL',
    accent: '#5AA9E6',
    flows: ['mysql'],
  },
  {
    id: 'monitor-vm1',
    vmId: 'vm1',
    x: 572,
    y: 488,
    w: 188,
    h: 84,
    eyebrow: 'MONITOR #2',
    label: 'Monitor VM1',
    ipLabel: '100.125.42.2',
    portLabel: ':3210 → :3200',
    accent: '#8AA88B',
    flows: [],
  },

  // Row 2 — VM2 (x=836..1214, y=178..724)
  {
    id: 'tunnel-vm2',
    vmId: 'vm2',
    x: 852,
    y: 252,
    w: 167,
    h: 84,
    eyebrow: 'TUNNEL #2',
    label: 'Tunnel VM2',
    ipLabel: '100.110.1.65',
    portLabel: 'outbound → :8080',
    accent: '#52D1A0',
    flows: ['public-api'],
  },
  {
    id: 'caddy-vm2',
    vmId: 'vm2',
    x: 1031,
    y: 252,
    w: 167,
    h: 84,
    eyebrow: 'INGRESS #2',
    label: 'Caddy VM2',
    ipLabel: '127.0.0.1',
    portLabel: ':18080 → :8080',
    accent: '#52D1A0',
    flows: ['public-api'],
  },
  {
    id: 'api-2',
    vmId: 'vm2',
    x: 852,
    y: 368,
    w: 167,
    h: 84,
    eyebrow: 'CORE API',
    label: 'Backend API 2',
    ipLabel: '100.110.1.65',
    portLabel: ':3100 → :3000',
    accent: '#52D1A0',
    flows: ['public-api', 'mysql', 'minio'],
  },
  {
    id: 'worker-2',
    vmId: 'vm2',
    x: 1031,
    y: 368,
    w: 167,
    h: 84,
    eyebrow: 'WORKER STT',
    label: 'Worker 2',
    ipLabel: '127.0.0.1',
    portLabel: ':3200 → :3100',
    accent: '#E9B44C',
    flows: ['minio', 'stt'],
  },
  {
    id: 'mysql-router-2',
    vmId: 'vm2',
    x: 852,
    y: 488,
    w: 167,
    h: 84,
    eyebrow: 'DB ROUTER',
    label: 'MySQL Router 2',
    ipLabel: '127.0.0.1',
    portLabel: ':6446 RW/:6447 RO',
    accent: '#5AA9E6',
    flows: ['mysql'],
  },
  {
    id: 'minio-2',
    vmId: 'vm2',
    x: 1031,
    y: 488,
    w: 167,
    h: 84,
    eyebrow: 'S3 REPLICA',
    label: 'MinIO Audio 2',
    ipLabel: '100.110.1.65',
    portLabel: ':9100 → :9000 S3',
    accent: '#E07A5F',
    flows: ['minio'],
  },
  {
    id: 'mysql-node2',
    vmId: 'vm2',
    x: 852,
    y: 612,
    w: 167,
    h: 84,
    eyebrow: 'DB REPLICA',
    label: 'MySQL 2',
    ipLabel: '100.110.1.65',
    portLabel: ':3307 SQL',
    accent: '#5AA9E6',
    flows: ['mysql'],
  },
  {
    id: 'monitor-vm2',
    vmId: 'vm2',
    x: 1031,
    y: 612,
    w: 167,
    h: 84,
    eyebrow: 'MONITOR #3',
    label: 'Monitor VM2',
    ipLabel: '100.110.1.65',
    portLabel: ':3210 → :3200',
    accent: '#8AA88B',
    flows: [],
  },

  // Row 3 — Single External Group: 9Router A & 9Router B (y=806..924)
  {
    id: 'router-a',
    vmId: 'vm-router-a',
    x: 286,
    y: 834,
    w: 310,
    h: 68,
    eyebrow: 'PRIORITAS',
    label: 'Layanan 9Router A',
    ipLabel: 'HTTPS Eksternal',
    portLabel: 'HTTPS :443',
    accent: '#E9B44C',
    flows: ['stt'],
  },
  {
    id: 'router-b',
    vmId: 'vm-router-b',
    x: 872,
    y: 834,
    w: 310,
    h: 68,
    eyebrow: 'FAILOVER',
    label: 'Layanan 9Router B',
    ipLabel: 'HTTPS Eksternal',
    portLabel: 'HTTPS :443',
    accent: '#E9B44C',
    flows: ['stt'],
  },
];

const NODE_VM_MAP = new Map<ComponentId, VmHostId | null>(
  CANVAS_NODES.map((n) => [n.id, n.vmId]),
);

/**
 * Gutter-only orthogonal connectors — mathematically routed through empty corridors
 * so ZERO lines cross any VM title, IP text, port text, status badge, or node card.
 */
const CONNECTORS: ConnectorSpec[] = [
  // Public & API flow
  {
    key: 'client-ingress',
    d: 'M 480 78 H 640',
    flow: 'public-api',
    fromId: 'clients',
    toId: 'public-ingress',
    color: '#52D1A0',
    durationSec: 2.0,
    badge: { x: 560, y: 78, text: 'HTTPS :443' },
  },
  {
    key: 'ingress-tunnel-master',
    d: 'M 780 114 V 148 H 13 V 294 H 42',
    flow: 'public-api',
    fromId: 'public-ingress',
    toId: 'tunnel-master',
    color: '#52D1A0',
    durationSec: 3.1,
  },
  {
    key: 'tunnel-caddy-master',
    d: 'M 161 336 V 368',
    flow: 'public-api',
    fromId: 'tunnel-master',
    toId: 'caddy-master',
    color: '#52D1A0',
    durationSec: 1.5,
  },
  {
    key: 'ingress-tunnel-vm2',
    d: 'M 940 114 V 160 H 806 V 294 H 852',
    flow: 'public-api',
    fromId: 'public-ingress',
    toId: 'tunnel-vm2',
    color: '#52D1A0',
    durationSec: 2.9,
  },
  {
    key: 'tunnel-caddy-vm2',
    d: 'M 1019 294 H 1031',
    flow: 'public-api',
    fromId: 'tunnel-vm2',
    toId: 'caddy-vm2',
    color: '#52D1A0',
    durationSec: 1.4,
  },
  {
    key: 'caddy-master-api1',
    d: 'M 280 402 H 314 V 294 H 370',
    flow: 'public-api',
    fromId: 'caddy-master',
    toId: 'api-1',
    color: '#52D1A0',
    durationSec: 2.3,
  },
  {
    key: 'caddy-master-api2',
    d: 'M 280 418 H 332 V 352 H 790 V 410 H 852',
    flow: 'public-api',
    fromId: 'caddy-master',
    toId: 'api-2',
    color: '#52D1A0',
    durationSec: 3.4,
    dashed: true,
  },
  {
    key: 'caddy-vm2-api2',
    d: 'M 1114 336 V 352 H 935 V 368',
    flow: 'public-api',
    fromId: 'caddy-vm2',
    toId: 'api-2',
    color: '#52D1A0',
    durationSec: 2.1,
  },
  {
    key: 'caddy-vm2-api1',
    d: 'M 1094 336 V 346 H 498 V 336',
    flow: 'public-api',
    fromId: 'caddy-vm2',
    toId: 'api-1',
    color: '#52D1A0',
    durationSec: 3.2,
    dashed: true,
  },

  // MySQL InnoDB Cluster flow
  {
    key: 'api1-router1',
    d: 'M 464 336 V 368',
    flow: 'mysql',
    fromId: 'api-1',
    toId: 'mysql-router-1',
    color: '#5AA9E6',
    durationSec: 1.7,
  },
  {
    key: 'router1-node1',
    d: 'M 464 452 V 488',
    flow: 'mysql',
    fromId: 'mysql-router-1',
    toId: 'mysql-node1',
    color: '#5AA9E6',
    durationSec: 1.7,
  },
  {
    key: 'api2-router2',
    d: 'M 935 452 V 488',
    flow: 'mysql',
    fromId: 'api-2',
    toId: 'mysql-router-2',
    color: '#5AA9E6',
    durationSec: 1.7,
  },
  {
    key: 'router2-node2',
    d: 'M 935 572 V 612',
    flow: 'mysql',
    fromId: 'mysql-router-2',
    toId: 'mysql-node2',
    color: '#5AA9E6',
    durationSec: 1.7,
  },
  {
    key: 'mysql-sync-1-3',
    d: 'M 370 530 H 280',
    flow: 'mysql',
    fromId: 'mysql-node1',
    toId: 'mysql-node3',
    color: '#5AA9E6',
    durationSec: 2.2,
    bidirectional: true,
  },
  {
    key: 'mysql-sync-1-2',
    d: 'M 464 572 V 740 H 935 V 696',
    flow: 'mysql',
    fromId: 'mysql-node1',
    toId: 'mysql-node2',
    color: '#5AA9E6',
    durationSec: 3.2,
    bidirectional: true,
    badge: { x: 640, y: 740, text: 'InnoDB Sync' },
  },

  // Object Storage MinIO flow
  {
    key: 'worker1-minio1',
    d: 'M 666 336 V 368',
    flow: 'minio',
    fromId: 'worker-1',
    toId: 'minio-1',
    color: '#E07A5F',
    durationSec: 1.8,
  },
  {
    key: 'worker2-minio2',
    d: 'M 1114 452 V 488',
    flow: 'minio',
    fromId: 'worker-2',
    toId: 'minio-2',
    color: '#E07A5F',
    durationSec: 1.8,
  },
  {
    key: 'minio-repl',
    d: 'M 760 410 H 822 V 762 H 1225 V 530 H 1198',
    flow: 'minio',
    fromId: 'minio-1',
    toId: 'minio-2',
    color: '#E07A5F',
    durationSec: 3.3,
    bidirectional: true,
    badge: { x: 1010, y: 762, text: 'S3 Replikasi' },
  },

  // Pipeline STT 9Router flow (Row 2 -> Corridor B -> Row 3)
  {
    key: 'worker1-routera',
    d: 'M 760 294 H 790 V 784 H 435 V 834',
    flow: 'stt',
    fromId: 'worker-1',
    toId: 'router-a',
    color: '#E9B44C',
    durationSec: 3.0,
    badge: { x: 560, y: 784, text: 'HTTPS Utama' },
  },
  {
    key: 'worker1-routerb',
    d: 'M 760 294 H 790 V 784 H 1020 V 834',
    flow: 'stt',
    fromId: 'worker-1',
    toId: 'router-b',
    color: '#E9B44C',
    durationSec: 3.3,
    dashed: true,
  },
  {
    key: 'worker2-routera',
    d: 'M 1198 410 H 1233 V 794 H 455 V 834',
    flow: 'stt',
    fromId: 'worker-2',
    toId: 'router-a',
    color: '#E9B44C',
    durationSec: 3.6,
  },
  {
    key: 'worker2-routerb',
    d: 'M 1198 410 H 1233 V 794 H 1040 V 834',
    flow: 'stt',
    fromId: 'worker-2',
    toId: 'router-b',
    color: '#E9B44C',
    durationSec: 3.1,
    dashed: true,
  },

  // Monitor peer mesh (subtle)
  {
    key: 'mon-master-vm1',
    d: 'M 280 654 H 666 V 572',
    flow: 'monitor',
    fromId: 'monitor-master',
    toId: 'monitor-vm1',
    color: '#8AA88B',
    durationSec: 3.8,
    dashed: true,
  },
  {
    key: 'mon-vm1-vm2',
    d: 'M 684 572 V 654 H 806 V 750 H 1114 V 696',
    flow: 'monitor',
    fromId: 'monitor-vm1',
    toId: 'monitor-vm2',
    color: '#8AA88B',
    durationSec: 4.1,
    dashed: true,
  },
];

function statusToneColors(status: ComponentHealthStatus, defaultAccent: string) {
  switch (status) {
    case 'DOWN':
      return { stroke: '#E5534B', fill: '#301717', badgeBg: '#531E1C', badgeFg: '#FFB4AE', dot: '#FF6B61' };
    case 'DEGRADED':
      return { stroke: '#E0A23B', fill: '#282014', badgeBg: '#423115', badgeFg: '#FBD38D', dot: '#F0B44C' };
    case 'UNKNOWN':
      return { stroke: '#7A8588', fill: '#1D211E', badgeBg: '#2C3230', badgeFg: '#CFD6D2', dot: '#9AA4A0' };
    case 'UNMONITORED':
      return { stroke: '#8D846D', fill: '#1F1E19', badgeBg: '#2F2C22', badgeFg: '#DDD5C0', dot: '#AFA68E' };
    case 'UP':
    default:
      return { stroke: defaultAccent, fill: '#1B201C', badgeBg: '#1F3324', badgeFg: '#A8E6B8', dot: '#52D1A0' };
  }
}

export const TopologyMap: React.FC<TopologyMapProps> = ({
  summary,
  isStale = false,
  selectedId,
  onSelect,
}) => {
  const [flowFilter, setFlowFilter] = useState<FlowFilter>('all');
  const [animating, setAnimating] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setAnimating(false);
    };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const getRawStatus = (id: ComponentId): ComponentHealthStatus =>
    summary.byId[id]?.status ?? (UNMONITORED_HOST_IDS.includes(id) ? 'UNMONITORED' : 'UNKNOWN');

  const isParentVmDown = (id: ComponentId): boolean => {
    const parentVm = NODE_VM_MAP.get(id);
    if (!parentVm || UNMONITORED_HOST_IDS.includes(parentVm)) return false;
    return getRawStatus(parentVm) === 'DOWN';
  };

  const getEffectiveStatus = (id: ComponentId): ComponentHealthStatus => {
    if (isParentVmDown(id)) return 'DOWN';
    return getRawStatus(id);
  };

  const isNodeHighlighted = (node: CanvasNodeSpec) =>
    flowFilter === 'all' || node.flows.includes(flowFilter);

  const isConnectorHighlighted = (conn: ConnectorSpec) =>
    flowFilter === 'all' || conn.flow === flowFilter;

  const mobileComponents = useMemo(() => {
    return summary.sortedAll.filter((entry) => {
      const id = entry.meta.id;
      if (flowFilter === 'all') return true;
      if (flowFilter === 'public-api') {
        return ['public-ingress', 'tunnel-master', 'tunnel-vm2', 'caddy-master', 'caddy-vm2', 'api-1', 'api-2'].includes(id);
      }
      if (flowFilter === 'mysql') {
        return ['mysql-node1', 'mysql-node2', 'mysql-node3', 'mysql-router-1', 'mysql-router-2'].includes(id);
      }
      if (flowFilter === 'minio') {
        return ['minio-1', 'minio-2'].includes(id);
      }
      if (flowFilter === 'stt') {
        return ['worker-1', 'worker-2', 'router-a', 'router-b', 'vm-router-a', 'vm-router-b'].includes(id);
      }
      return true;
    });
  }, [flowFilter, summary.sortedAll]);

  const selectedEntry: ResolvedComponentStatus | null = selectedId
    ? summary.byId[selectedId] ?? null
    : null;

  const effectiveAnimating = animating && !isStale;

  const renderAppVmHeader = (
    id: VmHostId,
    x: number,
    y: number,
    w: number,
    title: string,
    ip: string,
  ) => {
    const st = getRawStatus(id);
    const isDown = st === 'DOWN';
    const tone = statusToneColors(st, '#52D1A0');
    const pillText = STATUS_TEXT_LABEL[st];
    const pillW = pillText.length > 9 ? 94 : 62;
    return (
      <g
        key={id}
        className="eco-clickable"
        data-vm-host={id}
        data-vm-state={isDown ? 'unreachable' : st.toLowerCase()}
        role="button"
        tabIndex={0}
        aria-label={`${title} (${ip}) — ${isDown ? 'VM tidak terjangkau · Down' : pillText}`}
        onClick={() => onSelect(id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(id);
          }
        }}
      >
        <rect
          x={x}
          y={y}
          width={w}
          height={44}
          rx={5}
          fill={isDown ? '#391919' : selectedId === id ? '#273128' : '#1D231E'}
          stroke={isDown ? '#E5534B' : selectedId === id ? '#E07A5F' : '#313B32'}
          strokeWidth={isDown || selectedId === id ? 1.5 : 1}
        />
        <text x={x + 10} y={y + 18} className="eco-host-title">
          {title}
        </text>
        {isDown ? (
          <text x={x + 10} y={y + 34} className="eco-vm-unreachable">
            VM tidak terjangkau · {ip}
          </text>
        ) : (
          <text x={x + 10} y={y + 34} className="eco-host-ip">
            {ip}
          </text>
        )}
        <rect
          x={x + w - pillW - 7}
          y={y + 12}
          width={pillW}
          height={19}
          rx={3}
          fill={tone.badgeBg}
          stroke={tone.stroke}
          strokeOpacity={0.6}
          strokeWidth={0.8}
        />
        <circle cx={x + w - pillW} cy={y + 21.5} r={2.6} fill={tone.dot} />
        <text x={x + w - pillW + 7} y={y + 25} className="eco-pill-text" fill={tone.badgeFg}>
          {pillText}
        </text>
      </g>
    );
  };

  const renderExternalVmBadge = (id: VmHostId, x: number, y: number, w: number, title: string) => {
    const tone = statusToneColors('UNMONITORED', '#8D846D');
    const pillText = 'Host belum dipantau';
    return (
      <g
        key={id}
        className="eco-clickable"
        role="button"
        tabIndex={0}
        aria-label={`${title} — ${pillText}`}
        onClick={() => onSelect(id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(id);
          }
        }}
      >
        <rect
          x={x}
          y={y}
          width={w}
          height={60}
          rx={5}
          fill={selectedId === id ? '#2D2A20' : '#1E1D17'}
          stroke={selectedId === id ? '#E9B44C' : '#524B3C'}
          strokeWidth={selectedId === id ? 1.5 : 1}
        />
        <text x={x + 10} y={y + 19} className="eco-host-title">
          {title}
        </text>
        <text x={x + 10} y={y + 33} className="eco-host-ip">
          HTTPS Eksternal · :443
        </text>
        <rect
          x={x + 10}
          y={y + 39}
          width={118}
          height={16}
          rx={3}
          fill={tone.badgeBg}
          stroke={tone.stroke}
          strokeOpacity={0.6}
          strokeWidth={0.8}
        />
        <circle cx={x + 18} cy={y + 47} r={2.4} fill={tone.dot} />
        <text x={x + 25} y={y + 50.2} className="eco-pill-text" fill={tone.badgeFg}>
          {pillText}
        </text>
      </g>
    );
  };

  const vmMasterDown = getRawStatus('vm-master') === 'DOWN';
  const vm1Down = getRawStatus('vm1') === 'DOWN';
  const vm2Down = getRawStatus('vm2') === 'DOWN';

  return (
    <section id="arsitektur" className="ops-section reveal-section" aria-labelledby="arch-heading">
      <div className="ops-section-head">
        <div>
          <span className="section-kicker mono">BAGIAN 02 · TOPOLOGI REALTIME</span>
          <h2 id="arch-heading">Peta arsitektur</h2>
          <p>Baris 1 Publik · Baris 2 Tiga VM Tailscale · Baris 3 Eksternal 9Router HTTPS</p>
        </div>

        <div className="eco-toolbar">
          <div className="ops-filter-bar" role="group" aria-label="Filter alur arsitektur">
            {FLOW_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className="ops-filter-btn"
                aria-pressed={flowFilter === tab.id}
                onClick={() => setFlowFilter(tab.id)}
              >
                <span className="eco-tab-dot" aria-hidden="true" />
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="eco-anim-toggle"
            aria-pressed={effectiveAnimating}
            disabled={isStale}
            onClick={() => setAnimating((prev) => !prev)}
          >
            <span className="eco-anim-glyph" aria-hidden="true">
              {effectiveAnimating ? '❚❚' : '▶'}
            </span>
            {isStale
              ? 'Animasi Dijeda (Kedaluwarsa)'
              : effectiveAnimating
                ? 'Animasi Aktif'
                : 'Animasi Dijeda'}
          </button>
        </div>
      </div>

      {/* Desktop 3-Row Iron-Gall Blueprint Canvas */}
      <div className="arch-desktop eco-canvas-frame" role="region" aria-label="Topologi staging">
        <svg
          className="eco-svg"
          viewBox="0 0 1240 940"
          role="img"
          aria-label="Diagram alur 3 baris 5 VM ICLABS lengkap dengan nama node, alamat IP, port, dan status realtime"
        >
          <defs>
            <pattern id="eco-grid" width="28" height="28" patternUnits="userSpaceOnUse">
              <path
                d="M 28 0 L 0 0 0 28"
                fill="none"
                stroke="#F6F1E4"
                strokeOpacity="0.045"
                strokeWidth="1"
              />
            </pattern>
            <filter id="eco-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="2.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <rect x="0" y="0" width="1240" height="940" fill="#171B17" />
          <rect x="0" y="0" width="1240" height="940" fill="url(#eco-grid)" />

          {/* ROW 1: Public Ingress Zone */}
          <rect
            x="26"
            y="18"
            width="1188"
            height="114"
            rx="8"
            fill="#1A201B"
            fillOpacity="0.58"
            stroke="#3B493E"
            strokeDasharray="5 5"
          />
          <rect x="40" y="10" width="176" height="17" rx="3" fill="#171B17" />
          <text x="46" y="22" className="eco-zone-label">
            PUBLIC INGRESS · HTTPS
          </text>

          {/* ROW 2: Three Horizontally Aligned App VMs (exact same y=178..724) */}
          <rect
            data-vm-group="vm-master"
            data-vm-down={vmMasterDown ? 'true' : 'false'}
            x="26"
            y="178"
            width="270"
            height="546"
            rx="8"
            fill={vmMasterDown ? '#2A1414' : '#1A1F1B'}
            fillOpacity={vmMasterDown ? 0.82 : 0.58}
            stroke={vmMasterDown ? '#E5534B' : '#3A463C'}
            strokeWidth={vmMasterDown ? 2 : 1.1}
            strokeDasharray={vmMasterDown ? undefined : '5 5'}
          />
          <rect x="40" y="170" width="160" height="17" rx="3" fill="#171B17" />
          <text
            x="46"
            y="182"
            className={vmMasterDown ? 'eco-zone-label eco-zone-label-down' : 'eco-zone-label'}
          >
            TAILSCALE · VM_MASTER
          </text>
          {renderAppVmHeader('vm-master', 42, 192, 238, 'VM_MASTER', '100.118.113.122')}

          <rect
            data-vm-group="vm1"
            data-vm-down={vm1Down ? 'true' : 'false'}
            x="354"
            y="178"
            width="422"
            height="546"
            rx="8"
            fill={vm1Down ? '#2A1414' : '#1A1F1B'}
            fillOpacity={vm1Down ? 0.82 : 0.58}
            stroke={vm1Down ? '#E5534B' : '#3A463C'}
            strokeWidth={vm1Down ? 2 : 1.1}
            strokeDasharray={vm1Down ? undefined : '5 5'}
          />
          <rect x="368" y="170" width="128" height="17" rx="3" fill="#171B17" />
          <text
            x="374"
            y="182"
            className={vm1Down ? 'eco-zone-label eco-zone-label-down' : 'eco-zone-label'}
          >
            TAILSCALE · VM1
          </text>
          {renderAppVmHeader('vm1', 370, 192, 390, 'VM1', '100.125.42.2')}

          <rect
            data-vm-group="vm2"
            data-vm-down={vm2Down ? 'true' : 'false'}
            x="836"
            y="178"
            width="378"
            height="546"
            rx="8"
            fill={vm2Down ? '#2A1414' : '#1A1F1B'}
            fillOpacity={vm2Down ? 0.82 : 0.58}
            stroke={vm2Down ? '#E5534B' : '#3A463C'}
            strokeWidth={vm2Down ? 2 : 1.1}
            strokeDasharray={vm2Down ? undefined : '5 5'}
          />
          <rect x="850" y="170" width="128" height="17" rx="3" fill="#171B17" />
          <text
            x="856"
            y="182"
            className={vm2Down ? 'eco-zone-label eco-zone-label-down' : 'eco-zone-label'}
          >
            TAILSCALE · VM2
          </text>
          {renderAppVmHeader('vm2', 852, 192, 346, 'VM2', '100.110.1.65')}

          {/* ROW 3: Single External 9Router Group (y=806..924) */}
          <rect
            x="26"
            y="806"
            width="1188"
            height="118"
            rx="8"
            fill="#1D1C17"
            fillOpacity="0.68"
            stroke="#5D5645"
            strokeDasharray="5 5"
          />
          <rect x="40" y="798" width="212" height="17" rx="3" fill="#171B17" />
          <text x="46" y="810" className="eco-zone-label eco-zone-label-warm">
            EKSTERNAL · 9ROUTER HTTPS
          </text>
          <rect
            x="46"
            y="826"
            width="562"
            height="84"
            rx="6"
            fill="#1A1914"
            stroke="#4F483A"
            strokeDasharray="3 3"
          />
          <rect
            x="632"
            y="826"
            width="562"
            height="84"
            rx="6"
            fill="#1A1914"
            stroke="#4F483A"
            strokeDasharray="3 3"
          />
          {renderExternalVmBadge('vm-router-a', 58, 838, 216, 'VM_9ROUTER_A')}
          {renderExternalVmBadge('vm-router-b', 644, 838, 216, 'VM_9ROUTER_B')}

          {/* Gutter-Only Orthogonal Connectors */}
          <g className="eco-connectors">
            {CONNECTORS.map((conn) => {
              const fromStatus: ComponentHealthStatus =
                conn.fromId === 'clients' ? 'UP' : getEffectiveStatus(conn.fromId);
              const toStatus = getEffectiveStatus(conn.toId);
              const broken = fromStatus === 'DOWN' || toStatus === 'DOWN';
              const uncertain = fromStatus === 'UNKNOWN' || toStatus === 'UNKNOWN';
              const highlighted = isConnectorHighlighted(conn);
              const shouldFlow = effectiveAnimating && highlighted && !broken && !uncertain;
              const strokeColor = broken ? '#C94A43' : uncertain ? '#7A8588' : conn.color;
              const strokeOpacity = !highlighted
                ? 0.14
                : broken
                  ? 0.55
                  : uncertain
                    ? 0.35
                    : conn.flow === 'monitor'
                      ? 0.36
                      : 0.78;

              return (
                <g
                  key={conn.key}
                  data-connector={conn.key}
                  data-dim={highlighted ? 'false' : 'true'}
                  data-flowing={shouldFlow ? 'true' : 'false'}
                >
                  <path
                    d={conn.d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={highlighted && !broken ? 1.8 : 1.3}
                    strokeOpacity={strokeOpacity}
                    strokeDasharray={broken || uncertain || conn.dashed ? '4 4' : undefined}
                  />
                  {shouldFlow && (
                    <>
                      <circle r="3.4" fill={conn.color} filter="url(#eco-glow)">
                        <animateMotion
                          dur={`${conn.durationSec}s`}
                          repeatCount="indefinite"
                          path={conn.d}
                        />
                      </circle>
                      {conn.bidirectional && (
                        <circle r="2.8" fill={conn.color} fillOpacity="0.85" filter="url(#eco-glow)">
                          <animateMotion
                            dur={`${conn.durationSec}s`}
                            begin={`${(conn.durationSec / 2).toFixed(2)}s`}
                            repeatCount="indefinite"
                            keyPoints="1;0"
                            keyTimes="0;1"
                            calcMode="linear"
                            path={conn.d}
                          />
                        </circle>
                      )}
                    </>
                  )}
                  {conn.badge && highlighted && (
                    <g transform={`translate(${conn.badge.x}, ${conn.badge.y})`}>
                      <rect
                        x={-(conn.badge.text.length * 3.6 + 8)}
                        y="-9"
                        width={conn.badge.text.length * 7.2 + 16}
                        height="18"
                        rx="4"
                        fill="#171B17"
                        stroke={broken ? '#C94A43' : conn.color}
                        strokeOpacity="0.7"
                        strokeWidth="0.9"
                      />
                      <text
                        x="0"
                        y="3.5"
                        textAnchor="middle"
                        className="eco-edge-badge"
                        fill={broken ? '#FFB4AE' : '#EDE7D7'}
                      >
                        {conn.badge.text}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>

          {/* Row 1 Left: Static Public Clients Card */}
          <g opacity={flowFilter === 'all' || flowFilter === 'public-api' ? 1 : 0.35}>
            <rect
              x="140"
              y="42"
              width="340"
              height="72"
              rx="6"
              fill="#1B201C"
              stroke="#52D1A0"
              strokeOpacity="0.58"
              strokeWidth="1.2"
            />
            <rect x="140" y="42" width="340" height="3" rx="1.5" fill="#52D1A0" />
            <text x="154" y="61" className="eco-node-eyebrow" fill="#8CD7B8">
              KLIEN PUBLIK
            </text>
            <text x="154" y="82" className="eco-node-title">
              Browser &amp; Flutter Android
            </text>
            <text x="154" y="100" className="eco-node-port">
              Web Status &amp; Aplikasi Asisten · HTTPS :443
            </text>
          </g>

          {/* Interactive Live Node Cards (Name + IP/Host + Port + Status Badge) */}
          {CANVAS_NODES.map((node) => {
            const parentDown = isParentVmDown(node.id);
            const st = getEffectiveStatus(node.id);
            const tone = statusToneColors(st, node.accent);
            const highlighted = isNodeHighlighted(node);
            const isSelected = selectedId === node.id;
            const label = STATUS_TEXT_LABEL[st];
            const pillW = label.length > 9 ? 88 : label.length > 6 ? 68 : 54;
            const isWideCard = node.w >= 290;

            return (
              <g
                key={node.id}
                className="eco-clickable"
                data-node-id={node.id}
                data-node-status={st}
                opacity={highlighted ? 1 : 0.28}
                role="button"
                tabIndex={0}
                aria-label={`${node.label} (${node.ipLabel} · ${node.portLabel}) — ${parentDown ? 'Down · VM tidak terjangkau' : label}`}
                aria-pressed={isSelected}
                onClick={() => onSelect(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(node.id);
                  }
                }}
              >
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.w}
                  height={node.h}
                  rx="6"
                  fill={tone.fill}
                  stroke={isSelected ? '#F6F1E4' : tone.stroke}
                  strokeOpacity={isSelected || st === 'DOWN' || st === 'DEGRADED' ? 1 : 0.65}
                  strokeWidth={isSelected || st === 'DOWN' ? 1.8 : 1.1}
                />
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.w}
                  height="3"
                  rx="1.5"
                  fill={st === 'DOWN' ? '#E5534B' : st === 'DEGRADED' ? '#E0A23B' : node.accent}
                />
                <text x={node.x + 11} y={node.y + 19} className="eco-node-eyebrow" fill={tone.badgeFg}>
                  {node.eyebrow}
                </text>

                <rect
                  x={node.x + node.w - pillW - 8}
                  y={node.y + 8}
                  width={pillW}
                  height="17"
                  rx="3"
                  fill={tone.badgeBg}
                  stroke={tone.stroke}
                  strokeOpacity="0.6"
                  strokeWidth="0.8"
                />
                <circle cx={node.x + node.w - pillW} cy={node.y + 16.5} r="2.6" fill={tone.dot} />
                <text
                  x={node.x + node.w - pillW + 6.5}
                  y={node.y + 19.8}
                  className="eco-pill-text"
                  fill={tone.badgeFg}
                >
                  {label}
                </text>

                {/* 1) Nama Node */}
                <text x={node.x + 11} y={node.y + 40} className="eco-node-title">
                  {node.label}
                </text>

                {/* 2) IP / Host & 3) Port */}
                {isWideCard ? (
                  <text x={node.x + 11} y={node.y + 58} className="eco-node-port">
                    {node.ipLabel} · {node.portLabel}
                  </text>
                ) : (
                  <>
                    <text
                      x={node.x + 11}
                      y={node.y + 56}
                      className={parentDown ? 'eco-vm-unreachable' : 'eco-node-ip'}
                    >
                      {parentDown ? 'VM tidak terjangkau' : node.ipLabel}
                    </text>
                    <text x={node.x + 11} y={node.y + 72} className="eco-node-port">
                      {node.portLabel}
                    </text>
                  </>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Mobile Scannable Service List (<= 768px, zero horizontal scroll, shows Name + IP + Port + Status) */}
      <div className="arch-mobile" aria-label="Daftar layanan seluler">
        <div className="arch-mobile-flow-compact">
          <span>Baris 1: Browser/Android → Cloudflare Tunnel (:443)</span>
          <span>Baris 2: VM_MASTER · VM1 · VM2 (Tailscale)</span>
          <span>Baris 3: 9Router A &amp; B (HTTPS :443 · host belum dipantau)</span>
        </div>

        <ul className="arch-mobile-list">
          {mobileComponents.map((entry) => {
            const isUnmonitoredHost = UNMONITORED_HOST_IDS.includes(entry.meta.id);
            const parentDown = isParentVmDown(entry.meta.id);
            const effectiveStatus = parentDown ? 'DOWN' : entry.status;
            const vmDownSelf = entry.meta.category === 'host' && entry.status === 'DOWN';

            return (
              <li key={entry.meta.id}>
                <button
                  type="button"
                  className="arch-mobile-row"
                  data-status={effectiveStatus}
                  aria-pressed={selectedId === entry.meta.id}
                  onClick={() => onSelect(entry.meta.id)}
                >
                  <div className="arch-mobile-row-top">
                    <div className="arch-mobile-row-title">
                      <strong>{entry.meta.name}</strong>
                      <span>
                        {vmDownSelf || parentDown
                          ? `${entry.meta.vmLabel} (${entry.meta.ip}) · VM tidak terjangkau`
                          : `${entry.meta.vmLabel} · ${entry.meta.ip}`}
                      </span>
                      <code className="arch-mobile-port mono">{entry.meta.port}</code>
                    </div>
                    <StatusPill
                      status={effectiveStatus}
                      compact
                      labelOverride={isUnmonitoredHost ? 'Host belum dipantau' : undefined}
                    />
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Click Detail Panel */}
      <div className="arch-inspector" aria-live="polite">
        {selectedEntry ? (
          <div className="arch-inspector-grid">
            <div>
              <div className="arch-inspector-head">
                <strong>{selectedEntry.meta.name}</strong>
                <code className="arch-id-chip mono">{selectedEntry.meta.id}</code>
                <StatusPill
                  status={getEffectiveStatus(selectedEntry.meta.id)}
                  compact
                  labelOverride={
                    UNMONITORED_HOST_IDS.includes(selectedEntry.meta.id)
                      ? 'Host belum dipantau'
                      : undefined
                  }
                />
              </div>
              <p className="arch-inspector-impact">
                {isParentVmDown(selectedEntry.meta.id)
                  ? `VM tidak terjangkau (${selectedEntry.meta.vmLabel}); layanan ini tidak dapat dicapai hingga host pulih.`
                  : selectedEntry.impactNote}
              </p>
            </div>
            <dl className="arch-inspector-meta">
              <div>
                <dt>Host &amp; Container</dt>
                <dd className="mono">
                  {selectedEntry.meta.vmLabel} ({selectedEntry.meta.ip}) · {selectedEntry.meta.container}
                </dd>
              </div>
              <div>
                <dt>Port &amp; Probe</dt>
                <dd>
                  <code className="mono">{selectedEntry.meta.port}</code> — {selectedEntry.meta.probeMeaning}
                </dd>
              </div>
              <div>
                <dt>Diperiksa (WITA)</dt>
                <dd className="mono">
                  {UNMONITORED_HOST_IDS.includes(selectedEntry.meta.id)
                    ? 'Host belum dipantau'
                    : formatWitaClockSeconds(selectedEntry.checkedAt)}
                </dd>
              </div>
            </dl>
          </div>
        ) : (
          <p className="arch-inspector-placeholder">
            Klik simpul atau host pada peta untuk melihat detail container, port, IP, dan cakupan probe.
          </p>
        )}
      </div>
    </section>
  );
};
