# Staging Deployment & Verification Runbook (3-VM Topology)

**System**: Sistem Presensi Asisten Terdistribusi (`staging.farming403.my.id`)  
**Topology**: 3 VMs connected over private Tailscale mesh (`VM_MASTER`, `VM1`, `VM2`)  
**Security Policy**: NEVER commit, echo, log, or `rsync` `infra/staging.env`, per-VM env files, or `tailscale-server.txt`. Always keep `chmod 600` on `infra/staging.env` and distribute per-VM filtered env files via `./deploy.sh sync-env`.

---

## 1. VM Topology & Conflict-Free Port Allocation Table

All internal ports avoid legacy services (`VM_MASTER`: Nginx `:80`, old MySQL `:3306`; `VM2`: old backend `:3000`, Garage `:9000`) and bind strictly to the host's Tailscale IP or `127.0.0.1` (never `0.0.0.0`).  
MySQL 8.0 InnoDB Cluster uses **`group_replication_communication_stack = MYSQL`** over SQL port **`3307`** (`report_port = 3307`, `localAddress = <tailscale-ip>:3307`) — no separate XCOM port (`33061`) is required.

| VM | Tailscale IP | Legacy Occupied Ports | Service | Bind Address & Port | Purpose |
|---|---|---|---|---|---|
| `VM_MASTER` | `100.118.113.122` | `:80` (Nginx), `:3306` (old MySQL) | `caddy` (Ingress #1) | `127.0.0.1:8080` | Admin Web `/` + LB `/api/v1/*` -> VM1 & VM2 |
| `VM_MASTER` | `100.118.113.122` | — | `cloudflared` (#1) | Outbound only | Cloudflare Tunnel connector #1 -> `http://caddy:8080` |
| `VM_MASTER` | `100.118.113.122` | — | `mysql-node3` | `100.118.113.122:3307` (`MYSQL` stack, X `33062`) | InnoDB Cluster Member 3 (low-RAM quorum, weight `30`) |
| `VM_MASTER` | `100.118.113.122` | — | `monitor-master` | `127.0.0.1:3210` | Sole responsible monitor for `VM1` & `VM2` (VM, MySQL, Backend) |
| `VM1` | `100.125.42.2` | None known | `mysql-node1` | `100.125.42.2:3307` (`MYSQL` stack, X `33062`) | InnoDB Cluster Member 1 (bootstrap PRIMARY, weight `60`) |
| `VM1` | `100.125.42.2` | — | `mysql-router-1` | Bridge `:6446`/`:6447`, `127.0.0.1:6446` | Routes RW/RO queries to active InnoDB primary |
| `VM1` | `100.125.42.2` | — | `minio-1` (Primary) | `100.125.42.2:9100` (Console `127.0.0.1:9101`) | Private S3 audio bucket (`presensi-audio`, least-privilege policy) |
| `VM1` | `100.125.42.2` | — | `api-1` (`INSTANCE_ID=api-1`) | `100.125.42.2:3100` -> `:3000` | NestJS Backend #1 |
| `VM1` | `100.125.42.2` | — | `worker-1` | `127.0.0.1:3200` -> `:3100` | STT/Formatter (`PRIMARY_ROUTER=A`, `ROUTER_B_MODE=disabled`) + S3 Replicator |
| `VM1` | `100.125.42.2` | — | `monitor-vm1` | `127.0.0.1:3210` | Sole responsible monitor for `VM_MASTER` ONLY (VM, MySQL) |
| `VM2` | `100.110.1.65` | `:3000` (old API), `:9000` (Garage) | `mysql-node2` | `100.110.1.65:3307` (`MYSQL` stack, X `33062`) | InnoDB Cluster Member 2 (failover priority 2, weight `50`) |
| `VM2` | `100.110.1.65` | — | `mysql-router-2` | Bridge `:6446`/`:6447`, `127.0.0.1:6446` | Routes RW/RO queries to active InnoDB primary |
| `VM2` | `100.110.1.65` | — | `minio-2` (Secondary) | `100.110.1.65:9100` (Console `127.0.0.1:9101`) | Secondary private S3 audio bucket (`presensi-audio`, least-privilege policy) |
| `VM2` | `100.110.1.65` | — | `api-2` (`INSTANCE_ID=api-2`) | `100.110.1.65:3100` -> `:3000` | NestJS Backend #2 |
| `VM2` | `100.110.1.65` | — | `worker-2` | `127.0.0.1:3200` -> `:3100` | STT/Formatter (`PRIMARY_ROUTER=A`, `ROUTER_B_MODE=disabled`) + S3 Replicator |
| `VM2` | `100.110.1.65` | — | `caddy` (Ingress #2) | `127.0.0.1:18080` -> `:8080` | Admin Web `/` + LB `/api/v1/*` -> VM1 & local `api-2` (internal `caddy:8080`) |
| `VM2` | `100.110.1.65` | — | `cloudflared` (#2) | Outbound only | Cloudflare Tunnel connector #2 -> `http://caddy:8080` |

---

## 2. Separated Credential Model & Least-Privilege Security

1. **MySQL 8.0**:
   - `MYSQL_ROOT_PASSWORD`: shared across all 3 cluster members (`mysql-node1/2/3`) for cluster bootstrap & SQL migrations only.
   - `MYSQL_CLUSTER_ADMIN_USER` / `MYSQL_CLUSTER_ADMIN_PASSWORD`: separate InnoDB Cluster + MySQL Router management account (`icadmin`).
   - `MYSQL_APP_USER` / `MYSQL_APP_PASSWORD`: least-privilege DML-only account (`SELECT, INSERT, UPDATE, DELETE, EXECUTE` on `presensi_asisten.*`) used by API and Worker.
2. **MinIO (`pgsty/minio` & `pgsty/mc`)**:
   - `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`: admin account used ONLY by MinIO server & one-shot `minio-init` container.
   - `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY`: bucket-scoped IAM account (`presensi-audio-rw`) restricted exclusively to `presensi-audio` (`GetBucketLocation`, `ListBucket`, `GetObject`, `PutObject`, `DeleteObject`, multipart upload); receives `AccessDenied` on admin actions or other buckets.
3. **JWT & Bootstrap Admin**:
   - Distinct `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (64-char random hex).
   - Staging creates ZERO demo accounts (`db/seed.sql` is local-only). The initial admin account is provisioned idempotently via `./deploy.sh bootstrap-admin` (`node dist/cli/bootstrap-admin.js`) using `BOOTSTRAP_ADMIN_EMAIL` & `BOOTSTRAP_ADMIN_PASSWORD`.
4. **Per-VM Env Isolation**:
   - `./deploy.sh sync-env <master|vm1|vm2|all>` filters `infra/staging.env` and sends ONLY the exact keys needed by each VM to `~/presensi-asisten/infra/staging.env` (`chmod 600`):
     - `VM_MASTER` never receives MinIO creds, JWT secrets, 9Router keys, or app DB passwords.
     - `VM1` never receives `CLOUDFLARE_TUNNEL_TOKEN`.
     - `VM2` never receives Telegram credentials or `BOOTSTRAP_ADMIN_*`.

---

## 3. Pre-Flight Checks (Especially `VM_MASTER` ~1.9 GiB RAM Budget)

### 3.1 `VM_MASTER` RAM Budget & Capacity Gate
Before deploying on `VM_MASTER`, verify free memory alongside existing Nginx and legacy MySQL:

```bash
free -h
ps aux --sort=-%mem | head -n 15
ss -tlnp | grep -E ':(80|3306|3307|8080)\b'
```

Expected new stack footprint on `VM_MASTER` (enforced via `mem_limit` in `infra/compose/vm-master.yml` and `infra/mysql/my-master.cnf`):

| Container | Config Tuning | Typical RSS | Hard `mem_limit` |
|---|---|---|---|
| `mysql-node3` | `innodb_buffer_pool_size=128M`, minimal `performance_schema=ON` (required by Group Replication), `max_connections=60`, `weight=30` | ~280–360 MiB | `512 MiB` |
| `caddy` | Static SPA + reverse proxy | ~30 MiB | `96 MiB` |
| `cloudflared` | Single tunnel connector | ~35 MiB | `96 MiB` |
| `monitor-master` | Lightweight Node 24 probe loop | ~40 MiB | `96 MiB` |
| **Total New Stack** | | **~385–465 MiB** | **800 MiB max** |

> **Open Decision Gate (PRD)**: If `MemAvailable` on `VM_MASTER` is `< 600 MiB` before deployment, confirm with the system owner before stopping legacy services or adding swap/RAM (`fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile`).

### 3.2 Tailscale & Firewall Verification (All 3 VMs)
Verify mutual Tailscale reachability and ensure local firewall (`ufw`/`iptables`) permits `tailscale0` traffic on ports `22` (reachability), `3100` (API), `3307` (MySQL SQL + `MYSQL` Group Replication), `33062` (MySQL X), and `9100` (MinIO S3):

```bash
tailscale status
ping -c 2 100.118.113.122
ping -c 2 100.125.42.2
ping -c 2 100.110.1.65
```

### 3.3 Cloudflare Zero Trust Tunnel Setup
In Cloudflare Zero Trust Dashboard -> Networks -> Tunnels:
1. Create (or reuse) the staging tunnel for `staging.farming403.my.id`.
2. Add Public Hostname `staging.farming403.my.id` -> Service `HTTP` -> URL `caddy:8080`.
3. Ensure `CLOUDFLARE_TUNNEL_TOKEN` is populated in `infra/staging.env` (distributed only to `VM_MASTER` and `VM2`).

---

## 4. Step-by-Step Deployment Procedure

### Step 1: Validate Compose Files Silently & Dry-Run SSH Sync
From the operator workstation (with `infra/staging.env` at `chmod 600` and `tailscale-server.txt` present locally):
```bash
# Silent config validation (ZERO secret output)
for f in infra/compose/vm-master.yml infra/compose/vm1.yml infra/compose/vm2.yml; do
  docker compose --env-file infra/staging.env -f "$f" config >/dev/null && echo "OK: $f"
done

# Verify SSH rsync dry-run per tailscale-server.txt (excludes infra/staging.env, env copies, tailscale-server.txt)
./deploy.sh sync all --dry-run

# Verify per-VM filtered env keys without echoing values
./deploy.sh sync-env all --dry-run
```

### Step 2: Sync Code & Filtered Per-VM Env to All 3 VMs
Both commands default to `./presensi-asisten` relative to the home of the SSH account listed for that VM. If you set `DEPLOY_REMOTE_DIR` or pass `--dest=DIR`, use the same destination for both commands. A relative override still starts at the SSH account's home. On a fresh VM, create `$HOME/presensi-asisten` as that account if rsync cannot dry-run against a missing directory. Review the dry-run for deletions before applying it.

Set `MONITOR_DRY_RUN=true`, `ROUTER_A_MODE=live`, and `ROUTER_B_MODE=disabled` in the operator's `infra/staging.env` before syncing for bootstrap. Both staging workers prioritize A.

```bash
./deploy.sh sync all
./deploy.sh sync-env all
```

### Step 3: Start All 3 MySQL Nodes, Bootstrap Strict 3-ONLINE Cluster, & Bring Up Services
Keep `MONITOR_DRY_RUN=true` during initial bootstrap so container startup ordering never spams the Telegram group. Because `infra/mysql/bootstrap-cluster.sh` enforces a **strict 3/3 `ONLINE`** check (exiting non-zero if fewer than 3 nodes are healthy), start `mysql-node3` (`VM_MASTER`), `mysql-node2` (`VM2`), and `mysql-node1` (`VM1`) BEFORE running bootstrap:

```bash
# On each VM inside ~/presensi-asisten:
# 1. On VM_MASTER (starts Caddy #1, cloudflared #1, mysql-node3, monitor-master):
./deploy.sh master

# 2. On VM2 (start mysql-node2 first so all 3 MySQL nodes are listening on :3307):
docker compose --env-file infra/staging.env -f infra/compose/vm2.yml up -d --wait mysql-node2

# 3. On VM1 (starts mysql-node1, runs strict 3-ONLINE MYSQL-stack bootstrap + SQL migrations,
#    starts api-1/worker-1/minio-1/monitor-vm1, and runs idempotent bootstrap-admin):
./deploy.sh vm1 --bootstrap

# 4. On VM2 (brings up remaining services now that InnoDB Cluster is 3/3 ONLINE):
./deploy.sh vm2
```

After Step 4 shows that every monitor target is `UP`, switch `MONITOR_DRY_RUN=false` for the live Telegram test. Re-run `./deploy.sh sync-env master && ./deploy.sh sync-env vm1` and recreate `monitor-master` and `monitor-vm1` using `docker compose up -d --no-deps <monitor-service>` with the matching Compose file and env file.

> Re-running `./deploy.sh bootstrap-db` or `./deploy.sh bootstrap-admin` at any time is **idempotent**. Neither command ever seeds local demo accounts (`db/seed.sql` is local-only).

### Step 4: Verify Steady-State Health Across All 3 VMs
```bash
# Public ingress & load balancing check (expect both api-1 and api-2 instance_id values)
for i in $(seq 1 6); do
  curl -fsS https://staging.farming403.my.id/api/v1/health | jq -c '{ok: .success, instance: .data.instance_id, db: .data.db}'
done

# Admin Web SPA at /
curl -sSI https://staging.farming403.my.id/ | head -n 10

# Monitor health snapshots (VM_MASTER -> VM1/VM2; VM1 -> VM_MASTER ONLY)
curl -sS http://127.0.0.1:3210/health | jq .

# VM_MASTER live RAM consumption check
docker stats --no-stream
free -h
```

Verify the two Caddy origins from the VM shells at `http://127.0.0.1:8080/caddy-health` on VM_MASTER and `http://127.0.0.1:18080/caddy-health` on VM2. Record public HTTPS and connector registration independently.

---

## 5. Acceptance Failover Verification Tests

> Local automated proof of the 3-node `MYSQL`-stack InnoDB Cluster + MySQL Router failover is also reproducible anytime via `infra/compose/test-innodb-cluster.yml`.

### 5.1 Backend Load Balancing & Active Health Check Failover (AC #2)
1. Call `https://staging.farming403.my.id/api/v1/health` 10 times; confirm responses alternate between `api-1` and `api-2`.
2. Stop `api-1` on `VM1`:
   ```bash
   docker compose --env-file infra/staging.env -f infra/compose/vm1.yml stop api-1
   ```
3. Immediately send requests to `/api/v1/health` and login/attendance APIs; verify `200 OK` served by `api-2`.
4. Restart `api-1` (`start api-1`); wait ~5–10s for Caddy active health check (`/api/v1/health`) to re-admit `api-1`.

### 5.2 MySQL InnoDB Cluster Primary Promotion & Rejoin Test (AC #3)
1. Verify all 3 nodes are `ONLINE` with `communicationStack = MYSQL` on port `3307`:
   ```bash
   ./deploy.sh bootstrap-db --skip-migrations
   ```
2. Read the current primary from cluster status, then stop its project container. For an initial primary on VM1:
   ```bash
   docker stop presensi-mysql-node1
   ```
3. Poll cluster membership until a surviving node is elected. For an initial primary on VM1, expect VM2 to win because its weight is higher than VM_MASTER's.
4. Perform a write via API, confirm it persists on the new primary, and record elapsed seconds.
5. Restore the stopped container and verify it rejoins as `R/O SECONDARY`, has the new write, and the cluster has **one** `R/W PRIMARY`.

### 5.3 Cloudflare Tunnel Dual-Connector Ingress Failover Test (AC #3)
1. Verify 2 active connectors in Cloudflare Dashboard -> Tunnels (`VM_MASTER` + `VM2`).
2. Stop `VM_MASTER` ingress (`docker stop presensi-cloudflared-master presensi-caddy-master`) and verify `X-Ingress-Node: vm2` serves `https://staging.farming403.my.id/`. Measure recovery gap.
3. Restore `VM_MASTER`, then stop `VM2` ingress and verify `X-Ingress-Node: vm-master` takes over.

### 5.4 MinIO Failover & Async S3 Checksum Replication Test (AC #4)
1. Stop `minio-1` on `VM1`; upload an M4A recording (`POST /api/v1/logbooks/{id}/audio`); verify HTTP `202 Accepted` with `audio_primary_node = 'minio-2'`.
2. Restart `minio-1`; wait ~10–30s for worker replication (`audio_replication_jobs`) to copy `minio-2 -> minio-1`.
3. Verify `logbooks.replicated_to_secondary = 1` and matching SHA-256 on both MinIO nodes.
4. Repeat in reverse (stop `minio-2`, upload -> `minio-1`, restart `minio-2` -> replicated with matching SHA-256).

### 5.5 Telegram Alert & Recovery Notification Test (AC #5)
Each VM has strictly **1 responsible monitor** (`VM_MASTER` watches `VM1` & `VM2`; `VM1` watches `VM_MASTER`), with 3 independent check types (`VM Reachability`, `MySQL Health`, `Backend Health`) and VM-down alert correlation:
1. Stop `api-1` (VM1 & MySQL stay up) -> confirm strictly **1** `[ALERT]` (`VM1` / `Backend Health`) after 3 checks, and **1** `[RECOVERY]` upon restart.
2. Stop the MySQL container on a reachable secondary. Stopping `mysql-node3` exercises the VM1 monitor. Verify **1** `MySQL Health` alert and **1** recovery, and wait for the cluster to return to 3/3 `ONLINE`.
3. Verify full-VM alert correlation with `npm test --prefix infra/monitor`. While SSH is down, the monitor suppresses MySQL and API notifications. When SSH returns, services without an outstanding alert start a fresh failure threshold.

### 5.6 Full VM Power-Off Maintenance Drill

Run the container tests one outage at a time and restore each service before the next outage. Book the full VM power-off drill in a separate maintenance window with the owners of the legacy services and a VM console operator. During that window, power off one VM at a time, confirm one `VM Reachability` alert and one recovery, and verify MySQL quorum and legacy service health after each VM returns.

### 5.7 Measured Staging Failover Log Template

| Scenario | Date/Time (WIB) | Measured Recovery Time | Telegram Alert/Recovery | Result |
|---|---|---|---|---|
| Stop `api-1` (Caddy LB failover) | _TBD_ | _s_ | 1 alert / 1 recovery (Backend Health) | _PASS/FAIL_ |
| Stop `VM_MASTER` (Ingress #1 + MySQL #3) | _TBD_ | _s_ | 1 alert / 1 recovery (via VM1) | _PASS/FAIL_ |
| Stop `VM1` (Primary MySQL + MinIO #1 + API #1) | _TBD_ | _s_ | 1 alert / 1 recovery (via VM_MASTER) | _PASS/FAIL_ |
| Stop `VM2` (Ingress #2 + MySQL #2 + MinIO #2 + API #2) | _TBD_ | _s_ | 1 alert / 1 recovery (via VM_MASTER) | _PASS/FAIL_ |

### 5.8 Flutter Android M4A

Run the Flutter flow on an Android device or emulator. Check in and out with a staging test account and lab, upload an M4A fixture, and verify the uploaded SHA-256 and that both `stt_provider` and `formatter_provider` are `router_a`. Confirm the logbook and verify `CONFIRMED`. Record the Android version, build mode, and ingress path. The Android debug build can use an SSH forward to staging Caddy through `adb reverse` for private ingress testing. Verify the release build through the public HTTPS hostname when Cloudflare is available.

---

## 6. 9Router B Live Activation Checklist (Pending Real STT Model)

In staging, **both** `worker-1` (`VM1`) and `worker-2` (`VM2`) run with `PRIMARY_ROUTER=A`, `ROUTER_A_MODE=live` (default model `gemini/gemini-2.5-flash` if empty), and **`ROUTER_B_MODE=disabled`** (never `mock`, which is strictly local-only). When `ROUTER_B_MODE=disabled`, Router B is never called or mocked, and permanent Router A exhaustion falls back cleanly to `MANUAL_REVIEW` / `MANUAL_FALLBACK`.

> **Verified External Blocker (2026-12-03)**: Staging probe from `worker-1`/`worker-2` confirmed `GET {NINEROUTER_B_BASE_URL}/models/stt` returns `HTTP 200` with `0` STT models (`[]`), while formatter `POST /chat/completions` (`model="hermes-free"`) passes (`HTTP 200`). `POST /audio/transcriptions` with `sample-logbook.m4a` fails with `HTTP 400 (No credentials for provider: openai/gemini)`. Keep `ROUTER_B_MODE=disabled` until an STT provider is configured on the 9Router B host.

When 9Router B's live Indonesian STT & formatter models are confirmed:

1. Verify 9Router B manually with a sample M4A file:
   ```bash
   curl -sS -X POST "${NINEROUTER_B_BASE_URL}/audio/transcriptions" \
     -H "Authorization: Bearer ${NINEROUTER_B_API_KEY}" \
     -H "User-Agent: PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)" \
     -F "model=${NINEROUTER_B_STT_MODEL}" \
     -F "language=id" \
     -F "file=@sample.m4a;type=audio/mp4"
   ```
2. Update `infra/staging.env` locally (`NINEROUTER_B_STT_MODEL`, `NINEROUTER_B_FORMAT_MODEL`, `ROUTER_B_MODE=live`), keeping `PRIMARY_ROUTER=A` so A remains primary and B acts as automatic per-stage failover (or optionally set `worker-2` `PRIMARY_ROUTER=B`), and re-sync filtered env files:
   ```bash
   ./deploy.sh sync-env vm1
   ./deploy.sh sync-env vm2
   ```
3. Recreate only the worker containers on `VM1` and `VM2` (zero API downtime):
   ```bash
   # On VM1:
   docker compose --env-file infra/staging.env -f infra/compose/vm1.yml up -d worker-1
   # On VM2:
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml up -d worker-2
   ```
4. Check `curl -sS http://127.0.0.1:3200/health` on both VMs to confirm `routers.B.mode == "live"` and `enabled == true`.
5. Trigger two concurrent M4A uploads and verify `logbooks.stt_provider` / `logbooks.formatter_provider` record `router_a` / `router_b` (no `_mock` suffix).

---

## 7. Full-Topology Live Status (`/status/v1`) & Correlated Telegram Monitoring (ADR-006)

### 7.1 Topology & Internal Security
- **`monitor-master` (`VM_MASTER`, `100.118.113.122:3210`)** and **`monitor-vm1` (`VM1`, `100.125.42.2:3210`)** both maintain a full 26-component snapshot exposed on `GET /status/v1` with `Cache-Control: no-store`.
- **`monitor-vm2` (`VM2`, `100.110.1.65:3210`)** runs local container/host probes ONLY (`MONITOR_TELEGRAM_ENABLED=false`, `MONITOR_PUBLIC_STATUS_ENABLED=false`) and never receives Telegram credentials.
- Peer snapshot exchange (`GET /internal/v1/local-snapshot`) is restricted to private/Tailscale networks (`100.64.0.0/10`, RFC1918, loopback) and authenticated via shared `X-Monitor-Token` (`MONITOR_INTERNAL_TOKEN`). Caddy NEVER proxies `/internal/*`.
- `cloudflared` on `VM_MASTER` and `VM2` runs with `--metrics 0.0.0.0:2000` strictly on internal Docker networks (no host port exposure), allowing local monitors to probe `http://cloudflared:2000/ready`.
- Persistent incident IDs & async Telegram outbox state live in Docker named volumes (`/data/monitor-state.json`) so restarting a monitor mid-incident never duplicates alerts and preserves the matching `INC-...` ID on recovery.
- External HTTPS probes (`public-ingress`, `router-a`, `router-b`) and Telegram API calls use IPv4-forced transport (`family: 4` + `dns.setDefaultResultOrder('ipv4first')`) with `<= 5s` timeout.

### 7.2 Single-Owner Telegram Routing (WITA Format)
- **`VM_MASTER` (`monitor-master`)** sends outage (`🔴 GANGGUAN`) & recovery (`🟢 PULIH`) alerts ONLY for `VM1` (+ children), `VM2` (+ children), and `router-a`.
- **`VM1` (`monitor-vm1`)** sends alerts ONLY for `VM_MASTER` (+ children), `router-b`, and `public-ingress`.
- **`VM2` (`monitor-vm2`)** sends **zero** Telegram alerts.
- Keep `MONITOR_DRY_RUN=true` during all staging verification; switch to `MONITOR_DRY_RUN=false` only after explicit approval.

### 7.3 Quick Verification Commands
```bash
# Public /status/v1 through Cloudflare + Caddy (must be 200, Cache-Control: no-store, 26 IDs, zero leaked URLs/IPs)
curl -sSI https://staging.farming403.my.id/status/v1
curl -sS https://staging.farming403.my.id/status/v1 | jq '{updatedAt, count: (.components | length), nonUp: [.components[] | select(.status != "UP")]}'

# Confirm unauthorized internal snapshot access is rejected (must be 401)
curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3210/internal/v1/local-snapshot
```

---

## 8. Zero-Downtime Rolling Caddy Ingress Release & Rollback

Because `VM_MASTER` and `VM2` both run active `caddy` + `cloudflared` connectors behind `https://staging.farming403.my.id`, **always update one ingress node at a time** and tag the known-good image before rebuilding.

> **Important (Verified in Acceptance Test 5.3a)**: Stopping or restarting `caddy` alone while its paired `cloudflared` connector remains connected to Cloudflare Edge can return temporary HTTP `502` responses until `cloudflared` drains. During rolling updates, **always stop/drain `cloudflared` FIRST**, rebuild/start `caddy` until healthy, and **start `cloudflared` LAST** so Cloudflare Edge routes 100% of traffic cleanly to the healthy peer connector with zero `502`s.

1. **Tag rollback image on BOTH ingress hosts BEFORE building**:
   ```bash
   # On VM2:
   docker tag presensi-vm2-caddy:latest presensi-caddy:rollback
   # On VM_MASTER:
   docker tag presensi-master-caddy:latest presensi-caddy:rollback
   ```
2. **Update Ingress #2 (`VM2`) FIRST** (while `VM_MASTER` keeps serving public traffic):
   ```bash
   # On VM2: pre-build caddy without disrupting traffic, drain cloudflared, restart caddy, then resume cloudflared
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml build caddy monitor-vm2
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml stop cloudflared
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml up -d --no-build caddy monitor-vm2
   curl -fsS http://127.0.0.1:18080/caddy-health
   curl -fsS http://127.0.0.1:18080/status/v1 | jq '.components | length'
   curl -fsS http://127.0.0.1:18080/api/v1/health
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml up -d cloudflared
   ```
3. **Verify public HTTPS** (`https://staging.farming403.my.id/caddy-health`, `/status/v1`, `/api/v1/health`) stays `HTTP 200`.
4. **Update Ingress #1 (`VM_MASTER`) SECOND** (while `VM2` serves public traffic cleanly):
   ```bash
   # On VM_MASTER: pre-build caddy, drain cloudflared, restart caddy, verify local endpoints, then resume cloudflared
   docker compose --env-file infra/staging.env -f infra/compose/vm-master.yml build caddy monitor-master
   docker compose --env-file infra/staging.env -f infra/compose/vm-master.yml stop cloudflared
   docker compose --env-file infra/staging.env -f infra/compose/vm-master.yml up -d --no-build caddy monitor-master
   curl -fsS http://127.0.0.1:8080/caddy-health
   curl -fsS http://127.0.0.1:8080/status/v1 | jq '.components | length'
   curl -fsS http://127.0.0.1:8080/api/v1/health
   docker compose --env-file infra/staging.env -f infra/compose/vm-master.yml up -d cloudflared
   ```
5. **Instant Rollback** (if a new web/Caddy build fails verification on either host):
   ```bash
   # On the affected host (VM2 or VM_MASTER): drain cloudflared, restore tagged rollback image, restart caddy, resume cloudflared
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml stop cloudflared
   docker tag presensi-caddy:rollback presensi-vm2-caddy:latest   # or presensi-master-caddy:latest
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml up -d --no-build caddy
   docker compose --env-file infra/staging.env -f infra/compose/vm2.yml up -d cloudflared
   ```
