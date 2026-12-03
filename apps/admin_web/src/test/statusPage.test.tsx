import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HomePage } from '../pages/HomePage';
import { STABLE_COMPONENT_IDS } from '../pages/stagingTopology';
import { createSampleStatusSnapshot, fetchPublicStatus } from '../api/statusClient';
import { buildOperationalSummary, formatWitaTimestampFull } from '../utils/statusSummary';

describe('ICLABS Operational Status Page & /status/v1 Contract', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('opens the interactive diagram by default and filters visible connections', () => {
    const snapshot = createSampleStatusSnapshot({ vm2: 'DOWN' }, new Date().toISOString());
    render(<HomePage statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }} />);

    const diagram = screen.getByRole('region', { name: 'Topologi staging' });
    expect(diagram).toBeVisible();
    expect(within(diagram).getByRole('button', { name: /VM2.*VM tidak terjangkau.*Down/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Replikasi DB MySQL/i }));
    expect(diagram.querySelector('[data-connector="mysql-sync-1-3"]')).toHaveAttribute('data-dim', 'false');
    expect(diagram.querySelector('[data-connector="minio-repl"]')).toHaveAttribute('data-dim', 'true');
  });

  it('defines all 26 stable component IDs matching the /status/v1 contract', () => {
    expect(STABLE_COMPONENT_IDS).toHaveLength(26);
    const expectedIds = [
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
    ];
    expect([...STABLE_COMPONENT_IDS].sort()).toEqual([...expectedIds].sort());
  });

  it('displays Belum diketahui on initial load when /status/v1 has no snapshot yet', async () => {
    const failingFetcher = vi.fn().mockRejectedValue(new Error('HTTP 503'));
    render(<HomePage signedIn={false} statusOptions={{ fetcher: failingFetcher, pollIntervalMs: 0 }} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Status layanan belum diketahui' })).toBeInTheDocument();
    });
    expect(screen.queryByText('Kedaluwarsa')).not.toBeInTheDocument();
    expect(screen.getAllByText('Belum diketahui').length).toBeGreaterThan(0);
    // UNMONITORED hosts still show Host belum dipantau and are not counted as outages
    expect(screen.getAllByText('Host belum dipantau').length).toBeGreaterThanOrEqual(2);
  });

  it('renders normal state with WITA timestamps, 5 VMs, and UNMONITORED hosts excluded from outages', () => {
    // 2026-12-03T04:15:30.000Z -> 3 Des 2026, 12:15:30 WITA
    const nowIso = new Date().toISOString();
    const snapshot = createSampleStatusSnapshot({}, nowIso);
    const summary = buildOperationalSummary(snapshot);

    expect(summary.overallTone).toBe('normal');
    expect(summary.counts.up).toBe(24);
    expect(summary.counts.down).toBe(0);
    expect(summary.counts.degraded).toBe(0);
    expect(summary.counts.unmonitored).toBe(2);
    expect(summary.incidents).toHaveLength(0);

    expect(formatWitaTimestampFull('2026-12-03T04:15:30.000Z')).toBe('3 Des 2026, 12:15:30 WITA');

    render(
      <HomePage
        signedIn={false}
        statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Semua layanan beroperasi normal' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Gangguan & perhatian aktif/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Kedaluwarsa')).not.toBeInTheDocument();

    // All 5 VMs and verified staging ports present
    expect(screen.getAllByText('VM_MASTER').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('VM1').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('VM2').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('VM_9ROUTER_A').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('VM_9ROUTER_B').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('127.0.0.1:18080 → caddy:8080').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('presensi-monitor-vm2').length).toBeGreaterThanOrEqual(1);
  });

  it('sorts outages first (DOWN before DEGRADED before UNKNOWN) and groups children when a VM is DOWN', () => {
    const nowIso = new Date().toISOString();
    const snapshot = createSampleStatusSnapshot(
      {
        'api-2': 'DOWN',
        'router-a': 'DEGRADED',
        'router-b': 'UNKNOWN',
      },
      nowIso,
    );

    render(
      <HomePage
        signedIn={false}
        statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }}
      />,
    );

    const incidentHeading = screen.getByRole('heading', { name: /Gangguan & perhatian aktif/i });
    const archHeading = screen.getByRole('heading', { name: 'Peta arsitektur' });
    // Incidents section appears BEFORE architecture map in DOM order
    expect(
      incidentHeading.compareDocumentPosition(archHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const incidentSection = incidentHeading.closest('section')!;
    const items = within(incidentSection).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Down');
    expect(items[0]).toHaveTextContent('Backend API 2');
    expect(items[1]).toHaveTextContent('Terganggu');
    expect(items[1]).toHaveTextContent('Layanan 9Router A');
    expect(items[2]).toHaveTextContent('Belum diketahui');
    expect(items[2]).toHaveTextContent('Layanan 9Router B');

    // Verify VM-down grouping collapses impacted child services into the VM incident
    const vmDownSnapshot = createSampleStatusSnapshot(
      {
        vm1: 'DOWN',
        'api-1': 'DOWN',
        'worker-1': 'DOWN',
        'mysql-node1': 'DOWN',
        'mysql-router-1': 'DOWN',
        'minio-1': 'DOWN',
        'monitor-vm1': 'DOWN',
      },
      nowIso,
    );
    const vmDownSummary = buildOperationalSummary(vmDownSnapshot);
    expect(vmDownSummary.incidents).toHaveLength(1);
    expect(vmDownSummary.incidents[0].meta.id).toBe('vm1');
    expect(vmDownSummary.incidents[0].groupedChildren).toContain('api-1');
  });

  it('retains last snapshot and displays Kedaluwarsa when snapshot is older than 45s', () => {
    const staleIso = new Date(Date.now() - 60_000).toISOString();
    const snapshot = createSampleStatusSnapshot({}, staleIso);

    render(
      <HomePage
        signedIn={false}
        statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }}
      />,
    );

    expect(screen.getByText('Kedaluwarsa')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/lebih dari 45 detik/i);
    // Last snapshot data is still retained
    expect(screen.getByRole('heading', { name: 'Semua layanan beroperasi normal' })).toBeInTheDocument();
  });

  it('retains last snapshot with Kedaluwarsa on HTTP error and polls every 10 seconds', async () => {
    vi.useFakeTimers();
    const freshSnapshot = createSampleStatusSnapshot({ 'minio-2': 'DEGRADED' }, new Date().toISOString());
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(freshSnapshot)
      .mockRejectedValueOnce(new Error('HTTP 503'));

    render(<HomePage signedIn={false} statusOptions={{ fetcher, pollIntervalMs: 10_000 }} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: '1 komponen sedang terganggu' })).toBeInTheDocument();
    expect(screen.queryByText('Kedaluwarsa')).not.toBeInTheDocument();

    // Advance 10 seconds -> 2nd poll fails with HTTP 503 -> retains snapshot & shows Kedaluwarsa
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Kedaluwarsa')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/Permintaan terbaru ke \/status\/v1 gagal/i);
    expect(screen.getByRole('heading', { name: '1 komponen sedang terganggu' })).toBeInTheDocument();
  });

  it('Condition 1: single container DOWN pauses broken paths, keeps VM normal, and every map node displays Name + IP/Host + Port + Status', () => {
    const snapshot = createSampleStatusSnapshot({ 'worker-2': 'DOWN' }, new Date().toISOString());
    const { container } = render(
      <HomePage signedIn={false} statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }} />,
    );

    // Section 1 Official Home (#beranda) renders BEFORE Section 2 Peta Arsitektur (#arsitektur)
    const heroHeading = screen.getByRole('heading', { name: /Platform Presensi Asisten/i });
    const archHeading = screen.getByRole('heading', { name: 'Peta arsitektur' });
    expect(
      heroHeading.compareDocumentPosition(archHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText('Presensi QR & Idempotency')).toBeInTheDocument();
    expect(screen.getByText('Logbook Suara AI 9Router')).toBeInTheDocument();
    expect(screen.getByText('MySQL 8 InnoDB Cluster HA')).toBeInTheDocument();
    expect(screen.getByText('Dual MinIO SHA-256 & Dual Ingress')).toBeInTheDocument();

    // VM2 group stays normal; worker-2 node is DOWN
    expect(container.querySelector('[data-vm-group="vm2"]')).toHaveAttribute('data-vm-down', 'false');
    expect(container.querySelector('[data-node-id="worker-2"]')).toHaveAttribute('data-node-status', 'DOWN');

    // Paths touching worker-2 pause; healthy paths keep flowing
    expect(container.querySelector('[data-connector="worker2-minio2"]')).toHaveAttribute('data-flowing', 'false');
    expect(container.querySelector('[data-connector="worker2-routera"]')).toHaveAttribute('data-flowing', 'false');
    expect(container.querySelector('[data-connector="worker1-routera"]')).toHaveAttribute('data-flowing', 'true');
    expect(container.querySelector('[data-connector="caddy-master-api1"]')).toHaveAttribute('data-flowing', 'true');

    // Every map node displays Name + IP/Host + Port + Status cleanly
    const api1Node = container.querySelector('[data-node-id="api-1"]')!;
    expect(api1Node).toHaveTextContent('Backend API 1');
    expect(api1Node).toHaveTextContent('100.125.42.2');
    expect(api1Node).toHaveTextContent(':3100 → :3000');
    expect(api1Node).toHaveTextContent('Normal');

    const caddyVm2Node = container.querySelector('[data-node-id="caddy-vm2"]')!;
    expect(caddyVm2Node).toHaveTextContent('Caddy VM2');
    expect(caddyVm2Node).toHaveTextContent('127.0.0.1');
    expect(caddyVm2Node).toHaveTextContent(':18080 → :8080');

    const routerANode = container.querySelector('[data-node-id="router-a"]')!;
    expect(routerANode).toHaveTextContent('Layanan 9Router A');
    expect(routerANode).toHaveTextContent('HTTPS Eksternal');
    expect(routerANode).toHaveTextContent('HTTPS :443');

    // Clicking a node reveals port, container, and probe in the detail panel
    const worker2Node = container.querySelector('[data-node-id="worker-2"]')!;
    fireEvent.click(worker2Node);
    const inspector = container.querySelector('.arch-inspector')!;
    expect(inspector).toHaveTextContent('presensi-worker-2');
    expect(inspector).toHaveTextContent('127.0.0.1:3200 → :3100');
  });

  it('Condition 2: confirmed VM DOWN reddens entire VM group + all inner containers with VM tidak terjangkau and pauses its paths', () => {
    const snapshot = createSampleStatusSnapshot(
      {
        vm2: 'DOWN',
        'tunnel-vm2': 'DOWN',
        'caddy-vm2': 'DOWN',
        'api-2': 'DOWN',
        'worker-2': 'UNKNOWN',
        'mysql-router-2': 'UNKNOWN',
        'mysql-node2': 'DOWN',
        'minio-2': 'UNKNOWN',
        'monitor-vm2': 'UNKNOWN',
      },
      new Date().toISOString(),
    );
    const { container } = render(
      <HomePage signedIn={false} statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }} />,
    );

    expect(container.querySelector('[data-vm-group="vm2"]')).toHaveAttribute('data-vm-down', 'true');
    expect(container.querySelector('[data-vm-group="vm1"]')).toHaveAttribute('data-vm-down', 'false');
    expect(container.querySelector('[data-vm-host="vm2"]')).toHaveTextContent('VM tidak terjangkau');

    // ALL inner containers of VM2 resolve visually to DOWN even if child reported UNKNOWN
    for (const childId of ['tunnel-vm2', 'caddy-vm2', 'api-2', 'worker-2', 'mysql-router-2', 'mysql-node2', 'minio-2', 'monitor-vm2']) {
      expect(container.querySelector(`[data-node-id="${childId}"]`)).toHaveAttribute('data-node-status', 'DOWN');
    }

    // Paths touching VM2 pause; healthy VM_MASTER <-> VM1 paths stay flowing
    expect(container.querySelector('[data-connector="ingress-tunnel-vm2"]')).toHaveAttribute('data-flowing', 'false');
    expect(container.querySelector('[data-connector="mysql-sync-1-2"]')).toHaveAttribute('data-flowing', 'false');
    expect(container.querySelector('[data-connector="minio-repl"]')).toHaveAttribute('data-flowing', 'false');
    expect(container.querySelector('[data-connector="caddy-master-api1"]')).toHaveAttribute('data-flowing', 'true');
    expect(container.querySelector('[data-connector="mysql-sync-1-3"]')).toHaveAttribute('data-flowing', 'true');
  });

  it('keeps VM group normal and shows Belum diketahui when monitor signal is lost while VM is reachable', () => {
    const snapshot = createSampleStatusSnapshot(
      {
        vm2: 'UP',
        'api-2': 'UNKNOWN',
        'worker-2': 'UNKNOWN',
        'minio-2': 'UNKNOWN',
      },
      new Date().toISOString(),
    );
    const { container } = render(
      <HomePage signedIn={false} statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }} />,
    );

    expect(container.querySelector('[data-vm-group="vm2"]')).toHaveAttribute('data-vm-down', 'false');
    expect(container.querySelector('[data-node-id="api-2"]')).toHaveAttribute('data-node-status', 'UNKNOWN');
    expect(container.querySelector('[data-node-id="api-2"]')).toHaveTextContent('Belum diketahui');
    expect(container.querySelector('[data-connector="api2-router2"]')).toHaveAttribute('data-flowing', 'false');
    expect(container.querySelector('[data-connector="minio-repl"]')).toHaveAttribute('data-flowing', 'false');
    expect(container.querySelector('[data-connector="caddy-master-api1"]')).toHaveAttribute('data-flowing', 'true');
  });

  it('Condition 3: repeated /status/v1 failures retain last snapshot with Kedaluwarsa and pause all map flow animations', async () => {
    vi.useFakeTimers();
    const freshSnapshot = createSampleStatusSnapshot({}, new Date().toISOString());
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(freshSnapshot)
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockRejectedValueOnce(new Error('HTTP 503'));

    const { container } = render(
      <HomePage signedIn={false} statusOptions={{ fetcher, pollIntervalMs: 10_000 }} />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelectorAll('[data-flowing="true"]').length).toBeGreaterThan(0);

    // 1st failure
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    // 2nd consecutive failure
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Kedaluwarsa')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/gagal berulang \(2x\)/i);
    expect(screen.getByRole('heading', { name: 'Semua layanan beroperasi normal' })).toBeInTheDocument();
    // ALL flow animations are paused while stale
    expect(container.querySelectorAll('[data-flowing="true"]')).toHaveLength(0);
  });

  it('fetchPublicStatus calls /status/v1 with cache: no-store', async () => {
    const sample = createSampleStatusSnapshot({}, '2026-12-03T12:00:00.000Z');
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify(sample), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    });
    globalThis.fetch = mockFetch as typeof fetch;

    const result = await fetchPublicStatus('');
    expect(result.updatedAt).toBe('2026-12-03T12:00:00.000Z');
    expect(result.components).toHaveLength(26);
    expect(mockFetch).toHaveBeenCalledWith(
      '/status/v1',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
  });
});
