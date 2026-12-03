export type RouterId = 'A' | 'B';
export type RouterMode = 'live' | 'mock' | 'disabled';
export type MinioNodeId = 'minio-1' | 'minio-2' | string;

export interface RouterEndpointConfig {
  id: RouterId;
  mode: RouterMode;
  baseUrl: string;
  apiKey: string;
  sttModel: string;
  formatModel: string;
  sttTimeoutMs: number;
  formatTimeoutMs: number;
  userAgent: string;
}

export interface MinioNodeConfig {
  nodeId: MinioNodeId;
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
}

export interface MysqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  connectionLimit: number;
}

export interface WorkerConfig {
  workerId: string;
  primaryRouter: RouterId;
  httpUserAgent: string;
  routerA: RouterEndpointConfig;
  routerB: RouterEndpointConfig;
  mysql: MysqlConfig;
  minioPrimary: MinioNodeConfig;
  minioSecondary: MinioNodeConfig;
  pollIntervalMs: number;
  leaseDurationSec: number;
  heartbeatIntervalSec: number;
  maxBackoffSec: number;
  baseBackoffSec: number;
  replicationBaseBackoffSec: number;
  replicationMaxBackoffSec: number;
  healthPort: number;
  enableSttWorker: boolean;
  enableReplicationWorker: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export interface AudioFilePayload {
  buffer: Buffer;
  filename: string;
  contentType: string;
  sha256?: string;
}

export interface TranscribeResult {
  rawTranscript: string;
  provider: string; // e.g. '9router-A:live' or '9router-B:mock'
  routerId: RouterId;
  mode: RouterMode;
  model: string;
  language: string;
  latencyMs: number;
}

export interface StructuredLogbook {
  kegiatan: string;
  kendala: string;
  tindakan: string;
  ringkasan: string;
}

export interface FormatLogbookResult {
  formattedContent: string;
  structured: StructuredLogbook;
  provider: string; // e.g. '9router-A:live' or '9router-B:mock'
  routerId: RouterId;
  mode: RouterMode;
  model: string;
  latencyMs: number;
}

export interface SttPipelineResult {
  rawTranscript: string;
  formattedContent: string;
  structured: StructuredLogbook;
  sttProvider: string;
  formatterProvider: string;
  failoverUsed: boolean;
  sttFailoverUsed: boolean;
  formatterFailoverUsed: boolean;
  sttLatencyMs: number;
  formatLatencyMs: number;
}

export interface RouterProviderAdapter {
  readonly id: RouterId;
  readonly mode: RouterMode;
  readonly sttModel: string;
  readonly formatModel: string;
  transcribe(audio: AudioFilePayload, signal?: AbortSignal): Promise<TranscribeResult>;
  formatLogbook(rawTranscript: string, signal?: AbortSignal): Promise<FormatLogbookResult>;
}

export interface SttJobRecord {
  jobId: string;
  logbookId: string;
  attendanceId: string;
  minioBucket: string;
  minioObjectKey: string;
  audioContentType: string;
  audioSha256: string | null;
  primaryMinioNode: MinioNodeId;
  status: 'QUEUED' | 'LEASED' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED_FINAL';
  attempts: number;
  maxAttempts: number;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  version: number;
}

export interface AudioReplicationJobRecord {
  jobId: string;
  logbookId: string;
  sourceNode: MinioNodeId;
  targetNode: MinioNodeId;
  bucket: string;
  objectKey: string;
  expectedSha256: string;
  contentType: string;
  status: 'QUEUED' | 'LEASED' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED_FINAL';
  attempts: number;
  maxAttempts: number;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  version: number;
}

export interface SttJobCompletionPayload {
  jobId: string;
  logbookId: string;
  leaseOwner: string;
  leaseToken: string;
  rawTranscript: string;
  formattedContent: string;
  sttProvider: string;
  formatterProvider: string;
  resultFingerprint: string;
}

export interface SttJobRepository {
  claimNextJob(workerId: string, leaseDurationSec: number): Promise<SttJobRecord | null>;
  renewLease(jobId: string, workerId: string, leaseToken: string, leaseDurationSec: number): Promise<boolean>;
  completeJob(payload: SttJobCompletionPayload): Promise<'COMPLETED' | 'ALREADY_FINALIZED' | 'STALE_LEASE'>;
  scheduleRetry(
    jobId: string,
    workerId: string,
    leaseToken: string,
    delaySec: number,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean>;
  markPermanentFailure(
    jobId: string,
    logbookId: string,
    workerId: string,
    leaseToken: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean>;
}

export interface ReplicationJobRepository {
  claimNextJob(workerId: string, leaseDurationSec: number): Promise<AudioReplicationJobRecord | null>;
  renewLease(jobId: string, workerId: string, leaseToken: string, leaseDurationSec: number): Promise<boolean>;
  completeJob(
    jobId: string,
    logbookId: string,
    workerId: string,
    leaseToken: string,
    verifiedSha256: string,
    targetEtag: string | null,
  ): Promise<'COMPLETED' | 'STALE_LEASE'>;
  scheduleRetry(
    jobId: string,
    workerId: string,
    leaseToken: string,
    delaySec: number,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean>;
  markPermanentFailure(
    jobId: string,
    workerId: string,
    leaseToken: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean>;
}

export interface ObjectReadResult {
  buffer: Buffer;
  contentType: string;
  etag: string | null;
  sha256: string;
  sourceNode: MinioNodeId;
}

export interface ObjectHeadResult {
  exists: boolean;
  contentLength: number | null;
  etag: string | null;
  sha256Metadata: string | null;
}

export interface MinioStorageClient {
  readonly nodeId: MinioNodeId;
  readonly bucket: string;
  getObject(bucket: string, objectKey: string): Promise<ObjectReadResult>;
  putObject(
    bucket: string,
    objectKey: string,
    body: Buffer,
    contentType: string,
    sha256: string,
  ): Promise<{ etag: string | null }>;
  headObject(bucket: string, objectKey: string): Promise<ObjectHeadResult>;
}

export interface WorkerMetricsSnapshot {
  sttJobsClaimed: number;
  sttJobsSucceeded: number;
  sttJobsRetried: number;
  sttJobsFailedPermanent: number;
  sttFailoverCount: number;
  replicationJobsClaimed: number;
  replicationJobsSucceeded: number;
  replicationJobsRetried: number;
  replicationJobsFailedPermanent: number;
  staleLeaseCount: number;
}
