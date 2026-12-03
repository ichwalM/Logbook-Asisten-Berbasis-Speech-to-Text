# Logbook Asisten Berbasis Speech-to-Text

Sistem presensi asisten laboratorium terdistribusi dengan **QR statis per laboratorium**, **AI Voice Logbook** (bahasa Indonesia via dual 9Router STT + formatter), **MySQL 8.0 InnoDB Cluster** (`MYSQL` communication stack), **dual MinIO private audio storage (least-privilege bucket key + async checksum replication)**, **dual active-active Caddy + Cloudflare Tunnel ingress**, **Admin Web Dashboard**, dan **aplikasi Android Flutter** (`apps/mobile_flutter/`).

> **Dokumen Kontrak & Arsitektur**
> - OpenAPI 3.1 REST & Public `/status/v1` Contract: [`contracts/openapi.yaml`](contracts/openapi.yaml)
> - Worker, MySQL Job Queue & S3/MinIO Contract (v1.2): [`contracts/worker-s3-contract.md`](contracts/worker-s3-contract.md)
> - Architecture Decision Records (ADR-001–ADR-006): [`contracts/architecture-decisions.md`](contracts/architecture-decisions.md)
> - 3-VM Staging Deployment & Failover Runbook: [`docs/STAGING_RUNBOOK.md`](docs/STAGING_RUNBOOK.md)
> - Arsitektur dan panduan presentasi: [`docs/ARSITEKTUR_DAN_PRESENTASI_ICLABS.md`](docs/ARSITEKTUR_DAN_PRESENTASI_ICLABS.md)
> - ICLABS Live Status, 9Router & Telegram Integration Report: [`docs/INTEGRATION_REPORT_ICLABS_STATUS.md`](docs/INTEGRATION_REPORT_ICLABS_STATUS.md)
> - Automated Acceptance & Verification Reports: [`tests/e2e/ICLABS_STATUS_ACCEPTANCE_REPORT.md`](tests/e2e/ICLABS_STATUS_ACCEPTANCE_REPORT.md) · [`tests/e2e/VERIFICATION_REPORT.md`](tests/e2e/VERIFICATION_REPORT.md)

---

## Arsitektur & Topologi

### Topologi Staging 3-VM Aplikasi + 2 VM 9Router (Tailscale & HTTPS)

| VM (Akses / IP) | Tanggung Jawab & Container | Port Privat (Bebas Konflik) |
|---|---|---|
| `VM_MASTER` (`100.118.113.122`) | Caddy + `cloudflared` #1 (`/` Status Live ICLABS, `/login` & Admin Web, `/status/v1` LB -> Monitor, `/api/v1/*` LB -> API), MySQL InnoDB Cluster member 3 (`MYSQL` stack, low-RAM tuned ~1,9 GiB RAM), `monitor-master` (snapshot 26 ID + pengirim Telegram `VM1`, `VM2`, `9Router A`) | Caddy `127.0.0.1:8080`, `cloudflared` internal `:2000/ready`, MySQL `:3307` (X `:33062`), Monitor `100.118.113.122:3210` |
| `VM1` (`100.125.42.2`) | NestJS API #1 (`api-1`), MySQL Router #1, MySQL InnoDB Cluster member 1 (bootstrap primary), MinIO #1 (primary, bucket-scoped key), Worker STT #1 (`PRIMARY_ROUTER=A`, `ROUTER_B_MODE=disabled`, `/health/live`), `monitor-vm1` (snapshot 26 ID + pengirim Telegram `VM_MASTER`, `9Router B`, `public-ingress`) | API `:3100`, MySQL `:3307`, Router `:6446`/`:6447`, MinIO `:9100`/`:9101`, Worker `127.0.0.1:3200`, Monitor `100.125.42.2:3210` |
| `VM2` (`100.110.1.65`) | NestJS API #2 (`api-2`), MySQL Router #2, MySQL InnoDB Cluster member 2, MinIO #2 (secondary, bucket-scoped key), Worker STT #2 (`PRIMARY_ROUTER=A`, `ROUTER_B_MODE=disabled`, `/health/live`), Caddy + `cloudflared` #2, `monitor-vm2` (probe lokal saja, tanpa Telegram) | API `:3100`, MySQL `:3307`, Router `:6446`/`:6447`, MinIO `:9100`/`:9101`, Worker `127.0.0.1:3200`, Caddy `127.0.0.1:18080` (Docker `caddy:8080`), Monitor `100.110.1.65:3210` |
| `VM_9ROUTER_A` & `VM_9ROUTER_B` (HTTPS eksternal) | Layanan 9Router A (prioritas utama) & 9Router B (failover); host bertanda **Belum dipantau** (`UNMONITORED`, tidak dihitung gangguan), layanan HTTPS dipantau via `GET {BASE_URL}/models/stt` (`family: 4`) | HTTPS `:443` saja (tanpa SSH/Tailscale) |

### Model Keamanan & Isolasi Kredensial (Staging)

- **MySQL 8.0**: `MYSQL_ROOT_PASSWORD` (shared 3-node bootstrap/migrasi), `MYSQL_CLUSTER_ADMIN_USER`/`MYSQL_CLUSTER_ADMIN_PASSWORD` (cluster & MySQL Router), dan `MYSQL_APP_USER`/`MYSQL_APP_PASSWORD` (DML-only untuk API & Worker).
- **Akun Admin Awal**: `db/seed.sql` **hanya untuk lokal**; staging hanya menjalankan `db/migrations/*.sql` (0 akun demo) lalu `./deploy.sh bootstrap-admin` (`node dist/cli/bootstrap-admin.js`) yang idempoten dengan `BOOTSTRAP_ADMIN_EMAIL` & `BOOTSTRAP_ADMIN_PASSWORD`.
- **MinIO**: `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` hanya dipakai server & `minio-init` (`infra/minio/init-bucket-policy.sh`); API & Worker memakai `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` yang dibatasi ketat hanya untuk bucket `presensi-audio` (`403 AccessDenied` untuk bucket lain atau Admin API).
- **JWT & Per-VM Env**: `JWT_ACCESS_SECRET` dan `JWT_REFRESH_SECRET` terpisah; `./deploy.sh sync-env` menyaring dan mengirim hanya variabel yang dibutuhkan masing-masing VM (`chmod 600`).

### Struktur Repositori

```text
.
├── apps/
│   ├── api/                 # NestJS 11 + TypeScript REST API + bootstrap-admin CLI
│   ├── admin_web/           # Vite + React + TypeScript Admin Dashboard (5 screens + Login)
│   ├── worker/              # Lease-based MySQL STT/Formatter Worker (9Router A/B + User-Agent) + Async S3 Replicator
│   └── mobile_flutter/      # Flutter Android app (100% contract-compatible)
├── contracts/               # OpenAPI 3.1, Worker/S3 contract v1.1, ADRs
├── db/
│   ├── migrations/001_init.sql  # MySQL 8.0 InnoDB Cluster-compatible schema (explicit PK, utf8mb4)
│   └── seed.sql                 # Local-only demo seed (tidak dijalankan di staging)
├── infra/
│   ├── compose/             # vm-master.yml, vm1.yml, vm2.yml, test-innodb-cluster.yml
│   ├── caddy/               # Caddyfile.{master,vm2,local} + multi-stage Dockerfile
│   ├── minio/               # init-bucket-policy.sh (least-privilege bucket IAM)
│   ├── mysql/               # my-{master,vm1,vm2}.cnf (MYSQL stack :3307) + bootstrap-cluster.sh (strict 3-ONLINE)
│   ├── monitor/             # Single-owner 3-probe Telegram monitor (VM reachability, MySQL, Backend)
│   ├── mock-9router/        # Local deterministic mock 9Router with /__control & /__stats
│   └── staging.env.example  # Template konfigurasi staging (placeholder only)
├── docs/STAGING_RUNBOOK.md  # Panduan deploy 3-VM & uji failover staging
├── tests/e2e/               # Automated E2E, InnoDB Cluster, Stage 2 Infra & Static suites + VERIFICATION_REPORT.md
├── docker-compose.local.yml # Simulasi lokal 11 container
└── deploy.sh                # Script deploy per VM (master | vm1 | vm2 | bootstrap-db | bootstrap-admin | sync | sync-env | local)
```

---

## Menjalankan Secara Lokal

### 1. Stack Terdistribusi Penuh via Docker Compose (Direkomendasikan)

Menjalankan 11 container: MySQL 8.0 (lokal otomatis menerapkan `db/migrations/001_init.sql` & demo `db/seed.sql`), MinIO #1 & #2 (`presensi-audio` private bucket + least-privilege `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY`), Mock 9Router A & B, NestJS `api-1` & `api-2`, `worker-1` & `worker-2`, Caddy LB + Admin Web (`/`), dan Telegram Monitor (dry-run):

```bash
docker compose -f docker-compose.local.yml up -d --build
```

Endpoint lokal:
- **Admin Dashboard + Load-Balanced API**: `http://127.0.0.1:8080` (`/` Admin Web, `/api/v1/*` LB ke `api-1` & `api-2`)
- **Direct API instances**: `http://127.0.0.1:3101` (`api-1`), `http://127.0.0.1:3102` (`api-2`)
- **Worker health**: `http://127.0.0.1:3201/health` (`worker-1`), `http://127.0.0.1:3202/health` (`worker-2`)
- **MySQL 8.0**: `127.0.0.1:3307` (`presensi_asisten`)
- **MinIO #1 / #2**: `http://127.0.0.1:9100` (console `:9101`) / `http://127.0.0.1:9200` (console `:9201`)
- **Mock 9Router A / B**: `http://127.0.0.1:4001` / `http://127.0.0.1:4002` (mendukung `POST /__control` & `GET /__stats`)
- **Telegram Monitor (dry-run)**: `http://127.0.0.1:3210/health`

Akun demo lokal (hanya dari `db/seed.sql`, tidak ada di staging):
- **Admin**: `admin@lab.example.edu` (atau NIM `ADM0001`) / `Admin1234!`
- **Asisten**: `dinda@lab.example.edu` (`24061001`), `fikri@lab.example.edu` (`24061002`), `nabila@lab.example.edu` (`24061003`), `arya@lab.example.edu` (`24061004`) / `Asisten1234!`
- **QR Lab Demo**: `LABQR:v1:demo-token-lab-jar-v1`, `LABQR:v1:demo-token-lab-pro-v1`, `LABQR:v1:demo-token-lab-bd-v1`

Menghentikan stack lokal:
```bash
docker compose -f docker-compose.local.yml down -v
```

### 2. Menjalankan Pengujian Otomatis Lengkap (E2E + InnoDB Cluster + Stage 2 + Static)

```bash
cd tests/e2e && npm install

# 1. Live distributed E2E suite (memerlukan docker-compose.local.yml aktif)
npm run test:e2e

# 2. 3-node MySQL InnoDB Cluster (MYSQL stack :3307) + MySQL Router failover proof
npm run test:innodb

# 3. Stage 2 staging env hygiene, silent Compose validation, SSH rsync dry-run & single-owner monitor proof
npm run test:stage2-infra

# 4. Static, security, compose config, unit tests, builds & Flutter suite
npm run test:static
```

### 3. Pengembangan Per-Layanan & Flutter Android

```bash
# Backend API & Bootstrap Admin CLI
cd apps/api && npm install && npm run build && npm test

# Worker STT & S3 Replicator
cd apps/worker && npm install && npm run build && npm test

# Admin Web Dashboard (Live mode via VITE_API_BASE_URL atau Mock mode via VITE_USE_MOCK=true)
cd apps/admin_web && npm install && VITE_API_BASE_URL=http://127.0.0.1:8080 npm run dev

# Flutter Android (verifikasi & arahkan ke lokal atau staging)
cd apps/mobile_flutter
flutter analyze
flutter test
# Build APK staging:
flutter build apk --dart-define=APP_ENV=prod --dart-define=API_BASE_URL=https://staging.farming403.my.id
```

---

## Hasil Build & Verifikasi (Lokal & Live Staging)

- **Laporan Integrasi Live Staging ICLABS**: [`docs/INTEGRATION_REPORT_ICLABS_STATUS.md`](docs/INTEGRATION_REPORT_ICLABS_STATUS.md) & [`tests/e2e/ICLABS_STATUS_ACCEPTANCE_REPORT.md`](tests/e2e/ICLABS_STATUS_ACCEPTANCE_REPORT.md) (**`14/14` statis/build/unit/screenshot PASS**, **`9/10` live staging PASS** + **`1/10` blocker eksternal 9Router B STT**; `LEAKS=0`; `https://staging.farming403.my.id/status/v1` live `HTTP 200`, `Cache-Control: no-store`, `24 UP` + `2 UNMONITORED`).
- **Laporan E2E Lokal Stage 2**: [`tests/e2e/VERIFICATION_REPORT.md`](tests/e2e/VERIFICATION_REPORT.md) (**`49/49` PASS, `0` gagal**).

| Kategori | Perintah | Ringkasan Hasil Terukur |
|---|---|---|
| **ICLABS Live Status Acceptance (Staging)** | `node tests/e2e/run-iclabs-status-static.mjs` & `run-iclabs-status-acceptance.mjs` | **14/14 statis PASS** & **9/10 live staging PASS** (5.1 allowlist 26 ID + 6 screenshot desktop/HP; 5.2 `DOWN` `54,0s <= 75s`, 1 `🔴 GANGGUAN` + 1 `🟢 PULIH` ber-ID sama, restart monitor `0` duplikat, monitor failover; 5.3 failover 1 ingress `817ms`/`2040ms`, dual-API mati `/` & `/status/v1` tetap `200`; 5.4 blocker eksternal STT 9Router B; 5.5 rollback image `presensi-caddy:rollback` di `VM_MASTER` & `VM2`) |
| **Live Distributed E2E (`tests/e2e`)** | `npm run test:e2e` | **17/17 PASS** (Caddy SPA + LB 10/10 split `api-1`/`api-2`, API failover `259 ms` & rejoin `4.8 s`, Full Assistant+Admin+RBAC+QR rotation+M4A `202` in `27 ms`+separate `checked_out_at`/`completed_at`+separate `raw_transcript`/`ai_formatted_text`/`final_text`, Cross-backend `Idempotency-Key`, MinIO-1->2 replication & MinIO-1 outage failover + reverse replication `1.4 s`, MinIO least-privilege `403 AccessDenied` on admin/other buckets, Worker `SIGKILL` lease recovery `10.2 s` with 1 logbook row, 9Router A `429`/timeout/`503` -> B failover, `/__stats` proving both Router A & B received jobs + `User-Agent`, `ROUTER_B_MODE=disabled` live `totalRequests=0` + `MANUAL_FALLBACK`, 3-probe Monitor dry-run) |
| **3-Node MySQL InnoDB Cluster (`tests/e2e`)** | `npm run test:innodb` | **5/5 PASS** (negative `<3` node bootstrap exits `1`; positive `3/3 ONLINE` on `MYSQL` comm stack / port `3307` with `0` demo users; MySQL Router `:6446`/`:6447` + `presensi_app` + idempotent `bootstrap-admin`; primary stop -> `mysql-node2` promotion in `6.4 s` + RW write via Router; restart `mysql-node1` -> `SECONDARY` rejoin & catch-up in `5.7 s` with strictly `1 PRIMARY`) |
| **Stage 2 Env, SSH Rsync & Monitor (`tests/e2e`)** | `npm run test:stage2-infra` | **9/9 PASS** (`infra/staging.env` mode `600`, silent `docker compose config >/dev/null` 3/3 PASS, `./deploy.sh sync-env all --dry-run` PASS, real SSH `./deploy.sh sync {master,vm1,vm2} --dry-run` 3/3 PASS with 0 secret files transferred) |
| **Backend (`apps/api`)** | `npm run build && npm test` | **PASS** + **26/26 PASS** (5 suites, termasuk `bootstrap-admin` & `UV_THREADPOOL_SIZE=16` coalesced MinIO health probe) |
| **Worker (`apps/worker`)** | `npm run build && npm test` | **PASS** + **30/30 PASS** (5 suites, termasuk `/health/live`, `DualRouterPipeline` per-stage failover + `failover_used`, SSE/`stream:false`, `User-Agent`, `ROUTER_B_MODE=disabled`, M4A packaging) |
| **Admin Web & Status Page (`apps/admin_web`)** | `npm run typecheck && npm test && npm run build` | **PASS** + **12/12 PASS** (3 suites: `/status/v1` 26 IDs, outage-first, stale `>45s` `Kedaluwarsa`, `UNMONITORED`, empty `/login`, admin dashboard) |
| **Monitor & Mock 9Router (`infra/`)** | `node --test` | `infra/monitor` **9/9 PASS** (26-ID allowlist, VM SSH+peer correlation, persistent incident ID & duration, async Telegram queue), `infra/mock-9router` **1/1 PASS** |
| **Flutter (`apps/mobile_flutter`)** | `flutter analyze && flutter test` | `0` errors, `0` warnings, **37/37 PASS** (termasuk `openapi_contract_compatibility_test.dart` + `staging_m4a_e2e_test.dart` terverifikasi live via 9Router A) |

---

## Status Eksplisit 9Router B

- **Hasil Validasi Live Staging (`sample-logbook.m4a`)**:
  - Probe kesehatan HTTPS (`GET {BASE_URL}/models/stt`, `family: 4`): **PASS** (`HTTP 200` dalam `170 ms`–`1049 ms`), namun mengembalikan `[]` (**`0` model STT**).
  - Formatter (`POST /chat/completions`, `model="hermes-free"`): **PASS** (`HTTP 200`, `5355 ms`).
  - Transkripsi STT (`POST /audio/transcriptions` + `sample-logbook.m4a`): **BLOCKED (Eksternal)** — `hermes-free` (`400 Invalid model format`), `whisper-1` (`400 No credentials for provider: openai`), `gemini/gemini-2.5-flash` (`400 No credentials for provider: gemini`).
- **Konfigurasi Staging Saat Ini**: Kedua worker (`infra/compose/vm1.yml`, `vm2.yml`) menjalankan `PRIMARY_ROUTER=A`, `ROUTER_A_MODE=live` (`gemini/gemini-2.5-flash`), dan **`ROUTER_B_MODE=disabled`** (mode `mock` hanya untuk pengujian lokal).
- **Yang Sudah Teruji (Lokal & Unit)**: `DualRouterPipeline` per-stage failover A→B, `failover_used`, pemulihan ke A pada job baru, serta `ROUTER_B_MODE=disabled` (`totalRequests=0` pada outage Router A -> `MANUAL_REVIEW`/`MANUAL_FALLBACK`) teruji di `apps/worker` (`30/30` PASS) dan Stage 2 local E2E.
- **Aktivasi Nanti di Staging**: Setelah pemilik proyek mengonfigurasi provider STT (`gemini`/`openai`) di instance 9Router B dan memvalidasi M4A, isi `NINEROUTER_B_STT_MODEL` + `ROUTER_B_MODE=live` di `infra/staging.env`, jalankan `./deploy.sh sync-env vm1 && ./deploy.sh sync-env vm2`, recreate `worker-1` & `worker-2`, dan jalankan ulang `node tests/e2e/run-iclabs-status-acceptance.mjs --phase=5.4`.

---

## Syarat Rilis Staging yang Masih Tertunda

Detail penuh ada di [`docs/INTEGRATION_REPORT_ICLABS_STATUS.md`](docs/INTEGRATION_REPORT_ICLABS_STATUS.md) dan [`docs/STAGING_RUNBOOK.md`](docs/STAGING_RUNBOOK.md):

- [x] **Deploy 3 VM, MySQL InnoDB Cluster (`3/3 ONLINE`), MinIO Replikasi & Rolling Ingress Rollback**: Sudah aktif dan terverifikasi (`https://staging.farming403.my.id/`, `/login`, `/status/v1`, `/api/v1/health` HTTP `200`, `18/18` container sehat, `presensi-caddy:rollback` ditandai di `VM_MASTER` & `VM2`).
- [ ] **Kredensial Provider STT 9Router B (Blocker 5.4)**: Tambahkan provider STT di instance 9Router B, verifikasi M4A STT + formatter, aktifkan `ROUTER_B_MODE=live`, dan jalankan ulang uji 5.4.
- [ ] **Persetujuan Grup Telegram Produksi**: `MONITOR_DRY_RUN=true` dipertahankan pada `monitor-master` & `monitor-vm1` hingga pemilik proyek menyetujui pengiriman notifikasi live (`MONITOR_DRY_RUN=false`).
- [ ] **Uji Pemadaman VM Penuh**: Jadwalkan pada jendela pemeliharaan yang disetujui (mengingat layanan lama berbagi host di `VM_MASTER` & `VM2`).
- [ ] **Prosedur Rilis Bergantian Ingress**: Selalu stop/drain `cloudflared` sebelum me-restart `caddy` (dan nyalakan `caddy` sebelum `cloudflared`) agar failover Cloudflare Edge berlangsung tanpa `502`.

---

## Aturan Keamanan & Kredensial

- **JANGAN PERNAH** men-commit, mencetak, menyalin, atau meng-`rsync` berkas `account.md`, `infra/staging.env`, salinan env per VM (`infra/staging.env.*`), `tailscale-server.txt`, atau `.env` berisi rahasia asli.
- `.gitignore` dan `deploy.sh` secara eksplisit mengecualikan seluruh berkas rahasia tersebut. Gunakan [`infra/staging.env.example`](infra/staging.env.example) dan [`.env.example`](.env.example) (placeholder) sebagai referensi konfigurasi.
