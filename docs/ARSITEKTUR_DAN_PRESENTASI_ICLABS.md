# Arsitektur dan panduan presentasi Presensi Asisten ICLABS

Presensi Asisten ICLABS mencatat kehadiran dari QR dan mengubah rekaman kegiatan menjadi draf logbook. Flutter dipakai asisten, dashboard web dipakai admin, dan beranda publik memperlihatkan kondisi infrastruktur. Tiga VM aplikasi berkomunikasi lewat Tailscale. Dua VM 9Router menyediakan layanan eksternal melalui HTTPS.

## 1. Gambaran yang ditunjukkan di proyektor

Buka [peta staging](https://staging.farming403.my.id/#arsitektur), lalu pilih **Layar penuh**. Gunakan filter **Akses & API**, **MySQL**, **MinIO**, atau **9Router** untuk menyorot satu jalur. Klik node jika dosen ingin melihat container, IP, port, atau status probe.

```mermaid
flowchart TD
    CLIENT[Android dan dashboard web] -->|HTTPS 443| EDGE[Cloudflare Tunnel]
    EDGE --> MASTER[VM_MASTER · Caddy 1]
    EDGE --> VM2[VM2 · Caddy 2 dan API 2]
    MASTER --> BALANCE[Round robin ke API yang sehat]
    VM2 --> BALANCE
    BALANCE --> APIS[API 1 di VM1 dan API 2 di VM2]
    APIS -->|Presensi dan antrean| DB[MySQL Router dan 3 anggota InnoDB Cluster]
    APIS -->|Rekaman| S3[MinIO 1 dan MinIO 2]
    DB -->|Job logbook| WORK[Worker 1 dan Worker 2]
    S3 -->|Audio| WORK
    WORK -->|HTTPS| A[9Router A · utama]
    WORK -.->|Cadangan setelah aktif| B[9Router B]
    WORK -->|Draf logbook dan status job| DB
```

## 2. Pembagian VM

| Mesin | Alamat atau jalur | Peran |
| --- | --- | --- |
| `VM_MASTER` | Tailscale `100.118.113.122` | Cloudflared 1, Caddy 1, MySQL 3, monitor agregator |
| `VM1` | Tailscale `100.125.42.2` | API 1, Worker 1, MySQL 1 dan Router 1, MinIO 1, monitor agregator |
| `VM2` | Tailscale `100.110.1.65` | Cloudflared 2, Caddy 2, API 2, Worker 2, MySQL 2 dan Router 2, MinIO 2, probe lokal |
| `VM_9ROUTER_A` | HTTPS `:443` | Layanan utama STT dan formatter |
| `VM_9ROUTER_B` | HTTPS `:443` | Layanan cadangan yang belum aktif di worker staging |

Kedua VM 9Router diperlihatkan sebagai bagian dari topologi. Monitor memeriksa endpoint layanan HTTPS yang tersedia. Status kedua host 9Router berlabel **Belum dipantau** karena pemeriksaan langsung host tidak tersedia.

## 3. Fungsi setiap komponen

| Komponen | Tugas | Jalur atau port |
| --- | --- | --- |
| Flutter Android | Login asisten, scan QR masuk dan pulang, rekam suara, tinjau serta konfirmasi logbook | HTTPS publik `:443` |
| Web admin | Ringkasan, data asisten, presensi, QR laboratorium, dan verifikasi logbook | HTTPS publik `/login` dan `/admin` |
| Cloudflare Tunnel / `cloudflared` | Membawa koneksi dari domain publik menuju Caddy. Dua konektor berjalan outbound di VM_MASTER dan VM2 | `staging.farming403.my.id:443` → `caddy:8080` |
| Caddy 1 dan 2 | Menyajikan web statis dan meneruskan `/api/v1/*` ke API yang sehat dengan round robin. `/status/v1` diarahkan ke monitor | Docker `:8080`. Port host loopback `:8080` di VM_MASTER dan `:18080` di VM2 |
| NestJS `api-1` dan `api-2` | Autentikasi dan aturan presensi, QR, transaksi MySQL, unggah audio ke MinIO, dan pembuatan job logbook | Tailscale `:3100` → Docker `:3000` |
| MySQL InnoDB Cluster | Menyimpan data pengguna, presensi, metadata audio, logbook, dan job. Satu primary menerima tulis. Tiga anggota menjaga kuorum | SQL dan Group Replication `:3307`, MySQL X `:33062` |
| MySQL Router 1 dan 2 | Memberikan endpoint stabil agar API dan worker mengikuti primary yang aktif saat peran pindah | Docker `:6446` baca-tulis dan `:6447` baca |
| MinIO 1 dan 2 | Menyimpan audio sebagai objek S3 privat di dua VM. Worker menangani penyalinan rekaman secara asinkron | Tailscale `:9100` → Docker `:9000`, konsol `127.0.0.1:9101` → `:9001` |
| MinIO Init 1 dan 2 | Menyiapkan bucket dan hak akses saat stack dinyalakan | Container sekali jalan |
| Worker 1 dan 2 | Mengambil job dari MySQL dengan lease, membaca audio dari MinIO, meminta STT dan formatter, lalu menyimpan draf serta status job. Menjalankan replikasi objek audio | Health loopback `:3200` → Docker `:3100` |
| 9Router A dan B | Menyediakan API transkripsi dan formatter. Worker mengutamakan A. B menjadi opsi failover setelah konfigurasi dan pengujian STT serta formatter lulus | HTTPS `:443` |
| Monitor Master dan Monitor VM1 | Mengumpulkan status layanan dan saling menyediakan snapshot cadangan. Masing-masing punya target Telegram untuk menghindari notifikasi ganda | Tailscale `:3210` → Docker `:3200`. Web membaca hasil melalui `/status/v1` |
| Monitor Lokal VM2 | Menjalankan probe container di VM2 dan melaporkan hasil ke monitor agregator | Tailscale `:3210` → Docker `:3200` |
| Tailscale | Menghubungkan tiga VM aplikasi agar backend, database, dan storage bisa berkomunikasi secara privat | Jaringan privat antar-VM |
| Telegram | Pemberitahuan gangguan dan pemulihan untuk VM, layanan internal, serta akses publik. Status 9Router tetap tersedia di web | Telegram Bot API outbound, pengiriman staging masih memakai dry-run |

## 4. Cara menjelaskan ke dosen dalam dua menit

> Pak/Bu, ini sistem presensi asisten berbasis QR dan logbook suara. Android dipakai asisten, sedangkan dashboard dipakai admin. Keduanya masuk dari satu domain HTTPS lewat Cloudflare Tunnel. Dua Caddy membagi request ke dua API. Kalau satu API gagal health check, Caddy mengutamakan API yang masih sehat.
>
> Pada lapisan data, MySQL menyimpan transaksi dan metadata. Tiga anggota InnoDB Cluster mereplikasi data dan menjaga kuorum, sedangkan MySQL Router mengarahkan koneksi ke primary yang aktif. Rekaman disimpan di MinIO karena bentuknya file. Salinan rekaman dibuat di VM lain secara asinkron.
>
> Setelah rekaman diunggah, worker memproses job lewat 9Router A dan menyimpan draf logbook untuk ditinjau asisten. Jalur cadangan B sudah dirancang dan fungsi failover sudah diuji dengan mock. Di staging, B masih menunggu model STT yang bisa memproses rekaman uji.
>
> Saat ada komponen terganggu, monitor mengubah badge pada peta. Jika sebuah VM dikonfirmasi tidak terjangkau, container di bawahnya ikut terlihat Down. Arsitektur ini mendemonstrasikan pembagian beban, replikasi, dan failover pada kapasitas yang sudah tersedia.

Monitor memeriksa layanan tiap 15 detik dan mengonfirmasi **Down** setelah tiga kegagalan. Satu port SQL yang merespons menunjukkan koneksinya tersedia. Uji transaksi dan perpindahan primary memberi bukti apakah database tetap bisa melayani penulisan.

### Urutan demo

1. Buka peta di layar penuh dan gunakan filter **Akses & API** untuk menyorot jalur `Browser/Android → Cloudflare → Caddy → API`.
2. Jika ada HP dan akun uji, lakukan login, scan QR, rekam satu kalimat kegiatan, dan tunjukkan draf logbook. Gunakan akun uji dari berkas lokal.
3. Klik satu VM dan satu container untuk menjelaskan perbedaan status host dan status layanan. Untuk presentasi tanpa perubahan layanan, gunakan hasil uji yang tercatat di bawah.

### Pertanyaan yang kemungkinan muncul

| Pertanyaan | Jawaban singkat |
| --- | --- |
| Apa yang terjadi jika API 1 mati? | Caddy mengirim request ke API 2 ketika API 1 gagal health check. Dua API ini sudah berjalan dengan kapasitas tetap. |
| Apa yang terjadi jika primary MySQL mati? | Dua anggota yang masih sehat mempertahankan kuorum dan memilih primary. MySQL Router mengikuti perubahan. Jika tinggal satu anggota, operasi tulis bisa terganggu karena kuorum hilang. |
| Apa bedanya replikasi dengan backup? | Replikasi menjaga salinan tersedia untuk pemulihan layanan. Backup memberi titik pemulihan historis, misalnya saat data salah dihapus. |
| Kenapa audio masuk ke MinIO? | MySQL menyimpan metadata dan status job. MinIO menyediakan objek S3 untuk file rekaman yang bisa disalin ke mesin lain. |
| Apakah mati satu VM otomatis menambah VM? | Trafik berpindah ke instance yang sudah tersedia. Jumlah VM tetap sampai operator menambah kapasitas. |
| Apakah web status tetap bekerja saat database bermasalah? | `/status/v1` mengambil data dari monitor lewat Caddy. Selama satu ingress dan satu monitor agregator sehat, web status bisa melaporkan gangguan backend. |

## 5. Bukti staging yang bisa dikutip

- Saat `worker-2` dihentikan pada uji penerimaan, web menampilkan **Terganggu** setelah **24,9 detik**, **Down** dalam **54,0 detik**, dan pulih dalam **26,9 detik**. Dua pesan gangguan dan pemulihan dicatat dalam dry-run.
- Uji satu ingress mati mencatat pemulihan akses lewat ingress lain dalam **817 ms** untuk VM2 dan **2,04 detik** untuk VM_MASTER. Ketika kedua API dihentikan, beranda dan `/status/v1` tetap mengembalikan HTTP `200`.
- Jalur Android M4A lewat 9Router A pernah menghasilkan logbook `CONFIRMED`. Cadangan B lulus uji mock. Uji STT live B masih terblokir karena model dan kredensial provider belum tersedia.

Angka di atas berasal dari skenario uji tertentu. Untuk detail skenario dan bukti, lihat [laporan integrasi](INTEGRATION_REPORT_ICLABS_STATUS.md). Untuk port, Compose, dan prosedur rilis, gunakan [runbook staging](STAGING_RUNBOOK.md).
