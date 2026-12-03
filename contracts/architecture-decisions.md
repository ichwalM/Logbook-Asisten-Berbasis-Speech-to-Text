# Architecture Decision Records (ADRs)

## ADR-001: MySQL 8.0 InnoDB Cluster (`MYSQL` Communication Stack) Replaces Google Sheets
- **Context**: The legacy spec (`ALL_IN_ONE_MULTI_AGENT_SPEC_ABSENSI_ASISTEN.md`) used Google Sheets + Apps Script, whereas `PRD_PRESENSI_TERDISTRIBUSI.md` transitions the authoritative datastore to a 3-node MySQL 8.0 InnoDB Cluster (single-primary mode) accessed via MySQL Router on VM1 and VM2.
- **Decision**:
  - All business state (`users`, `auth_sessions`, `labs`, `lab_qr_codes`, `attendance_sessions`, `logbooks`, `idempotency_keys`, `stt_jobs`, `audio_replication_jobs`, `audit_logs`) resides in MySQL 8.0 InnoDB with explicit `CHAR(36)` UUIDv7 `PRIMARY KEY` on every table.
  - All 3 nodes consistently use `group_replication_communication_stack = MYSQL` on reported SQL port `3307` (`report_port=3307`, `localAddress=<node-ip>:3307`), eliminating separate XCOM port `33061`.
  - `infra/mysql/bootstrap-cluster.sh` checks `cluster.status()` and fails with non-zero exit if all 3 members are not `ONLINE`.
- **Consequences**: `api-1` and `api-2` remain stateless and share idempotency, active-session invariants, and job queues through MySQL. When the primary fails with 2 healthy peers, InnoDB Cluster elects a new primary automatically; if quorum is lost, API returns `503 DB_UNAVAILABLE` (`retryable: true`) with no fake success.

## ADR-002: 100% Compatibility with Imported Flutter Android Client
- **Context**: `apps/mobile_flutter/` already implements auth, QR check-in/out, M4A audio upload, polling, review/confirm, manual fallback, and client-side persistent `Idempotency-Key` storage.
- **Decision**:
  - Canonical response envelope: `{ success, data, meta }` and `{ success: false, error: { code, message, retryable, details? }, meta }`.
  - Canonical role enum in JSON: `ASSISTANT` and `ADMIN` (matching Flutter `UserProfile` & `roleLabel`); admin endpoints also accept `"ASISTEN"` as an input alias and normalize it to `"ASSISTANT"`.
  - Attendance statuses: `CHECKED_IN`, `PENDING_LOGBOOK`, `COMPLETED`, `VOIDED`; `GET /api/v1/attendance/current` returns `state: NO_ACTIVE_ATTENDANCE | CHECKED_IN | PENDING_LOGBOOK`.
  - Separate timestamps: `checked_in_at`, `checkout_scanned_at`, `checked_out_at` (populated from `checkout_scanned_at` upon confirmation), and `completed_at` (= `logbooks.confirmed_at`).
  - `POST /api/v1/logbooks/{id}/manual-fallback` returns full `LogbookDetail` (including `attendance_id`) so Flutter's `LogbookDetail.fromJson` parses cleanly.
  - `raw_transcript` and `ai_formatted_text` are stored separately from `final_text` and never overwritten on confirmation.

## ADR-003: Single-Write MinIO Upload Confirmation + Async Cross-VM Replication
- **Context**: Uploads must stay available if one MinIO VM is down, without blocking the user on cross-VM network copy.
- **Decision**: Backend computes SHA-256, writes audio to Primary MinIO (`minio-1`) with automatic fallback to Secondary MinIO (`minio-2`) if Primary is unreachable, records metadata + `stt_jobs` + `audio_replication_jobs` in one MySQL transaction, and returns `202 Accepted`. Workers asynchronously replicate to the peer MinIO using the same stable key `audio/{business_date}/{attendance_id}/{logbook_id}.{ext}` and verify SHA-256 before marking `replicated_to_secondary = 1`.
- **Trade-off**: As documented in the PRD, audio not yet replicated is temporarily unavailable if its single storage VM goes down before replication completes, and would be lost only on permanent volume destruction.

## ADR-004: Dual 9Router A/B Failover, Staging `disabled` Mode & Application `User-Agent`
- **Context**: Workers support two independent 9Router instances with automatic failover on timeout, HTTP `429`, or `5xx`. Real 9Router B STT model ID is still pending staging confirmation, and mock responses must never leak into staging.
- **Decision**:
  - Support `ROUTER_A_MODE=live|mock|disabled` and `ROUTER_B_MODE=live|mock|disabled`.
  - In **staging**, BOTH VM1 and VM2 workers run `PRIMARY_ROUTER=A`, `ROUTER_A_MODE=live`, and `ROUTER_B_MODE=disabled` (defaulting empty Router A model IDs to `gemini/gemini-2.5-flash`). `mock` mode is strictly for local testing.
  - When `ROUTER_B_MODE=disabled`, Router B is never called or mocked (even on Router A failure); `/health` reports `disabled`, and permanent Router A exhaustion transitions the logbook cleanly to `MANUAL_REVIEW` (`source = MANUAL_FALLBACK`).
  - Every HTTP request from `apps/worker` to 9Router A/B sends a clear application `User-Agent` header (`HTTP_USER_AGENT`, default `PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)`).

## ADR-005: Conflict-Free Private Port Plan, Separated Credentials & Single-Owner Monitoring
- **Context**: `VM_MASTER` runs existing Nginx (`:80`) and legacy MySQL (`:3306`) with ~1.9 GiB RAM; `VM2` runs legacy backend (`:3000`) and Garage (`:9000`). Production/staging requires strict credential separation and non-duplicative monitoring.
- **Decision**:
  - **Conflict-free private ports**: API `3100` (container `:3000`), Caddy `127.0.0.1:8080`, MySQL InnoDB Cluster `3307` (`MYSQL` comm stack, no XCOM `33061`), MySQL Router RW `6446`, MinIO S3 `9100` / Console `127.0.0.1:9101`, Worker health `127.0.0.1:3200` (container `:3100`), Monitor `127.0.0.1:3210`.
  - **Separated credentials & least privilege**:
    - MySQL: `MYSQL_ROOT_PASSWORD` (shared cluster root), `MYSQL_CLUSTER_ADMIN_PASSWORD` (cluster/router admin), `MYSQL_APP_PASSWORD` (app runtime for API & Worker).
    - MinIO: `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` (admin init only) vs bucket-scoped `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` restricted strictly to `presensi-audio` (API & Worker never call `CreateBucket`/admin APIs).
    - Auth: distinct `JWT_ACCESS_SECRET` & `JWT_REFRESH_SECRET`.
    - Admin init: idempotent `BOOTSTRAP_ADMIN_EMAIL`/`BOOTSTRAP_ADMIN_PASSWORD` (`bootstrap-admin` CLI); `db/seed.sql` demo accounts are strictly local-only.
    - Secrets hygiene: never commit, echo, log, or rsync `infra/staging.env`, per-VM env files, or `tailscale-server.txt`; `deploy.sh sync-env` distributes only per-VM required variables with `chmod 600`.
  - **Single-owner Telegram Monitoring**: strictly 1 responsible monitor per VM (`VM_MASTER` monitors `VM1` & `VM2`; `VM1` monitors `VM_MASTER`) with 3 separate probes per target (**VM reachability**, **MySQL health**, and **Backend health**), producing 1 outage alert + 1 recovery alert per failure.

## ADR-006: Live Operational Status (`/status/v1`), Full-Topology Dual-Monitor Failover & Correlated Telegram Incidents
- **Context**: Visitors and operators need a live operational status homepage at `https://staging.farming403.my.id/` (with `#arsitektur` anchor) showing outages first, a 5-VM architecture map (`VM_MASTER`, `VM1`, `VM2`, `VM_9ROUTER_A`, `VM_9ROUTER_B`), and container/port inventory — remaining reachable even if `api-1`, `api-2`, and MySQL fail.
- **Decision**:
  - **Public `/status/v1` Allowlist Contract**: Served by both `caddy-master` and `caddy-vm2` upstreaming to `monitor-master` and `monitor-vm1` over Tailscale (failing over to the healthy/fresh peer; completely decoupled from NestJS API & MySQL). Strict JSON schema `{ updatedAt, components: [{ id, status, checkedAt }] }` covering 26 stable IDs, `Cache-Control: no-store`, HTTP `503` when no fresh snapshot exists, zero probe URLs/credentials/raw errors.
  - **26 Stable Component IDs**:
    - Host: `vm-master`, `vm1`, `vm2`, `vm-router-a`, `vm-router-b` (`vm-router-a`/`vm-router-b` always `UNMONITORED`, `checkedAt: null`, never counted as outages)
    - Akses: `public-ingress`, `caddy-master`, `caddy-vm2`, `tunnel-master`, `tunnel-vm2`
    - Aplikasi: `api-1`, `api-2`, `worker-1`, `worker-2`, `router-a`, `router-b`
    - Data: `mysql-node1`, `mysql-node2`, `mysql-node3`, `mysql-router-1`, `mysql-router-2`, `minio-1`, `minio-2`
    - Pemantauan: `monitor-master`, `monitor-vm1`, `monitor-vm2` (`monitor-vm2` runs local probes only, no Telegram sending)
  - **Probe Cadence & Status Semantics**: 15s interval, <=5s timeout; 1st failure -> `DEGRADED` (`Terganggu`), 3 consecutive failures -> `DOWN` (`Down`, web SLA <=75s including 10s UI poll); next success recovers. Browser marks snapshot `Kedaluwarsa` on HTTP error or `updatedAt` >45s old (retaining last data) and `Belum diketahui` on empty initial load. All UI/Telegram timestamps formatted in WITA (`Asia/Makassar`).
  - **VM Health & Incident Grouping**: SSH failure with fresh peer local probes -> VM `DEGRADED`; both SSH & local probes failing for 3 cycles -> VM `DOWN`, grouping child services into 1 VM incident and suppressing child alerts. Lost peer monitor signal -> child services `UNKNOWN`.
  - **Telegram Ownership, Persistence & Async Dispatch**: `VM_MASTER` sends for `VM1`, `VM2`, `router-a`; `VM1` sends for `VM_MASTER`, `router-b`, `public-ingress`; `VM2` sends nothing. Messages use `🔴 GANGGUAN` / `🟢 PULIH`, target name, WITA time, verified impact, `https://staging.farming403.my.id/#arsitektur`, matching Incident ID, and recovery duration. Incident/delivery state persists in `/data/monitor-state.json` (Docker named volume) and dispatches asynchronously outside the 15s probe loop. Keep `MONITOR_DRY_RUN=true` during automated testing.
