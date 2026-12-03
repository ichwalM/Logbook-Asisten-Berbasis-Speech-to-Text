import type { AttendanceStatus, LogbookSource, LogbookStatus } from '../types/api';

const WITA_OFFSET_MS = 8 * 60 * 60 * 1000;

export function formatWitaDateHeader(date = new Date()): string {
  try {
    const formatted = new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Asia/Makassar',
    }).format(date);
    return `${formatted} · WITA`;
  } catch {
    return `${date.toISOString().slice(0, 10)} · WITA`;
  }
}

export function formatWitaTime(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const wita = new Date(parsed.getTime() + WITA_OFFSET_MS);
  const hh = String(wita.getUTCHours()).padStart(2, '0');
  const mm = String(wita.getUTCMinutes()).padStart(2, '0');
  return `${hh}.${mm}`;
}

export function formatWitaDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const wita = new Date(parsed.getTime() + WITA_OFFSET_MS);
  const y = wita.getUTCFullYear();
  const m = String(wita.getUTCMonth() + 1).padStart(2, '0');
  const d = String(wita.getUTCDate()).padStart(2, '0');
  const hh = String(wita.getUTCHours()).padStart(2, '0');
  const mm = String(wita.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm} WITA`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function getAvatarTone(seed: string): '0' | '1' | '2' {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 3;
  }
  return String(Math.abs(hash) % 3) as '0' | '1' | '2';
}

export function attendanceStatusMeta(status: AttendanceStatus | string): {
  label: string;
  tone: '' | 'pending' | 'done' | 'neutral';
} {
  switch (status) {
    case 'CHECKED_IN':
      return { label: 'Sedang di lab', tone: '' };
    case 'PENDING_LOGBOOK':
      return { label: 'Menunggu logbook', tone: 'pending' };
    case 'COMPLETED':
      return { label: 'Selesai', tone: 'done' };
    case 'VOIDED':
      return { label: 'Dibatalkan', tone: 'neutral' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

export function logbookStatusMeta(status?: LogbookStatus | string | null): {
  label: string;
  tone: '' | 'pending' | 'done' | 'neutral';
} {
  switch (status) {
    case 'CONFIRMED':
      return { label: 'Terkonfirmasi', tone: 'done' };
    case 'READY_REVIEW':
      return { label: 'Siap ditinjau', tone: 'pending' };
    case 'MANUAL_REVIEW':
      return { label: 'Input manual', tone: 'pending' };
    case 'PROCESSING':
      return { label: 'Memproses AI', tone: '' };
    case 'DRAFT':
    case 'AUDIO_PENDING':
      return { label: 'Menunggu audio', tone: 'pending' };
    default:
      return { label: status || 'Belum ada', tone: 'neutral' };
  }
}

export function logbookSourceMeta(source?: LogbookSource | string | null): {
  label: string;
  kind: 'ai' | 'manual' | 'neutral';
} {
  if (!source) return { label: 'Belum tercatat', kind: 'neutral' };
  const normalized = source.toUpperCase();
  if (normalized === 'MANUAL_FALLBACK' || normalized.includes('MANUAL')) {
    return { label: 'Fallback Manual', kind: 'manual' };
  }
  if (normalized === 'AI_REVIEWED' || normalized.includes('AI')) {
    return { label: 'AI · Ditinjau', kind: 'ai' };
  }
  return { label: source, kind: 'neutral' };
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isAdminRole(role?: string | null): boolean {
  return (role || '').toUpperCase() === 'ADMIN';
}
