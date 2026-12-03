# Worker, MySQL Job Queue & S3/MinIO Storage Contract

**Version**: 1.2 (ICLABS Live Status & DualRouterPipeline Per-Stage Failover)  
**Owners**: `@lead` (contract), `@backend` (migrations + API producer), `@worker` (STT & replication consumer), `@infra` (MinIO, MySQL Cluster & Monitor deployment)

This document defines the exact shared MySQL tables, lease protocol, S3/MinIO object key convention, checksum rules, and 9Router A/B failover + mock specification.

---

## 1. MySQL 8.0 InnoDB Cluster Requirements

Every table MUST satisfy MySQL InnoDB Cluster Group Replication prerequisites:
- `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
- Explicit `PRIMARY KEY` on every table (`CHAR(36)` UUIDv7).
- All timestamps stored as UTC `DATETIME(3)`.

Cluster topology & credential separation:
- All 3 nodes (`VM1`, `VM2`, `VM_MASTER`) use `group_replication_communication_stack = MYSQL` on reported SQL port `3307` (`report_port=3307`, `localAddress=<node-ip>:3307`) — no separate XCOM port `33061`.
- Cluster bootstrap (`infra/mysql/bootstrap-cluster.sh`) MUST inspect `cluster.status()` and fail with a non-zero exit code if all 3 members are not `ONLINE`.
- Separated MySQL accounts:
  - `MYSQL_ROOT_PASSWORD`: shared across all 3 InnoDB Cluster members for bootstrap/admin.
  - `MYSQL_CLUSTER_ADMIN_USER` / `MYSQL_CLUSTER_ADMIN_PASSWORD`: InnoDB Cluster & MySQL Router administration.
  - `MYSQL_APP_USER` / `MYSQL_APP_PASSWORD`: least-privilege application account used by `apps/api` and `apps/worker` through MySQL Router (`6446`).
- `db/seed.sql` is strictly local-only; staging runs `db/migrations/` plus idempotent `bootstrap-admin` (`BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`).

---

## 2. Shared MySQL Tables (Backend <-> Worker)

### 2.1 `logbooks`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `logbook_id` | `CHAR(36)` | `PRIMARY KEY` | UUIDv7 |
| `attendance_id` | `CHAR(36)` | `NOT NULL UNIQUE` | FK → `attendance_sessions(attendance_id)` |
| `status` | `ENUM('DRAFT','AUDIO_PENDING','PROCESSING','READY_REVIEW','MANUAL_REVIEW','CONFIRMED')` | `NOT NULL DEFAULT 'DRAFT'` | State machine |
| `audio_bucket` | `VARCHAR(128)` | `NULL` | Default `presensi-audio` |
| `audio_object_key` | `VARCHAR(255)` | `NULL` | Stable key (see §4.2) |
| `audio_content_type` | `VARCHAR(100)` | `NULL` | e.g., `audio/mp4` or `audio/m4a` |
| `audio_size_bytes` | `BIGINT UNSIGNED` | `NULL` | Exact byte count |
| `audio_duration_seconds` | `INT UNSIGNED` | `NULL` | Optional client duration |
| `audio_sha256` | `CHAR(64)` | `NULL` | Lowercase hex SHA-256 of uploaded bytes |
| `audio_primary_node` | `ENUM('minio-1','minio-2')` | `NULL` | Node that accepted the initial upload |
| `replicated_to_secondary` | `TINYINT(1)` | `NOT NULL DEFAULT 0` | `1` once verified on both MinIO nodes |
| `replicated_at` | `DATETIME(3)` | `NULL` | UTC timestamp of verified replication |
| `raw_transcript` | `MEDIUMTEXT` | `NULL` | Raw Indonesian STT output (NEVER overwritten by confirm) |
| `ai_formatted_text` | `MEDIUMTEXT` | `NULL` | AI-formatted Indonesian logbook draft (NEVER overwritten by confirm) |
| `final_text` | `MEDIUMTEXT` | `NULL` | Assistant-edited & confirmed final logbook |
| `source` | `ENUM('AI_REVIEWED','MANUAL_FALLBACK')` | `NULL` | Provenance marker |
| `stt_provider` | `VARCHAR(64)` | `NULL` | `router_a`, `router_b`, `router_a_mock`, `router_b_mock` |
| `formatter_provider` | `VARCHAR(64)` | `NULL` | `router_a`, `router_b`, `router_a_mock`, `router_b_mock` |
| `confirmed_at` | `DATETIME(3)` | `NULL` | Distinct from `attendance_sessions.checkout_scanned_at` |
| `version` | `INT UNSIGNED` | `NOT NULL DEFAULT 1` | Incremented on every state update |
| `created_at` | `DATETIME(3)` | `NOT NULL` | UTC |
| `updated_at` | `DATETIME(3)` | `NOT NULL` | UTC |

### 2.2 `stt_jobs`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `job_id` | `CHAR(36)` | `PRIMARY KEY` | UUIDv7 |
| `logbook_id` | `CHAR(36)` | `NOT NULL` | FK → `logbooks(logbook_id)` |
| `attendance_id` | `CHAR(36)` | `NOT NULL` | FK → `attendance_sessions(attendance_id)` |
| `status` | `ENUM('QUEUED','LEASED','RETRY_WAIT','SUCCEEDED','FAILED_FINAL')` | `NOT NULL DEFAULT 'QUEUED'` | Job state |
| `attempts` | `INT UNSIGNED` | `NOT NULL DEFAULT 0` | Incremented on every claim |
| `max_attempts` | `INT UNSIGNED` | `NOT NULL DEFAULT 4` | After this, transition to `FAILED_FINAL` |
| `lease_owner` | `VARCHAR(128)` | `NULL` | e.g., `worker-1` or `worker-2` |
| `lease_token` | `CHAR(36)` | `NULL` | Fresh UUID per claim; guards stale completions |
| `lease_expires_at` | `DATETIME(3)` | `NULL` | UTC; renewed via heartbeat |
| `next_attempt_at` | `DATETIME(3)` | `NULL` | Backoff eligibility time (NULL = immediate) |
| `provider_used` | `VARCHAR(64)` | `NULL` | STT provider that succeeded |
| `formatter_provider_used` | `VARCHAR(64)` | `NULL` | Formatter provider that succeeded |
| `idempotency_key` | `VARCHAR(128)` | `NOT NULL UNIQUE` | `stt:{logbook_id}:{audio_sha256}` |
| `error_code` | `VARCHAR(64)` | `NULL` | Last error code |
| `error_message` | `TEXT` | `NULL` | Redacted error description (NO secrets/keys) |
| `started_at` | `DATETIME(3)` | `NULL` | First claim UTC timestamp |
| `completed_at` | `DATETIME(3)` | `NULL` | Terminal UTC timestamp |
| `created_at` | `DATETIME(3)` | `NOT NULL` | UTC |
| `updated_at` | `DATETIME(3)` | `NOT NULL` | UTC |

Indexes:
- `INDEX idx_stt_jobs_claim (status, next_attempt_at, lease_expires_at)`
- `INDEX idx_stt_jobs_logbook (logbook_id)`

### 2.3 `audio_replication_jobs`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `job_id` | `CHAR(36)` | `PRIMARY KEY` | UUIDv7 |
| `logbook_id` | `CHAR(36)` | `NOT NULL` | FK → `logbooks(logbook_id)` |
| `source_node` | `ENUM('minio-1','minio-2')` | `NOT NULL` | Node holding verified uploaded audio |
| `target_node` | `ENUM('minio-1','minio-2')` | `NOT NULL` | Target peer MinIO node |
| `bucket` | `VARCHAR(128)` | `NOT NULL` | Default `presensi-audio` |
| `object_key` | `VARCHAR(255)` | `NOT NULL` | Identical stable key on both nodes |
| `expected_sha256` | `CHAR(64)` | `NOT NULL` | Must match downloaded & uploaded bytes |
| `status` | `ENUM('QUEUED','LEASED','RETRY_WAIT','SUCCEEDED','FAILED_FINAL')` | `NOT NULL DEFAULT 'QUEUED'` | Job state |
| `attempts` | `INT UNSIGNED` | `NOT NULL DEFAULT 0` | Incremented on every claim |
| `max_attempts` | `INT UNSIGNED` | `NOT NULL DEFAULT 20` | Long retry window for node downtime |
| `lease_owner` | `VARCHAR(128)` | `NULL` | Worker instance ID |
| `lease_token` | `CHAR(36)` | `NULL` | Guard token |
| `lease_expires_at` | `DATETIME(3)` | `NULL` | UTC |
| `next_attempt_at` | `DATETIME(3)` | `NULL` | Backoff eligibility UTC |
| `error_message` | `TEXT` | `NULL` | Redacted error |
| `completed_at` | `DATETIME(3)` | `NULL` | Terminal UTC |
| `created_at` | `DATETIME(3)` | `NOT NULL` | UTC |
| `updated_at` | `DATETIME(3)` | `NOT NULL` | UTC |

Indexes:
- `UNIQUE KEY uq_repl_logbook_target (logbook_id, target_node, object_key)`
- `INDEX idx_repl_jobs_claim (status, next_attempt_at, lease_expires_at)`

---

## 3. Atomic Lease Claim, Heartbeat & Idempotent Completion Protocol

### 3.1 Claiming a Job (MySQL 8.0 `FOR UPDATE SKIP LOCKED`)

Inside a transaction:
```sql
SELECT job_id, logbook_id, attempts, max_attempts
FROM stt_jobs
WHERE (
    (status = 'QUEUED')
    OR (status = 'RETRY_WAIT' AND (next_attempt_at IS NULL OR next_attempt_at <= UTC_TIMESTAMP(3)))
    OR (status = 'LEASED' AND lease_expires_at <= UTC_TIMESTAMP(3))
  )
  AND attempts < max_attempts
ORDER BY created_at ASC
LIMIT 1
FOR UPDATE SKIP LOCKED;
```
If a row is returned:
```sql
UPDATE stt_jobs
SET status = 'LEASED',
    lease_owner = ?,
    lease_token = ?,
    lease_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
    attempts = attempts + 1,
    started_at = COALESCE(started_at, UTC_TIMESTAMP(3)),
    updated_at = UTC_TIMESTAMP(3)
WHERE job_id = ?;
```
- Default `LEASE_DURATION_SECONDS`: `30` (configurable via env, e.g., `10` in fast E2E crash tests).
- Heartbeat renews `lease_expires_at` every `LEASE_DURATION_SECONDS / 3` seconds using `WHERE job_id = ? AND lease_token = ? AND status = 'LEASED'`.

### 3.2 Idempotent Completion (No Duplicate Logbooks)

When STT + AI formatting finishes, the worker commits in a **single MySQL transaction**:
1. Lock and verify `stt_jobs` row: `WHERE job_id = ? AND lease_token = ? AND status = 'LEASED' FOR UPDATE`. If 0 rows match -> stale lease (another worker reclaimed it); abort cleanly without modifying `logbooks`.
2. Update `stt_jobs`: set `status = 'SUCCEEDED'`, `provider_used`, `formatter_provider_used`, `completed_at = UTC_TIMESTAMP(3)`, `lease_expires_at = NULL`, `updated_at = UTC_TIMESTAMP(3)`.
3. Update `logbooks` ONLY IF NOT ALREADY CONFIRMED:
   ```sql
   UPDATE logbooks
   SET raw_transcript = ?,
       ai_formatted_text = ?,
       stt_provider = ?,
       formatter_provider = ?,
       source = 'AI_REVIEWED',
       status = 'READY_REVIEW',
       version = version + 1,
       updated_at = UTC_TIMESTAMP(3)
   WHERE logbook_id = ?
     AND status IN ('PROCESSING', 'AUDIO_PENDING', 'DRAFT');
   ```
   - Because `logbooks` has `UNIQUE(attendance_id)` and this guarded `UPDATE` only updates in-progress states, a worker crash + lease recovery NEVER creates a duplicate logbook row or overwrites an already-confirmed logbook!

### 3.3 Retryable vs Permanent Failure

- On retryable error (network/timeout/429/5xx on BOTH routers, or temporary MinIO error):
  - If `attempts < max_attempts`: set `status = 'RETRY_WAIT'`, `next_attempt_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL backoff_seconds SECOND)`, `lease_token = NULL`, `lease_expires_at = NULL`.
  - If `attempts >= max_attempts`: set `stt_jobs.status = 'FAILED_FINAL'`, `completed_at = UTC_TIMESTAMP(3)`, AND transition `logbooks` (if still `PROCESSING`):
    ```sql
    UPDATE logbooks
    SET status = 'MANUAL_REVIEW',
        source = 'MANUAL_FALLBACK',
        version = version + 1,
        updated_at = UTC_TIMESTAMP(3)
    WHERE logbook_id = ? AND status IN ('PROCESSING', 'AUDIO_PENDING', 'DRAFT');
    ```
    This surfaces the manual fallback flow automatically in Flutter while marking `source = MANUAL_FALLBACK`.

---

## 4. S3 / MinIO Contract

### 4.1 Bucket, Nodes & Least-Privilege Credentials
- Both MinIO instances (`minio-1` on VM1, `minio-2` on VM2) expose private S3 APIs and use the same bucket name:
  - Env: `MINIO_BUCKET=presensi-audio` (default).
  - Bucket policy: **Private** (no public read/write).
- Node identifiers: `'minio-1'` (primary) and `'minio-2'` (secondary).
- **Least-privilege IAM separation**:
  - `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` are used ONLY by MinIO server & one-shot bucket/IAM init containers.
  - Init containers idempotently provision `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` with an IAM policy restricted strictly to `arn:aws:s3:::presensi-audio` and `arn:aws:s3:::presensi-audio/*`.
  - Both `apps/api` and `apps/worker` connect ONLY with `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` and execute only `HeadBucket` / object-level S3 operations on `presensi-audio` (never `CreateBucket` or `ListBuckets`).

### 4.2 Stable Object Key Convention
```text
audio/{business_date}/{attendance_id}/{logbook_id}.{ext}
```
Example: `audio/2026-12-02/01938a7c-..../01938a7d-....m4a`

Extension mapping by MIME/filename:
- `audio/mp4`, `audio/m4a`, `audio/x-m4a`, `.m4a` -> `m4a`
- `audio/wav`, `audio/x-wav`, `.wav` -> `wav`
- `audio/webm`, `.webm` -> `webm`
- `audio/ogg`, `.ogg` -> `ogg`
- `audio/mpeg`, `.mp3` -> `mp3`

### 4.3 Checksum & Upload Metadata
- Backend computes lowercase hex SHA-256 of the raw audio buffer BEFORE uploading.
- Backend uploads with S3 metadata:
  - `x-amz-meta-sha256`: `<64-hex>`
  - `x-amz-meta-attendance-id`: `<attendance_id>`
  - `x-amz-meta-logbook-id`: `<logbook_id>`
- Backend verifies upload succeeded (`PutObject` + optional `HeadObject`) on **at least one** MinIO node:
  1. Try `minio-1` (primary) with short connect/request timeout (e.g., 5s).
  2. On failure, fall back automatically to `minio-2` (secondary).
  3. Record whichever node succeeded in `logbooks.audio_primary_node`.
  4. Insert `audio_replication_jobs` with `source_node = stored_node` and `target_node = opposite_node`.
  5. Confirm HTTP `202` immediately after MySQL commit.

### 4.4 Async Audio Replication Algorithm (Worker)
1. Claim due/expired `audio_replication_jobs` row via `FOR UPDATE SKIP LOCKED`.
2. Download object bytes from `source_node` (`bucket`, `object_key`).
3. Compute SHA-256 of downloaded bytes and assert `actual_sha256 === expected_sha256`. (If mismatch -> fail with checksum error).
4. Upload identical bytes to `target_node` using the exact same `bucket`, `object_key`, `ContentType`, and `x-amz-meta-sha256`.
5. Verify via `HeadObject` (and optional readback/metadata check) on `target_node` that `ContentLength` and `x-amz-meta-sha256` match.
6. In a single MySQL transaction:
   - Mark `audio_replication_jobs.status = 'SUCCEEDED'`, `completed_at = UTC_TIMESTAMP(3)`.
   - Update `logbooks SET replicated_to_secondary = 1, replicated_at = UTC_TIMESTAMP(3), updated_at = UTC_TIMESTAMP(3) WHERE logbook_id = ?`.
7. If `target_node` is offline/unreachable: mark `RETRY_WAIT` with bounded exponential backoff (e.g. `2s, 4s, 8s, 15s, 30s` capped at `30s`, configurable via `REPLICATION_RETRY_BASE_MS`) so replication completes automatically as soon as the downed MinIO recovers!

---

## 5. Dual 9Router Provider Interface & Failover

### 5.1 Configuration Environment Variables
- `WORKER_ID` (e.g., `worker-1`, `worker-2`)
- `PRIMARY_ROUTER`:
  - **Staging (current)**: BOTH `VM1` (`worker-1`) and `VM2` (`worker-2`) use `PRIMARY_ROUTER=A` while Router B is `disabled`.
  - **Local A/B test / future live dual-router**: `worker-1` uses `PRIMARY_ROUTER=A`, `worker-2` uses `PRIMARY_ROUTER=B`.
- `HTTP_USER_AGENT`: non-empty application `User-Agent` header sent on EVERY HTTP request to 9Router A and 9Router B (default: `PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)`).
- Router A:
  - `NINEROUTER_A_BASE_URL` (e.g., `https://router-a.example.com/v1` or `http://mock-9router-a:4001/v1`)
  - `NINEROUTER_A_API_KEY`
  - `NINEROUTER_A_STT_MODEL` (or `ROUTER_A_STT_MODEL`; empty defaults to `gemini/gemini-2.5-flash`)
  - `NINEROUTER_A_FORMAT_MODEL` (or `ROUTER_A_FORMATTER_MODEL`; empty defaults to `gemini/gemini-2.5-flash`)
  - `ROUTER_A_MODE` (`live` | `mock` | `disabled`, default `live`)
- Router B:
  - `NINEROUTER_B_BASE_URL`
  - `NINEROUTER_B_API_KEY`
  - `NINEROUTER_B_STT_MODEL`
  - `NINEROUTER_B_FORMAT_MODEL`
  - `ROUTER_B_MODE` (`live` | `mock` | `disabled`; **staging MUST use `disabled`** until Router B's STT model is ready; `mock` is strictly for local testing)
- Timeouts:
  - `STT_TIMEOUT_MS` (default `30000`)
  - `FORMAT_TIMEOUT_MS` (default `20000`)

### 5.2 OpenAI-Compatible Provider Endpoints
1. **STT**: `POST {BASE_URL}/audio/transcriptions`
   - Headers: `Authorization: Bearer {API_KEY}`, `User-Agent: {HTTP_USER_AGENT}`.
   - `multipart/form-data`: `file` (audio bytes with proper filename & MIME, e.g., `recording.m4a`, `audio/mp4`), `model`, `language=id`, `response_format=json`.
   - Parses `{ "text": "..." }`.
2. **Formatter**: `POST {BASE_URL}/chat/completions`
   - Headers: `Authorization: Bearer {API_KEY}`, `User-Agent: {HTTP_USER_AGENT}`.
   - `application/json`: `model`, `temperature: 0.2`, system prompt instructing Indonesian lab-assistant logbook formatting into concise bullet points/paragraphs **strictly preserving facts from `raw_transcript` without inventing details**.
   - Parses `choices[0].message.content`.

### 5.3 Failover & `disabled` Mode Rules
- Ordered candidate routers:
  - Start with `[A, B]` if `PRIMARY_ROUTER=A` (or `[B, A]` if `PRIMARY_ROUTER=B`), **filtering out any router whose mode is `disabled`**.
- For STT and Formatter steps independently:
  - Attempt the first enabled router.
  - On **timeout (AbortError)**, **network error**, **HTTP `429`**, or **HTTP `5xx`**, log structured warning (redacted, no API key) and fail over to the next enabled router if one exists.
  - When `ROUTER_B_MODE=disabled`, Router B MUST NEVER be called or mocked (even when Router A fails); `/health` and startup logs explicitly report Router B as `disabled`, and once Router A retries exhaust (`attempts >= max_attempts`), the job transitions cleanly to `FAILED_FINAL` and the logbook transitions to `MANUAL_REVIEW` with `source = MANUAL_FALLBACK`.
  - Record actual provider used (`router_a`, `router_b`, `router_a_mock`, `router_b_mock`) in `stt_jobs` and `logbooks`.

### 5.4 9Router B Explicit Status (`disabled` in Staging, `mock` Local-Only)
- **Staging status**: 9Router B's real Indonesian STT model ID is pending staging confirmation, so staging runs with `PRIMARY_ROUTER=A`, `ROUTER_A_MODE=live`, and `ROUTER_B_MODE=disabled` on both VM1 and VM2.
- **Local testing**: `ROUTER_B_MODE=mock` (built-in deterministic mock) and `mock-9router-b` HTTP server are strictly for local/CI testing and MUST NOT be enabled in staging.
- **Activation**: Once Router B's real Indonesian STT & formatter models are confirmed via M4A fixture (`tests/e2e/fixtures/sample-logbook.m4a`) passing BOTH transcription and formatting, store the passing model in `NINEROUTER_B_STT_MODEL` and activate `ROUTER_B_MODE=live` on both workers (keeping `PRIMARY_ROUTER=A` so A remains primary and B acts as per-stage failover).

### 5.5 Worker Liveness Endpoint & Per-Stage Failover Observability
- **Worker Liveness (`GET /health/live`)**:
  - Exposed on `WORKER_HEALTH_PORT` (container `:3100`, host loopback `127.0.0.1:3200`) alongside `/health` and `/metrics`.
  - MUST return lightweight HTTP `200` JSON immediately, independent of external 9Router latency, so `monitor-vm1`/`monitor-vm2` can probe `/health/live` within the 5s timeout budget.
- **Per-Stage Failover & `failover_used` Metadata**:
  - `DualRouterPipeline` performs failover independently per stage (STT and formatter): if Router A fails with a retryable error (`429`, `5xx`, timeout, network, or malformed/empty response) and Router B is `live`, Router B completes that stage while subsequent jobs return to Router A once A is healthy.
  - Structured job completion logs (redacted — zero credentials or assistant PII) MUST record `stt_provider`, `formatter_provider`, and boolean `failover_used` (`true` whenever either stage fell over from the primary router).
- **Periodic 9Router HTTPS Probe Boundary**:
  - Monitors probe the validated HTTPS endpoint `GET {BASE_URL}/models/stt` using `Authorization: Bearer {API_KEY}`, `User-Agent: PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)`, `Accept: application/json`, and IPv4-forced (`family: 4`) sockets (validated HTTP `200` within `<1.2s` from both `monitor-master` and `monitor-vm1`). If an endpoint is unconfigured/unvalidated, the monitor reports `UNKNOWN` (never fakes `UP`). Audio STT/formatter validation runs separately during failover acceptance testing, NOT on the 15s probe loop.
