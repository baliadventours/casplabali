# Daftar Modul & Tugas Proyek — Caspla Bali Group
**Sistem:** Aplikasi Operasional, Gelang NFC, POS & Akunting Terpadu Caspla Bali Group
**Penyedia:** Tripbone.com | **Klien:** Caspla Bali Group
**Infrastruktur Target:** Server VPS Pribadi + Database MySQL
**Terakhir Diperbarui:** 21 Desember 2026

---

## Keterangan Status
- **Selesai** (`[x]`) — Fitur aplikasi sudah selesai dibuat dan siap dicoba bersama tim Caspla
- **Sedang Dikerjakan** (`[-]`) — Sedang dalam tahap penyiapan VPS/MySQL, pengisian data asli Caspla, atau uji coba lapangan
- **Direncanakan** (`[ ]`) — Dijadwalkan pada tahap implementasi, pelatihan tim, *go-live*, dan serah terima

---

## Ringkasan Progres per Tahap Besar

| Tahap | Fokus Utama | Status Umum | Selesai | Sedang Dikerjakan | Direncanakan |
| :-: | :--- | :--- | :-: | :-: | :-: |
| **1** | **Kick-Off & Persiapan Infrastruktur** *(VPS, MySQL, Desain, Hak Akses & User)* | Sedang Dikerjakan | 5 | 4 | 3 |
| **2** | **Produk, Agen, Booking Management & Gelang NFC** | Hampir Siap Uji Coba | 14 | 5 | 5 |
| **3** | **Onsite Purchase, POS, Top-Up & Rekap Transaksi** | Hampir Siap Uji Coba | 8 | 2 | 2 |
| **4** | **Modul Akunting, Pelatihan & Serah Terima** | Persiapan Data & Uji Coba | 8 | 3 | 8 |

---

## Tahap 1: Kick-Off & Persiapan Infrastruktur
*Membangun fondasi sistem yang stabil, aman, mudah digunakan staf, dan berjalan di Server VPS + Database MySQL sendiri (tanpa ketergantungan kuota pihak ketiga).*

### A. Server VPS, Database MySQL & Arsitektur Sistem
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T1-01` | Perancangan alur kerja & arsitektur sistem menyeluruh | **Selesai** | Tripbone.com | Semua alur Reservasi → Gelang NFC → POS → Akunting sudah terhubung |
| `T1-02` | Tampilan aplikasi (*Frontend*) & sistem desain yang seragam | **Selesai** | Tripbone.com | Tampilan bersih, mudah dibaca di komputer, tablet kasir & HP |
| `T1-03` | Aplikasi bisa dipasang langsung di HP & Tablet (PWA) | **Selesai** | Tripbone.com | Staf lapangan cukup buka dari HP seperti aplikasi biasa |
| `T1-04` | Penyiapan Server VPS Produksi (Gratis Tahun Pertama) | **Sedang Dikerjakan** | Tripbone.com | Pengaturan server mandiri, domain, dan keamanan HTTPS/SSL |
| `T1-05` | Pembuatan & migrasi Database ke **MySQL** di VPS | **Sedang Dikerjakan** | Tripbone.com | Semua data disimpan rapi di database MySQL milik sendiri tanpa batas kuota I/O |
| `T1-06` | Penyesuaian sistem *Backend* agar terhubung penuh ke MySQL | **Sedang Dikerjakan** | Tripbone.com | Memastikan login, booking, scan gelang, POS & akunting berjalan cepat di MySQL |
| `T1-07` | Pengaturan *backup* data harian otomatis | **Direncanakan** | Tripbone.com | Cadangan data otomatis setiap hari agar data perusahaan selalu aman |
| `T1-08` | Kick-Off Meeting & penandatanganan kontrak (Termin 1) | **Direncanakan** | Manajemen | Persetujuan jadwal, daftar PIC tiap divisi & penyerahan data awal |

### B. Akses Kontrol & Manajemen Pengguna (*User Management*)
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T1-09` | Pembagian 10 jabatan akses pengguna (*Role*) | **Selesai** | Tripbone.com | Super Admin, Manager, Reservation, Boat, Watersport, F&B, Tour, Accounting, Counter, Agent (+ Customer) |
| `T1-10` | Menu Daftar Pengguna (*User List*) & Pengaturan Hak Akses | **Selesai** | Tripbone.com | Super Admin & Manager dapat mengatur siapa boleh membuka menu apa |
| `T1-11` | Sistem persetujuan hapus data & riwayat aktivitas (*Audit Log*) | **Selesai** | Tripbone.com | Menghindari penghapusan data penting secara tidak sengaja |
| `T1-12` | Pembuatan akun login seluruh staf Caspla Bali Group | **Direncanakan** | Caspla & Tripbone | Mendaftarkan nama, email & jabatan staf asli sebelum mulai dipakai |

---

## Tahap 2: Produk, Agen, Booking Management & Gelang NFC
*Mengatur semua produk/paket wisata, kerja sama agen, pemesanan tamu, serta kontrol layanan di lapangan menggunakan gelang pintar NFC.*

### A. Katalog Produk & Paket Wisata
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T2-01` | Menu produk terpisah per divisi (Package, Tour, Boat, Watersport, F&B) | **Selesai** | Tripbone.com | Setiap divisi punya daftar produk masing-masing yang rapi |
| `T2-02` | Pembuatan Paket Terpadu (*Bundle*) lintas divisi | **Selesai** | Tripbone.com | Cukup pilih isi paket (misal: Boat + Tour + Jetski + Makan) dengan 1 harga paket utuh |
| `T2-03` | Pengaturan jadwal keberangkatan, lokasi & kapasitas harian | **Selesai** | Tripbone.com | Membantu mengatur kuota penumpang dan jam berangkat |
| `T2-04` | Input daftar produk, isi paket & harga asli Caspla Bali Group | **Sedang Dikerjakan** | Tim Caspla | Memastikan harga *Published* dan harga *Agent* sesuai daftar resmi |

### B. Manajemen Agen & Partner
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T2-05` | Direktori data Agen, Hotel & OTA | **Selesai** | Tripbone.com | Menyimpan profil, kontak, dan rekening bank masing-masing agen |
| `T2-06` | Pengaturan skema harga agen (Harga *Net* atau *Published* + Komisi) | **Selesai** | Tripbone.com | Komisi terhitung otomatis saat ada booking atau belanja tambahan |
| `T2-07` | Akses login khusus Agen (hanya melihat booking, invoice & payout sendiri) | **Selesai** | Tripbone.com | Agen tidak perlu bertanya manual soal status tagihan & komisi |
| `T2-08` | Menu pencairan komisi agen (*Agent Payout*) | **Selesai** | Tripbone.com | Memantau komisi yang masih tertunda, disetujui, hingga sudah dibayar |
| `T2-09` | Input data seluruh agen aktif & kontrak harga resmi Caspla | **Sedang Dikerjakan** | Tim Caspla | Memasukkan daftar partner aktif dan persentase komisinya |
| `T2-10` | Sosialisasi akses login untuk agen-agen utama | **Direncanakan** | Tim Caspla | Membagikan akun & panduan singkat kepada partner agen |

### C. Manajemen Booking & Reservasi
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T2-11` | Pembuatan & pengelolaan booking (Tamu Langsung, Walk-In, Agen & OTA) | **Selesai** | Tripbone.com | Satu tempat untuk melihat semua tamu yang akan datang |
| `T2-12` | Kalender keberangkatan & cetak daftar tamu harian (*Manifest*) | **Selesai** | Tripbone.com | Memudahkan cek jumlah tamu per hari dan per kapal |
| `T2-13` | Impor data pemesanan dari OTA | **Selesai** | Tripbone.com | Mempercepat input pesanan dari platform online |
| `T2-14` | Pembuatan Invoice otomatis untuk setiap booking | **Selesai** | Tripbone.com | Langsung tercatat ke bagian keuangan tanpa input dua kali |
| `T2-15` | Uji coba alur reservasi bersama tim Reservasi Caspla | **Sedang Dikerjakan** | QA & Caspla | Cek tampilan voucher, data tamu, sampai proses *check-in* |
| `T2-16` | Penghubungan Email & WhatsApp resmi Caspla untuk notifikasi tamu | **Direncanakan** | Tripbone & Caspla | Agar konfirmasi booking terkirim dari akun resmi Caspla |

### D. Sistem Gelang Pintar NFC (*Wristband*)
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T2-17` | Manajemen stok gelang fisik (aktif, terpakai, kembali & dibersihkan) | **Selesai** | Tripbone.com | Melacak keberadaan setiap gelang agar tidak hilang/tertukar |
| `T2-18` | Penulisan data tamu & paket ke gelang NFC (*Write Band*) | **Selesai** | Tripbone.com | Gelang langsung berisi daftar layanan yang berhak dipakai tamu |
| `T2-19` | Pemindai gelang (*Band Scanner*) di HP petugas lapangan | **Selesai** | Tripbone.com | Staf Boat, Watersport, Tour & F&B tinggal tempel gelang untuk *redeem* |
| `T2-20` | Penukaran sesuai isi paket persis (tanpa item tambahan otomatis) | **Selesai** | Tripbone.com | Hanya menampilkan layanan yang benar-benar ada di paket tamu |
| `T2-21` | Laporan riwayat scan gelang harian & bulanan | **Selesai** | Tripbone.com | Memastikan tidak ada layanan yang dipakai dua kali |
| `T2-22` | Uji coba gelang fisik & alat pembaca NFC langsung di Sanur & Nusa Penida | **Sedang Dikerjakan** | QA & Caspla | Menguji kecepatan scan & kestabilan sinyal di lokasi nyata |
| `T2-23` | Registrasi seluruh stok gelang fisik milik Caspla ke dalam sistem | **Direncanakan** | Tim Caspla | Mendaftarkan semua nomor seri gelang sebelum mulai digunakan |
| `T2-24` | Pelatihan petugas lapangan (Boat, Watersport, Tour & F&B) | **Direncanakan** | Tripbone & Caspla | Latihan praktik langsung menempel gelang & menangani kendala |

---

## Tahap 3: Onsite Purchase, POS & Top-Up
*Memudahkan tamu membeli layanan tambahan dan makanan/minuman di lokasi menggunakan poin gelang, serta merekap seluruh transaksi harian secara rapi.*

| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T3-01` | Menu Top-Up Poin Gelang di Konter (Tunai, QRIS, Kartu/EDC) | **Selesai** | Tripbone.com | Tamu mengisi saldo poin di konter untuk belanja tanpa uang tunai |
| `T3-02` | Kasir Point of Sales (POS) untuk pembelian tambahan (*Onsite Purchase*) | **Selesai** | Tripbone.com | Penjualan watersport tambahan, sewa alat, atau layanan konter lainnya |
| `T3-03` | Kasir khusus Restoran / F&B (*Restaurant POS*) | **Selesai** | Tripbone.com | Memudahkan pesanan makanan & minuman di beach club/restoran |
| `T3-04` | Pembelian POS otomatis masuk ke gelang untuk ditukar (*redeem*) | **Selesai** | Tripbone.com | Setelah bayar pakai poin, tamu tinggal scan gelang di titik layanan |
| `T3-05` | Komisi agen otomatis untuk pembelian tambahan tamu agen | **Selesai** | Tripbone.com | Komisi agen dari belanja di lokasi langsung tercatat otomatis |
| `T3-06` | Menu **Transactions** terpadu (Booking + Pembelian POS + Top-Up) | **Selesai** | Tripbone.com | Semua transaksi terlihat di satu layar dengan filter tanggal & pencarian |
| `T3-07` | Pemisahan angka **Pendapatan** vs **Deposit Top-Up** & ekspor Excel/CSV | **Selesai** | Tripbone.com | Top-up tidak tercampur dengan omzet sehingga tidak terjadi hitung ganda |
| `T3-08` | Panel detail struk & status penukaran setiap transaksi | **Selesai** | Tripbone.com | Klik satu baris transaksi untuk melihat rincian item & pembayaran |
| `T3-09` | Uji coba cetak struk kasir & printer thermal (jika digunakan) | **Sedang Dikerjakan** | QA & Caspla | Menyesuaikan ukuran kertas struk di meja konter & restoran |
| `T3-10` | Simulasi jam sibuk kasir (Top-Up → Belanja POS → Scan Redeem) | **Sedang Dikerjakan** | QA & Caspla | Memastikan proses kasir cepat saat tamu ramai |
| `T3-11` | Pelatihan tim Kasir Konter & F&B | **Direncanakan** | Tripbone & Caspla | Latihan transaksi harian dan tutup kas (*closing*) sore hari |
| `T3-12` | Pencocokan laporan tutup kas harian kasir dengan bagian keuangan | **Direncanakan** | Finance & Caspla | Memastikan uang masuk tunai/QRIS/EDC cocok 100% dengan sistem |

---

## Tahap 4: Modul Akunting, Pelatihan & Serah Terima
*Mengubah seluruh transaksi harian menjadi pembukuan dan laporan keuangan resmi secara otomatis, diikuti pelatihan tim dan serah terima sistem.*

### A. Modul Akunting Terpadu
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T4-01` | Dashboard Keuangan & 10 sub-menu Akunting lengkap | **Selesai** | Tripbone.com | Buku Besar, Kas & Bank, Piutang, Utang, Stok, Aset Tetap, Pajak, Budget & Laporan |
| `T4-02` | Pencatatan otomatis Harga Paket Utuh (tanpa pecah harga per item) | **Selesai** | Tripbone.com | Paket Rp 1.000.000 dicatat tepat Rp 1.000.000, tidak dobel saat redeem |
| `T4-03` | Pencatatan Top-Up Gelang sebagai **Deposit Tamu (Utang/Liabilitas)** | **Selesai** | Tripbone.com | Baru diakui sebagai pendapatan ketika poin benar-benar dibelanjakan |
| `T4-04` | Pengelolaan Piutang & Invoice (*Sales/AR*) | **Selesai** | Tripbone.com | Memantau tagihan tamu dan agen yang belum lunas maupun sudah lunas |
| `T4-05` | Pengelolaan Biaya, Tagihan Vendor & Utang (*Purchases/AP*) | **Selesai** | Tripbone.com | Mencatat biaya operasional, tagihan supplier, dan utang komisi agen |
| `T4-06` | Pencatatan Kas & Bank, Aset Tetap & Penyusutan | **Selesai** | Tripbone.com | Memantau saldo kas/rekening bank serta nilai aset perusahaan |
| `T4-07` | Laporan Keuangan otomatis (Laba Rugi & Neraca) | **Selesai** | Tripbone.com | Manajemen bisa melihat kondisi keuangan kapan saja tanpa tunggu akhir bulan |
| `T4-08` | Ringkasan Eksekutif (*Overview*) untuk Pemilik & Manajemen | **Selesai** | Tripbone.com | Grafik ringkas omzet harian, jumlah tamu, dan performa per divisi |
| `T4-09` | Penyesuaian daftar akun akunting (COA) bersama tim Finance Caspla | **Sedang Dikerjakan** | Finance & Tripbone | Menyamakan kode akun & nama rekening bank dengan pembukuan Caspla |
| `T4-10` | Uji cocok laporan sistem vs pembukuan manual/Excel Caspla | **Sedang Dikerjakan** | Finance & QA | Membandingkan 1 minggu transaksi nyata agar angka 100% akurat |
| `T4-11` | Pengisian saldo awal (*Opening Balance*) sebelum mulai dipakai penuh | **Direncanakan** | Finance Caspla | Memasukkan saldo awal kas, bank, piutang, utang & aset |
| `T4-12` | Pelatihan tim Akunting & panduan tutup buku bulanan | **Direncanakan** | Tripbone & Finance | Memastikan tim keuangan mahir mengecek jurnal dan mencetak laporan |

### B. Go-Live, Pelatihan, Serah Terima (*Handover*) & Pemeliharaan
| Kode | Daftar Tugas | Status | Penanggung Jawab | Keterangan Sederhana |
| :--- | :--- | :--- | :--- | :--- |
| `T4-13` | Finalisasi proposal & perjanjian kontrak (Termin 1 — 50%) | **Sedang Dikerjakan** | Manajemen | Dokumen kontrak sudah siap di `PROPOSAL_CASPLA_BALI_GROUP.md` |
| `T4-14` | Uji coba menyeluruh lintas divisi (*Full End-to-End Test*) | **Direncanakan** | Semua Tim | Simulasi lengkap dari tamu booking sampai masuk laporan Laba Rugi |
| `T4-15` | Program pelatihan (*Training*) menyeluruh selama 2 bulan + Buku Panduan | **Direncanakan** | Tripbone & Caspla | Termasuk dalam paket kontrak untuk seluruh divisi |
| `T4-16` | Serah Terima Resmi (*Handover* & BAST) + Termin 2 (25%) | **Direncanakan** | Manajemen | Penyerahan akses penuh Super Admin & sistem resmi berjalan di VPS MySQL |
| `T4-17` | Evaluasi 1 bulan pasca-*handover* (normal tanpa bug/error) + Termin 3 (25%) | **Direncanakan** | Manajemen & QA | Setelah pelunasan 100%, *source code* diserahkan sesuai kontrak |
| `T4-18` | Masa *Flexible Time* (2 bulan) untuk penyesuaian & revisi lapangan | **Direncanakan** | Tripbone & Caspla | Menampung masukan, perubahan alur, atau tambahan ringan dari tim Caspla |
| `T4-19` | Layanan *Maintenance* gratis selama 6 bulan sejak *handover* | **Direncanakan** | Tripbone.com | Pengecekan rutin server VPS/MySQL dan perbaikan jika ada kendala |

---

## Ringkasan Cepat untuk Papan Tugas (*Kanban / Checklist*)

### Sedang Dikerjakan Saat Ini
- [ ] `T1-04` Penyiapan Server VPS Produksi (Gratis Tahun Pertama)
- [ ] `T1-05` Pembuatan & migrasi Database ke **MySQL** di VPS
- [ ] `T1-06` Penyesuaian sistem *Backend* agar terhubung penuh ke MySQL
- [ ] `T2-04` Input daftar produk, isi paket & harga asli Caspla Bali Group
- [ ] `T2-09` Input data seluruh agen aktif & kontrak harga resmi Caspla
- [ ] `T2-15` Uji coba alur reservasi bersama tim Reservasi Caspla
- [ ] `T2-22` Uji coba gelang fisik & alat pembaca NFC langsung di Sanur & Nusa Penida
- [ ] `T3-09` Uji coba cetak struk kasir & printer thermal
- [ ] `T3-10` Simulasi jam sibuk kasir (Top-Up → Belanja POS → Scan Redeem)
- [ ] `T4-09` Penyesuaian daftar akun akunting (COA) bersama tim Finance Caspla
- [ ] `T4-10` Uji cocok laporan sistem vs pembukuan manual/Excel Caspla
- [ ] `T4-13` Finalisasi proposal & perjanjian kontrak (Termin 1 — 50%)

### Direncanakan Selanjutnya
- [ ] `T1-07` Pengaturan *backup* data harian otomatis di VPS MySQL
- [ ] `T1-08` Kick-Off Meeting & penandatanganan kontrak
- [ ] `T1-12` Pembuatan akun login seluruh staf Caspla Bali Group
- [ ] `T2-10` Sosialisasi akses login untuk agen-agen utama
- [ ] `T2-16` Penghubungan Email & WhatsApp resmi Caspla
- [ ] `T2-23` Registrasi seluruh stok gelang fisik milik Caspla ke dalam sistem
- [ ] `T2-24` Pelatihan petugas lapangan (Boat, Watersport, Tour & F&B)
- [ ] `T3-11` Pelatihan tim Kasir Konter & F&B
- [ ] `T3-12` Pencocokan laporan tutup kas harian kasir dengan keuangan
- [ ] `T4-11` Pengisian saldo awal (*Opening Balance*)
- [ ] `T4-12` Pelatihan tim Akunting & panduan tutup buku bulanan
- [ ] `T4-14` Uji coba menyeluruh lintas divisi (*Full End-to-End Test*)
- [ ] `T4-15` Program pelatihan (*Training*) 2 bulan + Buku Panduan
- [ ] `T4-16` Serah Terima Resmi (*Handover* & BAST) + Termin 2 (25%)
- [ ] `T4-17` Evaluasi 1 bulan pasca-*handover* + Termin 3 (25%) & Serah Terima *Source Code*
- [ ] `T4-18` Masa *Flexible Time* 2 bulan (penyesuaian & revisi lapangan)
- [ ] `T4-19` Layanan *Maintenance* gratis 6 bulan sejak *handover*
