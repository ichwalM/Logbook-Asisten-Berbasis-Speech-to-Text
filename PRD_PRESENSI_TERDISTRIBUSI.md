# PRD Sistem Presensi Asisten Terdistribusi

**Draf untuk pengembangan.** PRD ini menjadi acuan produk dan arsitektur untuk perombakan sistem. Cocokkan kontrak aplikasi dengan [kode Flutter yang sudah diimpor](apps/mobile_flutter/) dan gunakan [spesifikasi lama](ALL_IN_ONE_MULTI_AGENT_SPEC_ABSENSI_ASISTEN.md) sebagai referensi alur bisnis.

## Produk MVP

- Asisten login dengan email atau NIM, scan QR laboratorium untuk masuk dan pulang, lalu melihat status sesi dan riwayatnya dari Flutter Android. Satu asisten memiliki paling banyak satu sesi aktif. Scan pulang menggunakan QR lab yang sama.
- Scan pulang mengubah sesi ke `PENDING_LOGBOOK`. Asisten mengunggah rekaman suara, lalu meninjau, menyunting, dan mengonfirmasi logbook yang dirapikan AI dari transkrip bahasa Indonesia. Simpan transkrip mentah dan isi logbook secara terpisah. Sesi menjadi `COMPLETED` setelah transaksi MySQL berhasil. Waktu scan pulang dan waktu konfirmasi disimpan terpisah.
- Dashboard web admin mencakup akun asisten, laboratorium dan rotasi QR, serta riwayat presensi dan logbook. Admin dan asisten memakai otorisasi berbasis peran. Audio bersifat privat.

## Topologi dan tanggung jawab VM

| Mesin dan IP Tailscale | Container dan tugas |
|---|---|
| `VM_MASTER` · `100.118.113.122` | Caddy dan `cloudflared` pertama untuk dashboard dan API. Anggota ketiga MySQL InnoDB Cluster. Monitor notifikasi untuk `VM1` dan `VM2`. |
| `VM1` · `100.125.42.2` | NestJS 1 dan MySQL Router. Anggota MySQL yang menjadi primary saat bootstrap. MinIO utama dan worker STT 1. Monitor notifikasi untuk `VM_MASTER`. |
| `VM2` · `100.110.1.65` | NestJS 2 dan MySQL Router. Anggota MySQL kedua, MinIO cadangan, dan worker STT 2. Caddy dan `cloudflared` kedua untuk dashboard dan API. |

- **Akses publik.** Dua konektor `cloudflared` terhubung ke tunnel yang sama untuk `staging.farming403.my.id`. Tiap Caddy punya salinan dashboard di `/` dan melakukan load balancing `/api/v1/*` ke kedua backend lewat Tailscale. Health check mengeluarkan backend yang gagal dan memasukkannya kembali setelah pulih. Konektor yang tersisa melayani trafik jika satu VM ingress mati. [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-availability/) · [Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
- **Database.** MySQL menggantikan Google Sheets dan Apps Script sebagai sumber data utama. InnoDB Cluster berjalan dalam mode single-primary. MySQL Router mengarahkan write dan pembacaan status terkini ke primary aktif. Jika primary gagal dan dua anggota tersisa sehat, cluster memilih primary baru. Anggota yang pulih bergabung sebagai secondary dan mengejar transaksi. Jika kuorum hilang, API mengembalikan kegagalan yang bisa dicoba ulang setelah pulih. [MySQL InnoDB Cluster](https://dev.mysql.com/doc/mysql-shell/26.10/en/mysql-innodb-cluster.html)
- **Audio.** API mengonfirmasi upload setelah satu MinIO menyimpan rekaman dan MySQL mencatat metadata serta job. Salinan kedua dibuat asinkron di VM lain melalui job penyalinan S3. Jika MinIO utama gagal, upload bisa diterima MinIO yang sehat. Job penyalinan dilanjutkan saat tujuan pulih. Gunakan object key stabil dan verifikasi checksum. Rekaman yang belum tersalin bisa tidak tersedia saat VM penyimpannya mati dan bisa hilang jika volumenya rusak permanen.
- **Dua sumber 9Router.** Kedua worker dapat memakai dua instance dengan base URL terpisah. Worker `VM1` mengutamakan A dan worker `VM2` mengutamakan B. Setiap sumber punya konfigurasi API key, model STT, dan model perapian teks. Tidak ada kuota khusus yang perlu dikonfigurasi berdasarkan informasi yang tersedia. Saat timeout, HTTP `429`, atau kegagalan sementara `5xx`, worker dapat mencoba instance lain. Job berjalan dengan lease di MySQL dan dapat diambil worker lain setelah lease berakhir. [9Router Speech-to-Text](https://github.com/decolua/9router/blob/master/skills/9router-stt/SKILL.md)
- **Data staging.** Mulai dengan database dan bucket baru. Inisialisasi schema, akun admin pertama, dan data laboratorium untuk demo.
- **Notifikasi.** Monitor mengirim satu pesan ke grup Telegram ketika VM tidak terjangkau setelah beberapa pemeriksaan berturut-turut, dan satu pesan saat pulih. Pesan menyebut nama VM dan waktu kejadian. Pantau kesehatan backend terpisah dari keterjangkauan VM. [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage)
- **Deploy.** Satu repo dan satu perintah Docker Compose melalui skrip per VM setelah clone. Antarmuka yang diusulkan `./deploy.sh master`, `./deploy.sh vm1`, dan `./deploy.sh vm2`. Skrip memakai konfigurasi per host, volume persisten, dan bootstrap MySQL yang aman untuk dijalankan ulang. Port internal memakai Tailscale atau jaringan Docker lokal. `VM_MASTER` memiliki Nginx di port `80`, MySQL lama di `3306`, dan RAM sekitar `1,9 GiB`. `VM2` memiliki backend lama di `3000` dan Garage di `9000`. Tetapkan port privat bebas dan uji kapasitas sebelum deploy.

## Pekerjaan paralel

Lead menetapkan kontrak `/api/v1` dari Flutter yang sudah ada, termasuk format respons, error, enum, dan `Idempotency-Key`. Lead juga menyepakati kontrak API admin, worker, dan health check dengan pemiliknya. Masing-masing agen dapat memulai pekerjaan yang tidak bergantung pada keputusan terbuka dan memakai mock sampai integrasi tersedia.

| Alur kerja | Hasil dan batas kepemilikan |
|---|---|
| Backend dan database | NestJS, migrasi SQL, auth, presensi, logbook, API admin dan worker. Simpan sesi, aturan presensi aktif, idempotensi, dan audit di MySQL agar berlaku di kedua backend. |
| Flutter dan dashboard | Pakai `apps/mobile_flutter/` untuk aplikasi asisten dan `apps/admin_web/` untuk dashboard baru. Gunakan [prototipe dashboard](design/dashboard-admin.html) sebagai acuan layout. Arahkan Flutter ke staging melalui `API_BASE_URL`. Integrasikan layar dengan mock kontrak sebelum API siap. |
| Worker STT dan audio | Worker, adapter penyedia STT, retry dan lease, serta pembacaan audio dari penyimpanan privat. Susun uji untuk worker restart dan penyedia STT gagal. Sepakati kontrak S3 dengan backend dan DevOps. |
| Infrastruktur | Docker Compose per VM, kedua ingress, bootstrap MySQL Cluster, dua MinIO, akses Tailscale dan monitor Telegram. Uji komunikasi dan handoff konfigurasi ke Lead. |

Lead mengintegrasikan hasil dan mencatat bukti pengujian lintas layanan. Perubahan kontrak disepakati dengan agen yang memakai kontrak tersebut.

## Kriteria penerimaan

1. Flutter menyelesaikan alur scan masuk, scan pulang, upload audio, transkripsi, perapian AI, tinjauan, dan konfirmasi. Dashboard menampilkan hasil yang sama. Retry dengan `Idempotency-Key` yang sama melalui backend lain mengembalikan hasil operasi yang sama.
2. Trafik uji membuktikan kedua backend dipakai. Setelah satu backend dihentikan, request baru dilayani backend sehat dan backend yang pulih kembali menerima trafik.
3. Saat masing-masing VM diuji mati secara bergantian, ukur pemulihan domain publik dan API. Uji promosi otomatis MySQL, tulis data lewat primary baru, hidupkan primary lama, lalu verifikasi sinkronisasi dan tetap satu primary. Catat jeda pemulihan yang terukur.
4. Hentikan setiap MinIO secara bergantian dan cek upload berhasil melalui MinIO yang sehat. Hidupkan kembali MinIO yang mati dan cek rekaman tersedia di kedua VM dengan checksum yang sama. Worker yang berhenti di tengah job dapat digantikan tanpa menghasilkan dua logbook final.
5. Grup Telegram menerima satu pesan gangguan dan satu pesan pemulihan untuk tiap skenario VM mati. Clone repo dan jalankan skrip sesuai peran untuk memverifikasi deployment di tiga mesin.
6. Dua job transkripsi dapat dijalankan paralel melalui sumber A dan B. Simulasikan timeout atau `429` pada satu sumber dan cek job yang terdampak selesai melalui sumber lain. Uji transkripsi dengan rekaman M4A dari Flutter.

## Keputusan terbuka

| Perlu dikonfirmasi | Usulan atau dampak keputusan |
|---|---|
| **Model 9Router** | Isi URL dan ID model STT bahasa Indonesia serta ID model formatter untuk tiap instance. Usulan fallback setelah retry adalah input manual dengan penanda sumber di logbook. |
| **Cakupan dashboard** | Usulan MVP mencakup akun, lab dan QR, riwayat presensi, serta logbook. Konfirmasi bila ada fungsi admin lain yang wajib masuk demo. |
| **Layanan lama di `VM_MASTER`** | Tentukan layanan yang boleh dihentikan atau kapasitas yang bisa ditambah jika tes MySQL ketiga menunjukkan RAM kurang. Konfirmasi ini diperlukan sebelum perubahan pada VM, dan pengembangan lokal dapat berjalan lebih dulu. |

Gunakan [template konfigurasi staging](infra/staging.env.example) untuk menyiapkan kedua sumber 9Router, akses Cloudflare, bot dan grup Telegram, URL repo, serta akun admin pertama. Simpan nilai asli di luar Git. Tentukan retensi audio sebelum menggunakan data asisten sungguhan.
