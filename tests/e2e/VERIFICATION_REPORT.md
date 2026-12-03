# E2E, Cluster & Stage 2 Integration Verification Report

**System**: MVP Sistem Presensi Asisten Terdistribusi  
**Date (UTC)**: 2026-12-02  
**Local Stack**: `docker-compose.local.yml` (11 containers, all healthy: MySQL 8.0, MinIO 1 & 2, Mock 9Router A & B, NestJS API 1 & 2, Worker STT 1 & 2, Caddy LB + Admin Web SPA, Telegram Monitor dry-run)  
**InnoDB Cluster Test Stack**: `infra/compose/test-innodb-cluster.yml` (3 MySQL 8.0 nodes on `MYSQL` comm stack / port `3307` + `mysql-router:8.0` on `:16446` RW / `:16447` RO)  
**Audio Fixture**: `tests/e2e/fixtures/sample-logbook.m4a` (AAC-LC 16kHz mono M4A, 14,421 bytes, SHA-256 `ef5b114b10eb65d82874177a860177fb7a391fb3f930e419a812425196e99549`)

## Overall Verdict: PASS (49 / 49 checks green, 0 failed)

| Suite | Command | Passed | Failed |
|---|---|---:|---:|
| Live Distributed E2E (`docker-compose.local.yml`) | `cd tests/e2e && npm run test:e2e` | **17** | **0** |
| 3-Node MySQL InnoDB Cluster + Router Proof | `cd tests/e2e && npm run test:innodb` | **5** | **0** |
| Stage 2 Staging Env, SSH Rsync & Monitor Proof | `cd tests/e2e && npm run test:stage2-infra` | **9** | **0** |
| Static, Build, Unit, Flutter & Security | `cd tests/e2e && npm run test:static` | **18** | **0** |

---

## 1. Live Distributed E2E Proofs (`tests/e2e/run-e2e.mjs`)

| # | Check | Status | Measured Observation |
|---|---|---|---|
| 1.1 | Caddy serves built Admin Web SPA at `/` | PASS | HTTP `200`, `text/html` served in `3 ms` |
| 1.2 | Caddy LB distributes traffic across `api-1` and `api-2` | PASS | 20 requests to `/api/v1/health`: **`api-1`: 10, `api-2`: 10** (`20 ms`) |
| 1.3 | API failover when `api-1` stops + rejoin on restart | PASS | 10/10 requests routed to `api-2` during outage (failover **`259 ms`**); `api-1` rejoined LB in **`4,825 ms`** |
| 2.1 | Admin login, RBAC (`401` unauth), Lab CRUD & QR rotation | PASS | Lab created, QR rotated `v1 -> v2`, old QR invalidated |
| 2.2 | Assistant creation (`ASISTEN` -> `ASSISTANT`), Email & NIM login, JWT refresh, RBAC (`403` on admin API) | PASS | Both email and NIM login + refresh token rotation succeeded; `ASSISTANT` blocked (`403`) on `/api/v1/admin/summary` |
| 2.3 | Full Assistant + Admin E2E flow (QR check-in, duplicate guard, wrong-lab guard, check-out, M4A upload, STT+AI format, edit & confirm, Admin consistency, private audio) | PASS | Rotated QR -> `422 QR_INVALID`; duplicate check-in -> `409 ACTIVE_ATTENDANCE_EXISTS`; wrong-lab check-out -> `422 LAB_MISMATCH`; M4A upload -> `202` in **`27 ms`** after 1 MinIO write + MySQL job commit; STT + Indonesian formatting completed; confirm set `COMPLETED` with `checked_out_at != completed_at`; `raw_transcript` & `ai_formatted_text` preserved distinct from edited `final_text`; Admin API & private audio streams (`/audio`, `/audio-access`) returned exact SHA-256 match (`401` when unauthenticated) |
| 3.1 | Cross-backend `Idempotency-Key` retry (`api-1` -> `api-2` -> Caddy) | PASS | Check-in on `api-1` retried on `api-2` and Caddy returned identical `attendance_id`, MySQL row count = **1**; same key with different payload -> `409 IDEMPOTENCY_KEY_REUSED`; check-out `api-2` -> `api-1` returned identical `logbook_id`, logbook row count = **1** |
| 4.1 | Async MinIO-1 -> MinIO-2 audio replication & SHA-256 verification | PASS | Direct SigV4 S3 `GET` against both `minio-1` (`:9100`) and `minio-2` (`:9200`) returned `200` with identical SHA-256 (`ef5b114b10eb65d8...`) |
| 4.2 | MinIO-1 outage upload failover to MinIO-2 + reverse async replication on recovery | PASS | With `minio-1` stopped, upload succeeded (`202`, `audio_primary_node=minio-2`), audio readable via API & `minio-2`; after restarting `minio-1`, worker replicated back `minio-2 -> minio-1` in **`1,414 ms`** with identical SHA-256 |
| 4.3 | MinIO least-privilege app key (`MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY`) policy isolation | PASS | On both `minio-1` & `minio-2`: `PutObject`/`GetObject`/`DeleteObject` on `presensi-audio` -> `200`/`204`; `ListAllMyBuckets` exposed strictly `['presensi-audio']`; MinIO Admin API (`/minio/admin/v3/info`), `CreateBucket`, and `ListBucket`/`PutObject`/`GetObject` on another bucket all returned **`403 AccessDenied`** |
| 5.1 | Worker `SIGKILL` crash mid-lease & lease expiry recovery | PASS | `worker-1` claimed lease and was killed with `SIGKILL`; after lease expiry (`10 s`), `worker-2` reclaimed and completed job in **`10,202 ms`** (`attempts=2`), verified strictly **1** logbook row in MySQL |
| 6.1 | 9Router A HTTP `429` on STT -> automatic failover to 9Router B | PASS | `mock-9router-a` injected `429` (`errors=1`), `worker-1` failed over to Router B (`stt_provider=router_b`, `formatter_provider=router_a`), `User-Agent` verified in `/__stats` |
| 6.2 | 9Router A timeout on STT -> automatic failover to 9Router B | PASS | `mock-9router-a` injected timeout (`errors=1`), `worker-1` aborted after `STT_TIMEOUT_MS` and failed over to Router B (`stt_provider=router_b`, `formatter_provider=router_a`), `User-Agent` verified in `/__stats` |
| 6.3 | 9Router A HTTP `503` on formatter -> automatic failover to 9Router B | PASS | `mock-9router-a` injected `503` on chat (`errors=1`), `worker-1` succeeded STT on Router A and failed over formatting to Router B (`stt_provider=router_a`, `formatter_provider=router_b`), `User-Agent` verified in `/__stats` |
| 6.4 | Worker A & Worker B job receipt, `User-Agent` header & parallel STT (`/__stats` proof) | PASS | Both `mock-9router-a` (`transcriptionsCount=1`, `chatCompletionsCount=1`, `lastSttModel=gemini/gemini-2.5-flash`) and `mock-9router-b` (`transcriptionsCount=3`, `chatCompletionsCount=3`, `lastSttModel=mock-whisper-id-b`) received jobs with `User-Agent: PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)` |
| 6.5 | `ROUTER_B_MODE=disabled` live container proof | PASS | Live worker with `ROUTER_B_MODE=disabled` reported `routers.B.mode="disabled"`, `enabled=false` on `/health`; under persistent Router A `500`s (`4` attempts), `mock-9router-b` `/__stats` recorded **`totalRequests=0`** (never called/mocked), job transitioned to `FAILED_FINAL` / `MANUAL_REVIEW` / `MANUAL_FALLBACK`, and manual fallback + confirm completed cleanly (`COMPLETED`) |
| 6.6 | Telegram Monitor dry-run health & 3 separate check types | PASS | `GET :3210/health` returned `200 ok`, `dryRun: true`, monitoring `vm_reachability`, `mysql_health`, and `backend_health` independently |

---

## 2. 3-Node MySQL InnoDB Cluster + MySQL Router Proof (`tests/e2e/run-innodb-cluster-proof.mjs`)

| # | Check | Status | Measured Observation |
|---|---|---|---|
| 1 | Negative bootstrap test (`< 3` nodes `ONLINE`) | PASS | With only 2/3 nodes running, `infra/mysql/bootstrap-cluster.sh` exited with code **`1`** (`STRICT 3-NODE CHECK FAILED: Only 2/3 MySQL nodes are reachable`) |
| 2 | Positive 3-node bootstrap (`MYSQL` stack, SQL port `3307`, 0 demo accounts) | PASS | All 3 nodes (`mysql-node1:3307/MYSQL`, `mysql-node2:3307/MYSQL`, `mysql-node3:3307/MYSQL`) `ONLINE` with `1 PRIMARY` (`mysql-node1`) + `2 SECONDARY`; idempotent re-run exited `0`; `SELECT COUNT(*) FROM users` = **`0`** (zero demo accounts in staging migrations) |
| 3 | MySQL Router (`:6446` RW / `:6447` RO) + `presensi_app` + idempotent `bootstrap-admin` | PASS | Connected via MySQL Router using least-privilege `presensi_app`; `node dist/cli/bootstrap-admin.js` created hashed `ADMIN` on run #1 (`CREATED`, password absent from stdout) and returned `UNCHANGED` on run #2; RW write + RO read verified |
| 4 | Primary stop -> automatic promotion -> write via MySQL Router | PASS | Stopped `mysql-node1`; `mysql-node2` elected new `PRIMARY` and MySQL Router `:6446` routed RW writes in **`6,365 ms`** (`CLUSTER-FAILOVER` inserted) |
| 5 | Restart old Primary -> `SECONDARY` rejoin & data catch-up | PASS | Restarted `mysql-node1`; auto-rejoined as `SECONDARY` in **`5,701 ms`**, caught up `CLUSTER-FAILOVER`, cluster converged to `3/3 ONLINE` with strictly **`1` `PRIMARY`** (`mysql-node2`) |

---

## 3. Stage 2 Staging Env, SSH Rsync & Monitor Proof (`tests/e2e/run-stage2-infra-proof.mjs`)

- **`infra/staging.env` Hygiene (Names-Only, Zero Secret Output)**: Confirmed mode **`600`** and all 55 required keys populated (only `NINEROUTER_B_STT_MODEL` / `NINEROUTER_B_FORMAT_MODEL` left empty while `ROUTER_B_MODE=disabled`).
- **Silent Staging Compose Validation**: `docker compose --env-file infra/staging.env -f infra/compose/{vm-master,vm1,vm2}.yml config >/dev/null` — **3/3 PASS** with zero secret output.
- **Per-VM Env Filtering & Real SSH Rsync Dry-Run**:
  - `./deploy.sh sync-env all --dry-run` verified least-privilege per-VM env preparation (`chmod 600`, no `JWT_*`/`MINIO_*`/`NINEROUTER_*` leaked to `VM_MASTER`, zero values echoed).
  - `./deploy.sh sync {master,vm1,vm2} --dry-run` over **real SSH** using `tailscale-server.txt` ports/destinations — **3/3 PASS** (303 candidate items, `infra/staging.env`, per-VM env files, and `tailscale-server*.txt` strictly excluded).
- **Single-Owner 3-Probe Monitoring + Telegram Dry-Run Proof**:
  - Parsed `infra/compose/vm-master.yml` (`VM_MASTER` watches `VM1`, `VM2` across `vm_reachability`, `mysql_health`, `backend_health`), `infra/compose/vm1.yml` (`VM1` watches `VM_MASTER` across `vm_reachability`, `mysql_health`), and `infra/compose/vm2.yml` (no monitor) — **0 duplicate VM owners**.
  - Simulated outages + recoveries across `MonitorEngine` in Telegram dry-run mode — emitted strictly **1 `[ALERT]` + 1 `[RECOVERY]`** per event (10 total messages across `VM1`, `VM2`, `VM_MASTER`, `MySQL Health`, and `Backend Health`).

---

## 4. Static, Build, Unit, Flutter & Security Checks (`tests/e2e/run-static-checks.mjs`)

- **Security & Secret Hygiene**: `.gitignore` (`infra/staging.env`, `infra/staging.env.*`, `tailscale-server*.txt`, `.env`), `.env.example`, `infra/staging.env.example`, `bash -n deploy.sh`, and `./deploy.sh sync all --dry-run --local-preview` — **3/3 PASS**.
- **Compose Configs**: `docker-compose.local.yml`, `vm-master.yml`, `vm1.yml`, `vm2.yml`, `test-innodb-cluster.yml` — **5/5 PASS**.
- **Builds & Automated Tests**:
  - `apps/api`: `npm run build` PASS, `npm test` **26/26 PASS** (5 suites).
  - `apps/worker`: `npm run build` PASS, `npm test` **24/24 PASS** (5 suites).
  - `apps/admin_web`: `npm run build` (`dist/index.html`) PASS, `npm test` **4/4 PASS** (2 files).
  - `infra/monitor`: `npm test` **3/3 PASS**.
  - `infra/mock-9router`: `npm test` **1/1 PASS**.
  - `apps/mobile_flutter`: `flutter analyze` (0 errors, 0 warnings; pre-existing `info` lints only), `flutter test` **37/37 PASS**.

---

## 5. Defects Discovered & Verified Fixed During Testing

1. **Concurrent Check-In InnoDB Gap-Lock Deadlock** (`tests/e2e` #14 -> fixed in #15): `SELECT ... FOR UPDATE` on missing rows in `idempotency_keys` and `attendance_sessions` caused `503 DB_UNAVAILABLE (ER_LOCK_DEADLOCK)` under concurrent check-ins. Fixed by `@backend` (PK `ER_DUP_ENTRY` replay, `users` PK lock, bounded deadlock retry).
2. **`/api/v1/health` MinIO Probe Stall & `libuv` DNS Threadpool Starvation** (`tests/e2e` #35, #37 -> fixed in #36, #39, #40): Stopping `minio-1` caused Docker `127.0.0.11` `dns.lookup('minio-1')` to block `libuv` threads for `5,007 ms` (`EAI_AGAIN`), stalling `/api/v1/health` past Caddy's `health_timeout` and starving `PutObject(minio-2)`'s DNS lookup in Node's default 4-thread pool. Fixed by `@backend` (`probeBucketHealth` 700ms `AbortController` timeout + in-flight coalescing + 2.5s TTL cache + `UV_THREADPOOL_SIZE=16`) and `@worker` (`UV_THREADPOOL_SIZE=16` + `maxAttempts: 1` + `8000ms` abort timeout). Re-verified green (`49/49`).

---

## 6. Explicit 9Router B Status

- **Local Verification**: Verified live HTTP adapter against `mock-9router-b` (`:4002`) during normal jobs, crash recovery, parallel runs, and HTTP `429`/timeout/`503` failovers; unit-tested built-in `ROUTER_B_MODE=mock` adapter (`router_b_mock`); **and** proved `ROUTER_B_MODE=disabled` never calls/mocks Router B (`totalRequests=0`) and falls back cleanly to `MANUAL_REVIEW` / `MANUAL_FALLBACK`.
- **Staging Default**: Both staging workers (`vm1.yml` and `vm2.yml`) default to `PRIMARY_ROUTER=A`, `ROUTER_A_MODE=live` (`gemini/gemini-2.5-flash`), and **`ROUTER_B_MODE=disabled`** until real 9Router B Indonesian STT model ID is confirmed in staging (env-only activation with `ROUTER_B_MODE=live`).

---

## 7. Remaining Staging-Only Checks (Cannot Run Locally)

1. **3-VM Rollout & `VM_MASTER` RAM Budget**: Deploy via `./deploy.sh sync all`, `./deploy.sh sync-env all`, and `./deploy.sh master|vm1|vm2` over Tailscale and confirm `VM_MASTER` (~1.9 GiB RAM with Nginx `:80` + legacy MySQL `:3306`) stays within memory budget.
2. **Real 3-VM MySQL InnoDB Cluster Failover**: Run `./deploy.sh bootstrap-db` + `./deploy.sh bootstrap-admin` on live VMs, stop `VM1` primary, measure promotion/rejoin across Tailscale.
3. **Dual Cloudflare Tunnel Ingress Failover**: Stop `VM_MASTER` and `VM2` alternately and verify public continuity on `https://staging.farming403.my.id`.
4. **Live Telegram Group Notifications**: With `MONITOR_DRY_RUN=false`, trigger real VM outage + recovery and confirm 1 alert + 1 recovery message in the staging Telegram group.
5. **Live 9Router A (and Future 9Router B) STT Audio**: Test real Indonesian M4A recording from Flutter Android against live 9Router A (and live 9Router B once its STT model ID is confirmed).
6. **Flutter Android Staging Run**: Run `apps/mobile_flutter` with `--dart-define=APP_ENV=prod --dart-define=API_BASE_URL=https://staging.farming403.my.id` on physical Android hardware.
