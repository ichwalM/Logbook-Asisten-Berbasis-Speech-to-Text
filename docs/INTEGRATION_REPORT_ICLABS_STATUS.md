# Laporan Integrasi — Status Live ICLABS, Failover 9Router, dan Telegram

**Tanggal Eksekusi**: 3 Desember 2026 (`02:01`–`02:18` WITA / `2026-12-02T18:01Z`–`18:18Z` UTC)  
**Domain Staging**: `https://staging.farming403.my.id` (`/` & `#arsitektur`, `/login`, `/status/v1`, `/api/v1/health`)  
**Sumber Spesifikasi**: [`INSTRUKSI_AGENT_STATUS_LIVE_ICLABS.md`](../INSTRUKSI_AGENT_STATUS_LIVE_ICLABS.md)  
**Kontrak Terkunci**: [`contracts/openapi.yaml`](../contracts/openapi.yaml), [`contracts/worker-s3-contract.md`](../contracts/worker-s3-contract.md) (v1.2), [`contracts/architecture-decisions.md`](../contracts/architecture-decisions.md) (ADR-006)  
**Laporan QA Otomatis**: [`tests/e2e/ICLABS_STATUS_ACCEPTANCE_REPORT.md`](../tests/e2e/ICLABS_STATUS_ACCEPTANCE_REPORT.md)

---

## 1. Ringkasan Eksekutif & Status Penerimaan (PASS / FAIL)

Seluruh perubahan dari 3 jalur kerja paralel — **Desain & Frontend (`apps/admin_web/`)**, **Monitoring & Infrastruktur (`infra/`, `deploy.sh`, `docs/STAGING_RUNBOOK.md`)**, dan **Worker & 9Router (`apps/worker/`)** — telah ditinjau lintas kontrak, dideploy secara rolling tanpa downtime ke 3 VM staging (`VM_MASTER`, `VM1`, `VM2`), dan diuji penerimaan sesuai Bagian 5.

- **Uji Statis, Build, Unit Test & Screenshot (`run-iclabs-status-static.mjs`)**: **`14/14` PASS (`0` gagal)**
- **Uji Penerimaan Live Staging (`run-iclabs-status-acceptance.mjs`)**: **`9/10` PASS, `1/10` BLOCKED (Eksternal)** — *Bagian 5.4 terblokir karena instance 9Router B belum memiliki kredensial/model STT (`GET /models/stt` mengembalikan `[]`), sehingga `ROUTER_B_MODE=disabled` dipertahankan sesuai aturan Bagian 3.*
- **Audit Keamanan & Kebocoran Rahasia**: **`LEAKS=0`** (`24` berkas uji dipindai; `account.md`, `infra/staging.env*`, `tailscale-server*.txt` dikecualikan di `.gitignore` & `deploy.sh`, serta dipastikan tidak ada di 3 VM).
- **Kepatuhan Keselamatan Staging**: `MONITOR_DRY_RUN=true` dipertahankan pada `monitor-master` & `monitor-vm1` (nol pesan uji dikirim ke grup Telegram produksi), nol layanan lama disentuh, nol VM dimatikan paksa.

| Area Uji (Bagian 5) | Status | Ringkasan Bukti Terukur |
| :--- | :--- | :--- |
| **5.1 Build, Unit Test, Kontrak `/status/v1` & 6 Screenshot** | **PASS** | `apps/admin_web` `12/12` + build; `infra/monitor` `9/9` (termasuk perbaikan `Durasi Gangguan`); `apps/worker` `30/30` + build; `5/5` Compose valid; `26/26` ID identik di OpenAPI, Frontend, Monitor & live `/status/v1` (`Cache-Control: no-store`, allowlist ketat tanpa URL/kredensial/error mentah); semua `6` screenshot desktop+HP valid. |
| **5.2 Monitoring Staging, SLA `<= 75s`, Dry-Run Telegram & Ketahanan** | **PASS** | `5.2a` `worker-2` mati -> `DEGRADED` **`24,9 dtk`**, `DOWN` **`54,0 dtk`** (`<= 75 dtk`), pulih **`26,9 dtk`**, 1 `🔴 GANGGUAN` + 1 `🟢 PULIH` ber-ID sama `INC-20261203-F92E50`. `5.2b` multi-layanan (`worker-2` + `minio-2`) `DOWN` **`53,7 dtk`** sementara host `vm2` tetap `UP`. `5.2c` restart `monitor-master` saat insiden aktif -> **`0` duplikat alert** selama `35 dtk`, pulih dengan ID persisten `INC-20261203-8B39CA`. `5.2d` stop `monitor-master` -> kedua Caddy tetap melayani `/status/v1` HTTP `200` via `monitor-vm1`. |
| **5.3 Kegagalan 1 Ingress, Dual-API Mati & Jalur Dual-Ingress** | **PASS** | `5.3a` ingress `VM2` mati -> failover ke `VM_MASTER` via Cloudflare **`817 ms`**; ingress `VM_MASTER` mati -> failover ke `VM2` **`2040 ms`**. `5.3b` kedua backend `api-1` + `api-2` dihentikan -> `/` (`200`) & `/status/v1` (`200`, melaporkan gangguan `api-1`/`api-2`) tetap dapat diakses. `5.3c` `monitor-vm1` memantau `public-ingress` (`UP`) + jalur alert dual-ingress terverifikasi unit test. |
| **5.4 Failover 9Router A → B dengan Fixture M4A** | **BLOCKED (Eksternal Staging)** / **PASS (Unit & Mock)** | Di staging, `ROUTER_B_MODE=disabled` dipertahankan karena 9Router B `GET /models/stt` mengembalikan `[]` (`0` model STT) dan `POST /audio/transcriptions` gagal HTTP `400` (*no credentials for provider `openai`/`gemini`*; formatter `hermes-free` PASS HTTP `200` `5355 ms`). Di lokal/unit (`apps/worker` `30/30` + Stage 2 E2E), `DualRouterPipeline` per-stage failover + `failover_used` + pemulihan ke A terbukti PASS. |
| **5.5 Rilis Bergantian Kedua Ingress & Rollback Siap** | **PASS** | Image `presensi-caddy:rollback` ditandai di `VM_MASTER` (`sha256:44a302d1803b`) dan `VM2` (`sha256:e92fd852c63c`); `/`, `/login`, `/status/v1`, `/api/v1/health` seluruhnya HTTP `200` lewat Cloudflare dan kedua Caddy internal; `18/18` container proyek sehat, RAM `VM_MASTER` tersedia `892 MiB`. |

---

## 2. Verifikasi Desain & Screenshot (Desktop `1440px` & HP `390px`)

Halaman beranda (`/`) pada `apps/admin_web/` telah dirancang ulang mengikuti `ui-ux-pro-max` & `ui-styling` (hierarki tipografi operasional bersih, tanpa hero berlebih, `prefers-reduced-motion` aktif, label teks + bentuk ikon eksplisit untuk `Normal`, `Terganggu`, `Down`, `Belum diketahui`, `Belum dipantau`, dan `Kedaluwarsa`, serta form `/login` kosong). Urutan tampilan: (1) ringkasan status & waktu WITA dengan gangguan tampil paling atas, (2) peta arsitektur 5 VM (`#arsitektur`: `VM_MASTER`, `VM1`, `VM2`, `VM_9ROUTER_A`, `VM_9ROUTER_B`), (3) inventaris container & port terverifikasi. Di HP (`390px`), tersedia daftar layanan langsung pindai tanpa scroll horizontal (`scrollWidth === 390`).

| Kondisi | Desktop (`1440x900`) | Mobile (`390x844`) |
| :--- | :--- | :--- |
| **Normal** (`24/24` normal, `2` host 9Router *Belum dipantau*) | `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_normal_desktop.png` (`673 KB`) | `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_normal_mobile.png` (`878 KB`) |
| **Gangguan** (`Down` → `Terganggu` → `Belum diketahui` teratas) | `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_outage_desktop.png` (`724 KB`) | `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_outage_mobile.png` (`837 KB`) |
| **Data Kedaluwarsa** (`> 45 dtk` / error, data terakhir dipertahankan) | `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_stale_desktop.png` (`687 KB`) | `/home/ichwal/.gemini/antigravity-cli/brain/3444960d-b7be-45b9-b5f6-4887ad25c31f/status_stale_mobile.png` (`870 KB`) |

---

## 3. Waktu Deteksi, Pemulihan & Failover Terukur di Staging

| Skenario Uji | Deteksi Awal (`DEGRADED`) | Status `DOWN` / Failover | Waktu Pemulihan (`UP`) | Target SLA / Catatan |
| :--- | :---: | :---: | :---: | :--- |
| `5.2a` Stop `presensi-worker-2` (`VM2`) | `24,91 dtk` | **`53,99 dtk`** | `26,85 dtk` | Memenuhi SLA `<= 75 dtk` |
| `5.2b` Stop `worker-2` + `minio-2` (`VM2`) | — | **`53,72 dtk`** (keduanya `DOWN`) | Kembali `UP` | Host `vm2` tetap `UP` |
| `5.2c` Restart `monitor-master` saat insiden aktif | — | `0` alert duplikat (`35 dtk` observasi) | ID insiden sama `INC-20261203-8B39CA` | State `/data/monitor-state.json` persisten |
| `5.2d` Stop `monitor-master` (`VM_MASTER`) | — | `/status/v1` tetap `HTTP 200` via `monitor-vm1` | Kembali `UP` | Failover kedua Caddy berhasil |
| `5.3a` Stop ingress `VM2` (`cloudflared + caddy`) | — | Failover Cloudflare -> `VM_MASTER` **`817 ms`** | `HTTP 200` di 4 endpoint | `/`, `/login`, `/status/v1`, `/api/v1/health` |
| `5.3a` Stop ingress `VM_MASTER` (`cloudflared + caddy`) | — | Failover Cloudflare -> `VM2` **`2040 ms`** | `HTTP 200` di 4 endpoint | Lihat temuan drain `cloudflared` di §6 |
| `5.3b` Stop `api-1` + `api-2` sekaligus | — | `/` & `/status/v1` tetap `HTTP 200` | Kembali `UP` | Status terlepas dari API & MySQL |

---

## 4. Bukti Pasangan Pesan Telegram Tersensor (Dry-Run)

Pasangan pesan `🔴 GANGGUAN` dan `🟢 PULIH` berikut terekam langsung dari log dry-run `presensi-monitor-master` saat uji `5.2a` (nol kredensial, nol URL internal, waktu WITA, tautan `#arsitektur`, ID insiden cocok):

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
Durasi Gangguan: 0 detik   # (bug koersi null->0 ditemukan saat review & sudah diperbaiki di #102!)
Dampak: Worker STT & replikasi audio pada VM2 tidak merespons /health/live; antrean diproses oleh Worker #1.
ID Insiden: INC-20261203-F92E50
Status: https://staging.farming403.my.id/#arsitektur
```

> **Perbaikan Pasca-Review (`#101` → `#102`)**: Saat meninjau bukti `5.2a` di atas, Lead menemukan bug koersi `Number(null) === 0` di `infra/monitor/src/monitor.mjs` (`createInitialComponentState`) yang membuat `incidentStartedAtMs` bernilai `0` setelah reload state persisten sehingga `Durasi Gangguan` tercetak `0 detik`. `@infra` telah memperbaiki guard tersebut, menambahkan unit test regresi yang memverifikasi durasi aktual (`30 detik`, **`9/9` PASS**), serta me-rebuild `monitor-vm1` dan `monitor-master` di staging (`https://staging.farming403.my.id/status/v1` terverifikasi `HTTP 200`, `24 UP` + `2 UNMONITORED`).

---

## 5. Validasi Probe HTTPS 9Router & Bukti Teknis Blocker 9Router B

1. **Endpoint Probe HTTPS Tervalidasi (dari jaringan container staging)**:
   - Jalur tervalidasi: `GET {BASE_URL}/models/stt` dengan header `Authorization: Bearer {API_KEY}`, `User-Agent: PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)`, `Accept: application/json`, dan transport **IPv4-first (`family: 4`)** (tanpa `family: 4`, Router A mengalami timeout IPv6 `5005 ms`).
   - Hasil terukur dengan `family: 4`:
     - `VM_MASTER / monitor-master`: Router A `HTTP 200` (`798 ms`), Router B `HTTP 200` (`170 ms`).
     - `VM1 / monitor-vm1`: Router A `HTTP 200` (`1165 ms`), Router B `HTTP 200` (`949 ms`).
     - `VM1 / worker-1` & `VM2 / worker-2`: Router A `HTTP 200` (`1755 ms`/`1584 ms`, `6` model STT tersedia); Router B `HTTP 200` (`995 ms`/`1049 ms`, `0` model STT).
2. **Bukti Blocker Eksternal 9Router B (Uji Fixture `tests/e2e/fixtures/sample-logbook.m4a`)**:
   - `GET /models` pada 9Router B hanya mengembalikan `["hermes-free"]`; `GET /models/stt` mengembalikan `[]` (`0` model STT).
   - **Formatter** (`POST /chat/completions`, `model="hermes-free"`): **PASS** (`HTTP 200`, `5355 ms`, JSON `choices` valid).
   - **Transkripsi STT** (`POST /audio/transcriptions` + `sample-logbook.m4a`): **FAIL (Eksternal)** — `hermes-free` → `HTTP 400 (Invalid model format)`, `whisper-1` → `HTTP 400 (No credentials for provider: openai)`, `gemini/gemini-2.5-flash` → `HTTP 400 (No credentials for provider: gemini)`.
   - **Keputusan Keamanan**: `ROUTER_B_MODE=disabled` dipertahankan pada `worker-1` dan `worker-2` di staging. Mekanisme `DualRouterPipeline` per-stage failover + pencatatan `stt_provider`, `formatter_provider`, `failover_used`, dan kembalinya job baru ke A telah diverifikasi pada `apps/worker` (`30/30` unit test PASS) serta Stage 2 local E2E.

---

## 6. Temuan Operasional & Syarat Rilis yang Masih Tertunda (Keputusan Pemilik Proyek)

1. **Konfigurasi Provider STT pada Instance 9Router B (Blocker 5.4)**:
   - Pemilik proyek perlu menambahkan kredensial provider STT (`gemini` atau `openai`) pada layanan **9Router B**.
   - Setelah aktif: validasi ulang `sample-logbook.m4a` lewat STT + formatter B, simpan nama model lulus ke `NINEROUTER_B_STT_MODEL`, ubah `ROUTER_B_MODE=live` di `infra/staging.env`, jalankan `./deploy.sh sync-env vm1 && ./deploy.sh sync-env vm2`, recreate `worker-1` & `worker-2`, lalu jalankan ulang `node tests/e2e/run-iclabs-status-acceptance.mjs --phase=5.4`.
2. **Persetujuan Pengiriman Telegram ke Grup Produksi (`MONITOR_DRY_RUN=false`)**:
   - Saat ini `monitor-master` dan `monitor-vm1` berjalan aman dengan `MONITOR_DRY_RUN=true`. Pengaktifan notifikasi live ke grup Telegram tujuan menunggu persetujuan eksplisit pemilik proyek.
3. **Jendela Pemeliharaan untuk Uji Pemadaman VM Penuh**:
   - Uji pemadaman VM penuh (`VM_MASTER`, `VM1`, `VM2`) perlu dijadwalkan pada jendela pemeliharaan yang disetujui karena `VM_MASTER` dan `VM2` masih berbagi host dengan layanan lama (`Nginx :80`, MySQL lama `:3306`, layanan `:8080` di `VM2`).
4. **Prosedur Wajib Rilis Bergantian Ingress (Sudah Masuk Runbook §8)**:
   - Temuan uji `5.3a`: menghentikan `caddy` saja saat `cloudflared` masih aktif memicu `HTTP 502` dari Cloudflare Edge hingga konektor di-drain. Rilis bergantian dan rollback wajib menghentikan/drain `cloudflared` sebelum me-restart `caddy`, lalu menyalakan `caddy` kembali sebelum `cloudflared` (telah didokumentasikan di [`docs/STAGING_RUNBOOK.md`](STAGING_RUNBOOK.md)).
