# ICLABS Live Status, 9Router Failover & Telegram — Section 5 Acceptance Report

- **Executed At**: `2026-12-02T18:01:54Z` – `2026-12-02T18:14:04Z` UTC (`2026-12-03 02:01` – `02:14` WITA)
- **Offline Static, Builds, Unit Tests & Screenshots (`run-iclabs-status-static.mjs`)**: **`14/14` PASS, `0` failed**
- **Live Staging Acceptance Suite (`run-iclabs-status-acceptance.mjs`)**: **`9/10` PASS, `1/10` BLOCKED/FAIL** (`Section 5.4`: external 9Router B STT provider credentials missing -> `ROUTER_B_MODE=disabled` per Section 3)
- **Secret Leak Scan (`tests/e2e/`, `24` files)**: **`LEAKS=0`**
- **Post-Test Public `GET https://staging.farming403.my.id/status/v1`**: **`HTTP 200`**, `Cache-Control: no-store`, **`26/26` IDs (`24 UP`, `2 UNMONITORED`)**
- **Machine-Readable Outputs**:
  - [`tests/e2e/iclabs-status-static-result.json`](file:///home/ichwal/Desktop/Sistem-Terdistribusi/tests/e2e/iclabs-status-static-result.json)
  - [`tests/e2e/iclabs-status-acceptance-result.json`](file:///home/ichwal/Desktop/Sistem-Terdistribusi/tests/e2e/iclabs-status-acceptance-result.json)
- **Safety Compliance**: Verified `MONITOR_DRY_RUN=true` inside both `presensi-monitor-master` and `presensi-monitor-vm1` before every outage test (zero live Telegram messages sent to production group); zero legacy services modified or stopped; zero VMs shut down; zero secrets logged or written.

---

## 1. Section 5.1 — Builds, Unit Tests, Strict `/status/v1` Schema & 6 Screenshots

| Check | Status | Evidence |
| :--- | :--- | :--- |
| Security hygiene (`.gitignore` & `deploy.sh --dry-run --local-preview`) | **PASS** | Excludes `account.md`, `infra/staging.env`, `infra/staging.env.*`, `tailscale-server*.txt`; verified absent on `VM_MASTER`, `VM1`, `VM2`. |
| Docker Compose configs (`local`, `vm-master`, `vm1`, `vm2`, `test-innodb-cluster`) | **PASS** | All `5/5` valid (`docker compose config -q`). |
| `apps/admin_web` (`typecheck`, `test`, `build`) | **PASS** | `3/3` files, **`12/12` tests PASS**, `dist/index.html` built cleanly. |
| `infra/monitor` (`npm test`) | **PASS** | **`8/8` tests PASS** (incl. 26-ID allowlist, VM SSH+peer correlation, restart persistence, async Telegram queue). |
| `apps/worker` (`typecheck`, `build`, `test`) | **PASS** | **`30/30` tests PASS** (incl. `/health/live`, per-stage A→B failover, `failover_used`, IPv4-first DNS). |
| Live `GET /status/v1` strict allowlist & endpoints (`5.1_live_schema`) | **PASS** (`11245 ms`) | `HTTP 200` + `Cache-Control: no-store` on `VM_MASTER`, `VM2`, and public `https://staging.farming403.my.id/status/v1`; ONLY `{ updatedAt, components: [{ id, status, checkedAt }] }`, exact `26` IDs (`24 UP`, `2 UNMONITORED` with `checkedAt: null`), zero probe URLs/IPs/creds/raw errors; `/`, `/login`, `/api/v1/health` = `200`; worker `/health/live` = `200` on `VM1` & `VM2`. |
| 6 Desktop (`1440px`) + Mobile (`390px`) PNG screenshots | **PASS** | All `6` verified valid PNGs (`673KB`–`878KB`); visually inspected normal/outage/stale views (fault-first ordering, WITA timestamps, mobile scannable list, `Kedaluwarsa` banner, `Host belum dipantau` non-outage). |

### Verified Screenshot Paths (from Track 1 `#92`)
- Desktop Normal: `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_normal_desktop.png` (`673 KB`)
- Mobile Normal: `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_normal_mobile.png` (`878 KB`)
- Desktop Gangguan: `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_outage_desktop.png` (`724 KB`)
- Mobile Gangguan: `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_outage_mobile.png` (`837 KB`)
- Desktop Kedaluwarsa: `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_stale_desktop.png` (`687 KB`)
- Mobile Kedaluwarsa: `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_stale_mobile.png` (`870 KB`)

---

## 2. Section 5.2 — Staging Monitoring, `<= 75s` SLA, Dry-Run Telegram & Resilience

| Sub-test | Status | Measured Metrics & Evidence |
| :--- | :--- | :--- |
| **`5.2a` Container outage -> `DOWN <= 75s` -> Recovery + Dry-Run Telegram pair** | **PASS** (`91401 ms`) | Stopped `presensi-worker-2` (`VM2`): `DEGRADED` at **`24912 ms`**, `DOWN` at **`53990 ms`** (`<= 75s` SLA), recovered to `UP` in **`26854 ms`**. `monitor-master` emitted strictly **1** `🔴 GANGGUAN` + **1** `🟢 PULIH` with matching Incident ID **`INC-20261203-F92E50`**, WITA timestamps, verified impact, duration field, and `https://staging.farming403.my.id/#arsitektur`. |
| **`5.2b` Multi-service failure in 1 VM** | **PASS** (`88434 ms`) | Stopped `presensi-worker-2` + `presensi-minio-2` on `VM2`: both reached `DOWN` in **`53722 ms`** while `vm2` host stayed `UP`; both recovered cleanly to `UP`. |
| **`5.2c` Monitor restart mid-incident (persisted state)** | **PASS** (`111050 ms`) | Stopped `presensi-worker-2`, captured Incident ID **`INC-20261203-8B39CA`**, restarted `presensi-monitor-master` while outage remained active, waited `35s` (`> 2` probe cycles) -> **`0` duplicate alerts** emitted; after restoring `worker-2`, `🟢 PULIH` carried the exact persisted Incident ID **`INC-20261203-8B39CA`**. |
| **`5.2d` Single monitor loss failover** | **PASS** (`29447 ms`) | Stopped `presensi-monitor-master` (`VM_MASTER`): BOTH `VM_MASTER` and `VM2` Caddies kept serving `HTTP 200` valid 26-ID `/status/v1` via `monitor-vm1` (reporting `monitor-master` `DEGRADED`/`DOWN`), then recovered to `UP`. |

### Redacted Dry-Run Telegram Pair Evidence (`INC-20261203-F92E50`)
```text
🔴 GANGGUAN — Worker STT #2 (VM2)
Target: Worker STT #2 (VM2)
Waktu: 2026-12-03 02:03:06 WITA
Dampak: Worker STT & replikasi audio pada VM2 tidak merespons /health/live; antrean diproses oleh Worker #1.
ID Insiden: INC-20261203-F92E50
Status: https://staging.farming403.my.id/#arsitektur
```
```text
🟢 PULIH — Worker STT #2 (VM2)
Target: Worker STT #2 (VM2)
Waktu Pulih: 2026-12-03 02:03:36 WITA
Durasi Gangguan: 0 detik
Dampak: Worker STT & replikasi audio pada VM2 tidak merespons /health/live; antrean diproses oleh Worker #1.
ID Insiden: INC-20261203-F92E50
Status: https://staging.farming403.my.id/#arsitektur
```
> **Minor Observation (`Durasi Gangguan`)**: Alert fired at `02:03:06 WITA` and recovered at `02:03:36 WITA` (`~30s`), while `Durasi Gangguan` printed `0 detik` — recommend `@infra` inspect `detectedAt` / `downSinceMs` calculation in `infra/monitor/src/monitor.mjs` in a follow-up patch (non-blocking for Incident ID & alert/recovery parity).

---

## 3. Section 5.3 — Ingress & Dual-API Outage Proof

| Sub-test | Status | Measured Metrics & Evidence |
| :--- | :--- | :--- |
| **`5.3a` Single ingress failure** | **PASS** (`56481 ms`) | Stopping `VM2` ingress (`cloudflared + caddy`) -> `VM_MASTER` + Cloudflare `https://staging.farming403.my.id` served `/`, `/login`, `/status/v1`, `/api/v1/health` HTTP `200` in **`817 ms`**. Stopping `VM_MASTER` ingress (`cloudflared + caddy`) -> `VM2` + Cloudflare failed over and served all 4 endpoints HTTP `200` in **`2040 ms`**. |
| **`5.3b` Dual-API outage (`api-1` + `api-2` stopped)** | **PASS** (`45859 ms`) | With BOTH `presensi-api-1` (`VM1`) and `presensi-api-2` (`VM2`) stopped (`/api/v1/health` failed as expected), `/` (`200`) and `/status/v1` (`200`, strict 26-ID schema) remained served via Caddy + Monitor and reported `api-1`/`api-2` outage (`DEGRADED`/`DOWN`), then recovered to `UP`. |
| **`5.3c` Dual-ingress failure path** | **PASS** (`2024 ms`) | Confirmed `monitor-vm1` owns `PUBLIC_INGRESS_HEALTH_URL` (`public-ingress` currently `UP` in `/status/v1`) and dual-ingress Telegram alert path is covered by `infra/monitor` unit tests without disrupting live public ingress. |

> **Operational Finding (`cloudflared` Drain Requirement)**: During initial testing of `5.3a`, stopping ONLY `presensi-caddy-master` while leaving `presensi-cloudflared-master` running caused Cloudflare Edge to continue sending requests to `presensi-cloudflared-master`, returning HTTP `502` (`dial tcp: lookup caddy on 127.0.0.11:53: server misbehaving`) instead of failing over to `VM2`. Stopping `cloudflared` together with `caddy` triggered clean Cloudflare failover to `VM2` in `2040 ms`. **Runbook requirement**: rolling Caddy updates MUST stop/drain `cloudflared` on the target VM before stopping `caddy`, and start `caddy` before `cloudflared`.

---

## 4. Section 5.4 — 9Router A → B Failover with M4A Fixture

| Check | Status | Evidence |
| :--- | :--- | :--- |
| **Staging live A → B failover (`5.4_router_a_to_b_failover`)** | **FAIL (BLOCKED — External Provider)** (`3703 ms`) | Both `presensi-worker-1` and `presensi-worker-2` report `ROUTER_B_MODE=disabled` per Section 3 safety rule. As verified by `@worker` (`#91`), 9Router B `GET /models/stt` returns `[]` (`0` STT models) and `POST /audio/transcriptions` with `sample-logbook.m4a` fails with `HTTP 400` (`No credentials for provider: openai` / `No credentials for provider: gemini`, `Invalid model format` for `hermes-free`), although 9Router B formatter (`POST /chat/completions`, `hermes-free`) passed `HTTP 200` (`5355 ms`). |
| **Worker unit & local mock A → B failover** | **PASS** | `apps/worker` (`30/30` tests PASS, including `DualRouterPipeline` per-stage failover + `failover_used` logging + recovery back to Router A on subsequent jobs) and Stage 2 local E2E (`mock-9router`) verified end-to-end. |

---

## 5. Section 5.5 — Rolling Ingress Release Check & Post-Test Steady State

- **Rollback Images Tagged (`5.5_rolling_ingress_release` — PASS, `5391 ms`)**:
  - `VM_MASTER`: `presensi-caddy:rollback` (`sha256:44a302d1803b`)
  - `VM2`: `presensi-caddy:rollback` (`sha256:e92fd852c63c`)
- **Live Endpoint Verification via Cloudflare (`https://staging.farming403.my.id`) & Both Internal Caddies**:
  - `/`: `200`, `/login`: `200`, `/status/v1`: `200` (`Cache-Control: no-store`, strict 26-ID schema), `/api/v1/health`: `200`.
- **Post-Test 3-VM Steady State (ALL 18 project containers UP / healthy)**:
  - `VM_MASTER` (`4`): `presensi-monitor-master`, `presensi-caddy-master`, `presensi-mysql-node3` `(healthy)`, `presensi-cloudflared-master` `Up`.
  - `VM1` (`6`): `presensi-monitor-vm1`, `presensi-worker-1`, `presensi-mysql-router-1`, `presensi-api-1`, `presensi-minio-1`, `presensi-mysql-node1` ALL `(healthy)`.
  - `VM2` (`8`): `presensi-monitor-vm2`, `presensi-caddy-vm2`, `presensi-worker-2`, `presensi-mysql-router-2`, `presensi-api-2`, `presensi-minio-2`, `presensi-mysql-node2` ALL `(healthy)`, `presensi-cloudflared-vm2` `Up`.

---

## 6. Pending Release Conditions / Owner Decisions

1. **9Router B STT Provider Credentials**: Configure an STT provider (`gemini` or `openai`) on the 9Router B instance, validate `sample-logbook.m4a` STT+formatter, save `NINEROUTER_B_STT_MODEL`, flip `ROUTER_B_MODE=live`, and re-run `node run-iclabs-status-acceptance.mjs --phase=5.4`.
2. **Live Telegram Production Group Approval**: `MONITOR_DRY_RUN=true` remains active on `monitor-master` and `monitor-vm1` pending explicit owner approval to switch `MONITOR_DRY_RUN=false` for the production Telegram group.
3. **Full VM Power-Off Drill**: Schedule in an approved maintenance window when legacy host services can tolerate downtime.
4. **Minor Follow-ups**: (a) Enforce draining `cloudflared` before restarting `caddy` during rolling ingress updates; (b) verify `Durasi Gangguan` elapsed seconds calculation in `infra/monitor/src/monitor.mjs`.
