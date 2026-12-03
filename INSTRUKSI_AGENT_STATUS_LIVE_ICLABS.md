# Instruksi agent — status live ICLABS, failover 9Router, dan Telegram

Jadikan beranda staging ICLABS halaman status operasional untuk pengunjung dan operator. Tampilkan layanan yang terganggu, dampaknya, serta waktu pemeriksaan terakhir. Peta mencakup tiga VM aplikasi dan dua VM 9Router. Kerjakan desain web, monitoring, dan 9Router secara paralel. Agent integrasi meninjau hasil, menjalankan uji lintas komponen, dan mengoordinasikan rilis.

## 1. Agent desain dan frontend

- Gunakan `ui-ux-pro-max` dan `ui-styling` untuk meninjau dan merancang ulang `apps/admin_web`. Perlakukan referensi ICLABS sebagai acuan keterbacaan diagram. Utamakan tipografi, ruang, dan hierarki informasi. Kurangi hero besar, efek dekoratif, dan kartu berulang.
- Tempatkan ringkasan status dan waktu pemeriksaan di bagian atas, lalu peta arsitektur, lalu inventaris container dan port. Tampilkan gangguan lebih dulu. Di HP, sediakan daftar layanan yang bisa langsung dipindai tanpa menggeser diagram. Sertakan label teks untuk tiap status dan dukung preferensi pengurangan animasi.
- Tampilkan `VM_MASTER`, `VM1`, `VM2`, `VM_9ROUTER_A`, dan `VM_9ROUTER_B`. Gambarkan alur publik dari browser dan Android lewat Cloudflare Tunnel ke kedua Caddy. Gambarkan koneksi antar-VM aplikasi lewat Tailscale dan koneksi worker ke kedua layanan 9Router lewat HTTPS. Tampilkan **Host belum dipantau** untuk masing-masing VM 9Router karena akses yang tersedia hanya HTTPS. Ambil IP, nama container, dan port ketiga VM aplikasi dari konfigurasi staging yang sudah diverifikasi.
- Pertahankan akses ke login dan dashboard admin serta form login kosong. Hubungkan beranda ke `/status/v1`. Sediakan screenshot desktop dan HP untuk kondisi normal, gangguan, dan data kedaluwarsa.

## 2. Agent monitoring dan infrastruktur

- Perluas monitor di `VM_MASTER` dan `VM1` agar keduanya memiliki snapshot seluruh topologi. Tambahkan probe lokal di `VM2` tanpa pengiriman Telegram. Gunakan jaringan Docker untuk probe internal dan Tailscale untuk pertukaran snapshot antarmesin. Batasi endpoint internal ke jaringan privat dan peer yang membutuhkan akses.
- Cek Caddy lewat `/caddy-health`, konektor `cloudflared` lewat `/ready`, API lewat `/api/v1/health`, worker lewat `/health/live`, MinIO lewat `/minio/health/live`, MySQL lewat port SQL, serta MySQL Router lewat port baca-tulis. Bedakan arti setiap probe. Hasil TCP MySQL menunjukkan port SQL terjangkau. Cek akses publik lewat `https://staging.farming403.my.id/caddy-health` dari monitor.
- Gunakan probe host dan keterjangkauan probe lokal untuk menilai VM. Jika SSH gagal tetapi probe lokal masih segar, tampilkan **Terganggu**. Jika keduanya gagal selama tiga siklus, tampilkan **Down** dengan arti VM tidak terjangkau. Tandai layanan yang kehilangan sinyal monitoring sebagai **Belum diketahui**. Kelompokkan dampak layanan saat VM tidak terjangkau.
- Jalankan probe setiap **15 detik**, dengan timeout maksimum **5 detik** per probe. Status menjadi **Terganggu** pada kegagalan awal dan **Down** setelah **3 kegagalan berturut-turut**. Probe berhasil berikutnya memulihkan status target. Probe berkala 9Router hanya memeriksa akses HTTPS yang sudah divalidasi. Transkripsi dan formatter dengan audio uji dilakukan terpisah saat validasi failover.
- Daftarkan `GET /status/v1` secara eksplisit di kedua Caddy, dengan upstream ke kedua monitor di Tailscale. Prioritaskan monitor yang menyediakan snapshot segar dan alihkan ke monitor lain jika pilihan pertama gagal. Jalur ini harus tetap berfungsi ketika backend presensi atau MySQL mati. Saat kedua ingress mati, Telegram menjadi jalur pemberitahuan tahap ini.

### Kontrak publik `GET /status/v1`

Respons sukses memakai JSON dengan skema berikut. `updatedAt` dan `checkedAt` memakai UTC ISO 8601. Nilai `checkedAt` boleh `null` untuk komponen yang belum diperiksa atau tidak dipantau.

```json
{
  "updatedAt": "2026-12-03T12:00:00.000Z",
  "components": [
    { "id": "api-1", "status": "UP", "checkedAt": "2026-12-03T12:00:00.000Z" },
    { "id": "vm-router-a", "status": "UNMONITORED", "checkedAt": null }
  ]
}
```

| Nilai API | Label di web |
| --- | --- |
| `UP` | Normal |
| `DEGRADED` | Terganggu |
| `DOWN` | Down |
| `UNKNOWN` | Belum diketahui |
| `UNMONITORED` | Belum dipantau |

Gunakan ID stabil yang sama pada monitor, peta, dan inventaris.

- Host `vm-master`, `vm1`, `vm2`, `vm-router-a`, `vm-router-b`.
- Akses `public-ingress`, `caddy-master`, `caddy-vm2`, `tunnel-master`, `tunnel-vm2`.
- Aplikasi `api-1`, `api-2`, `worker-1`, `worker-2`, `router-a`, `router-b`.
- Data `mysql-node1`, `mysql-node2`, `mysql-node3`, `mysql-router-1`, `mysql-router-2`, `minio-1`, `minio-2`.
- Pemantauan `monitor-master`, `monitor-vm1`, `monitor-vm2`.

Gunakan `Cache-Control: no-store` dan balas `503` jika tidak ada snapshot segar. Browser mengambil snapshot tiap **10 detik**. Setelah HTTP gagal atau snapshot berumur lebih dari **45 detik**, pertahankan data terakhir dengan label **Kedaluwarsa**. Tampilkan **Belum diketahui** pada pembukaan pertama jika belum ada data. Waktu tampil dalam WITA. Status host yang belum dipantau tidak dihitung sebagai gangguan. Batasi respons publik ke skema di atas dan simpan URL probe, kredensial, serta error mentah di sisi server.

## 3. Agent worker dan 9Router

- Gunakan URL HTTPS A dan B yang sudah dikonfigurasi. Verifikasi endpoint kesehatan dari jaringan worker karena probe dari workstation mendapat `403`. Jika jalur probe belum tervalidasi, tampilkan **Belum diketahui** dan catat penyebabnya di laporan integrasi.
- B memiliki URL dan API key, sedangkan model STT belum dikonfigurasi. Verifikasi model STT yang tersedia di B dan jalankan fixture M4A melalui transkripsi dan formatter B. Simpan model yang lulus di `NINEROUTER_B_STT_MODEL`. Pertahankan `ROUTER_B_MODE=disabled` sampai kedua tahap lulus. Setelah itu, aktifkan `ROUTER_B_MODE=live` di kedua worker dengan A sebagai prioritas.
- Gunakan `DualRouterPipeline` untuk failover setiap tahap. B mengambil alih ketika kegagalan A memenuhi aturan retry. Setelah A kembali sehat, job baru mengutamakan A. Simpan bukti `stt_provider`, `formatter_provider`, `failover_used`, dan hasil logbook `CONFIRMED` tanpa menampilkan data asisten atau kredensial.

## 4. Agent monitoring — format Telegram

- Kirim hanya pesan **gangguan** dan **pemulihan**. Gunakan judul `🔴 GANGGUAN` atau `🟢 PULIH`, nama target, waktu WITA, dampak yang terverifikasi, dan tautan `https://staging.farming403.my.id/#arsitektur`. Sertakan ID insiden yang sama pada kedua pesan. Pesan pemulihan menambahkan durasi sejak gangguan terdeteksi.
- Pertahankan satu pengirim per target. `VM_MASTER` memiliki target VM1, VM2, dan 9Router A. Monitor `VM1` memiliki target VM_MASTER, 9Router B, dan akses publik. Kedua monitor tetap mengumpulkan status untuk beranda. Saat VM tidak terjangkau, gabungkan dampak layanan terkait ke satu insiden VM dan tahan alert layanan turunannya.
- Simpan ID insiden dan status pengiriman dalam volume yang persisten agar restart monitor tidak mengulang alert yang sudah tercatat. Jalankan pengiriman di luar siklus probe sehingga gangguan Telegram tidak menunda snapshot. Pakai dry-run selama pengujian awal.

## 5. Agent integrasi — uji penerimaan dan rilis

1. Jalankan build frontend dan test suite frontend, monitor, dan worker. Uji tampilan desktop dan HP untuk status normal, gangguan, dan snapshot kedaluwarsa. Uji endpoint publik hanya mengembalikan field yang diizinkan.
2. Di staging, hentikan satu container layanan uji dan pulihkan. Pastikan **Down** muncul di web dalam **75 detik**, status pulih setelah probe berhasil, dan hasil dry-run memuat satu alert serta satu recovery dengan ID yang sama. Simulasikan beberapa layanan gagal dalam satu VM, restart monitor saat insiden aktif, dan kehilangan satu monitor.
3. Uji satu ingress gagal. Uji juga kedua backend API gagal. Beranda dan status tetap bisa diakses selama masih tersedia satu ingress dan satu monitor yang sehat. Validasi skenario kedua ingress gagal melalui simulasi dan jalur Telegram.
4. Uji failover A ke B dengan fixture M4A. Verifikasi B menyelesaikan transkripsi dan formatter, logbook mencapai `CONFIRMED`, serta job baru kembali lewat A setelah pemulihan. Catat skenario yang masih terblokir beserta bukti teknisnya.
5. Setelah pengujian lulus, perbarui kedua ingress secara bergantian dengan image sebelumnya siap untuk rollback. Cek `/`, `/login`, `/status/v1`, dan `/api/v1/health` lewat Cloudflare setelah tiap pembaruan. Uji kirim Telegram memerlukan persetujuan untuk grup tujuan. Pemadaman VM penuh dilakukan pada jendela pemeliharaan yang disetujui.

Serahkan satu laporan integrasi kepada pemilik proyek yang merangkum hasil PASS/FAIL, screenshot, waktu deteksi dan pemulihan, bukti pasangan pesan Telegram yang disensor, serta syarat rilis yang masih tertunda. Gunakan `infra/staging.env` dan mekanisme `sync-env` untuk konfigurasi privat. Simpan hanya nama variabel dan nilai contoh yang aman dalam perubahan repo.
