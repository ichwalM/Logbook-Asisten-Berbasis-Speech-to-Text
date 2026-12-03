import type {
  AccountStatus,
  AdminAttendanceDetail,
  AdminAttendanceItem,
  AdminLogbookItem,
  AdminSummaryResponse,
  AttendanceRecord,
  AttendanceStatus,
  CreateLaboratoryInput,
  CreateUserInput,
  HealthStatus,
  LaboratoryDetail,
  LogbookSource,
  LogbookStatus,
  LoginResponse,
  PaginatedList,
  UpdateLaboratoryInput,
  UpdateUserInput,
  UserProfile,
  UserRole,
} from '../types/api';
import { createLiveApiClient } from './liveClient';
import { createMockApiClient } from './mockClient';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(message: string, status: number, code = 'API_ERROR', retryable = false) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface ListAttendanceParams {
  search?: string;
  lab_id?: string;
  lab_code?: string;
  status?: AttendanceStatus | '';
  date?: string;
  page?: number;
  limit?: number;
}

export interface ListLogbooksParams {
  search?: string;
  lab_id?: string;
  lab_code?: string;
  status?: LogbookStatus | '';
  source?: LogbookSource | '';
  page?: number;
  limit?: number;
}

export interface ListUsersParams {
  search?: string;
  role?: UserRole | '';
  status?: AccountStatus | '';
  page?: number;
  limit?: number;
}

export interface AdminApiClient {
  readonly isMock: boolean;

  login(login: string, password: string): Promise<LoginResponse>;
  logout(): Promise<void>;
  getMe(): Promise<UserProfile>;
  getHealth(): Promise<HealthStatus>;

  getSummary(date?: string): Promise<AdminSummaryResponse>;

  listAttendance(params?: ListAttendanceParams): Promise<PaginatedList<AdminAttendanceItem>>;
  getAttendanceDetail(attendanceId: string): Promise<AdminAttendanceDetail>;
  voidAttendance(attendanceId: string, reason: string): Promise<AttendanceRecord>;

  listLogbooks(params?: ListLogbooksParams): Promise<PaginatedList<AdminLogbookItem>>;
  getLogbookDetail(logbookId: string): Promise<AdminLogbookItem>;
  fetchLogbookAudioBlob(logbookId: string): Promise<{
    blob: Blob;
    filename: string;
    contentType: string;
    sha256?: string | null;
  }>;

  listUsers(params?: ListUsersParams): Promise<PaginatedList<UserProfile>>;
  createUser(input: CreateUserInput): Promise<UserProfile>;
  updateUser(userId: string, input: UpdateUserInput): Promise<UserProfile>;

  listLaboratories(params?: { status?: AccountStatus | ''; page?: number; limit?: number }): Promise<PaginatedList<LaboratoryDetail>>;
  createLaboratory(input: CreateLaboratoryInput): Promise<LaboratoryDetail>;
  updateLaboratory(labId: string, input: UpdateLaboratoryInput): Promise<LaboratoryDetail>;
  rotateLaboratoryQr(labId: string): Promise<LaboratoryDetail>;
}

export function isMockEnabled(): boolean {
  const flag = String(import.meta.env.VITE_USE_MOCK ?? '').toLowerCase().trim();
  return flag === 'true' || flag === '1';
}

export function getApiBaseUrl(): string {
  const configured = String(import.meta.env.VITE_API_BASE_URL ?? '').trim();
  return configured.replace(/\/+$/, '');
}

let singletonClient: AdminApiClient | null = null;

export function getApiClient(): AdminApiClient {
  if (!singletonClient) {
    singletonClient = isMockEnabled()
      ? createMockApiClient()
      : createLiveApiClient(getApiBaseUrl());
  }
  return singletonClient;
}
