import type {
  AdminAttendanceDetail,
  AdminAttendanceItem,
  AdminLogbookItem,
  AdminSummaryResponse,
  ApiEnvelope,
  AttendanceRecord,
  CreateLaboratoryInput,
  CreateUserInput,
  HealthStatus,
  LaboratoryDetail,
  LoginResponse,
  PaginatedList,
  UpdateLaboratoryInput,
  UpdateUserInput,
  UserProfile,
} from '../types/api';
import { authStorage } from './authStorage';
import { ApiRequestError, type AdminApiClient } from './client';

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      sp.set(key, String(value));
    }
  });
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export function createLiveApiClient(baseUrl: string): AdminApiClient {
  let refreshInFlight: Promise<boolean> | null = null;

  async function attemptRefresh(): Promise<boolean> {
    if (refreshInFlight) return refreshInFlight;
    const refreshToken = authStorage.getRefreshToken();
    if (!refreshToken) return false;

    refreshInFlight = (async () => {
      try {
        const res = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ refresh_token: refreshToken }),
        });
        if (!res.ok) return false;
        const json = (await res.json()) as ApiEnvelope<LoginResponse>;
        if (json.success && json.data?.access_token && json.data?.refresh_token) {
          authStorage.saveTokens(json.data.access_token, json.data.refresh_token);
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();

    return refreshInFlight;
  }

  async function request<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      skipAuth?: boolean;
      retried?: boolean;
    } = {},
  ): Promise<{ data: T; meta?: ApiEnvelope<T>['meta'] }> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (!options.skipAuth) {
      const token = authStorage.getAccessToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      throw new ApiRequestError(
        `Gagal terhubung ke server API: ${err instanceof Error ? err.message : String(err)}`,
        0,
        'NETWORK_ERROR',
        true,
      );
    }

    const isAuthPath = path.includes('/auth/login') || path.includes('/auth/refresh');
    if (response.status === 401 && !options.retried && !options.skipAuth && !isAuthPath) {
      const refreshed = await attemptRefresh();
      if (refreshed) {
        return request<T>(path, { ...options, retried: true });
      }
      authStorage.clear();
    }

    if (response.status === 204) {
      return { data: undefined as T };
    }

    let payload: ApiEnvelope<T> | null = null;
    try {
      payload = (await response.json()) as ApiEnvelope<T>;
    } catch {
      payload = null;
    }

    if (response.ok && payload && payload.success === true) {
      return { data: payload.data, meta: payload.meta };
    }

    if (payload && payload.error) {
      throw new ApiRequestError(
        payload.error.message || `Permintaan gagal (HTTP ${response.status})`,
        response.status,
        payload.error.code || `HTTP_${response.status}`,
        Boolean(payload.error.retryable),
      );
    }

    throw new ApiRequestError(
      `Server mengembalikan status HTTP ${response.status}`,
      response.status,
      `HTTP_${response.status}`,
      response.status >= 500,
    );
  }

  return {
    isMock: false,

    async login(login: string, password: string): Promise<LoginResponse> {
      const { data } = await request<LoginResponse>('/api/v1/auth/login', {
        method: 'POST',
        body: { login: login.trim(), password, device_label: 'admin-web' },
        skipAuth: true,
      });
      authStorage.saveSession(data.access_token, data.refresh_token, data.user);
      return data;
    },

    async logout(): Promise<void> {
      const refreshToken = authStorage.getRefreshToken();
      if (refreshToken) {
        try {
          await request('/api/v1/auth/logout', {
            method: 'POST',
            body: { refresh_token: refreshToken },
          });
        } catch {
          // Best-effort revoke
        }
      }
      authStorage.clear();
    },

    async getMe(): Promise<UserProfile> {
      const { data } = await request<UserProfile>('/api/v1/me');
      return data;
    },

    async getHealth(): Promise<HealthStatus> {
      const { data, meta } = await request<HealthStatus>('/api/v1/health', { skipAuth: true });
      return {
        ...data,
        instance_id: data.instance_id || meta?.instance_id || 'unknown',
      };
    },

    async getSummary(date?: string): Promise<AdminSummaryResponse> {
      const qs = buildQuery({ date });
      const { data } = await request<AdminSummaryResponse>(`/api/v1/admin/summary${qs}`);
      return data;
    },

    async listAttendance(params = {}): Promise<PaginatedList<AdminAttendanceItem>> {
      const qs = buildQuery({
        search: params.search,
        lab_id: params.lab_id,
        lab_code: params.lab_code,
        status: params.status,
        date: params.date,
        page: params.page ?? 1,
        limit: params.limit ?? 20,
      });
      const { data } = await request<PaginatedList<AdminAttendanceItem>>(
        `/api/v1/admin/attendance${qs}`,
      );
      return data;
    },

    async getAttendanceDetail(attendanceId: string): Promise<AdminAttendanceDetail> {
      const { data } = await request<AdminAttendanceDetail>(
        `/api/v1/admin/attendance/${attendanceId}`,
      );
      return data;
    },

    async voidAttendance(attendanceId: string, reason: string): Promise<AttendanceRecord> {
      const { data } = await request<AttendanceRecord>(
        `/api/v1/admin/attendance/${attendanceId}/void`,
        {
          method: 'POST',
          body: { reason },
        },
      );
      return data;
    },

    async listLogbooks(params = {}): Promise<PaginatedList<AdminLogbookItem>> {
      const qs = buildQuery({
        search: params.search,
        lab_id: params.lab_id,
        lab_code: params.lab_code,
        status: params.status,
        source: params.source,
        page: params.page ?? 1,
        limit: params.limit ?? 20,
      });
      const { data } = await request<PaginatedList<AdminLogbookItem>>(
        `/api/v1/admin/logbooks${qs}`,
      );
      return data;
    },

    async getLogbookDetail(logbookId: string): Promise<AdminLogbookItem> {
      const { data } = await request<AdminLogbookItem>(`/api/v1/admin/logbooks/${logbookId}`);
      return data;
    },

    async fetchLogbookAudioBlob(logbookId: string) {
      const send = async (retried = false): Promise<Response> => {
        const token = authStorage.getAccessToken();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(`${baseUrl}/api/v1/admin/logbooks/${logbookId}/audio`, {
          headers,
        });
        if (res.status === 401 && !retried) {
          const ok = await attemptRefresh();
          if (ok) return send(true);
        }
        return res;
      };
      const res = await send();
      if (!res.ok) {
        throw new ApiRequestError(
          `Audio tidak tersedia atau gagal diunduh (HTTP ${res.status}).`,
          res.status,
          `HTTP_${res.status}`,
        );
      }
      const contentType = res.headers.get('content-type') || 'audio/mp4';
      const sha256 = res.headers.get('x-audio-sha256');
      const ext = contentType.includes('wav')
        ? 'wav'
        : contentType.includes('mpeg')
          ? 'mp3'
          : 'm4a';
      const blob = await res.blob();
      return {
        blob,
        filename: `logbook_${logbookId}.${ext}`,
        contentType,
        sha256,
      };
    },

    async listUsers(params = {}): Promise<PaginatedList<UserProfile>> {
      const qs = buildQuery({
        search: params.search,
        role: params.role,
        status: params.status,
        page: params.page ?? 1,
        limit: params.limit ?? 50,
      });
      const { data } = await request<PaginatedList<UserProfile>>(`/api/v1/admin/users${qs}`);
      return data;
    },

    async createUser(input: CreateUserInput): Promise<UserProfile> {
      const { data } = await request<UserProfile>('/api/v1/admin/users', {
        method: 'POST',
        body: input,
      });
      return data;
    },

    async updateUser(userId: string, input: UpdateUserInput): Promise<UserProfile> {
      const { data } = await request<UserProfile>(`/api/v1/admin/users/${userId}`, {
        method: 'PATCH',
        body: input,
      });
      return data;
    },

    async listLaboratories(params = {}): Promise<PaginatedList<LaboratoryDetail>> {
      const qs = buildQuery({
        status: params.status,
        page: params.page ?? 1,
        limit: params.limit ?? 50,
      });
      const { data } = await request<PaginatedList<LaboratoryDetail>>(
        `/api/v1/admin/laboratories${qs}`,
      );
      return data;
    },

    async createLaboratory(input: CreateLaboratoryInput): Promise<LaboratoryDetail> {
      const { data } = await request<LaboratoryDetail>('/api/v1/admin/laboratories', {
        method: 'POST',
        body: input,
      });
      return data;
    },

    async updateLaboratory(labId: string, input: UpdateLaboratoryInput): Promise<LaboratoryDetail> {
      const { data } = await request<LaboratoryDetail>(`/api/v1/admin/laboratories/${labId}`, {
        method: 'PATCH',
        body: input,
      });
      return data;
    },

    async rotateLaboratoryQr(labId: string): Promise<LaboratoryDetail> {
      const { data } = await request<LaboratoryDetail>(
        `/api/v1/admin/laboratories/${labId}/rotate-qr`,
        { method: 'POST' },
      );
      return data;
    },
  };
}
