import { STABLE_COMPONENT_IDS, UNMONITORED_HOST_IDS, type ComponentId } from '../pages/stagingTopology';

export type ComponentHealthStatus = 'UP' | 'DEGRADED' | 'DOWN' | 'UNKNOWN' | 'UNMONITORED';

export interface StatusComponentReading {
  id: string;
  status: ComponentHealthStatus;
  checkedAt: string | null;
}

export interface PublicStatusSnapshot {
  updatedAt: string;
  components: StatusComponentReading[];
}

const VALID_STATUSES = new Set<ComponentHealthStatus>([
  'UP',
  'DEGRADED',
  'DOWN',
  'UNKNOWN',
  'UNMONITORED',
]);

export function parsePublicStatusSnapshot(raw: unknown): PublicStatusSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Format snapshot status tidak valid.');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.updatedAt !== 'string' || Number.isNaN(Date.parse(obj.updatedAt))) {
    throw new Error('Timestamp updatedAt tidak valid.');
  }
  if (!Array.isArray(obj.components)) {
    throw new Error('Daftar components tidak valid.');
  }

  const components: StatusComponentReading[] = [];
  for (const item of obj.components) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id !== 'string') continue;
    const status = typeof entry.status === 'string' && VALID_STATUSES.has(entry.status as ComponentHealthStatus)
      ? (entry.status as ComponentHealthStatus)
      : 'UNKNOWN';
    const checkedAt =
      typeof entry.checkedAt === 'string' && !Number.isNaN(Date.parse(entry.checkedAt))
        ? entry.checkedAt
        : null;
    components.push({ id: entry.id, status, checkedAt });
  }

  return {
    updatedAt: obj.updatedAt,
    components,
  };
}

export async function fetchPublicStatus(baseUrl = ''): Promise<PublicStatusSnapshot> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const response = await fetch(`${cleanBase}/status/v1`, {
    method: 'GET',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const json: unknown = await response.json();
  return parsePublicStatusSnapshot(json);
}

export function createSampleStatusSnapshot(
  overrides: Partial<Record<ComponentId, ComponentHealthStatus>> = {},
  updatedAtIso: string = new Date().toISOString(),
): PublicStatusSnapshot {
  return {
    updatedAt: updatedAtIso,
    components: STABLE_COMPONENT_IDS.map((id) => {
      const isUnmonitoredHost = UNMONITORED_HOST_IDS.includes(id);
      const status: ComponentHealthStatus =
        overrides[id] ?? (isUnmonitoredHost ? 'UNMONITORED' : 'UP');
      return {
        id,
        status,
        checkedAt: status === 'UNMONITORED' || status === 'UNKNOWN' ? null : updatedAtIso,
      };
    }),
  };
}
