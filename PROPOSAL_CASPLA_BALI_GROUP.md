# PROPOSAL PENAWARAN & PERJANJIAN KERJA SAMA
## Pengembangan & Implementasi Sistem Operasional Terpadu, NFC Cashless Wristband, POS, dan Akuntansi

---

| Informasi Dokumen | Keterangan |
| :--- | :--- |
| **Nomor Dokumen** | `PROP/TB-CBG/2026/001` |
| **Tanggal** | 17 Desember 2026 |
| **Dari (Penyedia)** | **Tripbone.com** |
| **Kepada (Klien)** | **Caspla Bali Group** |
| **Perihal** | Penawaran Sistem Manajemen Operasional, Booking, NFC Wristband, POS & Akuntansi Terpadu |
| **Masa Berlaku Penawaran** | 30 Hari Kalender sejak tanggal diterbitkan |

---

## 1. Ringkasan Eksekutif

**Caspla Bali Group** mengelola ekosistem operasional pariwisata multi-divisi yang dinamis—meliputi paket wisata terpadu, transportasi fastboat (Bali – Nusa Penida), tur darat, watersport, hingga layanan restoran & beach club (F&B). Kompleksitas transaksi lintas divisi, koordinasi agen/OTA, kontrol penukaran aktivitas di lapangan, serta rekonsiliasi keuangan harian membutuhkan satu sistem terpusat yang cepat, akurat, dan bebas kebocoran (*leakage*).

**Tripbone.com** menawarkan solusi aplikasi terpadu (**Caspla Operations & Finance Platform**) yang dirancang khusus untuk menyatukan seluruh alur kerja operasional dan keuangan Caspla Bali Group—mulai dari pemesanan (*booking*), penulisan & pemindaian gelang pintar NFC (*cashless wristband*), transaksi *Point of Sales* (POS) di lapangan, manajemen agen & komisi, hingga pembukuan akuntansi *double-entry* secara otomatis dan *real-time*.

### Manfaat Utama bagi Caspla Bali Group
- **Kontrol Lapangan Anti-Bocor:** Setiap aktivitas (Boat, Tour, Watersport, F&B) diverifikasi menggunakan gelang NFC dengan pencatatan scan otomatis dan pembatasan akses per divisi.
- **Akuntansi Akurat & Transparan:** Harga paket dicatat secara utuh sebagai *bundled package revenue* tanpa pencatatan ganda per item, dan *top-up* gelang dicatat sebagai Deposit/Liabilitas hingga benar-benar dibelanjakan di POS.
- **Satu Sumber Data (*Single Source of Truth*):** Booking, transaksi POS, saldo deposit gelang, komisi agen, hingga laporan laba rugi terhubung otomatis dalam satu database cloud *real-time*.
- **Siap Digunakan di Semua Perangkat (PWA):** Dapat dijalankan di komputer kantor, tablet kasir/konter, maupun smartphone petugas lapangan.

---

## 2. Ruang Lingkup Sistem & Penjelasan Modul

Sistem ini dirancang dengan bahasa dan alur kerja yang sederhana agar langsung mudah dipahami oleh manajemen maupun staf operasional harian. Berikut penjelasan masing-masing modul utama:

### 1. Modul Reservasi (*Booking & Katalog Produk/Paket*)
- **Fungsi Utama:** Pusat pencatatan semua pemesanan tamu—baik tamu langsung (*Direct / Walk-In*), tamu dari *Travel Agent*, maupun impor dari OTA.
- **Cara Kerja di Lapangan:** Staf reservasi cukup memilih paket atau produk (Paket Wisata, Tour, Boat, Watersport, atau F&B), mengisi data tamu dan jadwal keberangkatan, lalu sistem otomatis mengatur kapasitas harian dan menyiapkan data tamu untuk dipasangkan ke gelang NFC.
- **Keunggulan Paket Terpadu:** Saat membuat Paket (misalnya Paket Nusa Penida + Jetski + Boat + Makan Siang seharga Rp 1.000.000), staf cukup memilih item apa saja yang termasuk di dalam paket tanpa perlu memecah harga per item.

### 2. Modul Wristband (*Gelang Pintar NFC & Band Scanner*)
- **Fungsi Utama:** Pengganti tiket kertas dan voucher fisik, sekaligus dompet poin digital (*cashless*) bagi setiap tamu selama beraktivitas.
- **Cara Kerja di Lapangan:** Saat tamu *check-in*, staf menuliskan data booking ke gelang NFC (*Write Band*). Ketika tamu naik fastboat, main watersport, ikut tour, atau makan siang, petugas masing-masing divisi cukup menempelkan gelang ke HP/scanner (*Scan & Redeem*).
- **Manfaat Bisnis:** Mencegah kebocoran dan duplikasi pemakaian layanan—setiap item paket hanya bisa ditukar sesuai hak tamu, dan seluruh riwayat scan tercatat rapi per hari maupun per bulan, termasuk kontrol stok gelang keluar/kembali (*return & clean*).

### 3. Modul Agen (*Direktori Partner, Tarif & Payout*)
- **Fungsi Utama:** Mengelola kerja sama dengan seluruh *Travel Agent*, hotel, dan OTA secara rapi tanpa perlu rekap manual di Excel.
- **Cara Kerja di Lapangan:** Manajemen dapat mengatur skema harga khusus per agen (*Published Rate + Komisi* atau *Net Rate*), melihat daftar booking milik masing-masing agen, serta memantau total komisi yang harus dibayarkan (*Payout*).
- **Akses Mandiri Agen:** Agen yang diberikan akun login hanya dapat melihat data booking, tagihan/invoice, dan status pencairan komisi milik mereka sendiri.

### 4. Modul POS (*Point of Sales, Restoran F&B & Transactions*)
- **Fungsi Utama:** Kasir digital cepat untuk penjualan tambahan (*add-on*) di lokasi—seperti makanan & minuman di restoran/beach club, tambahan watersport, maupun layanan konter lainnya—serta pencatatan *top-up* poin gelang tamu.
- **Cara Kerja di Lapangan:** Tamu yang ingin membeli tambahan cukup *top-up* saldo poin di konter (tunai/QRIS/kartu), lalu bertransaksi cepat di kasir POS atau restoran menggunakan gelang NFC.
- **Menu Transactions Terpadu:** Seluruh riwayat **Booking**, **Pembelian POS**, dan **Top-Up Gelang** dikumpulkan dalam satu halaman yang mudah dicari, difilter per tanggal/status, dilihat detail struknya, dan diekspor ke Excel/CSV—dengan pemisahan tegas antara **Pendapatan (Booking + POS)** dan **Deposit Gelang (Top-Up)**.

### 5. Modul Akunting (*Pembukuan & Laporan Keuangan Otomatis*)
- **Fungsi Utama:** Mengubah seluruh aktivitas operasional (booking, invoice agen, transaksi POS, hingga *top-up* gelang) menjadi pembukuan akuntansi resmi (*double-entry*) secara otomatis.
- **Cakupan Modul:** Dashboard Keuangan, Buku Besar (*General Ledger*), Kas & Bank, Piutang & Invoice (*Sales/AR*), Utang (*Purchases/AP*), Inventaris, Aset Tetap, Pajak, Anggaran (*Budget*), serta Laporan Laba Rugi dan Neraca.
- **Akurasi Akuntansi:**
  - Paket wisata dicatat satu kali sebesar harga paket utuh tanpa pencatatan ganda per item saat tamu melakukan redeem di lapangan.
  - *Top-up* gelang dicatat sebagai **Deposit/Liabilitas Tamu** (bukan langsung dianggap omzet), dan baru diakui sebagai pendapatan ketika tamu benar-benar membelanjakan poinnya di POS.

### 6. Modul Pendukung (*Overview, Hak Akses & Cloud PWA*)
- **Executive Overview:** Layar ringkasan performa harian & bulanan bagi pemilik/manajemen untuk memantau omzet, jumlah tamu, dan transaksi aktif secara *real-time*.
- **User & Role Management (10 Peran):** Pembagian akses yang jelas dan aman sesuai tugas masing-masing staf (**Super Admin, Manager, Reservation, Boat, Watersport, F&B, Tour, Accounting, Counter, Agent**, serta portal **Customer**), lengkap dengan audit log aktivitas.
- **Berbasis Cloud & PWA:** Data tersimpan aman di database cloud *real-time* (Cloudflare D1 / Firestore) dan aplikasi dapat dibuka lancar dari komputer kantor, tablet kasir, maupun smartphone petugas lapangan.

---

## 3. Penawaran Harga & Skema Pembayaran

### Rincian Alokasi Nilai Investasi

| No | Komponen Biaya | Keterangan Singkat | Nominal (IDR) |
| :-: | :--- | :--- | ---: |
| 1 | **Pengembangan & Integrasi Software Inti** | Pembangunan & integrasi seluruh modul sesuai proposal (Reservasi, Wristband NFC, Agen, POS & Transactions, Akunting, User & Role Management) | Rp 105.000.000 |
| 2 | **Setup Produksi & Gratis VPS Tahun Pertama** | Konfigurasi server produksi, database cloud *real-time*, keamanan SSL, optimasi PWA, dan biaya VPS tahun pertama | Rp 12.000.000 |
| 3 | **Implementasi Awal & Training Tim (2 Bulan)** | Pengaturan data master, konfigurasi 10 role, pelatihan staf lintas divisi selama 2 bulan, dan panduan penggunaan (*user guide*) | Rp 15.000.000 |
| 4 | **Penyempurnaan *Bug/Error* & Gratis *Maintenance* (6 Bulan)** | Pendampingan stabilisasi, perbaikan *bug/error* pasca-*handover*, dan pemeliharaan sistem selama 6 bulan sejak *handover* | Rp 18.000.000 |
| | **Subtotal Nilai Kontrak Normal** | | **Rp 150.000.000** |
| | **Diskon Khusus Kemitraan (25%)** | Potongan harga khusus untuk Caspla Bali Group | **(Rp 37.500.000)** |
| | **Total Nilai Kontrak (Nett)** | | **Rp 112.500.000** |

> *Terbilang: Seratus Dua Belas Juta Lima Ratus Ribu Rupiah.*

### Scope of Service Inclusion & Exclusion

#### Harga Sudah Termasuk (*Included*):
1. **Pengembangan Software Lengkap sesuai Proposal:** Seluruh modul operasional, kasir POS, gelang NFC, manajemen agen, hingga akuntansi *double-entry*.
2. **Gratis Biaya VPS Tahun Pertama:** Termasuk konfigurasi server produksi, SSL/keamanan, dan deployment aplikasi selama 12 bulan pertama.
3. **Gratis Biaya *Maintenance* selama 6 (Enam) Bulan sejak *Handover*:** Pemantauan stabilitas sistem, pengecekan berkala, dan dukungan teknis operasional harian selama 6 bulan pasca-serah terima.
4. **Biaya *Training* Tim selama 2 (Dua) Bulan:** Pelatihan penggunaan bagi tim reservasi, lapangan/scanner, kasir POS/F&B, akunting, dan manajemen, disertai panduan ringkas operasional.
5. **Penyempurnaan & Perbaikan *Bug / Error* Setelah *Handover*:** Penanganan dan perbaikan kendala teknis maupun *bug* pada fitur dalam ruang lingkup kontrak tanpa biaya tambahan.
6. **Pengaturan Awal Sistem (*Initial Setup*):** Konfigurasi awal struktur hak akses (10 role), bantuan input awal data master (produk, paket, agen), serta pengaturan awal bagan akun akunting.
7. **Penyerahan *Source Code* & Akses Penuh:** Setelah pelunasan pembayaran 100% sesuai ketentuan Pasal 5.

#### Harga Tidak Termasuk (*Excluded*):
1. **Biaya VPS / Server setelah Tahun Pertama:** Perpanjangan server VPS & hosting tahun ke-2 dan seterusnya menjadi tanggung jawab Caspla Bali Group sesuai biaya aktual penyedia.
2. **Biaya *Maintenance* & *Update* setelah 6 (Enam) Bulan pasca-*Handover*:** Pemeliharaan rutin dan pembaruan sistem setelah bulan ke-6 dapat dilanjutkan melalui perjanjian *maintenance* terpisah.
3. **Biaya Penambahan Fitur Baru di Luar Kontrak:** Pengembangan modul baru atau perubahan skala besar di luar ruang lingkup proposal ini akan dihitung terpisah (*Change Request*).
4. **Biaya Layanan Pihak Ketiga (*Third-Party & Usage Costs*):** Biaya tambahan yang mungkin timbul saat sistem berjalan, seperti kredit AI (*AI credits*), biaya *API key* pihak ketiga (WhatsApp Business API, email transaksional berbayar, biaya *payment gateway*, integrasi API OTA berbayar), serta biaya pembelian/perpanjangan domain.
5. **Pengadaan Perangkat Keras (*Hardware*) Lapangan:** Pembelian fisik gelang NFC, alat *NFC reader/writer*, smartphone/tablet petugas lapangan, komputer kasir, printer struk thermal, serta jaringan internet lokasi.
6. **Pajak (PPN/PPh):** Nilai penawaran di atas belum termasuk pajak (jika ada, disesuaikan berdasarkan kesepakatan administrasi Para Pihak).

### Skema Pembayaran (*Payment Terms*)

| Termin | Persentase | Nominal (IDR) | Waktu & Syarat Pembayaran |
| :--- | :---: | ---: | :--- |
| **Termin 1 (DP)** | **50%** | **Rp 56.250.000** | *Initial starting*, dibayarkan saat penandatanganan perjanjian kontrak. |
| **Termin 2 (Handover)** | **25%** | **Rp 28.125.000** | Dibayarkan pada saat serah terima sistem (*handover*) dan akses penuh kepada Caspla Bali Group. |
| **Termin 3 (Pelunasan)** | **25%** | **Rp 28.125.000** | Dibayarkan **1 (satu) bulan setelah *handover***, setelah sistem berjalan normal tanpa *bug* dan *error*. |
| **Total** | **100%** | **Rp 112.500.000** | |

---

## 4. Project Timeline (4 Bulan Implementasi Inti + 2 Bulan Flexible Time)

Pelaksanaan proyek dirancang bertahap selama **4 (empat) bulan** mengikuti urutan alur operasional di lapangan (**Reservasi → Wristband → Agen → POS → Akunting**), ditambah **2 (dua) bulan *Flexible Time*** untuk mengakomodasi perubahan, penambahan kebutuhan, serta revisi dari tim Caspla Bali Group.

### Ringkasan Jadwal Pelaksanaan

| Periode | Fase & Modul Fokus | Aktivitas Utama & Output (*Deliverables*) |
| :--- | :--- | :--- |
| **Bulan 1**<br>*(Minggu 1 – 4)* | **Fase 1: Reservasi**<br>*(Kick-Off & Termin 1)* | • Penandatanganan kontrak, *kick-off*, dan pengaturan akun & hak akses (*User & Role Management*).<br>• Input & penyusunan katalog produk lintas divisi (**Package, Tour, Boat, Watersport, F&B**).<br>• Implementasi **Modul Reservasi**: input booking (Direct/Walk-In/OTA), kalender keberangkatan, kapasitas harian, dan pelatihan tim reservasi. |
| **Bulan 2**<br>*(Minggu 5 – 8)* | **Fase 2: Wristband**<br>*(NFC Ecosystem)* | • Registrasi stok gelang fisik NFC dan konfigurasi *Write Band / Pairing* dari data booking.<br>• Implementasi **Band Scanner & Mobile Reader** untuk penukaran (*redeem*) di titik Boat, Tour, Watersport, dan F&B.<br>• Pengujian lapangan alur *check-in → scan redeem → return & clean* beserta pelatihan petugas lapangan. |
| **Bulan 3**<br>*(Minggu 9 – 12)* | **Fase 3: Agen & POS**<br>*(Minggu 9–10: Agen)*<br>*(Minggu 11–12: POS)* | • **Modul Agen (M9–M10):** Pengaturan direktori agen/OTA, kontrak harga (*Published/Net Rate*), komisi otomatis, portal login agen, dan alur pencairan (*Payout*).<br>• **Modul POS & Transactions (M11–M12):** Implementasi kasir POS konter & Restoran F&B, *top-up* poin gelang, rekap **Transactions** terpadu, serta pelatihan tim kasir & F&B. |
| **Bulan 4**<br>*(Minggu 13 – 16)* | **Fase 4: Akunting, UAT & Handover**<br>*(Termin 2)* | • **Modul Akunting (M13–M14):** Pengaturan bagan akun (*Chart of Accounts*), otomasi jurnal *double-entry* (Booking Paket, Invoice/AR, AP, Deposit Gelang NFC, dan Pendapatan POS), serta laporan Laba Rugi & Neraca.<br>• **UAT & Handover (M15–M16):** Pengujian menyeluruh lintas divisi (*end-to-end*), pelatihan tim akunting & manajemen, *Go-Live* penuh, dan **Serah Terima Resmi (*Handover*)**. |
| **Bulan 5 – Bulan 6**<br>*(2 Bulan)* | **Flexible Time**<br>*(Revisi, Penyesuaian & Stabilisasi — Termin 3)* | • **Waktu fleksibel 2 bulan** untuk mengakomodasi penyesuaian alur operasional nyata di lapangan, revisi tampilan/laporan, serta penambahan fitur minor yang dibutuhkan perusahaan.<br>• Pemantauan performa dan perbaikan *bug/error* tanpa biaya tambahan.<br>• **Bulan 5 (1 bulan pasca-handover):** Evaluasi stabilitas sistem dan pelunasan **Termin 3 (25%)** setelah sistem berjalan normal tanpa *bug* dan *error*. |

### Peta Alur Implementasi (6 Bulan Total)

```text
Bulan 1          Bulan 2          Bulan 3                Bulan 4               Bulan 5 – Bulan 6
[  RESERVASI  ]─▶[  WRISTBAND  ]─▶[ AGEN ]─▶[   POS   ]─▶[ AKUNTING & UAT ]───▶[  2 BULAN FLEXIBLE TIME  ]
 ▲                                                                          ▲   ▲
 Termin 1 (50%)                                                  Handover ──┘   └── Evaluasi 1 Bulan
 Tanda Tangan Kontrak                                            Termin 2 (25%)     Termin 3 (25%)
```

> **Catatan Fleksibilitas Jadwal:** Timeline di atas bersifat dinamis dan **dapat dipercepat** apabila kesiapan data master, umpan balik, serta pengujian dari tim Caspla Bali Group berjalan lebih cepat dari jadwal. Sebaliknya, jadwal juga **dapat diperpanjang** berdasarkan kesepakatan bersama apabila terdapat banyak perubahan alur kerja di lapangan, penyesuaian operasional, atau masukan tambahan dari pihak Caspla Bali Group.

---

# PERJANJIAN KERJA SAMA PENGEMBANGAN & IMPLEMENTASI SISTEM APLIKASI

Pada hari ini, __________, tanggal ____ bulan ______________ tahun 2026, telah dibuat dan ditandatangani Perjanjian Kerja Sama ("**Perjanjian**") oleh dan antara:

1. **Tripbone.com**
   Diwakili oleh: ____________________________
   Jabatan: ____________________________
   Alamat: ____________________________
   Selanjutnya disebut sebagai **"PIHAK PERTAMA" (Penyedia)**.

2. **Caspla Bali Group**
   Diwakili oleh: ____________________________
   Jabatan: ____________________________
   Alamat: ____________________________
   Selanjutnya disebut sebagai **"PIHAK KEDUA" (Klien)**.

PIHAK PERTAMA dan PIHAK KEDUA secara bersama-sama disebut sebagai **"Para Pihak"** dan masing-masing disebut **"Pihak"**. Para Pihak dengan ini sepakat untuk mengikatkan diri dalam Perjanjian ini dengan ketentuan sebagai berikut:

---

### Pasal 1 — Ruang Lingkup Pekerjaan
1. PIHAK PERTAMA berkewajiban menyiapkan, mengimplementasikan, melakukan serah terima (*handover*), serta memberikan pendampingan stabilisasi atas sistem aplikasi terpadu **Caspla Operations & Finance Platform** sesuai modul dan ketentuan *Scope of Service Inclusion & Exclusion* yang tercantum dalam Proposal Penawaran di atas.
2. Pekerjaan mencakup pengembangan software sesuai proposal, **gratis biaya VPS tahun pertama**, konfigurasi awal sistem produksi & hak akses (*Role Management*), **pelatihan (*training*) tim selama 2 (dua) bulan**, penyempurnaan *bug/error* pasca-*handover*, serta **gratis *maintenance* selama 6 (enam) bulan sejak tanggal *handover***.

### Pasal 2 — Nilai Kontrak & Tata Cara Pembayaran
1. Nilai total kontrak yang disepakati Para Pihak adalah sebesar **Rp 150.000.000** dengan potongan harga/diskon sebesar **25% (Rp 37.500.000)**, sehingga total nilai kontrak nett yang wajib dibayarkan PIHAK KEDUA kepada PIHAK PERTAMA adalah sebesar **Rp 112.500.000** (*Seratus Dua Belas Juta Lima Ratus Ribu Rupiah*).
2. Pembayaran dilakukan secara bertahap dalam 3 (tiga) termin sebagai berikut:
   - **Pembayaran 1 (50%) — Rp 56.250.000:** Dibayarkan pada saat penandatanganan Perjanjian ini sebagai pembayaran awal (*initial starting*).
   - **Pembayaran 2 (25%) — Rp 28.125.000:** Dibayarkan pada saat serah terima sistem (*handover*) kepada PIHAK KEDUA yang dibuktikan dengan Berita Acara Serah Terima (BAST).
   - **Pembayaran 3 (25%) — Rp 28.125.000:** Dibayarkan paling lambat 1 (satu) bulan kalender setelah tanggal *handover*, dengan syarat sistem telah berjalan normal tanpa *bug* maupun *error* kritis yang menghambat operasional.
3. Pembayaran dilakukan melalui transfer bank ke rekening resmi PIHAK PERTAMA:
   - Nama Bank: ____________________________
   - Nomor Rekening: ____________________________
   - Atas Nama: ____________________________

### Pasal 3 — Jangka Waktu, Serah Terima (*Handover*), *Flexible Time* & *Maintenance*
1. Pelaksanaan implementasi inti dijadwalkan selama **4 (empat) bulan** secara bertahap sesuai urutan modul (**Reservasi → Wristband → Agen → POS → Akunting**) hingga tahap serah terima (*handover*).
2. Jangka waktu pelaksanaan tersebut **dapat dipercepat** apabila kesiapan data dan proses pengujian dari PIHAK KEDUA berjalan lebih cepat, atau **dapat diperpanjang** berdasarkan kesepakatan tertulis Para Pihak apabila terjadi banyak perubahan kebutuhan di lapangan maupun masukan tambahan dari PIHAK KEDUA.
3. *Handover* dianggap selesai apabila seluruh modul utama telah aktif pada lingkungan produksi, dapat diakses oleh PIHAK KEDUA dengan hak akses penuh Super Admin, dan telah diuji bersama.
4. Setelah *handover*, disediakan masa **Flexible Time selama 2 (dua) bulan** untuk mengakomodasi perubahan penyesuaian operasional, penambahan kebutuhan minor, revisi, serta pelatihan (*training*) lanjutan bagi tim PIHAK KEDUA.
5. Terhitung sejak tanggal *handover*, PIHAK PERTAMA memberikan **gratis *maintenance* selama 6 (enam) bulan** untuk pemeliharaan sistem dan perbaikan *bug/error* pada fitur yang termasuk dalam ruang lingkup Perjanjian. Setelah masa 6 bulan tersebut berakhir, layanan *maintenance* dan *update* bersifat opsional dengan kesepakatan terpisah.
6. Apabila dalam **1 (satu) bulan (30 hari kalender) setelah *handover*** sistem berjalan normal tanpa *bug* maupun *error* kritis yang menghambat operasional, maka PIHAK KEDUA berkewajiban melunasi Pembayaran 3 (25%).

### Pasal 4 — Hak & Kewajiban Para Pihak
1. **PIHAK PERTAMA** berkewajiban menyelesaikan pekerjaan secara profesional, menjaga keamanan akses selama implementasi, serta merespons laporan kendala teknis secara cepat selama masa stabilisasi.
2. **PIHAK KEDUA** berkewajiban menyediakan data pendukung yang diperlukan (daftar produk, harga, pengguna, serta informasi operasional terkait), melakukan pengujian bersama (*UAT*), serta melakukan pembayaran tepat waktu sesuai Pasal 2.

### Pasal 5 — Kepemilikan Data, Sistem & Hak Atas *Source Code*
1. **Kepemilikan Data:** Seluruh data operasional, data tamu, data produk, data agen, riwayat transaksi, dan data keuangan yang tercatat di dalam sistem sepenuhnya merupakan milik **PIHAK KEDUA** sejak awal penggunaan.
2. **Kepemilikan Sebelum Pelunasan:** Selama seluruh kewajiban pembayaran pada Pasal 2 belum dilunasi 100% (Termin 1, Termin 2, dan Termin 3), seluruh hak kepemilikan atas sistem aplikasi dan *source code* tetap berada pada **PIHAK PERTAMA**.
3. **Penyerahan *Source Code* & Hak Penggunaan Penuh:** Setelah pelunasan seluruh nilai kontrak (100%), **PIHAK PERTAMA** menyerahkan salinan lengkap *source code* aplikasi **Caspla Operations & Finance Platform** beserta akses penuh repositori dan lingkungan produksi kepada **PIHAK KEDUA**. PIHAK KEDUA memperoleh hak penuh secara permanen (*perpetual*) untuk menggunakan, mengelola, memodifikasi, dan mengembangkan sistem tersebut bagi seluruh kebutuhan operasional internal **Caspla Bali Group**.
4. **Komponen Dasar & Hak Kekayaan Intelektual PIHAK PERTAMA:** Arsitektur inti, *framework*, pustaka umum (*reusable modules/libraries*), serta komponen pihak ketiga (*open-source/third-party*) yang telah dikembangkan atau digunakan oleh **PIHAK PERTAMA** tetap menjadi hak kekayaan intelektual PIHAK PERTAMA dan/atau pemilik lisensi aslinya. PIHAK PERTAMA tetap berhak menggunakan arsitektur dan komponen umum tersebut untuk proyek lain tanpa menyertakan data, merek, maupun informasi rahasia milik PIHAK KEDUA.
5. **Larangan Komersialisasi Ulang:** **PIHAK KEDUA** tidak diperkenankan menjual kembali, menyewakan, mendistribusikan, atau melisensikan *source code* maupun sistem aplikasi ini secara komersial kepada pihak ketiga di luar entitas **Caspla Bali Group** tanpa persetujuan tertulis dari **PIHAK PERTAMA**.

### Pasal 6 — Perubahan Ruang Lingkup (*Change Request*)
Penambahan fitur baru, integrasi pihak ketiga tambahan, atau perubahan besar di luar ruang lingkup modul pada Proposal ini akan dibahas secara terpisah dan dituangkan dalam kesepakatan tertulis (biaya dan jadwal tambahan) yang disetujui Para Pihak.

### Pasal 7 — Kerahasiaan (*Confidentiality*)
Para Pihak sepakat menjaga kerahasiaan seluruh data bisnis, informasi keuangan, kredensial sistem, serta dokumen teknis yang diperoleh selama dan setelah pelaksanaan Perjanjian ini, dan tidak akan mengungkapkannya kepada pihak ketiga tanpa persetujuan tertulis dari Pihak lainnya.

### Pasal 8 — Penyelesaian Perselisihan
Apabila terjadi perbedaan pendapat atau perselisihan dalam pelaksanaan Perjanjian ini, Para Pihak sepakat menyelesaikannya terlebih dahulu secara musyawarah untuk mufakat. Apabila musyawarah tidak mencapai kesepakatan, maka penyelesaian dilakukan sesuai hukum yang berlaku di Republik Indonesia.

---

Demikian Perjanjian ini dibuat dalam 2 (dua) rangkap asli yang masing-masing mempunyai kekuatan hukum yang sama, serta ditandatangani oleh Para Pihak dalam keadaan sadar dan tanpa paksaan dari pihak mana pun.

| **PIHAK PERTAMA** | **PIHAK KEDUA** |
| :---: | :---: |
| **Tripbone.com** | **Caspla Bali Group** |
| <br><br><br><br> | <br><br><br><br> |
| **( ________________________ )** | **( ________________________ )** |
| Jabatan: ____________________ | Jabatan: ____________________ |
| Tanggal: ____________________ | Tanggal: ____________________ |
