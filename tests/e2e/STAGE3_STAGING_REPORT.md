# Laporan Rollout Staging Tahap 3

Rollout dimulai 2 Desember 2026 dan pengujian berlanjut 3 Desember 2026 (WITA). Kode dan env terfilter dikirim ke `~/presensi-asisten` di ketiga VM. Urutan deploy mengikuti runbook, dari VM_MASTER, MySQL VM2, bootstrap VM1, lalu layanan VM2. Bootstrap memverifikasi MySQL InnoDB Cluster `3/3 ONLINE` dengan satu primary dan communication stack `MYSQL`. Telegram menggunakan dry-run selama bootstrap. Kedua worker menggunakan 9Router A dalam mode live dan Router B disabled.

| No. | Uji VM nyata | Status | Bukti |
|---|---|---|---|
| 1 | Deploy kode dan env | **PASS** | Dry-run rsync pada tiga tujuan. Hash berkas deploy, Compose VM2 dan monitor cocok. Env mode `600`, jumlah kunci VM_MASTER/VM1/VM2 `17/53/45`. Inventori SSH dikecualikan, admin dapat login dan akun demo berjumlah nol. |
| 2 | RAM VM_MASTER saat stack aktif | **PASS** | Saat melayani traffic melalui Caddy, `837 MiB` RAM tersedia dari `1.967 MiB`, swap `1.081/8.191 MiB`, MySQL staging `441,8/512 MiB`. Connector Cloudflare sedang restart dan sampel RAM hanya mencakup layanan aktif. |
| 3 | Failover MySQL | **PASS** | Primary awal VM2 dihentikan. VM1 dipromosikan dan write API berhasil dalam `11,529 detik`. VM2 bergabung kembali sebagai secondary dalam `13,496 detik`, menerima write uji, dan klaster kembali `3/3 ONLINE`. |
| 4 | Failover Cloudflare/Caddy | **FAIL** | Caddy privat lulus pada kedua ingress. VM2 memakai `127.0.0.1:18080`, dengan port Docker `8080`. API beralih ke VM2 dalam `2,994 detik` dan Caddy diuji bergantian. Kedua connector Cloudflare menolak UUID yang diisikan sebagai token run. DNS publik mengembalikan `NXDOMAIN`, sehingga alih layanan melalui HTTPS publik terblokir. |
| 5 | Replikasi dan failover MinIO | **PASS** | Upload dan baca berhasil saat masing-masing MinIO dihentikan bergantian. Replikasi balik dan maju tercatat dalam `5,138` dan `3,018 detik` setelah restart. Unduhan langsung dari kedua MinIO cocok dengan SHA-256 M4A. |
| 6 | Telegram live | **PASS** | Telegram Bot API mengonfirmasi satu alert dan satu recovery untuk API VM1 via monitor-master, serta satu pasangan untuk MySQL VM_MASTER via monitor-vm1. Klaster kembali 3/3 ONLINE. |
| 7 | Flutter Android dengan M4A via 9Router A | **PASS** | Flutter debug berjalan di emulator Android API 34 melalui SSH ke Caddy staging. Login, check-in/out, dan upload M4A berhasil. SHA-256 cocok, kedua provider tercatat sebagai `router_a`, dan logbook berstatus `CONFIRMED`. Jalur APK release via HTTPS publik menunggu Cloudflare. | |

Perbandingan baseline memastikan nama, ID, dan status container lama serta listener lama yang diperiksa tetap sama. Di VM2, listener `:8080` sudah aktif dan container lama yang ditemukan sudah berhenti saat baseline diambil. Seluruh gangguan pengujian dilakukan pada container proyek secara bergantian. Korelasi satu alert VM dan satu pemulihan per VM lulus di suite monitor, termasuk saat SSH pulih sebelum MySQL/API.

Uji mematikan VM penuh masuk jendela pemeliharaan terpisah di [runbook](../../docs/STAGING_RUNBOOK.md#56-full-vm-power-off-maintenance-drill). Usulan jendela terpisah adalah Minggu, 6 Desember 2026 pukul 01.00–02.30 WITA. Konfirmasi pemilik layanan lama masih diperlukan. Hasil terukur tersedia di [JSON](stage3-staging-result.json).
