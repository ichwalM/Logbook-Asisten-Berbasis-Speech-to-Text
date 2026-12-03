import type {
  AdminAttendanceDetail,
  AdminAttendanceItem,
  AdminLogbookItem,
  AdminSummaryResponse,
  AttendanceRecord,
  CreateLaboratoryInput,
  CreateUserInput,
  HealthStatus,
  LaboratoryDetail,
  LogbookDetail,
  LoginResponse,
  PaginatedList,
  UpdateLaboratoryInput,
  UpdateUserInput,
  UserProfile,
} from '../types/api';
import { authStorage } from './authStorage';
import { ApiRequestError, type AdminApiClient } from './client';

function createSampleWavBlob(): Blob {
  const sampleRate = 8000;
  const numSamples = 4000;
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples, true);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(128 + 20 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
    view.setUint8(44 + i, sample);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

function paginate<T>(items: T[], page = 1, limit = 20): PaginatedList<T> {
  const safePage = Math.max(1, page);
  const safeLimit = Math.max(1, limit);
  const start = (safePage - 1) * safeLimit;
  return {
    items: items.slice(start, start + safeLimit),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total_items: items.length,
      total_pages: Math.max(1, Math.ceil(items.length / safeLimit)),
    },
  };
}

export function createMockApiClient(): AdminApiClient {
  const adminUser: UserProfile = {
    user_id: '019a0000-0000-7000-8000-000000000001',
    nim: 'ADMIN001',
    email: 'admin@lab.ac.id',
    full_name: 'Administrator',
    role: 'ADMIN',
    status: 'ACTIVE',
    created_at: '2026-11-01T01:00:00Z',
  };

  let labs: LaboratoryDetail[] = [
    {
      lab_id: '019a0001-0000-7000-8000-000000000001',
      lab_code: 'LAB-JAR',
      name: 'Lab Jaringan',
      room: 'Ruang A.02',
      status: 'ACTIVE',
      qr_version: 1,
      qr_payload: 'LABQR:v1:LAB-JAR:88412a9c4e',
      qr_rotated_at: '2026-12-02T00:00:00Z',
    },
    {
      lab_id: '019a0001-0000-7000-8000-000000000002',
      lab_code: 'LAB-PRO',
      name: 'Lab Pemrograman',
      room: 'Ruang A.04',
      status: 'ACTIVE',
      qr_version: 1,
      qr_payload: 'LABQR:v1:LAB-PRO:55290c1b7d',
      qr_rotated_at: '2026-12-02T00:00:00Z',
    },
    {
      lab_id: '019a0001-0000-7000-8000-000000000003',
      lab_code: 'LAB-BD',
      name: 'Lab Basis Data',
      room: 'Ruang B.01',
      status: 'ACTIVE',
      qr_version: 1,
      qr_payload: 'LABQR:v1:LAB-BD:77103f2a90',
      qr_rotated_at: '2026-12-02T00:00:00Z',
    },
  ];

  const assistantNames = [
    'Dinda Pratiwi',
    'Fikri Ramadhan',
    'Nabila Putri',
    'Arya Pratama',
    'Salma Azzahra',
    'Raka Saputra',
    'Putri Ardianti',
    'Rizky Maulana',
    'Alya Firdaus',
    'Bayu Santoso',
    'Nadia Rahma',
    'Farhan Akbar',
  ];

  let users: UserProfile[] = [
    adminUser,
    ...assistantNames.map((name, idx) => ({
      user_id: `019a0002-0000-7000-8000-${String(idx + 1).padStart(12, '0')}`,
      nim: String(24061001 + idx),
      email: `${name.toLowerCase().replace(/\s+/g, '.')}@lab.ac.id`,
      full_name: name,
      role: 'ASSISTANT' as const,
      status: 'ACTIVE' as const,
      created_at: '2026-11-10T01:00:00Z',
    })),
  ];

  const rawEntries: Array<[number, number, string, AdminAttendanceItem['status'], string?, string?]> = [
    [1, 0, '2026-12-02T02:45:00Z', 'CHECKED_IN'],
    [2, 1, '2026-12-02T02:30:00Z', 'PENDING_LOGBOOK', '2026-12-02T04:20:00Z'],
    [3, 2, '2026-12-02T02:05:00Z', 'COMPLETED', '2026-12-02T04:00:00Z', '2026-12-02T04:06:00Z'],
    [4, 0, '2026-12-02T01:42:00Z', 'CHECKED_IN'],
    [5, 1, '2026-12-02T01:20:00Z', 'PENDING_LOGBOOK', '2026-12-02T03:50:00Z'],
    [6, 0, '2026-12-02T01:00:00Z', 'COMPLETED', '2026-12-02T03:00:00Z', '2026-12-02T03:05:00Z'],
    [7, 1, '2026-12-02T00:58:00Z', 'CHECKED_IN'],
    [8, 0, '2026-12-02T00:40:00Z', 'COMPLETED', '2026-12-02T02:20:00Z', '2026-12-02T02:27:00Z'],
    [9, 2, '2026-12-02T00:15:00Z', 'PENDING_LOGBOOK', '2026-12-02T02:15:00Z'],
    [10, 1, '2026-12-02T00:07:00Z', 'CHECKED_IN'],
    [11, 0, '2026-12-02T00:02:00Z', 'COMPLETED', '2026-12-02T02:00:00Z', '2026-12-02T02:08:00Z'],
    [12, 2, '2026-12-02T00:00:00Z', 'CHECKED_IN'],
  ];

  let attendance: AdminAttendanceItem[] = rawEntries.map(
    ([userIdx, labIdx, checkIn, status, checkOut, completedAt], i) => {
      const user = users[userIdx];
      const lab = labs[labIdx];
      const attId = `019a0003-0000-7000-8000-${String(i + 1).padStart(12, '0')}`;
      const lbId = `019a0004-0000-7000-8000-${String(i + 1).padStart(12, '0')}`;
      const isManual = i === 10;
      const isReadyReview = i === 1;
      const isProcessing = i === 4;

      const logbook: LogbookDetail | null =
        status === 'CHECKED_IN'
          ? null
          : {
              logbook_id: lbId,
              attendance_id: attId,
              status:
                status === 'COMPLETED'
                  ? 'CONFIRMED'
                  : isReadyReview
                    ? 'READY_REVIEW'
                    : isProcessing
                      ? 'PROCESSING'
                      : 'DRAFT',
              has_audio: !isManual && i !== 8,
              audio_content_type: !isManual && i !== 8 ? 'audio/mp4' : null,
              audio_size_bytes: !isManual && i !== 8 ? 148290 : null,
              audio_sha256:
                !isManual && i !== 8
                  ? 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
                  : null,
              audio_primary_node: !isManual && i !== 8 ? 'minio-1' : null,
              replicated_to_secondary: status === 'COMPLETED' && !isManual,
              raw_transcript:
                status === 'COMPLETED' && !isManual
                  ? `Hari ini saya bantu praktikum di ${lab.name}, menyiapkan perangkat lab, lalu mencatat kendala kabel dan software yang muncul selama sesi.`
                  : isReadyReview
                    ? `Tadi saya mendampingi kelas praktikum di ${lab.name}, mengecek instalasi IDE mahasiswa dan membantu debugging tugas modul empat.`
                    : null,
              ai_formatted_text:
                status === 'COMPLETED' && !isManual
                  ? `1. Mendampingi praktikum di ${lab.name}.\n2. Menyiapkan dan memeriksa kesiapan perangkat laboratorium.\n3. Mencatat kendala teknis selama sesi berlangsung.`
                  : isReadyReview
                    ? `1. Mendampingi praktikum di ${lab.name}.\n2. Memeriksa instalasi IDE pada perangkat mahasiswa.\n3. Membantu proses debugging tugas modul 4.`
                    : null,
              final_text:
                status === 'COMPLETED'
                  ? isManual
                    ? `Input manual: Mendampingi praktikum di ${lab.name}, memeriksa koneksi switch, dan merapikan inventaris ruang.`
                    : `1. Mendampingi praktikum di ${lab.name}.\n2. Menyiapkan dan memeriksa kesiapan perangkat laboratorium.\n3. Mencatat kendala teknis selama sesi berlangsung.`
                  : null,
              source:
                status === 'COMPLETED'
                  ? isManual
                    ? 'MANUAL_FALLBACK'
                    : 'AI_REVIEWED'
                  : isReadyReview
                    ? 'AI_REVIEWED'
                    : null,
              stt_provider: !isManual && (status === 'COMPLETED' || isReadyReview) ? 'router_a' : null,
              formatter_provider:
                !isManual && (status === 'COMPLETED' || isReadyReview) ? 'router_a' : null,
              confirmed_at: completedAt ?? null,
              version: 1,
            };

      return {
        attendance_id: attId,
        user_id: user.user_id,
        lab_id: lab.lab_id,
        lab_code: lab.lab_code,
        lab_name: lab.name,
        room: lab.room,
        business_date: '2026-12-02',
        checked_in_at: checkIn,
        checkout_scanned_at: checkOut ?? null,
        checked_out_at: status === 'COMPLETED' ? (checkOut ?? null) : null,
        completed_at: completedAt ?? null,
        status,
        version: 1,
        assistant: {
          user_id: user.user_id,
          nim: user.nim,
          email: user.email,
          full_name: user.full_name,
        },
        logbook,
      };
    },
  );

  const buildAdminLogbooks = (): AdminLogbookItem[] =>
    attendance
      .filter((a) => a.logbook !== null && a.logbook !== undefined)
      .map((a) => ({
        ...a.logbook!,
        assistant: a.assistant
          ? {
              user_id: a.assistant.user_id,
              nim: a.assistant.nim,
              full_name: a.assistant.full_name,
            }
          : undefined,
        lab: {
          lab_id: a.lab_id,
          lab_code: a.lab_code || '',
          lab_name: a.lab_name || '',
          room: a.room,
        },
        attendance: {
          business_date: a.business_date,
          checked_in_at: a.checked_in_at,
          checkout_scanned_at: a.checkout_scanned_at,
          checked_out_at: a.checked_out_at,
          completed_at: a.completed_at,
          status: a.status,
        },
      }));

  return {
    isMock: true,

    async login(login: string, password: string): Promise<LoginResponse> {
      const normalized = login.trim().toLowerCase();
      const matched = users.find(
        (u) => u.email.toLowerCase() === normalized || u.nim.toLowerCase() === normalized,
      );
      if (!matched || password.length < 4) {
        throw new ApiRequestError('Email/NIM atau kata sandi tidak valid.', 401, 'AUTH_INVALID');
      }
      if (matched.status !== 'ACTIVE') {
        throw new ApiRequestError('Akun tidak aktif.', 403, 'ACCOUNT_DISABLED');
      }
      if (matched.role !== 'ADMIN') {
        throw new ApiRequestError('Akun ini tidak memiliki akses dashboard admin.', 403, 'FORBIDDEN');
      }
      const res: LoginResponse = {
        access_token: 'mock-admin-access-token',
        refresh_token: 'mock-admin-refresh-token',
        token_type: 'Bearer',
        expires_in: 900,
        user: matched,
      };
      authStorage.saveSession(res.access_token, res.refresh_token, res.user);
      return res;
    },

    async logout(): Promise<void> {
      authStorage.clear();
    },

    async getMe(): Promise<UserProfile> {
      const saved = authStorage.getUser();
      if (!saved) {
        throw new ApiRequestError('Sesi tidak ditemukan.', 401, 'AUTH_INVALID');
      }
      return saved;
    },

    async getHealth(): Promise<HealthStatus> {
      return {
        status: 'ok',
        service: 'api',
        instance_id: 'mock-local',
        db: 'ok',
        minio: { primary: 'ok', secondary: 'ok' },
        uptime_seconds: 1200,
        timestamp: new Date().toISOString(),
      };
    },

    async getSummary(): Promise<AdminSummaryResponse> {
      const activeCount = attendance.filter((a) => a.status === 'CHECKED_IN').length;
      const pendingList = attendance.filter((a) => a.status === 'PENDING_LOGBOOK');
      const completedCount = attendance.filter((a) => a.status === 'COMPLETED').length;

      return {
        date: '2026-12-02',
        stats: {
          total_sessions: attendance.length,
          active_count: activeCount,
          pending_logbook_count: pendingList.length,
          completed_count: completedCount,
          total_labs: labs.length,
          active_assistants: users.filter((u) => u.role === 'ASSISTANT' && u.status === 'ACTIVE').length,
        },
        lab_activity: labs.map((lab) => ({
          lab_id: lab.lab_id,
          lab_code: lab.lab_code,
          lab_name: lab.name,
          room: lab.room,
          session_count: attendance.filter((a) => a.lab_id === lab.lab_id).length,
        })),
        pending_queue: pendingList.slice(0, 4),
        recent_sessions: attendance.slice(0, 6),
        system_status: {
          instance_id: 'mock-local',
          db_status: 'ok',
          minio_primary: 'ok',
          minio_secondary: 'ok',
          queued_stt_jobs: 1,
          queued_replication_jobs: 0,
        },
      };
    },

    async listAttendance(params = {}) {
      const q = (params.search ?? '').trim().toLowerCase();
      const filtered = attendance.filter((item) => {
        if (params.lab_id && item.lab_id !== params.lab_id) return false;
        if (params.lab_code && item.lab_code !== params.lab_code) return false;
        if (params.status && item.status !== params.status) return false;
        if (params.date && item.business_date !== params.date) return false;
        const text = `${item.assistant?.full_name ?? ''} ${item.assistant?.nim ?? ''} ${item.lab_name ?? ''}`.toLowerCase();
        if (q && !text.includes(q)) return false;
        return true;
      });
      return paginate(filtered, params.page ?? 1, params.limit ?? 20);
    },

    async getAttendanceDetail(attendanceId: string): Promise<AdminAttendanceDetail> {
      const found = attendance.find((a) => a.attendance_id === attendanceId);
      if (!found) {
        throw new ApiRequestError('Data presensi tidak ditemukan.', 404, 'NOT_FOUND');
      }
      return {
        ...found,
        audit_logs: [
          {
            audit_id: `aud-${found.attendance_id}-1`,
            event_type: 'ATTENDANCE_CHECKED_IN',
            actor_user_id: found.user_id,
            created_at: found.checked_in_at,
          },
          ...(found.checkout_scanned_at
            ? [
                {
                  audit_id: `aud-${found.attendance_id}-2`,
                  event_type: 'ATTENDANCE_CHECKOUT_SCANNED',
                  actor_user_id: found.user_id,
                  created_at: found.checkout_scanned_at,
                },
              ]
            : []),
          ...(found.completed_at
            ? [
                {
                  audit_id: `aud-${found.attendance_id}-3`,
                  event_type: 'LOGBOOK_CONFIRMED',
                  actor_user_id: found.user_id,
                  created_at: found.completed_at,
                },
              ]
            : []),
        ],
      };
    },

    async voidAttendance(attendanceId: string, _reason: string): Promise<AttendanceRecord> {
      let updated: AdminAttendanceItem | null = null;
      attendance = attendance.map((a) => {
        if (a.attendance_id !== attendanceId) return a;
        updated = { ...a, status: 'VOIDED', version: a.version + 1 };
        return updated;
      });
      if (!updated) {
        throw new ApiRequestError('Data presensi tidak ditemukan.', 404, 'NOT_FOUND');
      }
      return updated;
    },

    async listLogbooks(params = {}) {
      const q = (params.search ?? '').trim().toLowerCase();
      const filtered = buildAdminLogbooks().filter((item) => {
        if (params.lab_id && item.lab?.lab_id !== params.lab_id) return false;
        if (params.lab_code && item.lab?.lab_code !== params.lab_code) return false;
        if (params.status && item.status !== params.status) return false;
        if (params.source && item.source !== params.source) return false;
        const text = `${item.assistant?.full_name ?? ''} ${item.assistant?.nim ?? ''} ${item.lab?.lab_name ?? ''}`.toLowerCase();
        if (q && !text.includes(q)) return false;
        return true;
      });
      return paginate(filtered, params.page ?? 1, params.limit ?? 20);
    },

    async getLogbookDetail(logbookId: string): Promise<AdminLogbookItem> {
      const found = buildAdminLogbooks().find((l) => l.logbook_id === logbookId);
      if (!found) {
        throw new ApiRequestError('Logbook tidak ditemukan.', 404, 'NOT_FOUND');
      }
      return found;
    },

    async fetchLogbookAudioBlob(logbookId: string) {
      return {
        blob: createSampleWavBlob(),
        filename: `logbook_${logbookId}.wav`,
        contentType: 'audio/wav',
        sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      };
    },

    async listUsers(params = {}) {
      const q = (params.search ?? '').trim().toLowerCase();
      const filtered = users.filter((u) => {
        if (params.role && u.role !== params.role) return false;
        if (params.status && u.status !== params.status) return false;
        if (q && !`${u.full_name} ${u.nim} ${u.email}`.toLowerCase().includes(q)) return false;
        return true;
      });
      return paginate(filtered, params.page ?? 1, params.limit ?? 50);
    },

    async createUser(input: CreateUserInput): Promise<UserProfile> {
      if (
        users.some(
          (u) => u.email.toLowerCase() === input.email.toLowerCase() || u.nim === input.nim,
        )
      ) {
        throw new ApiRequestError('Email atau NIM sudah terdaftar.', 409, 'DUPLICATE_USER');
      }
      const created: UserProfile = {
        user_id: `019a0009-0000-7000-8000-${String(Date.now()).slice(-12)}`,
        full_name: input.full_name.trim(),
        nim: input.nim.trim(),
        email: input.email.trim().toLowerCase(),
        role: input.role,
        status: 'ACTIVE',
        created_at: new Date().toISOString(),
      };
      users = [created, ...users];
      return created;
    },

    async updateUser(userId: string, input: UpdateUserInput): Promise<UserProfile> {
      let updated: UserProfile | null = null;
      users = users.map((u) => {
        if (u.user_id !== userId) return u;
        updated = {
          ...u,
          full_name: input.full_name?.trim() ?? u.full_name,
          nim: input.nim?.trim() ?? u.nim,
          email: input.email?.trim().toLowerCase() ?? u.email,
          role: input.role ?? u.role,
          status: input.status ?? u.status,
        };
        return updated;
      });
      if (!updated) {
        throw new ApiRequestError('Akun tidak ditemukan.', 404, 'NOT_FOUND');
      }
      return updated;
    },

    async listLaboratories(params = {}) {
      const filtered = labs.filter((l) => !params.status || l.status === params.status);
      return paginate(filtered, params.page ?? 1, params.limit ?? 50);
    },

    async createLaboratory(input: CreateLaboratoryInput): Promise<LaboratoryDetail> {
      const code = input.lab_code.trim().toUpperCase();
      if (labs.some((l) => l.lab_code.toUpperCase() === code)) {
        throw new ApiRequestError('Kode laboratorium sudah digunakan.', 409, 'DUPLICATE_LAB');
      }
      const token = Math.random().toString(16).slice(2, 12);
      const created: LaboratoryDetail = {
        lab_id: `019a0008-0000-7000-8000-${String(Date.now()).slice(-12)}`,
        lab_code: code,
        name: input.name.trim(),
        room: input.room?.trim() || null,
        status: 'ACTIVE',
        qr_version: 1,
        qr_payload: `LABQR:v1:${code}:${token}`,
        qr_rotated_at: new Date().toISOString(),
      };
      labs = [...labs, created];
      return created;
    },

    async updateLaboratory(labId: string, input: UpdateLaboratoryInput): Promise<LaboratoryDetail> {
      let updated: LaboratoryDetail | null = null;
      labs = labs.map((l) => {
        if (l.lab_id !== labId) return l;
        updated = {
          ...l,
          name: input.name?.trim() ?? l.name,
          room: input.room !== undefined ? input.room.trim() || null : l.room,
          status: input.status ?? l.status,
        };
        return updated;
      });
      if (!updated) {
        throw new ApiRequestError('Laboratorium tidak ditemukan.', 404, 'NOT_FOUND');
      }
      return updated;
    },

    async rotateLaboratoryQr(labId: string): Promise<LaboratoryDetail> {
      let rotated: LaboratoryDetail | null = null;
      labs = labs.map((l) => {
        if (l.lab_id !== labId) return l;
        const nextVersion = l.qr_version + 1;
        const token = Math.random().toString(16).slice(2, 12);
        rotated = {
          ...l,
          qr_version: nextVersion,
          qr_payload: `LABQR:v${nextVersion}:${l.lab_code}:${token}`,
          qr_rotated_at: new Date().toISOString(),
        };
        return rotated;
      });
      if (!rotated) {
        throw new ApiRequestError('Laboratorium tidak ditemukan.', 404, 'NOT_FOUND');
      }
      return rotated;
    },
  };
}
