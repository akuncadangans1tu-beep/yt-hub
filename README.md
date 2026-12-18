# YT HUB

Website downloader video dan audio berbasis **[yt-dlp](https://github.com/yt-dlp/yt-dlp)**, dengan dua engine:

- **Lokal · Python** — React memanggil API same-origin, Node menjalankan worker Python, dan yt-dlp menulis file ke folder `downloads/`.
- **Browser · WebAssembly** — yt-dlp dijalankan oleh Pyodide di dalam module worker browser. Wheel yt-dlp dan FFmpeg core disajikan dari aset lokal project; core dan package native Pyodide dimuat dari CDN resmi upstream.

Mode lokal menjadi default untuk development karena tidak bergantung pada JSPI atau CORS proxy. Static build untuk GitHub Pages otomatis menggunakan mode WASM.

## Fitur

- Tempel URL dan ambil metadata serta daftar format.
- Pilih video atau audio, kualitas, dan format audio.
- Progres unduhan, kecepatan, perkiraan waktu, dan tombol batal.
- File hasil unduhan siap disimpan.
- Riwayat dan pengaturan disimpan di `localStorage` browser.
- Metadata yang dikirim ke UI tidak menyertakan URL stream mentah.
- Antarmuka responsif berbahasa Indonesia.

## Prasyarat

- Node.js **22.12+** untuk server dan build project ini.
- Python **3.11+** untuk mode lokal.
- Browser dengan JSPI dan akses internet ke CDN resmi Pyodide serta PyPI diperlukan untuk mode WASM. Package `yt-dlp-wasm` merekomendasikan Chrome 137+, Firefox 153+, atau Safari 27+. Gunakan mode Lokal · Python jika CDN tidak dapat diakses.

> Package `@project516/yt-dlp-wasm` mencantumkan Node 25+ untuk API Node/CLI-nya. Browser mode tetap dapat di-build dan disajikan dari Node 22.12+; gunakan Node 25+ jika Anda juga memakai API Node package tersebut.

## Quick start

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm install
npm run dev
```

Buka `http://localhost:5173`. Script dev otomatis menyalin wheel yt-dlp dan FFmpeg core ke `public/runtime/` sebelum Vite dimulai. Core/package Pyodide default-nya diambil dari CDN resmi upstream. Launcher `scripts/serve.mjs` memakai system CA Node ketika flag `--use-system-ca` didukung, tanpa menonaktifkan verifikasi TLS.

Jika npm Anda memakai `engine-strict=true`, gunakan Node 25+ atau `npm install --engine-strict=false` untuk browser mode.

### Production build

```bash
npm run build
PORT=3000 npm start
```

`npm start` menyajikan `dist/` dan API lokal pada port `3000`. Mode lokal membutuhkan server Node serta Python environment.

### GitHub Pages

GitHub Pages hanya dapat menyajikan file statis. Workflow **`.github/workflows/pages.yml`** menyiapkan static build dengan mode WASM dan base path repository ini:

```bash
VITE_BASE_PATH=/yt-hub/ VITE_STATIC_MODE=true npm run build
```

Untuk deploy:

1. Pastikan workflow ada di branch `main`.
2. Buka **Settings → Pages → Build and deployment → Source → GitHub Actions**.
3. Push ke `main` atau jalankan workflow secara manual melalui **Actions → Deploy YT HUB to GitHub Pages**.
4. Buka URL Pages repository, biasanya `https://<username>.github.io/yt-hub/`.

`VITE_BASE_PATH` harus disesuaikan jika repository diganti nama atau menggunakan custom domain/root path. Static build tidak memanggil API Python dan tidak menggunakan `/relay`; gunakan proxy HTTPS milik Anda melalui pengaturan UI, atau build dengan `VITE_CORS_PROXY=https://proxy.milikmu.com` jika Anda ingin proxy default. Browser tetap memerlukan JSPI, akses ke CDN Pyodide/PyPI, dan beberapa situs tetap memerlukan CORS proxy.

## Arsitektur

```text
React UI
  ├─ Mode lokal
  │    └─ /api/info, /api/download
  │         └─ Node server
  │              └─ backend/worker.py
  │                   └─ yt-dlp → downloads/<job-id>/
  │
  └─ Mode WASM
       └─ module worker
            └─ Pyodide / WebAssembly
                 ├─ core + package native (CDN resmi upstream)
                 ├─ yt-dlp wheel + FFmpeg core (aset lokal)
                 └─ opsional: /relay → Node fetch (target divalidasi)
```

### Endpoint lokal

| Endpoint | Fungsi |
| --- | --- |
| `GET /api/health` | Cek Python, versi yt-dlp, dan relay |
| `POST /relay` / `GET /relay` | Relay same-origin untuk request WASM |
| `POST /api/info` | Ekstrak metadata satu video |
| `POST /api/download` | Download dan stream event NDJSON |
| `POST /api/cancel` | Hentikan job yang aktif |
| `GET /api/files/:jobId/*` | Unduh file dari job tertentu |

Setiap job memakai UUID dan folder output terpisah. Path file divalidasi agar tidak keluar dari folder job.

## Pengaturan mode WASM

1. Buka **Pengaturan → Browser · WebAssembly**.
2. Pastikan browser mendukung JSPI.
3. Secara default, gunakan **`/relay`** saat website dijalankan oleh server Node project ini. Relay memakai URL same-origin, mengikuti redirect secara manual, dan memblokir target privat/loopback secara default. Anda juga dapat mengosongkannya untuk mencoba koneksi langsung atau mengisi URL proxy HTTPS milik Anda sendiri.

**Penting:** browser tidak dapat membaca response lintas-origin dari sebagian besar situs. Mode WASM tanpa proxy mungkin gagal pada situs tertentu. Project ini tidak memakai proxy pihak ketiga atau key bersama. Untuk hosting statis murni, `/relay` tidak tersedia; gunakan proxy yang Anda kelola dan percayai. Operator proxy dapat melihat traffic yang dilewatkan.

Pada first load, core dan package native Pyodide diambil dari CDN resmi upstream, sedangkan micropip dapat mengambil dependensi Python yang dipin package dari PyPI. Wheel yt-dlp dan FFmpeg core tetap disajikan secara lokal. Jika CDN atau PyPI tidak dapat diakses, gunakan **Lokal · Python**; jangan menganggap npm `pyodide` saja sebagai distribusi self-hosted yang lengkap.

Alur WASM menerapkan perlindungan memori berikut:

- Hanya satu file media final yang dipertahankan oleh UI; file stream antara tidak dibuatkan object URL terpisah.
- Pada browser secure context yang mendukung **File System Access API**, tombol **Simpan file** menulis buffer ke lokasi pilihan pengguna dalam potongan 4 MB, tanpa membuat Blob berukuran penuh. Browser lain memakai object URL sebagai fallback; jika picker diblokir oleh embedded preview, object URL dibuat hanya saat fallback diperlukan.
- Sesi Pyodide/FFmpeg worker dilepaskan setelah setiap ekspor, termasuk saat error atau pembatalan, agar memori tidak menumpuk antar-unduhan.
- Batas keamanan progres WASM adalah **256 MB**. Perkiraan ukuran dari metadata juga diperiksa sebelum unduhan. Di development, file besar atau kelebihan batas dapat dialihkan otomatis ke **Lokal · Python** bila API lokal sehat. GitHub Pages tidak memiliki API Python; pilih kualitas lebih kecil atau jalankan versi server lokal untuk fallback tersebut.

Batas ini adalah proteksi, bukan jaminan bahwa setiap file di bawahnya muat di semua perangkat. Ekspor WASM/JSPI tetap perlu diuji pada browser target dan koneksi sumber media yang sebenarnya.

## Setup manual runtime WASM

```bash
npm run vendor
```

Script ini menyalin:

- wheel yt-dlp → `public/runtime/yt-dlp/`
- FFmpeg core → `public/runtime/ffmpeg/`

Secara default, core dan package Pyodide dimuat dari CDN resmi. Untuk self-hosting, sediakan distribusi Pyodide **lengkap** versi `314.0.8` (termasuk `micropip`, `pycryptodome`, `brotli`, dan `certifi`) di `public/runtime/pyodide/`, lalu build dengan:

```bash
VITE_PYODIDE_INDEX_URL=/yt-hub/runtime/pyodide/ VITE_BASE_PATH=/yt-hub/ VITE_STATIC_MODE=true npm run build
```

Override juga dapat berupa path same-origin seperti `/runtime/pyodide/` (atau `/yt-hub/runtime/pyodide/` untuk base path Pages). Saat build, override yang memakai `localhost`, `127.0.0.1`, `::1`, atau `0.0.0.0` dikompilasi menjadi path same-origin sesuai `VITE_BASE_PATH`, sehingga preview tidak perlu mengakses loopback perangkat builder. URL CDN eksternal tetap dipertahankan.

Jangan hanya menyalin isi npm package `pyodide`: package tersebut tidak memuat wheel package native. Folder `public/runtime/`, `dist/`, `node_modules/`, `.venv/`, dan `downloads/` diabaikan Git.

## Keamanan dan penggunaan

- Server development diikat ke `0.0.0.0` agar live preview Arena dapat mengaksesnya. Jangan mengekspos server ini ke internet publik tanpa autentikasi, rate limiting, dan review keamanan tambahan.
- API dan relay memvalidasi target awal serta memblokir alamat privat/loopback secara default. `ALLOW_PRIVATE_TARGETS=1` hanya untuk testing media lokal; jangan diaktifkan pada deployment publik. Relay juga hanya menerima browser same-origin dan tidak mengikuti redirect upstream secara otomatis.
- `RELAY_ACCESS_KEY` dapat diatur untuk mewajibkan key pada relay. Key disimpan di `localStorage` browser; untuk `/relay`, key dikirim ke server workspace lokal. Jangan membagikan key.
- Hanya unduh konten yang Anda miliki haknya atau yang diizinkan oleh pemilik/lisensinya. DRM dan konten privat tidak dirancang untuk di-bypass.

## Struktur project

```text
.github/workflows/pages.yml  Deployment GitHub Pages
backend/worker.py            Worker yt-dlp dan event JSON
server/index.mjs             API, relay, static server, dan Vite middleware
server/network.mjs           Validasi target dan proteksi alamat privat
src/App.jsx                  Alur downloader dan pengaturan
src/lib/wasm.js              Sesi Pyodide/WASM
src/lib/save.js              Penyimpanan bertahap ke File System Access API
scripts/vendor.mjs           Penyalin aset runtime
```

## Verifikasi

```bash
npm run build
VITE_BASE_PATH=/yt-hub/ VITE_STATIC_MODE=true npm run build
npm audit
.venv/bin/python -m py_compile backend/worker.py
```

## Lisensi dependensi

Mode WASM menggunakan `@project516/yt-dlp-wasm` dan dependensinya. Periksa lisensi package sebelum redistribusi; package tersebut mencantumkan `AGPL-3.0-or-later AND Unlicense`. yt-dlp upstream berlisensi Unlicense. Lihat `THIRD_PARTY_NOTICES.md`.
