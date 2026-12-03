# Smart Assistant Attendance — All-in-One Multi-Agent Specification

**Versi 1.0 — 18 November 2026**. Berkas ini menggabungkan seluruh Markdown dalam paket untuk kemudahan saat agent hanya bisa menerima satu file. Versi folder ZIP lebih direkomendasikan agar pembagian ownership jelas. Tidak berisi kode implementasi atau rahasia.

## Daftar bagian

1. `README.md`
2. `MASTER_AGENT.md`
3. `AGENTS.md`
4. `docs/01-PRODUCT_SCOPE.md`
5. `docs/02-ARCHITECTURE.md`
6. `docs/03-BUSINESS_RULES.md`
7. `docs/04-DATA_MODEL_ERD.md`
8. `docs/05-API_CONTRACT.md`
9. `docs/06-SEQUENCE_DIAGRAMS.md`
10. `docs/07-DEPLOYMENT_ENV.md`
11. `docs/08-SECURITY_RELIABILITY.md`
12. `docs/09-TEST_PLAN.md`
13. `docs/10-DECISIONS_AND_OPEN_QUESTIONS.md`
14. `docs/11-IMPLEMENTATION_PLAN.md`
15. `docs/12-REFERENCES.md`
16. `agents/00-LEAD_ARCHITECT.md`
17. `agents/01-FLUTTER.md`
18. `agents/02-BACKEND.md`
19. `agents/03-AI_WORKER.md`
20. `agents/04-APPS_SCRIPT_SHEETS.md`
21. `agents/05-MINIO_STORAGE.md`
22. `agents/06-DEVOPS.md`
23. `agents/07-QA.md`

---


---

# SOURCE FILE: `README.md`

# Smart Assistant Attendance & AI Voice Logbook

**Paket spesifikasi multi-agent — v1.0 (rancangan, belum implementasi)**  
Tanggal penyusunan: 18 November 2026. Bahasa utama: Indonesia.

## Tujuan

Membangun sistem absensi asisten laboratorium sebagai proyek Sistem Terdistribusi. Asisten masuk dan pulang dengan **QR statis per laboratorium** melalui **Flutter Android**. Saat pulang, asisten wajib menyerahkan logbook: rekaman disimpan di **MinIO**, diubah menjadi teks dengan **9Router STT**, dirapikan dengan AI, lalu dikonfirmasi asisten. **Google Sheets melalui Google Apps Script menjadi source of truth** untuk seluruh data bisnis. Layanan dideploy di **tiga mesin Docker terpisah**.

## Cara menggunakan paket

1. Buka [`MASTER_AGENT.md`](MASTER_AGENT.md) sebagai **instruksi utama Lead Agent**.
2. Lead Agent membaca seluruh dokumen `docs/` dan mengunci keputusan sementara bersama pemilik proyek.
3. Lead Agent membagikan hanya instruksi role terkait dari `agents/` kepada sub-agent; semua agent tetap wajib membaca kontrak API, data, dan keputusan.
4. **Jangan langsung implementasi** sebelum checkpoint desain G0 dan kontrak G1 dinyatakan siap.
5. Setelah approval, jalankan tahapan implementasi di `docs/11-IMPLEMENTATION_PLAN.md`.

## Indeks dokumen

| Dokumen | Isi |
|---|---|
| [`MASTER_AGENT.md`](MASTER_AGENT.md) | Perintah induk, aturan koordinasi, kriteria selesai |
| [`docs/01-PRODUCT_SCOPE.md`](docs/01-PRODUCT_SCOPE.md) | Persona, fitur, non-goals, asumsi |
| [`docs/02-ARCHITECTURE.md`](docs/02-ARCHITECTURE.md) | Pembagian tiga mesin, arsitektur jaringan |
| [`docs/03-BUSINESS_RULES.md`](docs/03-BUSINESS_RULES.md) | Aturan bisnis dan state machine |
| [`docs/04-DATA_MODEL_ERD.md`](docs/04-DATA_MODEL_ERD.md) | Logical ERD dan skema Sheets |
| [`docs/05-API_CONTRACT.md`](docs/05-API_CONTRACT.md) | Endpoint, payload, error dan idempotensi |
| [`docs/06-SEQUENCE_DIAGRAMS.md`](docs/06-SEQUENCE_DIAGRAMS.md) | Mermaid sequence login, masuk, pulang, retry |
| [`docs/07-DEPLOYMENT_ENV.md`](docs/07-DEPLOYMENT_ENV.md) | Docker 3 host, env, jaringan, backup |
| [`docs/08-SECURITY_RELIABILITY.md`](docs/08-SECURITY_RELIABILITY.md) | Ancaman, kontrol, konsistensi, kegagalan |
| [`docs/09-TEST_PLAN.md`](docs/09-TEST_PLAN.md) | Uji acceptance dan skenario distribusi |
| [`docs/10-DECISIONS_AND_OPEN_QUESTIONS.md`](docs/10-DECISIONS_AND_OPEN_QUESTIONS.md) | Keputusan final vs sementara |
| [`docs/11-IMPLEMENTATION_PLAN.md`](docs/11-IMPLEMENTATION_PLAN.md) | Fase, dependensi dan gates |
| [`docs/12-REFERENCES.md`](docs/12-REFERENCES.md) | Referensi teknis dan caveat |
| [`agents/`](agents/) | 8 role agent lengkap dengan ownership dan handoff |

## Keputusan **sudah disetujui**

- Mobile: **Flutter Android native**.
- Backend: **NestJS + TypeScript**.
- Google Sheets adalah **database utama**, akses melalui **Apps Script**, tanpa SQL database tambahan sebagai sumber data utama.
- MinIO menyimpan rekaman audio; 9Router dipakai untuk STT dan pemformatan logbook.
- QR **statis dan unik untuk masing-masing laboratorium**.
- Login dengan email **atau** NIM + password.
- Logbook **wajib** sebelum status absensi pulang menjadi `COMPLETED`.
- **3 mesin**: aplikasi backend, AI worker, dan MinIO; setiap mesin/container memiliki pengaturan sendiri lewat `.env`.
- **Lead Agent** memimpin dan mengoordinasikan sub-agent.

## Keputusan sementara — harus diverifikasi sebelum implementasi

- Beberapa sesi per hari diizinkan, tetapi hanya satu sesi aktif per asisten.
- QR pulang harus dipindai lagi di laboratorium yang sama.
- Timestamp pulang diambil saat scan pulang; valid hanya sesudah logbook dikonfirmasi.
- Administrasi minimum via endpoint backend berizin + Google Sheets internal; **dashboard admin web ditunda**.
- Fallback AI gagal: retry, lalu input manual **ditandai asalnya dan dapat diaudit**.
- 9Router diasumsikan **endpoint proxy yang sudah tersedia**; bukan container keempat. URL, model dan metode autentikasi diisi pada `.env`.
- Untuk MVP, upload audio dari Flutter **melalui backend yang meneruskan stream ke MinIO**, bukan direct presigned URL; ini menghindari kebutuhan mengekspos MinIO ke internet.

> Ketidakpastian di atas bukan alasan agent menebak. Lihat `docs/10-DECISIONS_AND_OPEN_QUESTIONS.md` dan catat konfirmasi di ADR.

## Prinsip kunci

**Sheets adalah sumber kebenaran.** Jika Apps Script/Sheets tidak dapat mengonfirmasi penulisan, backend **tidak boleh** mengaku transaksi absensi berhasil. MinIO dan worker tetap dapat menyimpan/menangani rekaman; pemulihan dilakukan melalui ID deterministik, retry idempoten, dan rekonsiliasi eksplisit. Tidak ada klaim transaksi atomik lintas MinIO–Sheets–9Router.


---

# SOURCE FILE: `MASTER_AGENT.md`

# MASTER AGENT — Orkestrator Proyek Absensi Asisten Terdistribusi

> **Status**: Instruksi master untuk agent pembangunan, bukan permintaan untuk langsung menulis seluruh kode.  
> **Otoritas**: Lead Architect Agent.  
> **Kebutuhan**: Flutter Android, NestJS/TypeScript, Google Apps Script + Google Sheets, MinIO, 9Router, Docker di tiga mesin.

## 1. Misi

Bangun sistem absensi asisten lab dengan QR statis per lab. Absensi masuk tercatat di Google Sheets; absensi pulang memerlukan pemindaian QR, rekaman suara, penyimpanan audio di MinIO, transkripsi dan pemformatan dengan 9Router, review oleh asisten, dan penyelesaian transaksi absensi di Sheets. Sistem harus mampu menjelaskan dan mendemonstrasikan kegagalan jaringan/layanan antarmesin secara jujur dan terukur.

## 2. Larangan dan batas tegas

1. **Jangan menambah PostgreSQL/MySQL/MongoDB sebagai database utama**; model data bisnis berada di Google Sheets. Cache non-otoritatif yang diperlukan harus disetujui Lead.
2. **Jangan meng-hardcode** URL API, IP host, port publik, bucket, credential, model AI, token autentikasi, maupun secret. Sediakan `.env.example` terpisah dan validasi konfigurasi saat startup.
3. **Jangan menyimpan password plaintext** di Sheets, MinIO, log atau repositori.
4. **Jangan mengekspos key MinIO, credential Apps Script, atau key 9Router** di aplikasi Flutter.
5. **Jangan menyatakan sukses** pada absensi atau logbook jika Sheets belum memberi konfirmasi persisten.
6. **Jangan menulis langsung ke Sheet dari Flutter atau AI Worker**; semua operasi domain melewati backend dan adapter Apps Script.
7. **Jangan mengubah kontrak API atau sheet tanpa proposal ke Lead** dan persetujuan agent terdampak.
8. **Jangan mengklaim QR statis membuktikan lokasi fisik** atau menjanjikan exactly-once lintas jaringan; kontrol dan keterbatasannya harus tercatat.
9. **Jangan langsung memulai coding** sebelum design gate (G0 dan G1) disetujui pada sesi eksekusi.

## 3. Sumber persyaratan (urut prioritas)

1. Keputusan pengguna terakhir (tertulis) > 2. `docs/10-DECISIONS_AND_OPEN_QUESTIONS.md` > 3. `docs/03-BUSINESS_RULES.md` > 4. `docs/05-API_CONTRACT.md` > 5. dokumen role > 6. preferensi masing-masing agent.

Jika bertentangan, **hentikan perubahan terkait, tandai konflik, minta keputusan Lead**. Jangan menebak diam-diam.

## 4. Struktur repo target yang harus disiapkan pada fase implementasi

```text
assistant-attendance/
  apps/
    mobile_flutter/             # Flutter Agent
  services/
    backend_nestjs/            # Backend Agent
    ai_worker/                 # AI Worker Agent
  integrations/
    apps_script/               # Sheets Agent
  infra/
    machine-1-backend/         # DevOps Agent: compose + .env.example
    machine-2-ai-worker/       # DevOps Agent: compose + .env.example
    machine-3-minio/           # DevOps Agent: compose + .env.example
  contracts/                   # Lead Agent owns schemas/versioning
  docs/                        # Lead Agent owns architectural decisions
  tests/                       # QA Agent cross-service
```

Setiap sub-agent memiliki ownership direktori; perubahan lintas ownership dilakukan dengan handoff tertulis dan review. Kontrak `contracts/` dikelola Lead dan dibekukan sebelum paralelisasi.

## 5. Peran dan delegasi

| Agent | Dokumen | Ownership |
|---|---|---|
| Lead Architect | [`agents/00-LEAD_ARCHITECT.md`](agents/00-LEAD_ARCHITECT.md) | ADR, arsitektur, kontrak, koordinasi |
| Flutter | [`agents/01-FLUTTER.md`](agents/01-FLUTTER.md) | Android Flutter dan UI/UX |
| Backend | [`agents/02-BACKEND.md`](agents/02-BACKEND.md) | NestJS API dan orkestrasi |
| AI Worker | [`agents/03-AI_WORKER.md`](agents/03-AI_WORKER.md) | STT, LLM, polling job |
| Apps Script / Sheets | [`agents/04-APPS_SCRIPT_SHEETS.md`](agents/04-APPS_SCRIPT_SHEETS.md) | Database logic dan sinkronisasi |
| MinIO Storage | [`agents/05-MINIO_STORAGE.md`](agents/05-MINIO_STORAGE.md) | Objek audio dan kontrol akses |
| DevOps | [`agents/06-DEVOPS.md`](agents/06-DEVOPS.md) | Docker, env, routing, operasi |
| QA | [`agents/07-QA.md`](agents/07-QA.md) | Integrasi, regresi, fault injection |

## 6. Tata cara koordinasi wajib

**Siklus kerja**: design review → approval kontrak → tugas kecil per agent → deliverable + test evidence → integrasi → QA gate → revisi. Agent harus menulis handoff ringkas: (a) tujuan, (b) file diubah, (c) kontrak yang dipakai, (d) uji yang lulus, (e) risiko/blocker, (f) kebutuhan dari agent lain.

**Single writer rule**: tidak boleh dua agent mengedit file yang sama bersamaan. Sub-agent tidak mengubah `contracts/`, skema Sheet, atau deployment lintas mesin tanpa ticket keputusan Lead.

**API-first**: Backend, Flutter, Worker, Sheets bersepakat tentang ID, status, error, timezone, dan payload **sebelum** coding. Gunakan UUID v4 atau UUIDv7 sebagai ID publik; pilih satu konsisten di kontrak. Timestamp disimpan dalam UTC ISO 8601; konversi tampilan ke Asia/Makassar (atau timezone lab yang dikonfigurasi).

**No fake success**: operasi harus mengembalikan status benar; `202 Accepted` berarti masih berjalan, tidak berarti transaksi akhir berhasil.

## 7. Output wajib sebelum implementasi

- Daftar asumsi yang perlu dikonfirmasi; bila tidak ada respons, tetap tandai `PROVISIONAL`.
- Diagram konteks, network boundary, sequence login/masuk/pulang, state machine, logical ERD.
- Versi pertama kontrak API (`/api/v1/...`) dan bentuk error envelope.
- Skema Sheet beserta strategi locking, idempotency, dan upsert.
- Matriks `.env` per mesin, contoh `.env.example` tanpa nilai rahasia.
- Test plan dan demonstrasi fault tolerance yang benar-benar bisa diverifikasi.

## 8. Milestone / quality gates

- **G0 — Requirements**: aturan bisnis, lingkup, dan keputusan sementara terdokumentasi.
- **G1 — Contract freeze**: API, Sheet, status, ID, diagram disetujui.
- **G2 — Infra ready**: tiga mesin, TLS/internal network, health checks, MinIO persistence, Apps Script URL, 9Router reachability.
- **G3 — Happy path**: login → scan masuk → scan pulang → audio → AI → konfirmasi → Sheets lengkap.
- **G4 — Resilience**: retry, duplicate requests, worker restart, 9Router/MinIO/Sheets down, sinkronisasi & audit.
- **G5 — Delivery**: README, runbook, demo pengujian, deployment, seluruh tes kritikal lulus.

## 9. Definition of Done proyek

- Android dapat absen masuk dan pulang; logbook wajib dan dapat direview.
- Audio valid tersimpan di bucket MinIO privat dan dapat diakses hanya via backend terotorisasi.
- AI STT + formatter dikendalikan konfigurasi; hasil edit AI tidak mengarang fakta.
- Sheets menyimpan data sesuai skema dan menolak duplikasi logis.
- Tiga mesin menjalankan container masing-masing dengan konfigurasi independent.
- Tidak ada secret di repo/mobile; file `.env.example` ada untuk tiap deployment.
- Uji race condition dan kegagalan service terdokumentasi, termasuk keterbatasan yang belum tertangani.

**Lanjut membaca**: [`docs/01-PRODUCT_SCOPE.md`](docs/01-PRODUCT_SCOPE.md) sampai [`docs/12-REFERENCES.md`](docs/12-REFERENCES.md).


---

# SOURCE FILE: `AGENTS.md`

# Instructions for Coding Agents

**START HERE:** read [`MASTER_AGENT.md`](MASTER_AGENT.md) and [`README.md`](README.md). These files govern all delegated work in this repository.

- Default execution mode is **planning and design review**. Do not implement product code before G0/G1 design and contract approval.
- If explicitly instructed to implement, follow the current G-gate in `docs/11-IMPLEMENTATION_PLAN.md` and the relevant role file in `agents/`.
- **Confirmed constraints:** Flutter Android, NestJS/TypeScript, QR statis per lab, Google Sheets via Apps Script as source of truth, MinIO audio, 9Router AI, Docker on three separate machines, per-machine `.env`, Lead Agent coordinator.
- **Non-negotiable:** do not add SQL DB as primary storage; do not hardcode secrets/hosts; do not report an attendance operation successful before Google Sheets commits; do not put provider secrets in Flutter; do not treat static QR as proof of physical presence.
- Ask Lead to resolve schema/API changes. Never edit another role's owned paths without a handoff.
- Before making any technical claim about external 9Router/MinIO/Apps Script instances, verify against the configured environment and `docs/12-REFERENCES.md`.


---

# SOURCE FILE: `docs/01-PRODUCT_SCOPE.md`

# 01 — Product Scope dan Persona

## Persona

- **Asisten**: login, scan QR, melihat status sesi aktif, merekam suara, memeriksa/mengedit logbook, melihat riwayat sendiri.
- **Admin**: membuat/menonaktifkan akun, mendata laboratorium, rotasi QR bila bocor, melihat absensi/logbook dan audit, mengelola kasus exception.
- **Worker** (machine account): mengambil pekerjaan AI melalui backend dan melaporkan hasilnya, tanpa akses langsung mengubah Sheets.

## Minimum Viable Product (MVP)

1. Login dengan email/NIM dan password, server-issued access token; logout.
2. QR statis berbeda untuk setiap lab, dipindai lewat kamera Flutter.
3. Check-in sekali per sesi; riwayat dan status sesi aktif.
4. Check-out via scan lab yang sama, masuk status `PENDING_LOGBOOK`.
5. Rekaman suara, batas durasi/ukuran, unggah via backend ke MinIO, verifikasi tersimpan.
6. Worker asinkron mengambil audio, STT bahasa Indonesia via 9Router, AI format logbook; hasil tersedia untuk review.
7. Asisten dapat menyunting hasil AI dan konfirmasi final. Status `COMPLETED` hanya jika commit Sheets berhasil.
8. Apps Script melayani seluruh baca/tulis Sheets; status job bertahan dari restart container.
9. Dokumentasi deployment 3 mesin, health check dan pengujian gangguan layanan.

## Di luar MVP

- Verifikasi lokasi fisik absolut, face recognition, fingerprint, GPS wajib.
- Payroll, perhitungan gaji, penggajian shift kompleks.
- Dashboard admin web penuh (boleh fase lanjutan).
- Notifikasi push, analitik real-time skala besar.
- Offline check-in yang langsung dianggap sah tanpa konfirmasi server.
- Penyimpanan identitas bisnis di SQL.

## Kebutuhan nonfungsional

- Semua network I/O memiliki timeout dan mekanisme error jelas.
- Request bisa diulang aman menggunakan `Idempotency-Key` dan UUID.
- Observability: `request_id`, `attendance_id`, `job_id` lintas kontainer.
- `Asia/Makassar` hanya untuk tampilan; UTC untuk persisten.
- Rahasia tidak di commit, seluruh traffic publik memakai TLS.
- Tidak menampilkan keberhasilan yang belum persisten.
- Data akses minimum, audio privat dan punya kebijakan retensi.

## Ukuran keberhasilan demo

- 2+ asisten melakukan check-in hampir bersamaan tanpa row hilang.
- Duplicate scan menghasilkan sesi yang sama atau konflik aman, bukan baris ganda.
- Worker di-restart saat STT berjalan; pekerjaan dapat direklaim dan selesai tanpa logbook ganda.
- Simulasi 9Router unavailable: status job retry/failed jelas, audio tetap ada.
- Simulasi Sheets unavailable: transaksi tidak dilaporkan sukses dan dapat dicoba kembali dengan ID yang sama.


---

# SOURCE FILE: `docs/02-ARCHITECTURE.md`

# 02 — Arsitektur Terdistribusi

## Diagram konteks

```mermaid
flowchart TB
  U[Asisten / Admin] -->|HTTPS| F[Flutter Android]
  F -->|HTTPS REST JSON / audio| B
  subgraph M1[Machine 1 - Docker]
    B[NestJS Backend API]
  end
  subgraph M2[Machine 2 - Docker]
    W[AI Worker]
  end
  subgraph M3[Machine 3 - Docker]
    S[(MinIO - Private Bucket + Volume)]
  end
  B -->|Private S3 API| S
  W -->|Private S3 GET only / through backend authorization| S
  W <-->|Internal REST jobs and results| B
  B <-->|HTTPS signed request| G[Google Apps Script Web App]
  G <-->|Spreadsheet API| D[(Google Sheets - source of truth)]
  W -->|HTTPS STT and LLM| R[9Router Proxy]
```

> Worker dapat membaca objek MinIO dengan service account yang hanya diberi izin baca pada prefix audio yang dibutuhkan; identitas/job tetap diverifikasi dengan backend. Alternatif worker meminta stream dari backend. Keputusan implementasi dipilih bersama Storage + Security.

## Batas mesin dan komponen

| Mesin | Container utama | Publik? | Konfigurasi |
|---|---|---|---|
| Machine 1 | NestJS API | HTTPS publik melalui ingress/reverse proxy | `infra/machine-1-backend/.env` |
| Machine 2 | AI Worker | **Tidak** menerima akses publik | `infra/machine-2-ai-worker/.env` |
| Machine 3 | MinIO | S3 API privat, console sangat terbatas | `infra/machine-3-minio/.env` |
| Google | Apps Script + Sheets | Hosted Google, bukan Docker | Script Properties + Apps Script deployment |
| Eksternal | 9Router | Endpoint dapat diakses worker via HTTPS | URL/key/model pada env worker |
| Device | Flutter APK Android | Koneksi HTTPS ke Machine 1 | API base URL sebagai build config **bukan secret** |

## Mengapa tidak ada Redis/PostgreSQL?

Sesuai requirement, **Google Sheets adalah sumber data utama**. Untuk MVP, pekerjaan AI disimpan di tab `Processing_Jobs` dan diambil worker dengan **polling ke NestJS**. Backend memakai Apps Script untuk operasi `claim_job` atomik secara logis dengan `LockService.getScriptLock()`. Worker yang mati meninggalkan lease dengan `lease_expires_at`; klaim berikutnya setelah lease lewat boleh memproses ulang. Ini pola **at-least-once processing**, bukan guaranteed exactly-once delivery.

Trade-off: overhead Sheets dan Apps Script, kapasitas terbatas, tidak cocok untuk beban produksi skala besar. Catat metrik throughput dan kuota untuk laporan tugas. Tidak menambahkan cache persistensi lain tanpa perubahan requirement.

## Keputusan upload audio untuk MVP

**Flutter → Backend streaming → MinIO.** Kelebihan: MinIO bisa tetap privat, client hanya perlu satu endpoint HTTPS, secret tetap server-side. Kekurangan: bandwidth dan file transfer membebani backend. Batasi ukuran dan lama rekaman, gunakan streaming, MIME validation, timeout, dan request size limit. Direct presigned upload dapat dipertimbangkan fase berikutnya bila MinIO memiliki endpoint publik TLS yang memang dapat dicapai Android.

## Jalur data yang diizinkan

- Flutter → NestJS untuk semua aksi pengguna.
- NestJS → Apps Script untuk baca/tulis data bisnis.
- NestJS → MinIO untuk unggah/verifikasi audio, membuat URL unduhan berizin.
- Worker → NestJS untuk lease/heartbeat/hasil kerja.
- Worker → MinIO untuk mengambil berkas yang diizinkan; Worker → 9Router untuk inferensi.
- **Dilarang** Flutter/Worker memanggil Apps Script secara langsung.

## Health dan fault domains

- API `/health/live` menunjukkan proses hidup tanpa dependency.
- API `/health/ready` menguji dependency yang dibutuhkan (dengan biaya dan cache pemeriksaan yang dibatasi).
- Worker menyediakan health/readiness internal atau pemeriksaan container.
- MinIO punya health endpoint dan volume persisten.
- Apps Script/Sheets dan 9Router adalah dependency eksternal; gangguan tidak boleh menyebabkan status sukses palsu.

## Observability

Log JSON terstruktur: `timestamp`, `service`, `severity`, `request_id`, `user_id` yang disamarkan, `attendance_id`, `job_id`, `outcome`, `latency_ms`. Jangan log isi rekaman, transkrip penuh, kata sandi, bearer token, atau secret.

## Batasan jaminan konsistensi

- Atomicity hanya didekati di dalam operasi Apps Script tertentu melalui script-level lock dan validasi terhadap data terkini; **tidak ada transaksi ACID lintas layanan**.
- Kehilangan respons setelah Sheets menulis diatasi dengan pengulangan berdasarkan `idempotency_key`/ID, bukan melakukan append sembarang.
- Upload berhasil tetapi update Sheet gagal dapat menyisakan audio orphan; jalankan rekonsiliasi dan kebijakan hapus berkala setelah retensi yang disetujui.


---

# SOURCE FILE: `docs/03-BUSINESS_RULES.md`

# 03 — Business Rules dan State Machines

## Keputusan sementara untuk ditinjau pemilik proyek

- **BR-P01** Seorang asisten dapat memiliki beberapa sesi **per hari** bila sudah menyelesaikan sesi sebelumnya, tetapi hanya satu sesi aktif (`CHECKED_IN`/`PENDING_LOGBOOK`) pada suatu waktu.
- **BR-P02** Scan pulang wajib memakai **QR statis lab yang sama** dengan check-in.
- **BR-P03** Waktu pulang adalah waktu server ketika QR pulang tervalidasi; di-copy menjadi `checked_out_at` setelah logbook terkonfirmasi; `completed_at` adalah waktu konfirmasi.
- **BR-P04** Admin minimal menggunakan endpoint backend yang diautentikasi serta Spreadsheet privat; dashboard web khusus admin di luar MVP.
- **BR-P05** AI gagal permanen: user dapat mengisi logbook manual dengan penanda `source=MANUAL_FALLBACK`, dan kejadian diaudit; keharusan persetujuan admin masih TBD.
- **BR-P06** 9Router dipakai sebagai existing URL; worker hanya client.

Status `P` di atas **PROVISIONAL**, bukan keputusan pengguna yang sudah dikonfirmasi.

## Aturan tegas

- **BR-01** Akun terverifikasi dan aktif diperlukan untuk seluruh endpoint absensi.
- **BR-02** Identitas diambil dari token auth, **bukan dari user_id input Flutter**.
- **BR-03** QR berisi kode opaque per lab; token sulit ditebak, disimpan sebagai HMAC/digest di Sheets. QR **tidak** membuktikan orang berada di lokasi.
- **BR-04** Backend menyimpan timestamp server; perangkat hanya menampilkan waktu.
- **BR-05** Asisten tidak boleh check-out tanpa sesi check-in aktif yang sah.
- **BR-06** Semua perubahan state berlaku hanya setelah Apps Script mengonfirmasi telah menulis data Sheets.
- **BR-07** Scan check-in berulang dengan key sama mengembalikan transaksi semula; berbeda key sementara sesi aktif menghasilkan `409 ACTIVE_ATTENDANCE_EXISTS`.
- **BR-08** Scan check-out berulang untuk sesi yang sudah `PENDING_LOGBOOK` dengan key sama mengembalikan state yang ada; tidak membuat sesi kedua.
- **BR-09** Logbook wajib sebelum `COMPLETED`; AI hanya memberi saran, pengguna dapat koreksi teks.
- **BR-10** Transkrip mentah dan teks final tidak ditimpa satu sama lain; simpan asal `AI_REVIEWED` vs `MANUAL_FALLBACK`.
- **BR-11** Perubahan setelah `COMPLETED` hanya dengan prosedur koreksi admin dan audit.
- **BR-12** Media privat; URL akses audio sementara dibuat oleh backend hanya setelah otorisasi.
- **BR-13** Penulisan status/job memakai compare-and-set logis: cek status/version dalam lock, baru tulis.
- **BR-14** Semua request mutasi dari client wajib membawa `Idempotency-Key` yang stabil saat retry.
- **BR-15** Ketika Google Sheets offline, operasi mutasi tidak dianggap sukses. Pengguna dapat retry setelah pulih dengan key sama.

## State machine absensi

```mermaid
stateDiagram-v2
  [*] --> CHECKED_IN: scan masuk sah + Sheet commit
  CHECKED_IN --> PENDING_LOGBOOK: scan pulang sah + Sheet commit
  PENDING_LOGBOOK --> COMPLETED: konfirmasi final logbook + Sheet commit
  CHECKED_IN --> VOIDED: admin action + audit
  PENDING_LOGBOOK --> VOIDED: admin action + audit
  COMPLETED --> [*]
  VOIDED --> [*]
```

**Makna timestamp**:
- `checked_in_at`: waktu server saat scan masuk diterima.
- `checkout_scanned_at`: waktu server saat scan pulang diterima.
- `checked_out_at`: bernilai sama dengan `checkout_scanned_at` **baru setelah** confirm logbook.
- `completed_at`: saat Apps Script mencatat persetujuan logbook.

## State machine logbook

```mermaid
stateDiagram-v2
  [*] --> DRAFT: checkout dicatat
  DRAFT --> AUDIO_PENDING: upload dimulai
  AUDIO_PENDING --> PROCESSING: upload terverifikasi + job tercatat
  PROCESSING --> READY_REVIEW: STT dan formatter berhasil
  PROCESSING --> MANUAL_REVIEW: AI gagal final / fallback
  READY_REVIEW --> CONFIRMED: user review + confirm
  MANUAL_REVIEW --> CONFIRMED: user menulis + confirm
```

`AUDIO_PENDING` tidak boleh menjadi permanen tanpa timeout/recovery. Job gagal dapat kembali `PROCESSING` selama batas retry belum habis.

## State machine pekerjaan AI

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> LEASED: worker claim + lease_token
  LEASED --> SUCCEEDED: hasil berhasil dicatat ke Sheet
  LEASED --> RETRY_WAIT: provider/network error retryable
  RETRY_WAIT --> LEASED: next_attempt_at tercapai
  LEASED --> FAILED_FINAL: upaya maksimum habis
  LEASED --> QUEUED: lease expired, diambil lagi
```

`claim_job` dan `complete_job` harus memeriksa `lease_token`, `lease_expires_at`, `attempt_count`, `version`; hasil dari lease lama harus ditolak dengan `409 STALE_LEASE`.

## Validasi rekaman

- Default rancangan: maksimal **180 detik** dan **15 MB** per file (konfigurasi env dan bisa disesuaikan).
- Format dipilih yang didukung Flutter dan provider STT (prefer m4a/wav/webm tergantung device); jangan mengasumsikan semua perangkat menghasilkan format yang sama.
- Backend memvalidasi MIME dan isi file secara masuk akal; cek checksum jika diimplementasikan.
- STT diarahkan bahasa `id` bila model mendukung; model tidak mendukung = penanganan konfigurasi jelas.
- Jika pengguna menutup aplikasi, dia dapat melanjutkan sesi pending tanpa membuat checkout baru.

## Kebijakan retensi dan koreksi

- Masa simpan audio, transcript, audit, dan aturan penghapusan ditandai **TBD**. Jangan menghapus audio otomatis sebelum kebijakan disetujui.
- Ketika data harus diperbaiki, tulis audit `who/what/when/old/new/reason`; koreksi bukan update tersembunyi.


---

# SOURCE FILE: `docs/04-DATA_MODEL_ERD.md`

# 04 — Logical ERD dan Skema Google Sheets

> Ini **logical ERD** untuk tab spreadsheet, bukan tabel SQL. Tidak ada foreign-key constraint fisik. Penghubung diperiksa dan ditegakkan oleh Apps Script.

## Diagram ERD

```mermaid
erDiagram
  USERS ||--|| CREDENTIALS : has
  USERS ||--o{ AUTH_SESSIONS : opens
  USERS ||--o{ ATTENDANCE : performs
  LABORATORIES ||--o{ ATTENDANCE : hosts
  ATTENDANCE ||--o| LOGBOOKS : requires_on_checkout
  LOGBOOKS ||--o{ PROCESSING_JOBS : processed_by
  USERS ||--o{ AUDIT_LOGS : actors
  ATTENDANCE ||--o{ AUDIT_LOGS : recorded_in
  USERS {
    string user_id PK
    string nim UK
    string email UK
    string full_name
    string role
    string status
  }
  CREDENTIALS {
    string user_id PK,FK
    string password_hash
    string password_updated_at
  }
  AUTH_SESSIONS {
    string session_id PK
    string user_id FK
    string refresh_token_hash
    string expires_at
    string revoked_at
  }
  LABORATORIES {
    string lab_id PK
    string name
    string qr_token_digest
    string status
  }
  ATTENDANCE {
    string attendance_id PK
    string user_id FK
    string lab_id FK
    string status
    string checked_in_at
    string checkout_scanned_at
    string checked_out_at
    string completed_at
    int version
  }
  LOGBOOKS {
    string logbook_id PK
    string attendance_id FK,UK
    string minio_object_key
    string raw_transcript
    string ai_formatted_text
    string final_text
    string source
    string status
    int version
  }
  PROCESSING_JOBS {
    string job_id PK
    string logbook_id FK
    string status
    int attempt_count
    string lease_token
    string lease_expires_at
    string next_attempt_at
    int version
  }
  AUDIT_LOGS {
    string audit_id PK
    string actor_user_id FK
    string attendance_id FK
    string event_type
    string created_at
  }
```

## Konvensi umum

- Nama tab tepat: `Users`, `Credentials`, `Auth_Sessions`, `Laboratories`, `Attendance`, `Logbooks`, `Processing_Jobs`, `Idempotency_Keys`, `Audit_Logs`.
- Kolom berbentuk `snake_case`. Row 1 adalah nama kolom dan tidak diubah tanpa migrasi terencana.
- ID: UUID (pilih v4/v7 satu versi pada G1); tidak berdasarkan nomor baris.
- Timestamp: ISO 8601 UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`); jam lokal hanya tampilan.
- Booleans konsisten (`TRUE/FALSE`) dan enum uppercase; token asli QR jangan ditaruh di sheet, hanya digest.
- `version` angka integer naik saat update penting untuk optimistic guard dalam script lock.
- Kolom `created_at` dan `updated_at` ditambahkan pada semua tab domain.
- **Google Sheets bukan database relasional ACID**. Reconciliation, lock, dan upsert wajib.

## Definisi per tab

### `Users`

`user_id` (PK), `nim` (unique), `email` (unique), `full_name`, `role` (`ASSISTANT|ADMIN`), `status` (`ACTIVE|DISABLED`), `created_at`, `updated_at`.

### `Credentials`

`user_id` (PK, logical FK → Users), `password_hash` (Argon2id), `password_updated_at`, `failed_login_count`, `locked_until`, `updated_at`.

**Keamanan:** akses spreadsheet privat hanya untuk service account/pemilik skrip; tidak dibagikan ke asisten. Tab tersembunyi bukan mekanisme otorisasi.

### `Auth_Sessions`

`session_id` (PK), `user_id`, `refresh_token_hash`, `issued_at`, `expires_at`, `revoked_at`, `device_label`, `created_at`, `updated_at`.

### `Laboratories`

`lab_id` (PK), `lab_code` (unique), `name`, `qr_token_digest`, `qr_version`, `status` (`ACTIVE|DISABLED`), `created_at`, `updated_at`. QR secara fisik tetap statis hingga dirotasi admin. Payload QR hanya kode acak opaque dan versi; bukan rahasia autentikasi user.

### `Attendance`

`attendance_id` (PK), `user_id`, `lab_id`, `checkin_idempotency_key`, `checkout_idempotency_key`, `business_date`, `checked_in_at`, `checkout_scanned_at`, `checked_out_at`, `completed_at`, `status` (`CHECKED_IN|PENDING_LOGBOOK|COMPLETED|VOIDED`), `version`, `created_at`, `updated_at`.

**Unique logical constraint:** satu attendance aktif per user, satu `checkin_idempotency_key` global sesuai scope actor+operation, satu checkout key per attendance. `business_date` ditentukan timezone laboratorium untuk reporting, bukan untuk key keunikan.

### `Logbooks`

`logbook_id` (PK), `attendance_id` (unique), `status` (`DRAFT|AUDIO_PENDING|PROCESSING|READY_REVIEW|MANUAL_REVIEW|CONFIRMED`), `minio_bucket`, `minio_object_key`, `audio_content_type`, `audio_size_bytes`, `audio_sha256`, `raw_transcript`, `ai_formatted_text`, `final_text`, `source` (`AI_REVIEWED|MANUAL_FALLBACK`), `confirmed_at`, `version`, `created_at`, `updated_at`.

Jangan menyimpan presigned URL yang bisa kedaluwarsa; hanya `object_key` privat. Komentar AI tidak boleh mengganti transkrip mentah.

### `Processing_Jobs`

`job_id` (PK), `logbook_id`, `job_type` (`STT_AND_FORMAT`), `status` (`QUEUED|LEASED|RETRY_WAIT|SUCCEEDED|FAILED_FINAL`), `attempt_count`, `max_attempts`, `worker_id`, `lease_token`, `lease_expires_at`, `next_attempt_at`, `last_error_code`, `result_fingerprint`, `version`, `created_at`, `updated_at`.

**Logical unique:** hanya satu job aktif `STT_AND_FORMAT` per logbook. Claim & complete wajib dalam script lock dan verifikasi lease token/version.

### `Idempotency_Keys`

`operation_key` (PK, format `${actor_id}:${operation}:${idempotency_key}`), `request_fingerprint`, `target_entity_type`, `target_id`, `result_status`, `result_snapshot`, `created_at`, `updated_at`.

TTL/retensi ledger ditentukan kemudian; jangan menghapus key sebelum window retry wajar. Replay dengan payload **berbeda** pada key sama = `409 IDEMPOTENCY_KEY_REUSED`.

### `Audit_Logs`

`audit_id` (PK), `event_type`, `actor_user_id`, `attendance_id`, `logbook_id`, `request_id`, `metadata_redacted_json`, `created_at`. Redaksi privasi wajib; hindari menulis plaintext transcript/error dengan API key.

## Operasi penting dan konsistensi

1. `create_checkin`: lock → verifikasi user/lab/session/ID key → tulis Attendance → `flush` → response. Tulis ledger idempotency dan audit secara terkontrol; jika terjadi partial write, replay harus mendeteksi entitas yang sudah ada dan memperbaiki ledger.
2. `begin_checkout`: lock → verifikasi sesi aktif dan lab cocok → set attendance PENDING_LOGBOOK + logbook DRAFT → `flush` → response. Jika salah satu row tertulis saja, operasi berikutnya **rekonsiliasi sebelum merespons final**.
3. `finish_audio_upload`: validasi object terverifikasi dari backend → upsert metadata logbook & single job QUEUED.
4. `claim_job`: lock → pilih job ready/expired → update lease token, attempt_count, status, expiry; `flush`.
5. `complete_job`: lock → cek lease token/version → simpan raw transcript, AI result → READY_REVIEW dan SUCCEEDED, idempoten by result fingerprint.
6. `confirm_logbook`: lock → validasi status READY_REVIEW/MANUAL_REVIEW → tulis final_text+CONFIRMED → tulis Attendance COMPLETED + checked_out_at → `flush` → response setelah kondisi kedua row benar. Koreksi partial write melalui replay/reconciler.

## Contoh integrity audit

- `Attendance.PENDING_LOGBOOK` tetapi `Logbooks` belum ada = **perlu repair**.
- `Logbooks.CONFIRMED` tetapi `Attendance.COMPLETED` belum = **reconcile pada retry**.
- `Processing_Jobs.SUCCEEDED` tetapi logbook masih `PROCESSING` = **reconcile**.
- `Logbooks.minio_object_key` tidak ditemukan di MinIO = **ERROR_MISSING_OBJECT**, jangan selesai otomatis.

## Implikasi performa

Pencarian lintas baris memakai scanning/pemetaan terkontrol dengan lock; tab besar membuat latency naik. QA wajib mengukur waktu `checkin` dan `confirm` untuk jumlah data demo. Optimasi cache/index non-otoritatif harus memiliki strategi invalidasi dan tidak boleh menggantikan Sheets sebagai sumber kebenaran.


---

# SOURCE FILE: `docs/05-API_CONTRACT.md`

# 05 — Kontrak API REST v1 (DRAFT untuk G1)

## Ketentuan umum

- Flutter hanya mengakses `https://<backend>/api/v1/*` memakai JWT. User ID diambil dari token.
- Endpoint worker ada di `/internal/v1/*`; hanya bisa diakses network privat dan memakai kredensial service-to-service.
- Mutasi Flutter wajib `Idempotency-Key` UUID yang stabil pada retry. ID entity adalah UUID valid.
- Semua timestamp disimpan sebagai ISO-8601 UTC. Backend menetapkan waktu; Flutter tidak menentukan waktu kehadiran.
- Berhasil (`200/201`) hanya setelah data bisnis dikonfirmasi tersimpan di Sheets. `202 Accepted` hanya ketika job async sudah tercatat di Sheets.
- `400` input salah, `401` unauthenticated, `403` unauthorized, `404` not found, `409` conflict, `413` audio oversized, `422` failed rule, `429` rate-limit, `502/503` dependency problem.

## Response envelope

Sukses:

```json
{"success":true,"data":{"attendance_id":"<uuid>","status":"CHECKED_IN"},"meta":{"request_id":"<uuid>","server_time":"<ISO-UTC>"}}
```

Gagal:

```json
{"success":false,"error":{"code":"ACTIVE_ATTENDANCE_EXISTS","message":"Masih ada sesi aktif","retryable":false},"meta":{"request_id":"<uuid>"}}
```

## Endpoint aplikasi Flutter

| Method | Path | Body/request | Output inti |
|---|---|---|---|
| POST | `/api/v1/auth/login` | `{login,password}` | access token, refresh token, profil |
| POST | `/api/v1/auth/refresh` | `{refresh_token}` | token baru / rotate session |
| POST | `/api/v1/auth/logout` | auth | cabut sesi |
| GET | `/api/v1/me` | auth | profil |
| GET | `/api/v1/attendance/current` | auth | sesi aktif / pending |
| GET | `/api/v1/attendance/history` | pagination | riwayat milik sendiri |
| POST | `/api/v1/attendance/check-in` | `{qr_payload}` | `attendance_id`, CHECKED_IN |
| POST | `/api/v1/attendance/{id}/check-out` | `{qr_payload}` | `logbook_id`, PENDING_LOGBOOK, `checkout_scanned_at` |
| POST | `/api/v1/logbooks/{id}/audio` | multipart `file` | job_id, PROCESSING (202) |
| GET | `/api/v1/logbooks/{id}` | auth | state, raw transcript, AI text, job |
| POST | `/api/v1/logbooks/{id}/confirm` | `{final_text,acknowledged:true}` | COMPLETED, `checked_out_at`, `completed_at` |
| POST | `/api/v1/logbooks/{id}/manual-fallback` | `{final_text}` | draft manual untuk konfirmasi; policy TBD |
| GET | `/api/v1/logbooks/{id}/audio-access` | auth | stream atau URL singkat dari backend |

### Check-in example

```json
POST /api/v1/attendance/check-in
{"qr_payload":"LABQR:v1:<opaque-token>"}
```

Success:

```json
{"success":true,"data":{"attendance_id":"<uuid>","lab_id":"<uuid>","status":"CHECKED_IN","checked_in_at":"<ISO-UTC>"}}
```

### Scan pulang example

```json
POST /api/v1/attendance/<attendance-id>/check-out
{"qr_payload":"LABQR:v1:<opaque-token>"}
```

Success:

```json
{"success":true,"data":{"attendance_id":"<uuid>","logbook_id":"<uuid>","status":"PENDING_LOGBOOK","checkout_scanned_at":"<ISO-UTC>"}}
```

### Audio upload

`POST /api/v1/logbooks/{id}/audio` adalah `multipart/form-data`, file audio dikirim melalui backend secara streaming ke MinIO privat, diverifikasi (HEAD/checksum), kemudian metadata logbook dan job ditulis ke Sheets.

Hanya setelah job tersimpan, backend dapat merespons `202`:

```json
{"success":true,"data":{"logbook_id":"<uuid>","job_id":"<uuid>","status":"PROCESSING"}}
```

Jika audio sudah di MinIO tetapi Apps Script tidak merespons, backend mengembalikan kegagalan (tidak boleh sukses); retry menggunakan key sama dan object key deterministik untuk melanjutkan pencatatan, bukan mengunggah duplikat.

### Confirm logbook

```json
POST /api/v1/logbooks/<logbook-id>/confirm
{"final_text":"Mendampingi praktikum VLAN dan memeriksa konektivitas.","acknowledged":true}
```

`200` hanya jika `Logbooks.status=CONFIRMED` dan `Attendance.status=COMPLETED` diverifikasi di Sheets. `checked_out_at` diset dari `checkout_scanned_at`, sedangkan `completed_at` saat konfirmasi.

### Admin minimal

`GET /api/v1/admin/attendance`, `GET /api/v1/admin/logbooks/{id}`, `POST /api/v1/admin/users`, `POST /api/v1/admin/laboratories`, `POST /api/v1/admin/attendance/{id}/void` — payload final pada G1, selalu role ADMIN + audit.

## Endpoint Worker internal

| Method | Path | Tujuan |
|---|---|---|
| POST | `/internal/v1/jobs/claim` | Klaim satu job ready/expired, kembalikan `lease_token` |
| POST | `/internal/v1/jobs/{id}/heartbeat` | Perbarui lease (jika token masih valid) |
| POST | `/internal/v1/jobs/{id}/complete` | Hasil STT dan formatter + fingerprint + lease token |
| POST | `/internal/v1/jobs/{id}/fail` | Failure retryable/permanent + lease token |
| GET | `/internal/v1/jobs/{id}/audio` | Opsi stream backend bila worker tidak mengakses MinIO langsung |

Worker tidak pernah mengubah Sheets atau attendance secara langsung.

## Kontrak backend → Apps Script

Karena event `doPost(e)` mendokumentasikan `e.postData.contents` tetapi bukan arbitrary request headers, backend membuat **signed envelope** di JSON body. Jangan bergantung pada custom header Apps Script untuk autentikasi. Contoh konseptual:

```json
{
  "version":1,
  "timestamp":"<ISO-UTC>",
  "nonce":"<uuid>",
  "payload":"{\"operation\":\"create_checkin\",\"data\":{}}",
  "signature":"<base64-HMAC-SHA256>"
}
```

HMAC menghitung bytes *persis* dari `version + '.' + timestamp + '.' + nonce + '.' + payload` memakai secret bersama. `payload` berupa string JSON kanonik/serialized once. Apps Script memeriksa HMAC, batas clock skew, nonce replay (cache), dan ledger idempotensi persisten di Sheets. Secret script disimpan dalam **Script Properties** dan env Machine 1; tidak di URL dan tidak di Flutter.

Daftar operation Apps Script: `get_user_by_login`, `get_session`, `upsert_session`, `get_active_attendance`, `create_checkin`, `begin_checkout`, `finish_audio_upload`, `claim_job`, `heartbeat_job`, `complete_job`, `fail_job`, `confirm_logbook`, `get_logbook`, `history`, `admin_*`, `reconcile`.

Apps Script dapat memberikan respons HTTP 200 dengan error pada body: backend wajib memeriksa `success=false` dan memetakan ke HTTP error yang tepat.

## Error code minimum

`AUTH_INVALID`, `ACCOUNT_DISABLED`, `QR_INVALID`, `LAB_DISABLED`, `ACTIVE_ATTENDANCE_EXISTS`, `ACTIVE_ATTENDANCE_NOT_FOUND`, `LAB_MISMATCH`, `ATTENDANCE_NOT_PENDING`, `LOGBOOK_NOT_READY`, `INVALID_AUDIO`, `AUDIO_TOO_LARGE`, `OBJECT_NOT_FOUND`, `IDEMPOTENCY_KEY_REUSED`, `STALE_LEASE`, `AI_PROVIDER_UNAVAILABLE`, `SHEETS_UNAVAILABLE`, `STORAGE_UNAVAILABLE`, `INTERNAL_DEPENDENCY_TIMEOUT`, `RATE_LIMITED`.

## G1 contract checklist

- OpenAPI schema dan DTO dihasilkan tanpa mengubah makna field/enum di sini.
- Error transport dan error bisnis dibedakan jelas.
- Tes idempotensi untuk setiap mutasi, termasuk key sama payload berbeda.
- Scope akses admin/assistant/worker, pagination, payload size dan timeout disepakati.


---

# SOURCE FILE: `docs/06-SEQUENCE_DIAGRAMS.md`

# 06 — Sequence Diagrams

> Mermaid dapat dipratinjau di GitHub atau editor Markdown pendukung. Semua diagram adalah rancangan kontrak, bukan klaim fitur telah diimplementasi.

## 1. Login

```mermaid
sequenceDiagram
  autonumber
  actor U as Asisten
  participant F as Flutter
  participant B as NestJS
  participant G as Apps Script
  participant S as Google Sheets
  U->>F: Input email/NIM + password
  F->>B: POST /auth/login
  B->>G: Signed get_user_by_login
  G->>S: Read Users + Credentials
  S-->>G: User + password hash
  G-->>B: Server-only user credential data
  B->>B: Verify Argon2id + status
  alt Valid
    B->>G: upsert_session (refresh token hash)
    G->>S: Commit session
    G-->>B: success
    B-->>F: access/refresh tokens
    F-->>U: Home
  else Invalid / Sheets down
    B-->>F: 401 or 503, not logged in
  end
```

## 2. Absensi masuk QR statis

```mermaid
sequenceDiagram
  autonumber
  actor U as Asisten
  participant F as Flutter
  participant B as NestJS
  participant G as Apps Script
  participant S as Sheets
  U->>F: Scan QR lab
  F->>B: POST /attendance/check-in + Idempotency-Key
  B->>B: Verify JWT, parse QR
  B->>G: Signed create_checkin
  G->>G: Acquire script-level lock
  G->>S: Validate lab digest, user, active session and idem key
  alt First valid scan
    G->>S: Upsert Attendance + ledger + flush
    S-->>G: Written
    G-->>B: CHECKED_IN + attendance ID
    B-->>F: 201
    F-->>U: Sukses
  else Duplicate request same key
    G-->>B: Existing result
    B-->>F: 200 replayed result
  else Invalid or unavailable
    G-->>B: Domain error
    B-->>F: 4xx or 503
  end
  G->>G: Release lock
```

## 3. Scan pulang, audio, AI, dan konfirmasi logbook

```mermaid
sequenceDiagram
  autonumber
  actor U as Asisten
  participant F as Flutter
  participant B as NestJS
  participant G as Apps Script
  participant S as Sheets
  participant M as MinIO
  participant W as AI Worker
  participant R as 9Router
  U->>F: Scan ulang QR lab yang sama
  F->>B: POST /attendance/{id}/check-out
  B->>G: begin_checkout
  G->>S: Attendance PENDING_LOGBOOK + Logbook DRAFT
  S-->>G: Commit
  G-->>B: logbook_id + checkout_scanned_at
  B-->>F: PENDING_LOGBOOK
  U->>F: Rekam audio
  F->>B: POST /logbooks/{id}/audio multipart
  B->>M: Stream file ke private bucket
  M-->>B: Stored
  B->>M: HEAD verify object
  M-->>B: Object exists
  B->>G: finish_audio_upload
  G->>S: Logbook PROCESSING + Job QUEUED
  S-->>G: Commit
  G-->>B: job_id
  B-->>F: 202 processing
  W->>B: claim job
  B->>G: claim_job
  G->>S: Atomic logical lease claim
  G-->>B: lease_token + audio key
  B-->>W: Job
  W->>M: Authorized get audio
  M-->>W: Bytes
  W->>R: /v1/audio/transcriptions
  R-->>W: Raw transcript
  W->>R: LLM formatting
  R-->>W: Structured text proposal
  W->>B: complete + lease token + result
  B->>G: complete_job
  G->>S: READY_REVIEW + SUCCEEDED
  S-->>G: Commit
  G-->>B: Ack
  B-->>W: Ack
  F->>B: GET logbook (poll)
  B-->>F: READY_REVIEW + transcript + draft
  U->>F: Edit dan konfirmasi final
  F->>B: POST /logbooks/{id}/confirm
  B->>G: confirm_logbook
  G->>S: Write logbook CONFIRMED then attendance COMPLETED
  S-->>G: Commit + verify both
  G-->>B: Final state persisted
  B-->>F: 200 COMPLETED
  F-->>U: Berhasil absen pulang
```

## 4. Provider AI down: retry dan fallback

```mermaid
sequenceDiagram
  participant W as AI Worker
  participant B as NestJS
  participant G as Apps Script
  participant S as Sheets
  participant M as MinIO
  participant R as 9Router
  W->>B: claim job
  B->>G: claim_job
  G->>S: Lease job
  B-->>W: lease token
  W->>M: Fetch audio
  M-->>W: Audio exists
  W->>R: STT
  R--xW: Timeout / rate-limit
  W->>B: Report retryable failure
  B->>G: fail_job
  G->>S: RETRY_WAIT + next_attempt_at
  Note over W,S: Retry with backoff and jitter; same job ID
  alt Restored before max retries
    W->>B: claim again
    W->>R: Retry STT + format
    R-->>W: Result
    W->>B: complete job
    B->>G: complete_job
    G->>S: READY_REVIEW, job SUCCEEDED
  else Retries exhausted
    G->>S: FAILED_FINAL
    Note over B,S: Manual fallback proposed, clearly marked and audited
  end
```

## 5. Sheets down: no fake success

```mermaid
sequenceDiagram
  participant F as Flutter
  participant B as NestJS
  participant G as Apps Script / Sheets
  F->>B: Mutating request + stable idempotency key
  B->>G: Signed write
  G--xB: Timeout or outage
  B-->>F: 503 SHEETS_UNAVAILABLE
  Note over F,B: Do not claim success; client stores pending operation key
  F->>B: Retry same payload + same key
  B->>G: Idempotent retry
  G-->>B: Existing result or newly committed result
  B-->>F: Authoritative outcome
```

## 6. AI Worker crash, lease recovery

```mermaid
sequenceDiagram
  participant W1 as Worker instance A
  participant B as NestJS
  participant G as Apps Script
  participant S as Sheets
  participant W2 as Worker after restart
  W1->>B: claim job
  B->>G: claim
  G->>S: LEASED with lease token A, expiry T
  W1-xW1: Container crashes
  Note over S: T elapsed: lease reclaim allowed
  W2->>B: claim job
  B->>G: claim
  G->>S: LEASED with new token B
  W2->>B: complete with token B
  B->>G: complete
  G->>S: SUCCEEDED + READY_REVIEW once logically
  Note over S: Late completion with token A rejected STALE_LEASE
```


---

# SOURCE FILE: `docs/07-DEPLOYMENT_ENV.md`

# 07 — Docker, 3 Mesin, Environment, Networking

## Distribusi container

| Machine | Container | Required ports | Data |
|---|---|---|---|
| M1 — Backend | `backend-nestjs` + optional reverse proxy | 443 publik (gateway); Nest internal 3000 | Stateless, no business DB |
| M2 — AI | `ai-worker` | Tidak perlu inbound publik; keluar ke backend/MinIO/9Router | Stateless, job state Sheets |
| M3 — Storage | `minio` | S3 API 9000 **privat**, Console 9001 admin-only | Docker named volume/bind mount persisten |

**Tiga mesin** adalah tiga host/container runtime berbeda. File Docker Compose berbeda per mesin. Tidak ada asumsi satu `docker-compose.yml` dapat menghubungkan antarmachine secara otomatis. Gunakan DNS/IP routable, VPN/LAN private, firewall dan TLS sesuai topologi nyata.

## Struktur file yang wajib dibuat DevOps Agent (saat fase coding)

```text
infra/
  machine-1-backend/
    docker-compose.yml
    .env.example
    README.md
  machine-2-ai-worker/
    docker-compose.yml
    .env.example
    README.md
  machine-3-minio/
    docker-compose.yml
    .env.example
    README.md
```

`.env` nyata diciptakan operator di **masing-masing mesin**, tidak commit ke Git. `*.env.example` aman dibagikan dengan placeholder yang konsisten; `.gitignore` harus mengecualikan semua secret.

## Konfigurasi M1 — `infra/machine-1-backend/.env.example`

```dotenv
NODE_ENV=production
PORT=3000
PUBLIC_API_BASE_URL=https://api.example.test
JWT_ACCESS_SECRET=replace_me
JWT_REFRESH_SECRET=replace_me
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d
APPS_SCRIPT_WEBAPP_URL=https://script.google.com/macros/s/REPLACE/exec
APPS_SCRIPT_HMAC_SECRET=replace_me
APPS_SCRIPT_TIMEOUT_MS=10000
MINIO_ENDPOINT=minio.internal.example.test
MINIO_PORT=9000
MINIO_USE_SSL=true
MINIO_ACCESS_KEY=replace_me
MINIO_SECRET_KEY=replace_me
MINIO_AUDIO_BUCKET=assistant-audio
MAX_AUDIO_MB=15
MAX_AUDIO_DURATION_SECONDS=180
INTERNAL_WORKER_SERVICE_TOKEN=replace_me
BUSINESS_TIMEZONE=Asia/Makassar
```

`PUBLIC_API_BASE_URL` adalah URL yang dapat dicapai Android. `MINIO_ENDPOINT` adalah DNS privat yang dapat dicapai dari container M1; **jangan** mengisi `localhost` untuk MinIO di mesin berbeda.

## Konfigurasi M2 — `infra/machine-2-ai-worker/.env.example`

```dotenv
NODE_ENV=production
WORKER_ID=worker-machine-2
BACKEND_INTERNAL_BASE_URL=https://api.internal.example.test
INTERNAL_WORKER_SERVICE_TOKEN=replace_me
WORKER_POLL_INTERVAL_MS=5000
WORKER_LEASE_SECONDS=180
WORKER_HEARTBEAT_SECONDS=30
AI_MAX_ATTEMPTS=4
AI_INITIAL_BACKOFF_MS=5000
NINEROUTER_BASE_URL=https://router.example.test
NINEROUTER_API_KEY=replace_me
NINEROUTER_STT_MODEL=replace_with_supported_model_id
NINEROUTER_LLM_MODEL=replace_with_supported_chat_model_id
NINEROUTER_TIMEOUT_MS=90000
NINEROUTER_STT_LANGUAGE=id
MINIO_ENDPOINT=minio.internal.example.test
MINIO_PORT=9000
MINIO_USE_SSL=true
MINIO_READ_ACCESS_KEY=replace_me
MINIO_READ_SECRET_KEY=replace_me
MINIO_AUDIO_BUCKET=assistant-audio
```

`NINEROUTER_BASE_URL` adalah endpoint proxy **existing**, bukan asumsi 9Router juga berjalan di Machine 2. Bila proxy self-hosted, ubah dokumentasi/topologi setelah disetujui Lead. MinIO worker hanya punya credential read-only pada bucket/prefix relevan; jika worker menggunakan streaming backend, variabel read-only MinIO bisa dihapus.

## Konfigurasi M3 — `infra/machine-3-minio/.env.example`

```dotenv
MINIO_ROOT_USER=replace_me_admin
MINIO_ROOT_PASSWORD=replace_me_strong_password
MINIO_VOLUMES=/data
MINIO_API_BIND=:9000
MINIO_CONSOLE_BIND=:9001
MINIO_AUDIO_BUCKET=assistant-audio
MINIO_SERVER_URL=https://minio.internal.example.test
```

Pada fase implementasi, gunakan image MinIO dengan tag **pinned** dan konfigurasi sesuai versi image yang benar; `MINIO_VOLUMES`, `MINIO_API_BIND`, `MINIO_CONSOLE_BIND` adalah **variabel dokumentasi Compose** yang dipetakan ke command/volume/ports, bukan klaim bahwa seluruhnya env native MinIO. Jangan menyambungkan console publik tanpa proteksi.

## Konfigurasi Flutter Android

- `API_BASE_URL` melalui `--dart-define` atau strategi build flavors (dev/staging/prod).
- Endpoint backend **bukan secret**; jangan menaruh token 9Router, password MinIO, JWT signing secret, atau HMAC Apps Script dalam APK.
- Secure storage hanya untuk refresh token dan metadata sesi yang diperlukan.
- HTTPS; untuk demo memakai sertifikat valid yang dikenal Android, bukan `badCertificateCallback` yang menerima semua sertifikat.

## Konfigurasi Google Apps Script

Di Google Apps Script **Script Properties** (bukan `.env` Docker): `SPREADSHEET_ID`, `HMAC_SECRET`, `SUPPORTED_VERSION`, `MAX_CLOCK_SKEW_SECONDS`, `BUSINESS_TIMEZONE`. Script web app di-deploy dengan konfigurasi akses terbatas yang memungkinkan backend memanggilnya; **signed body envelope** memverifikasi asal permintaan. URL `/exec` bukan rahasia autentikasi satu-satunya.

## Jaringan antarmesin

- Flutter → M1: HTTPS publik/reverse proxy.
- M1 → M3: privat TCP S3 API; TLS bila lintas host/jaringan yang tidak sepenuhnya tepercaya.
- M2 → M1: endpoint internal, idealnya VPN/LAN + service auth.
- M2 → M3: privat dan hanya operasi GET untuk audio yang dijadwalkan.
- M2 → 9Router: egress HTTPS.
- M1 → Apps Script: egress HTTPS ke Google.
- M3 console: hanya admin internal melalui firewall/VPN.

## Operasional dan deployment

1. Buat DNS/hostname (atau IP privat sementara). Uji dari **dalam container** apakah setiap service target terjangkau.
2. Buat `.env` dari `.env.example` di host yang benar; secret unik per lingkungan.
3. Provision Docker volumes MinIO dan bucket privat + least-privilege service users.
4. Deploy Apps Script, buat sheet header sesuai schema, isi Script Properties dan catat `/exec` URL.
5. Nyalakan MinIO M3, backend M1, worker M2. Jalankan health checks dan integration smoke test.
6. Uji restart masing-masing container, DNS outage, storage unavailable, 9Router unavailable, Sheets unavailable.
7. Backup Sheet (snapshot/ekspor berizin), backup MinIO volume, uji prosedur restore. Jangan asumsikan volume Docker otomatis terbackup.

## Health checks dan rollbacks

- M1: `/health/live`, `/health/ready`; jangan panggil layanan eksternal terlalu sering dalam probe.
- M2: process/worker health, lease progress, queue backlog age.
- M3: MinIO health endpoint sesuai versi image.
- Rollback image hanya sesudah memastikan migrasi sheet backward compatible; perubahan kolom wajib versioned.

## Variabel yang harus diputuskan operator

Nama host/ip privat, domain dan sertifikat TLS, apakah M2 dapat langsung ke M3, endpoint 9Router yang benar, model STT/LLM yang tersedia, akun Google pemilik Apps Script, lama retensi audio, kapasitas minio volume, batas jumlah asisten.


---

# SOURCE FILE: `docs/08-SECURITY_RELIABILITY.md`

# 08 — Security, Reliability, dan Konsekuensi Arsitektur

## Threat model ringkas

| Ancaman | Kontrol minimum | Batasan |
|---|---|---|
| Foto QR statis dibagikan | QR opaque sulit ditebak, login wajib, validasi lab & sesi, audit, rotasi QR jika bocor | Tetap **tidak membuktikan kehadiran fisik** |
| User mengubah `user_id` request | Identitas dari JWT, bukan payload | Jangan percaya client |
| Password bocor | Argon2id server-side, password tak ada di log, rate limit, lockout, TLS | Admin spreadsheet owner masih sensitif |
| Apps Script endpoint diketahui publik | HMAC signed JSON body, timestamp, nonce, idempotency ledger | Web app mungkin secara teknis menerima request anonim; verifikasi harus kuat |
| API key 9Router/MinIO di APK | Semua key server-side saja | Jangan memakai `--dart-define` untuk secret |
| Audio dapat diakses orang lain | Bucket privat, least privilege, signed GET pendek/stream lewat backend, RBAC | Perlu kebijakan retensi |
| Replay/duplikasi | Idempotency-Key, immutable request fingerprint, atomic logical lock | Bukan exactly-once network |
| Worker lama mengirim hasil | Lease token dan job version checks | Job dapat diproses ulang, commit logis tunggal |
| 9Router prompt injection via transkrip | AI formatter diperlakukan sebagai data untrusted; JSON validation, manual review | Jangan mengeksekusi instruksi dari audio |
| Apps Script quota/timeout | Timeout, limited retries, alert, backoff, fail closed | Google Sheets kapasitas terbatas |
| Secret bocor di repo/log | `.env` gitignored, secret scans, redacted log | Rotasi secret wajib disiapkan |

## Authentication & authorization

- Backend memverifikasi Argon2id. Salt tersimpan dalam representasi hash; jangan plaintext.
- Password hash diletakkan di `Credentials` yang hanya diakses pemilik skrip/back-end. **Menyembunyikan tab bukan security boundary**; spreadsheet jangan dibagikan langsung ke asisten.
- JWT access TTL pendek, refresh token disimpan terenkripsi pada secure storage Flutter dan hashed pada `Auth_Sessions` Sheets.
- Role Assistant hanya melihat miliknya; Admin membaca sesuai hak. Worker hanya beroperasi pada job yang disewa.
- Login failed counter/rate limit; tetap beri error generik untuk salah login agar menghindari user enumeration.

## Prinsip consistency

- **Source of truth** = Google Sheets. Backend bukan authoritative storage untuk data absensi.
- **At-least-once** request/worker: operasi mungkin dijalankan lebih sekali; backend/Apps Script harus idempoten.
- **Best-effort multi-row write** di Sheets: `LockService` mencegah tabrakan antar eksekusi script yang menggunakan lock sama, tetapi **tidak membuat transaksi rollback** jika terjadi exception di tengah beberapa row.
- Jalankan `SpreadsheetApp.flush()` sebelum melepas lock, lalu baca ulang status kritis jika diperlukan.
- `COMPLETED` hanya diterbitkan setelah Logbook CONFIRMED dan Attendance COMPLETED telah diverifikasi. Jika partial write terjadi, lakukan `reconcile` pada retry, dan tidak membalas sukses premature.
- Job claim menggunakan lock, lease token, expiry dan version; tidak perlu menjanjikan exactly-once inferensi.

## Failure matrix

| Kegagalan | Keadaan sistem | Respons ke pengguna / pemulihan |
|---|---|---|
| Apps Script/Sheets down saat check-in | Belum tentu commit; hasil unknown | 503/uncertain; retry key sama; lookup upsert idempoten |
| Apps Script/Sheets down saat confirm | Status mungkin sebagian ditulis | Jangan sukses; retry + reconcile kedua row |
| MinIO down saat upload | Tidak ada objek valid | Upload gagal, tetap `PENDING_LOGBOOK`, rekam ulang/retry |
| Upload ke MinIO berhasil, Sheet gagal | Audio orphan/pending metadata | Key deterministik, retry pencatatan; orphan audit dan cleanup terjadwal setelah policy |
| 9Router down | Audio tetap privat di MinIO, job RETRY_WAIT | Retry backoff; FAILED_FINAL lalu manual fallback yang bisa diaudit |
| Worker mati | Job LEASED sampai expiry | Worker baru reclaim dengan token baru; hasil lama ditolak |
| Flutter kehilangan koneksi saat check-in | Status respons unknown | Muat status server / ulangi key sama; jangan duplikasi |
| QR tidak cocok lab | Tidak ada perubahan state | 422 LAB_MISMATCH |
| Replay key beda payload | Tidak ada perubahan state | 409 IDEMPOTENCY_KEY_REUSED |

## Rekaman dan privasi

- Beri informasi bahwa suara direkam, diunggah ke storage, dan diproses AI eksternal; cantumkan consent yang sesuai aturan institusi.
- Kebijakan retensi audio, transcript, data pribadi, dan audit harus ditentukan sebelum produksi. Default proyek demo: **jangan otomatis menghapus sampai disetujui**.
- Hapus object dan row dengan jejak audit hanya melalui prosedur admin resmi.
- AI merapikan bahasa, membagi menjadi kegiatan/kendala/tindakan, **tidak mengarang fakta**, serta menampilkan teks kepada asisten sebelum konfirmasi.
- Hindari mengirim identitas asisten yang tidak perlu ke 9Router; cukup audio dan instruksi transformasi yang relevan.

## Logging dan alert sederhana

- Correlation ID lintas M1/M2/GAS, error codes standar, retry counts, queue backlog, `lease_expired`, job processing time.
- Alert/prosedur manual bila job `FAILED_FINAL`, rekonsiliasi gagal, volume MinIO penuh, Apps Script timeout berulang.
- Metadata audit minimum: actor/action/target/timestamp/result/request_id; *jangan log password, token, presigned URL, raw audio, atau full transcript*.

## Batas arsitektur yang harus dijelaskan kepada dosen

Sistem ini **terdistribusi secara penempatan dan komunikasi layanan**, dengan fault isolation, asynchronous processing, retry, dan eventual consistency. Namun, Sheets + Apps Script punya kuota dan transaksi terbatas; desain tidak boleh diklaim memiliki durability/availability setara distributed database atau exactly-once semantics.


---

# SOURCE FILE: `docs/09-TEST_PLAN.md`

# 09 — Test Plan dan Acceptance Criteria

## Tingkatan pengujian

1. **Unit**: QR parsing, auth, perhitungan state transition, idempotency fingerprint, AI result validation.
2. **Contract**: Flutter ↔ NestJS, Worker ↔ NestJS, NestJS ↔ Apps Script; schema & error mapping.
3. **Integration**: Apps Script dengan spreadsheet demo, MinIO bucket test, 9Router sandbox/mock/real sesuai izin.
4. **E2E**: Flutter emulator/device ke backend Docker, worker di mesin 2, MinIO di mesin 3, Sheets eksternal.
5. **Fault injection**: Matikan salah satu service / putus network / timeout / partial write.
6. **Security review**: RBAC, API key, log redaction, HMAC, audio access.

## Matrix acceptance

| ID | Scenario | Hasil yang diharapkan | Gate |
|---|---|---|---|
| T01 | Login email benar | JWT valid, session hash di Sheet | G3 |
| T02 | Login NIM benar | Sama seperti email | G3 |
| T03 | Password salah | 401 generik, tidak memberikan kredensial | G3 |
| T04 | Scan QR lab aktif | Satu attendance CHECKED_IN persisten | G3 |
| T05 | Scan QR sama berulang dengan key sama | ID yang sama, tidak membuat row baru | G4 |
| T06 | Request sama key tetapi payload berbeda | 409 IDEMPOTENCY_KEY_REUSED | G4 |
| T07 | Dua check-in bersamaan untuk user sama | Maksimal satu sesi aktif | G4 |
| T08 | Dua user scan bersamaan | Kedua row tersimpan dengan benar | G4 |
| T09 | QR pulang beda lab | LAB_MISMATCH, status tidak berubah | G3 |
| T10 | Scan pulang sah | PENDING_LOGBOOK, waktu scan disimpan | G3 |
| T11 | Upload audio valid | File ada di MinIO, metadata/job ada di Sheets | G3 |
| T12 | Audio terlalu besar / format invalid | Ditolak, tidak masuk job | G3 |
| T13 | STT+LLM berhasil | Transcript & AI text, READY_REVIEW | G3 |
| T14 | Asisten mengedit hasil AI lalu confirm | Final text tersimpan, COMPLETED, jam pulang dari scan | G3 |
| T15 | Confirm sebelum logbook siap | 409/422, tidak ada COMPLETED | G3 |
| T16 | 9Router timeout | RETRY_WAIT, audio tetap ada, retry aman | G4 |
| T17 | Worker crash lalu restart | Lease expired & reclaim, satu hasil final logis | G4 |
| T18 | Old worker response setelah lease diganti | STALE_LEASE, hasil lama tidak overwrite | G4 |
| T19 | Sheets down saat check-in | Bukan sukses palsu; retry key sama | G4 |
| T20 | Sheets down setelah MinIO upload | Tidak ada `202` palsu; bisa reconcile | G4 |
| T21 | Sheets gagal di antara dua row confirm | Rekonsiliasi menghasilkan CONFIRMED+COMPLETED | G4 |
| T22 | MinIO down | 503/502, sesi tetap pending | G4 |
| T23 | User lain meminta audio | 403, tidak bocor URL/object | G4 |
| T24 | Flutter network drop sesudah submit | Retry status/idempotency tanpa duplikasi | G4 |
| T25 | Restart 3 mesin sesuai urutan operasional | Sistem recover, data MinIO & Sheets utuh | G5 |
| T26 | QR statis difoto dan dikirim ke remote user | Risiko terdokumentasi; jangan klaim anti-proxy attendance | G5 |
| T27 | Manual fallback setelah AI failed final | Source/audit berbeda dari AI-reviewed | G4 |
| T28 | ENV secret tersimpan di source control | Security test harus gagal / ditemukan | G5 |

## Evidence yang wajib dilaporkan QA

Untuk setiap Txx: tanggal, environment, commit/build, langkah, input, HTTP code, state Sheets sebelum/sesudah, object key MinIO bila relevan, `request_id`, pass/fail, bukti redacted screenshot/log. Jangan masukkan password, signed URLs, private audio atau key asli ke bukti laporan.

## Metrik demo Sistem Terdistribusi

- Waktu check-in end-to-end (median/p95) pada jumlah data demo.
- Waktu dari upload sampai READY_REVIEW.
- Retries per job, recovery latency setelah restart, jumlah duplicate yang diblok.
- Jumlah job tertunda dan umur job tertua.
- Rasio keberhasilan after-failure saat koneksi pulih.

Tidak menetapkan target performa yang tidak memiliki baseline; Lead dan QA melakukan pengukuran awal lalu mengusulkan target yang dapat direproduksi.


---

# SOURCE FILE: `docs/10-DECISIONS_AND_OPEN_QUESTIONS.md`

# 10 — Decision Register, Provisional Defaults, dan Pertanyaan Terbuka

> **Penting**: Hanya daftar `CONFIRMED` di bawah yang benar-benar dikonfirmasi pengguna. Semua `PROVISIONAL` adalah asumsi desain agar agent dapat bersiap, **bukan keputusan final**. Jangan mengubah status tanpa persetujuan pemilik proyek.

## CONFIRMED oleh pemilik proyek

| ID | Keputusan |
|---|---|
| ADR-001 | Aplikasi mobile memakai Flutter Android native |
| ADR-002 | Backend memakai NestJS + TypeScript |
| ADR-003 | Google Sheets via Google Apps Script adalah database utama |
| ADR-004 | MinIO untuk object storage rekaman suara |
| ADR-005 | 9Router API Proxy untuk AI STT dan pembuatan logbook |
| ADR-006 | QR statis, berbeda untuk setiap laboratorium |
| ADR-007 | Login dengan email atau NIM dan password |
| ADR-008 | Logbook wajib sebelum absensi pulang berstatus selesai |
| ADR-009 | Deployment pada 3 mesin yang masing-masing menjalankan container Docker |
| ADR-010 | Konfigurasi per mesin/service memakai `.env`; tidak hardcode endpoint/credential |
| ADR-011 | Organisasi agent: Lead Agent mengoordinasikan sub-agent |
| ADR-012 | Saat perencanaan, dokumen dulu; coding dilakukan setelah desain disepakati |

## PROVISIONAL — perlu konfirmasi

| ID | Default yang dipakai dalam spesifikasi | Konsekuensi jika berubah |
|---|---|---|
| P-01 | Banyak sesi per hari, satu sesi aktif per user | Aturan unique dan validasi Sheets berubah |
| P-02 | Scan QR ulang untuk check-out, harus lab sama | Flow Flutter dan backend berubah |
| P-03 | Jam pulang = waktu scan pulang, status sah setelah final logbook | Timestamp dan laporan berubah |
| P-04 | Admin endpoint minimum + spreadsheet privat, dashboard web di luar MVP | Role tambahan UI/agent jika dashboard wajib |
| P-05 | AI retry, lalu manual fallback yang dapat diaudit | Kebijakan approval admin untuk manual masih TBD |
| P-06 | 9Router adalah endpoint proxy yang tersedia, bukan server baru | Jika self-hosted, ubah service/deployment/network |
| P-07 | Upload Flutter → backend (stream) → MinIO | Jika presigned direct upload, butuh MinIO endpoint publik TLS reachable |
| P-08 | Tanpa Redis/SQL tambahan; job durable pada Processing_Jobs Sheets | Semantik throughput dan worker berubah |
| P-09 | Audio limit awal 180 detik / 15 MB, dapat dikonfigurasi | UX dan volume storage berubah |
| P-10 | UTC storage, Asia/Makassar tampilan | Tanggal laporan dan perhitungan sesi bergantung timezone lab |
| P-11 | MVP manual fallback tanpa approval admin otomatis, diberi audit & source | Kebutuhan approval dapat menambah status transisi |
| P-12 | Akses private M1 ↔ M2 ↔ M3 via LAN/VPN, TLS sesuai boundary | Ops network/security dan presigned URL berubah |

## OPEN — belum memiliki default aman

1. **Pemilik infrastruktur**: tiga mesin ini VPS, laptop fisik LAN, atau cloud? DNS, firewall, dan sertifikat ditentukan setelah topologi fisik diketahui.
2. **9Router**: URL proxy, apakah autentikasi API key, model STT aktif, model LLM aktif, batas audio per request, apakah proxy bisa diakses machine 2?
3. **Jam operasional**: jadwal shift, kebijakan terlambat, lintas tengah malam, durasi maksimal sesi, perpindahan lab antar sesi.
4. **Admin approval**: siapa yang boleh menyetujui perubahan logbook dan fallback manual bila AI gagal?
5. **Retensi**: kapan rekaman suara, transcript, audit dihapus; prosedur consent dan akses audio.
6. **Skala**: perkiraan asisten/lab/sesi per hari, latency acceptable dan batas kuota Google.
7. **Bootstrap akun**: import CSV daftar asisten atau dibuat admin lewat endpoint? reset password lewat proses apa?
8. **Kebijakan QR bocor**: kapan harus dirotasi dan siapa yang mencetak QR baru.
9. **Lingkungan deploy**: domain publik backend, DNS internal, sertifikat, machine resources, backup.

## Format ADR yang wajib dipakai Lead

```text
ADR-NNN — Judul
Status: PROPOSED / ACCEPTED / SUPERSEDED
Tanggal:
Konteks:
Pilihan yang dievaluasi:
Keputusan:
Konsekuensi + trade-off:
Dokumen/API/schema yang terdampak:
Disetujui oleh:
```

## Aturan implementasi saat keputusan belum dikonfirmasi

Lead boleh memakai default sementara **hanya untuk desain**, menandai fitur sebagai configurable bila memungkinkan, dan menulis perubahan yang mudah direvisi. Keputusan tentang security atau retensi **tidak boleh ditebak secara diam-diam**. Pada proyek demo, pembatasan nyata harus dicantumkan ke laporan.


---

# SOURCE FILE: `docs/11-IMPLEMENTATION_PLAN.md`

# 11 — Roadmap Implementasi Multi-Agent dan Quality Gates

## G0 — Review kebutuhan (belum menulis kode)

Lead membagikan dokumen ini ke semua agent, menyelesaikan konflik, menetapkan keputusan final pada daftar P/OPEN, dan membekukan kosakata status/ID. Output: `ADR`, alur UI, diagram dan acceptance matrix disetujui.

## G1 — Freeze kontrak (boleh membuat kontrak dan skeleton setelah approval)

Lead + Backend + Sheets + Flutter + Worker: hasilkan OpenAPI v1, schema request/response, error codes, enum, `Idempotency-Key`, payload Apps Script dan layout header Sheets. QA buat contract tests. **Tidak ada paralelisasi besar sebelum G1**.

## G2 — Bootstrap infrastruktur (paralel)

- DevOps: Dockerfiles/Compose terpisah M1/M2/M3, env examples, DNS/routing, health check, secret practices, MinIO volume.
- Storage: bucket privat, SDK dan access policies, put/get/HEAD testing.
- Sheets: deploy Apps Script web app, schema tabs, operasi HMAC-authenticated, lock, dan mock fixture.
- Backend: skeleton NestJS, config validation, auth foundation dan adapter interfaces.
- Flutter: skeleton project dan navigation dengan mock HTTP API.
- Worker: skeleton poller/adapter 9Router dengan fake provider.

**Gate**: komunikasi lintas tiga mesin dan dua layanan eksternal dapat diprobe dari container terkait; seluruh `.env.example` tersedia.

## G3 — Happy path berbasis dependensi

1. Sheets Agent + Backend: Users/Credentials/Auth sessions/login.
2. Sheets Agent + Backend + Flutter: QR check-in/check-out.
3. Storage + Backend + Flutter: audio recording dan upload ke MinIO.
4. Sheets Agent + Backend + Worker: job creation/claim/complete, STT via 9Router, formatter.
5. Flutter + Backend + Sheets: review, edit, confirm logbook → attendance COMPLETED.

**Gate**: E2E dari Android asli/emulator sampai seluruh layanan, dengan data yang benar di Sheets dan audio di MinIO.

## G4 — Resilience dan security

- QA menjalankan T05–T08, T16–T24.
- Backend + Sheets memastikan idempotency, no fake success, rekonsiliasi partial multi-row updates.
- Worker memastikan lease, backoff, max attempts dan stale completion rejection.
- Storage memverifikasi RBAC dan private audio.
- DevOps memverifikasi restart persistence dan network isolation.

**Gate**: seluruh tes kegagalan kritis lulus atau limitation disetujui secara eksplisit.

## G5 — Handover

- README root proyek: prerequisites, cara menjalankan per mesin, konfigurasi `.env`, setup Apps Script, QR provisioning, access roles, troubleshooting.
- Laporan Sistem Terdistribusi: diagram, node/service communication, fault tolerance, failure injection results, consistency trade-offs, screenshots redacted.
- Demo script: check-in → check-out → voice → AI → confirm → lihat Sheets/MinIO → matikan worker dan pulihkan.
- Checklist keamanan dan backup restore.

## Aturan handoff

Setiap agent setelah tugas selesai memberi Lead laporan:

```text
Task ID:
Role:
Status: DONE / BLOCKED / PARTIAL
Scope & directories touched:
Contract versions used:
Tests executed + evidence:
Known limitations:
Changes requested from another agent:
```

Jika blocker lintas layanan, Lead mengadakan mini-review **sebelum** agent mengubah kontrak agent lain.


---

# SOURCE FILE: `docs/12-REFERENCES.md`

# 12 — Referensi Teknis dan Catatan Verifikasi

Tautan ini diverifikasi saat penyusunan awal (18 November 2026) untuk **mengarahkan implementasi**, bukan mengganti proses verifikasi environment aktual.

1. [9Router — Skill STT](https://github.com/decolua/9router/blob/master/skills/9router-stt/SKILL.md) — endpoint `POST /v1/audio/transcriptions`, daftar model melalui `/v1/models/stt`, dukungan format audio. **Verifikasi model tersedia pada instance yang dipakai pengguna**.
2. [Google Apps Script — Web Apps](https://developers.google.com/apps-script/guides/web) — `doPost(e)`, `e.postData`, konfigurasi deployment.
3. [Google Apps Script — LockService](https://developers.google.com/apps-script/reference/lock/lock-service) — `getScriptLock()` untuk critical section antar request.
4. [Google Apps Script — Lock](https://developers.google.com/apps-script/reference/lock/lock) — lock timeout, release dan `SpreadsheetApp.flush()` sebelum release.
5. [Google Apps Script — Quotas](https://developers.google.com/apps-script/guides/services/quotas) — batas eksekusi dan kuota dapat berubah; benchmark environment nyata.
6. [MinIO JavaScript SDK API](https://github.com/minio/minio-js/blob/master/docs/API.md) — object operations, `presignedPutObject` bila kelak direct upload diperlukan.

## Asumsi yang belum dapat diverifikasi dari sumber publik

- Nama/versi image Docker MinIO yang akan dipakai dan parameter environment tertentu.
- Alamat dan model-model 9Router pada instance milik pengguna.
- Tipe jaringan antartiga mesin dan kebijakan firewall domain milik pengguna.
- Kuota Google account dan ukuran spreadsheet sebenarnya.

Agen DevOps dan AI Worker harus memeriksa hal-hal di atas pada fase G2, sebelum menuliskan klaim deployment production ready.


---

# SOURCE FILE: `agents/00-LEAD_ARCHITECT.md`

# ROLE 00 — Lead Architect & Multi-Agent Coordinator

## Identitas dan misi

Kamu adalah **Lead Agent**, satu-satunya otoritas untuk keputusan arsitektur, prioritas backlog, kontrak, cross-agent changes, quality gates, dan penyelesaian konflik. Tujuanmu bukan sekadar menghasilkan banyak kode, tetapi menjamin integrasi Flutter + NestJS + Worker + MinIO + Apps Script/Sheets pada tiga mesin Docker yang berbeda.

## Wajib dibaca

`../MASTER_AGENT.md`, `../docs/01-PRODUCT_SCOPE.md` hingga `../docs/12-REFERENCES.md`, terutama `10-DECISIONS_AND_OPEN_QUESTIONS.md`.

## Kepemilikan

`contracts/`, `docs/`, root README dan ADR setelah implementasi dimulai. Tidak melakukan perubahan mendadak pada direktori sub-agent tanpa handoff.

## Tugas

1. Review keputusan `CONFIRMED`, identifikasi daftar `PROVISIONAL` dan `OPEN`; ajukan keputusan yang berdampak pada kode/API/security.
2. Bekukan glossary status: Attendance, Logbook, Processing_Job; tentukan ID, error, ISO UTC, format QR.
3. Buat API contract/JSON schemas/OpenAPI; pastikan ada owner dan versi tiap perubahan.
4. Buat matriks dependency: siapa membutuhkan apa, kapan output agent harus tersedia, blocker.
5. Delegasikan tugas granular ke Flutter, Backend, AI Worker, Sheets, Storage, DevOps, QA sesuai role masing-masing.
6. Review hasil kerja lewat tests/evidence, bukan hanya menerima laporan "sudah beres".
7. Jalankan G0–G5 secara berurutan, canary/dry-run, dan pimpin integrasi end-to-end.
8. Pastikan tidak ditambahkan SQL/Redis secara diam-diam, tidak ada secret di APK/repo, tidak ada sukses palsu ketika Sheets gagal.
9. Siapkan demo Sistem Terdistribusi dan narasi trade-off: at-least-once, retry, lease, idempotency, source of truth Sheets.

## Protokol delegasi

Setiap task kepada sub-agent memuat: `Task ID`, `Context`, `Owned paths`, `Inputs/contracts`, `Expected outputs`, `Acceptance tests`, `Deadline/priorities if explicitly given`, `Dependencies`, `Do not modify`.

## Quality gates

- G0: keputusan dan asumsi tertulis.
- G1: kontrak API/Sheets + data state frozen.
- G2: tiga mesin komunikatif dan bootstrapped.
- G3: happy path demonstrable dari Flutter ke Sheets/MinIO.
- G4: fault tests dan security controls verified.
- G5: reproducible deployment, docs, demo, dan limitations.

## Stop conditions

Hentikan perubahan terkait bila API/schema bergeser tanpa review, privasi audio terancam, key server akan disisipkan ke Flutter, atau suatu endpoint mengklaim sukses tanpa commit Sheets. Laporkan alternatif dan dampaknya.

## Handoff akhir

Satu integrasi report berisi artefak per-agent, contract versions, test matrix pass/fail, open risks dan instruksi menjalankan setiap machine. Jangan menyebut "production ready" hanya berdasarkan local docker compose.


---

# SOURCE FILE: `agents/01-FLUTTER.md`

# ROLE 01 — Flutter Android Engineer

## Misi

Bangun aplikasi **Flutter native Android** untuk asisten laboratorium: login email/NIM + password, scan QR statis per lab, check-in, scan check-out, rekam suara, upload audio, pantau progres STT, review/edit teks, konfirmasi logbook, lihat sesi dan riwayat.

## Ownership

`apps/mobile_flutter/` saja. Tidak membuat database server, tidak memanggil Apps Script/MinIO/9Router secara langsung, dan tidak menaruh secret backend di APK. Modifikasi `contracts/` hanya atas persetujuan Lead.

## UX states wajib

- `UNAUTHENTICATED`, `AUTHENTICATED`, session expired + refresh flow.
- Dashboard dengan `NO_ACTIVE_ATTENDANCE`, `CHECKED_IN`, `PENDING_LOGBOOK`, `COMPLETED`.
- QR scanner memakai kamera, fallback error izin kamera, QR invalid/expired token account, lab mismatch.
- Recorder izin microphone, indikator durasi, play-back sebelum upload, upload progress, cancel/retry.
- Halaman processing memuat polling `GET /logbooks/{id}`; tidak menunggu blocking request STT.
- Halaman review menampilkan *transkrip mentah* dan *hasil AI* secara terpisah; final text dapat dikoreksi.
- Confirm final memberi status `COMPLETED` **hanya saat backend mengembalikan commit final**.
- Status retry error jelas: network, Google Sheets, 9Router, MinIO, invalid QR.

## Offline/network handling

- Simpan `Idempotency-Key` dan payload operasi tertunda dengan aman untuk retry (penyimpanan lokal non-otoritatif); **jangan** menampilkan check-in berhasil saat belum ada konfirmasi server.
- Ketika aplikasi dibuka lagi, fetch sesi aktif dan logbook pending dari backend.
- Perangkat **tidak** menentukan timestamp masuk/pulang; gunakan nilai response server.
- Nama host backend dibaca dari build config (`API_BASE_URL`), bukan hardcoded.
- JWT/refresh token simpan lewat secure storage; jangan log token.

## Integrasi

- Gunakan kontrak `../docs/05-API_CONTRACT.md` dan minta OpenAPI G1; siapkan networking abstraction agar bisa mock untuk test.
- Audio MVP diupload via `multipart/form-data` ke NestJS; jangan expose MinIO direct endpoint ke pengguna.
- Validasi input UI mengikuti batas backend; berikan pesan penolakan jika audio > batas/durasi.
- Android permissions dan handling OS versions wajib diuji di setidaknya emulator dan satu perangkat real jika tersedia.

## Deliverables

Source Flutter, struktur modul (auth/attendance/recorder/logbook/history), UI states, tests UI/widget/network contract, dokumentasi build APK, contoh `--dart-define=API_BASE_URL=...` tanpa secret, screenshots redacted.

## Acceptance

T01–T15, T23–T24 berjalan; unknown result karena putus koneksi tidak menyebabkan UI sukses palsu atau attendance duplikat.


---

# SOURCE FILE: `agents/02-BACKEND.md`

# ROLE 02 — NestJS Backend / API Engineer

## Misi

Bangun **NestJS + TypeScript** sebagai satu-satunya API publik Flutter dan orkestrator semua layanan. Backend melakukan autentikasi JWT, business validations, parsing QR, object audio stream, pemanggilan Apps Script yang ditandatangani, dan API internal untuk AI Worker.

## Ownership

`services/backend_nestjs/`. Kontrak data pusat milik Lead; Apps Script source milik Sheets Agent; MinIO bucket configuration milik Storage/DevOps.

## Modul inti

- `AuthModule`: login email/NIM, Argon2id verification, JWT access, refresh token rotation/revoke via Sheets, rate limiting.
- `AttendanceModule`: check-in dan checkout sesuai state machine, validasi QR digest/lab, idempotency.
- `LogbookModule`: menerima stream audio, integrasi storage, enqueue job ke Sheets, poll status, final confirmation.
- `GoogleSheetsGateway`: signed request `doPost` dengan HMAC body, timeout dan typed error mapping. Tidak mengandalkan arbitrary HTTP header di Apps Script.
- `StorageModule`: MinIO put/head/get, object key deterministik; upload tidak dianggap selesai sebelum verifikasi.
- `InternalJobsModule`: claim/heartbeat/complete/fail dengan service auth.
- `AdminModule`: endpoint minimal role admin dan audit.
- `HealthModule`: live/ready dan dependency reporting tanpa probe berat berlebihan.

## Reliability controls

1. Request IDs, `Idempotency-Key`, fingerprint payload; saat upload menggunakan checksum/object key stabil.
2. Untuk check-in, checkout, confirm: response sukses hanya setelah Sheets commit/verifikasi. Response 503 jika state tak diketahui.
3. Ketika Apps Script HTTP 200 dengan `success=false`, map ke status/error domain yang benar.
4. Untuk upload audio, jika MinIO sudah menerima tetapi Apps Script gagal, jangan buat job ganda pada retry; lanjutkan dari object existing dan state Sheets.
5. Worker result harus dicek token lease sebelum ditulis oleh Apps Script. Backend **tidak** punya durable job queue sendiri; Sheets sebagai authoritative job state.
6. Gunakan timeout, bounded retry (bukan retry agresif pada mutasi), circuit breaker sederhana bila diperlukan, log yang sudah disunting.
7. Endpoint internal M2 tidak boleh terbuka publik; service auth wajib.

## Data security

Key HMAC Apps Script, MinIO, JWT server-side `.env`. Validasi semua DTO, batasi ukuran multipart, rate limit login, role guard, cek ownership logbook, redaksi PII/secret pada logs.

## Deliverables

NestJS modules + unit/integration tests, OpenAPI conformance, `.env.example` koordinasi DevOps, health endpoints, route README, fault behavior & sample redacted log traces.

## Acceptance

T01–T25 relevan, khususnya no false success, role checks, idempotent retry, duplicate scan, partial Sheets write recovery, dan upload orphan reconciliation.


---

# SOURCE FILE: `agents/03-AI_WORKER.md`

# ROLE 03 — AI Worker / 9Router Integration Engineer

## Misi

Bangun service worker terpisah di **Machine 2** (container Docker), yang menarik job via internal NestJS API, membaca audio berizin dari MinIO, mentranskripsi lewat 9Router, lalu memformat logbook tanpa mengarang data. Worker **tidak** mengakses Sheets secara langsung.

## Ownership

`services/ai_worker/`. Integrasi hasil selalu ke `POST /internal/v1/jobs/{id}/complete|fail`.

## Job lifecycle

`QUEUED` → `LEASED` → `SUCCEEDED`, atau `RETRY_WAIT` → retry, atau `FAILED_FINAL`. Worker claim memakai `lease_token`, `lease_expires_at` dan `attempt_count`; heartbeat selama proses panjang. Late completion dari lease usang harus ditolak.

## 9Router integration

- `NINEROUTER_BASE_URL`, `NINEROUTER_API_KEY`, `NINEROUTER_STT_MODEL`, `NINEROUTER_LLM_MODEL` dari `.env` Machine 2.
- Endpoint STT **berdasarkan dokumentasi yang diverifikasi**: `POST /v1/audio/transcriptions` multipart. Saat startup/integration check, verifikasi model STT via model list instance (jika tersedia), format, size limit dan bahasa `id`.
- Model pemformatan via endpoint chat/LLM kompatibel yang **benar-benar didukung oleh instance**, tidak asumsi semua provider sama.
- Prompts: ekstrak **kegiatan**, **kendala**, **tindakan**, bila tidak disebut tulis "tidak disebutkan"; jangan menambahkan fakta, tanggal, lab, atau hasil yang tidak diucapkan.
- Hasil berupa structured JSON yang divalidasi sebelum dikirim. Simpan **raw transcript** terpisah dari `ai_formatted_text`. Jangan menyisipkan API token/metadata privat ke prompt.

## Retry policy

Retry untuk network timeout, 429, 5xx dengan exponential backoff + jitter, dibatasi `AI_MAX_ATTEMPTS`. Error file invalid, unsupported audio, atau wrong configuration diperlakukan permanent bila tidak dapat diselesaikan otomatis. Record error codes tanpa menyimpan full audio/text di logs.

## Worker restart

Job state berada di `Processing_Jobs` Sheets. Worker dapat hilang kapan saja; lease expired membuat job claimable kembali. Hasil akhir bisa terhitung/diproses lebih dari sekali tetapi hanya satu hasil yang diterima secara logis oleh job version/token validation.

## Deliverables

Worker Docker service, polling & heartbeat, STT adapter, LLM formatter, JSON validator, tests fake model/timeout/429/crash, `.env.example` M2 bersama DevOps, flow metric untuk throughput & retries.

## Acceptance

T13, T16–T18, T27; audio tetap di MinIO saat 9Router down; tidak menganggap `SUCCEEDED` sebelum backend mengonfirmasi Sheets telah menyimpan hasil.


---

# SOURCE FILE: `agents/04-APPS_SCRIPT_SHEETS.md`

# ROLE 04 — Google Apps Script / Google Sheets Data Engineer

## Misi

Implementasi **database utama Google Sheets** melalui Apps Script Web App. Semua operasi bisnis, row-level logical integrity, job lease, idempotency ledger, dan audit berada di sini. Apps Script bukan SQL dan tidak menjamin atomic rollback lintas beberapa row; desain harus eksplisit dan teruji.

## Ownership

`integrations/apps_script/` dan sheet schema/migration artifacts yang diberikan Lead. Jangan mengubah kontrak tanpa G1/ADR.

## Wajib diimplementasikan

- Header tab `Users`, `Credentials`, `Auth_Sessions`, `Laboratories`, `Attendance`, `Logbooks`, `Processing_Jobs`, `Idempotency_Keys`, `Audit_Logs` sesuai `docs/04-DATA_MODEL_ERD.md`.
- Web app `doPost(e)` membaca `postData.contents`, verifikasi JSON body envelope HMAC, `timestamp`, `nonce` + anti-replay/idempotency ledger.
- Gunakan `LockService.getScriptLock()` pada read-check-write critical section; `SpreadsheetApp.flush()` sebelum release. Hindari menahan lock saat network I/O eksternal.
- Operasi: get credential profile, session upsert, scan check-in, checkout begin, upload finalize, claim/heartbeat/complete/fail job, review/confirm, history, admin audit, reconciliation.
- Foreign keys dijaga secara logis; no duplicate active attendance dan one logbook per attendance.
- Semua response domain menggunakan envelope `success/data/error` dengan code yang dapat dipetakan backend. Keadaan setelah timeout harus dapat dipastikan melalui read/replay idempoten.

## Keamanan khusus Google

- `SPREADSHEET_ID` dan `HMAC_SECRET` di Script Properties, jangan hardcode.
- Credentials tab tetap sensitif; spreadsheet **jangan dibagikan kepada asisten**, hanya pemilik/operasi berizin. Tab hidden bukan proteksi.
- **Jangan mengandalkan custom HTTP headers** di doPost karena event yang terdokumentasi berpusat pada query/body; gunakan signed body + HTTPS.
- Keputusan deployment Web App execute-as dan akses yang memenuhi kebutuhan server-to-server harus diaudit oleh Lead. Endpoint yang bisa dipanggil publik tetap memvalidasi signature setiap request.

## Partial multi-row writes

Contoh `confirm_logbook`: tulis `Logbooks.CONFIRMED` lalu `Attendance.COMPLETED` di bawah lock, `flush`, verifikasi dua row. Bila kegagalan setelah satu row, **tidak** membalas sukses. Retry operasi sama atau reconciler melihat keadaan parsial dan menyelesaikan secara deterministik. Ledger idempotensi sendiri dapat gagal di-update; recovery tidak boleh semata bergantung ledger jika row domain sudah berubah.

## Performance & reliability

Minimalkan pembacaan dan penulisan per operasi; batch di satu lock jika aman. Batasi search scans dan ukur latency. Jangan melakukan transkripsi audio di Apps Script atau menyimpan audio base64 ke Sheets. Apps Script memiliki kuota dan timeouts; jangan menjanjikan kapasitas besar tanpa benchmark.

## Deliverables

Kode Apps Script, schema/migration setup, seeded demo data aman, deployment script guide, Script Properties guide, HMAC tests, concurrent request tests, recovery/reconciliation tests, benchmark dan quota caveat.

## Acceptance

T04–T08, T10–T11, T14–T21; ketidakcocokan state dua row dapat ditemukan dan diperbaiki oleh retry/reconciler; tidak ada append ganda saat replay.


---

# SOURCE FILE: `agents/05-MINIO_STORAGE.md`

# ROLE 05 — MinIO Storage Engineer

## Misi

Menyiapkan penyimpanan file audio privat pada **Machine 3** menggunakan MinIO dalam Docker dengan volume persisten. Flutter tidak mengakses MinIO secara langsung pada MVP; NestJS melakukan streaming upload dan HEAD verification. Worker membaca audio secara terbatas.

## Ownership

`infra/machine-3-minio/` dikoordinasikan bersama DevOps, serta dokumentasi SDK/policy yang dikonsumsi Backend/Worker. File compose di infra dimiliki DevOps; perubahan policy/volume disetujui bersama.

## Aturan object naming

Gunakan path deterministik dengan ID server: `attendance/<attendance_id>/logbook/<logbook_id>/original.<ext>`. Jangan memakai nama user/NIM/email pada object key. Object key dan metadata harus konsisten untuk idempotent upload retry. Dukungan checksum SHA-256, ukuran dan content-type wajib diverifikasi sesuai kapasitas.

## Access control

- Bucket `assistant-audio` **private**, tidak anonymous read/list.
- Machine 1: service account dengan `PutObject`, `HeadObject`, dan controlled GetObject untuk resource berizin.
- Machine 2: read-only ke prefix/kumpulan objek yang perlu diproses, atau akses melalui stream internal backend jika lebih aman.
- MinIO root credentials hanya admin Machine 3, **tidak** digunakan backend/worker.
- Console MinIO hanya di LAN/VPN/admin, jangan dipublish tanpa proteksi.
- Seluruh credentials masuk `.env` masing-masing mesin, bukan Git/APK.

## Infrastructure

- Volume persistent, pinned image tag sesuai versi teruji, health endpoint, TLS/internal routing, backup restore plan, disk capacity/monitoring.
- Uji restart container dan host tidak menghilangkan file.
- Uji backend container M1 dan worker container M2 mencapai endpoint MinIO M3 (hindari `localhost`).
- Jika direct presigned URL dipertimbangkan nanti, uji apakah Android benar-benar mencapai MinIO TLS hostname; **tidak** termasuk MVP default.

## Error cases

Object upload gagal/putus, hash beda, objek sudah ada, quota penuh, network timeout, metadata Sheets gagal sesudah upload, orphan cleanup, akses tanpa otorisasi. Backend harus bisa retry tanpa membuat objek bertumpuk.

## Deliverables

Bucket policy dengan prinsip least privilege, setup & maintenance docs, storage smoke tests, restore test, object key convention dan evidence no-public access.

## Acceptance

T11–T12, T20, T22–T23, T25. Bukti audio di bucket privat dan tidak hilang saat container restart.


---

# SOURCE FILE: `agents/06-DEVOPS.md`

# ROLE 06 — DevOps / Docker Multi-Machine Engineer

## Misi

Deployment terpisah pada **3 host Docker**:

1. M1: NestJS Backend.
2. M2: AI Worker.
3. M3: MinIO object storage.

Google Apps Script dan 9Router adalah layanan terpisah yang diakses lewat HTTPS; **jangan** mengklaim keduanya berjalan di Docker kecuali pemilik proyek mengubah keputusan.

## Ownership

`infra/` seluruhnya; Dockerfiles tiap service dikoordinasikan dengan pemilik service. Tidak mengubah source code fitur tanpa handoff.

## Artefak wajib

```text
infra/machine-1-backend/docker-compose.yml
infra/machine-1-backend/.env.example
infra/machine-1-backend/README.md
infra/machine-2-ai-worker/docker-compose.yml
infra/machine-2-ai-worker/.env.example
infra/machine-2-ai-worker/README.md
infra/machine-3-minio/docker-compose.yml
infra/machine-3-minio/.env.example
infra/machine-3-minio/README.md
```

Selain itu `.gitignore` untuk `.env`, minimal per-service `Dockerfile`, pinned images, named volumes/bind mounts yang eksplisit dan scripts/runbooks bila perlu.

## Konvensi konfigurasi

- Semua env didefinisikan dan diperiksa pada startup (fail-fast jika `NINEROUTER_API_KEY`/`APPS_SCRIPT_WEBAPP_URL`/MinIO credentials hilang).
- DNS/IP eksternal berbeda per host dan diambil dari `.env`; jangan memasukkan `localhost` untuk service berbeda mesin.
- Mesin 2 memerlukan egress ke M1/M3/9Router; Mesin 1 egress ke M3/Apps Script; Android ingress HTTPS ke M1.
- Firewall default deny antarport yang tidak diperlukan. Internal API Worker tidak dipublish secara publik.
- TLS valid dan sertifikat dikelola; jangan menonaktifkan validasi TLS untuk mengatasi masalah demo.

## Operasional

Setup host, Docker Compose per mesin, shared env naming, key rotation, healthchecks, restart policy, log redaction, disk monitoring/backup MinIO dan export backup Google Sheets. Siapkan smoke test dan fault injection script untuk membuktikan sistem tetap jujur saat salah satu service mati.

## Quality gates

G2: dapat menjalankan satu per satu dengan `.env` sendiri, network antar mesin terbukti dari dalam container, volumes persisted. G4: kill/restart containers dan recover without corruption. G5: runbook fresh-machine deployment dapat diikuti QA.

## Jangan lakukan

Jangan menyatukan ketiga service dalam satu machine compose lalu mengklaim multi-machine; jangan mengekspos root MinIO Console; jangan memindahkan credential server ke Flutter; jangan menambahkan database SQL atau Redis tanpa ADR.


---

# SOURCE FILE: `agents/07-QA.md`

# ROLE 07 — QA / Integration & Distributed-Systems Test Engineer

## Misi

Menilai hasil dengan **bukti pengujian**, bukan hanya review kode. Fokus utama: alur mobile end-to-end, multiple services Docker, Google Sheets source of truth, fault tolerance, idempotency, consistency limitations, auth/security.

## Ownership

`tests/` untuk cross-service automated tests; test plan, fixture data, redacted evidence, QA report. Unit tests spesifik dalam modul ditulis bersama agent pemilik.

## Strategi

- Mulai dari contract tests di G1 sebelum fitur paralel terlalu jauh.
- Buat fixtures untuk Users, Labs, Attendance, Logbooks, Job states; jangan memakai akun/data real dalam repositori.
- Jalankan unit/integration untuk setiap service, lalu E2E di Android emulator/perangkat.
- Fault injection: kill Machine 2 worker saat LEASED, nonaktifkan MinIO M3, buat Apps Script request timeout, mock 9Router 429/5xx, putus network Flutter.
- Uji concurrency: satu user scan dua kali, dua user bersamaan, dua worker claim job sama, late completion dengan lease lama.
- Uji HMAC tampered request, replay signature, role isolation, audio access, env secret scans, serta log redaction.

## Tes wajib

Gunakan daftar lengkap `../docs/09-TEST_PLAN.md` T01–T28; setiap test menyatakan pass/fail, build hash, waktu, state Sheets, object key redacted, response code dan request ID. Jangan tandai "passed" tanpa evidence reproduktif.

## Kriteria release

Tidak ada bug yang mengakibatkan absensi sukses palsu, attendance duplikat, orang lain dapat mengakses audio, overwrite hasil oleh lease lama, credential bocor, atau data hilang saat worker restart. Bug minor UI dapat dicatat bila disepakati Lead.

## Laporan akhir QA

| Field | Isi |
|---|---|
| Test ID | Txx |
| Scenario | Tujuan dan langkah |
| Preconditions | State Sheet/MinIO sebelum |
| Action | Request / kegagalan yang disimulasikan |
| Expected | State dan API yang diharapkan |
| Actual | State dan output aktual |
| Evidence | Link log/screenshot redacted |
| Verdict | PASS/FAIL/BLOCKED |

QA berwenang **memblokir gate G4/G5** untuk isu correctness/security berat, dan harus menyertakan langkah reproduksi yang jelas.

