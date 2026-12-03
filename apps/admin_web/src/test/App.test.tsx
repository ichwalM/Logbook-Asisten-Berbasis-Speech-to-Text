import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { createMockApiClient } from '../api/mockClient';
import { createSampleStatusSnapshot } from '../api/statusClient';
import { authStorage } from '../api/authStorage';

describe('Admin Dashboard & Public Routing SPA', () => {
  beforeEach(() => {
    authStorage.clear();
    window.history.replaceState(null, '', '/#ringkasan');
  });

  it('shows strictly empty admin login form at /login and logs in to /admin', async () => {
    window.history.replaceState(null, '', '/login');
    const api = createMockApiClient();
    render(<App apiClient={api} />);

    expect(screen.getByRole('heading', { name: 'Masuk ke panel admin' })).toBeInTheDocument();
    const login = screen.getByLabelText('Email atau NIM');
    const password = screen.getByLabelText('Kata sandi');
    expect(login).toHaveValue('');
    expect(login).not.toHaveAttribute('placeholder');
    expect(password).toHaveValue('');
    expect(password).not.toHaveAttribute('placeholder');

    fireEvent.change(login, { target: { value: 'admin@lab.ac.id' } });
    fireEvent.change(password, { target: { value: 'admin123' } });
    fireEvent.click(screen.getByRole('button', { name: /Masuk ke panel admin/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Ringkasan presensi' })).toBeInTheDocument();
    });

    expect(screen.getByText('Sesi hari ini')).toBeInTheDocument();
    expect(screen.getByText('Presensi terbaru')).toBeInTheDocument();
    expect(screen.getByText('Aktivitas per lab')).toBeInTheDocument();
    expect(screen.getByText('Status sistem')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/admin');
  });

  it('shows the public operational status homepage at / and /#arsitektur with /login link', async () => {
    window.history.replaceState(null, '', '/#arsitektur');
    const snapshot = createSampleStatusSnapshot({}, new Date().toISOString());
    render(
      <App
        apiClient={createMockApiClient()}
        statusOptions={{ initialSnapshot: snapshot, pollIntervalMs: 0 }}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Semua layanan beroperasi normal' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Peta arsitektur' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Inventaris container & port' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Masuk admin/i })[0]).toHaveAttribute('href', '/login');
    expect(document.getElementById('arsitektur')).toBeInTheDocument();

    // Selecting a node reveals its verified staging port & container in the inspector
    const mysql3Btn = screen.getAllByRole('button', { name: /^MySQL 3\b/i })[0];
    fireEvent.click(mysql3Btn);
    expect(mysql3Btn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByText('presensi-mysql-node3').length).toBeGreaterThanOrEqual(1);
  });

  it('navigates across all 5 admin screens and shows raw transcript separately from confirmed logbook', async () => {
    const api = createMockApiClient();
    await api.login('admin@lab.ac.id', 'admin123');
    render(<App apiClient={api} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Ringkasan presensi' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Logbook' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Logbook' })).toBeInTheDocument();
    });

    const detailBtn = await screen.findByRole('button', {
      name: /Lihat detail logbook Nabila Putri/i,
    });
    fireEvent.click(detailBtn);

    await waitFor(() => {
      expect(screen.getByText('Isi logbook (Terkonfirmasi)')).toBeInTheDocument();
      expect(screen.getByText('Transkrip mentah (STT)')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Rekaman suara privat' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tutup detail' }));

    fireEvent.click(screen.getByRole('button', { name: 'Asisten' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Asisten' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Laboratorium & QR/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Laboratorium & QR/i })).toBeInTheDocument();
    });

    const labBtn = await screen.findByRole('button', { name: /Lihat detail dan QR Lab Jaringan/i });
    fireEvent.click(labBtn);

    await waitFor(() => {
      expect(screen.getByText('Kode QR laboratorium')).toBeInTheDocument();
      expect(screen.getByText('QR v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Rotasi QR sekarang/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ya, rotasi QR/i }));

    await waitFor(() => {
      expect(screen.getByText('QR v2')).toBeInTheDocument();
    });
  });

  it('blocks non-admin accounts from accessing admin dashboard', async () => {
    const api = createMockApiClient();
    render(<App apiClient={api} />);

    fireEvent.change(screen.getByLabelText('Email atau NIM'), {
      target: { value: '24061001' },
    });
    fireEvent.change(screen.getByLabelText('Kata sandi'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Masuk ke panel admin/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/tidak memiliki akses/i);
    });
  });
});
