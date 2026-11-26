# Design Direction: Blackbox QA Workbench

**Dial:** ENERGY 1 / RHYTHM 2 / MOTION 1
**Design Read:** Precision Blackbox QA Workbench for QA Engineers and Developers, in a Warm Technical Paper and Deep Cobalt visual language with Light/Dark theme parity.

## 1. Identity & Character

Platform ini adalah alat kerja rekayasa QA untuk memeriksa aplikasi web staging secara objektif. Tampilan harus tenang, terstruktur seperti instrumen teknis yang tepercaya, bebas dari hiasan pemasaran generik atau efek neon.

- **Motif identitas:** Garis struktural 1px yang tegas, nomor urutan konfigurasi (`01`, `02`, `03`), dan pemisahan jelas antara data konfigurasi terverifikasi, secret terenkripsi (masked), serta status aksi nyata.
- **Satu focal point per layar:** Setiap halaman menonjolkan satu keputusan utama pengguna, bukan kumpulan kartu metrik yang seragam.

## 2. Color System (2 Core Neutrals + 1 Deliberate Accent)

Semua pasangan warna telah diverifikasi dengan `contrast-check.py` (WCAG AA >= 4.5:1 untuk teks normal, >= 3.0:1 untuk batas komponen non-teks).

### Light Mode (Default)
- Canvas ground (`--bg`): `#F7F6F2` (Warm paper)
- Surface card (`--surface`): `#FFFFFF`
- Inset surface (`--surface-2`): `#EFECE5`
- Primary ink (`--ink`): `#16181D` (16.42:1 on `--bg`, 17.76:1 on `--surface`)
- Muted ink (`--ink-muted`): `#525866` (6.59:1 on `--bg`)
- Component border (`--border-strong`): `#7D7A70` (4.29:1 non-text border on `#FFFFFF`)
- Hairline divider (`--border`): `#DEDAD0`
- Accent (`--accent`): `#1E40AF` (Deep Cobalt; teks `#FFFFFF` = 8.72:1; link `#1D4ED8` di `--bg` = 6.20:1)

### Dark Mode (Theme Toggle)
- Canvas ground (`--bg`): `#121417` (Graphite charcoal)
- Surface card (`--surface`): `#1A1D22`
- Inset surface (`--surface-2`): `#22262D`
- Primary ink (`--ink`): `#F1F3F5` (16.59:1 on `--bg`, 15.19:1 on `--surface`)
- Muted ink (`--ink-muted`): `#A8B0BC` (6.94:1 on `--surface-2`)
- Component border (`--border-strong`): `#6C7380` (3.54:1 non-text border on `#1A1D22`)
- Hairline divider (`--border`): `#2D323B`
- Accent (`--accent`): `#1D4ED8` (untuk tombol solid berteks `#FFFFFF` = 6.70:1) dan `#93C5FD` (untuk link/teks aksen = 9.37:1 on `--surface`)

### Semantic Status (Selalu disertai label teks, tidak pernah warna saja)
- Success: Light `#065F46` on `#ECFDF5` (7.29:1) | Dark `#86EFAC` on `#052E16` (10.62:1)
- Error: Light `#991B1B` on `#FEF2F2` (7.60:1) | Dark `#FCA5A5` on `#450A0A` (8.51:1)
- Warning: Light `#92400E` on `#FFFBEB` (6.84:1) | Dark `#FCD34D` on `#451A03` (10.39:1)

## 3. Typography & Hierarchy

- **UI Sans:** `'Plus Jakarta Sans', 'Noto Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif` — dipilih karena keterbacaan angka dan label form yang jernih tanpa terasa kaku.
- **Technical Values Only:** `'IBM Plex Mono', ui-monospace, 'SFMono-Regular', Menlo, monospace` — hanya untuk Base URL, `fixture_key`, `maskedKey`, dan IP DNS; dilarang untuk heading besar.
- **Fluid Scale:** Menggunakan `clamp()` agar teks tetap proporsional di layar mobile maupun desktop dan dapat di-zoom hingga 200% tanpa terpotong.

## 4. Radius, Elevation, Layout & Motion

- **Radius:** `6px` untuk input, tombol, dan tab; `10px` untuk card/panel; `999px` terbatas pada status tag fungsional (`active`, `valid`, `guest`).
- **Elevation:** Permukaan duduk datar (`flat`) menggunakan kontras latar dan border; shadow hanya digunakan pada modal dialog dan drawer mobile (`--shadow-overlay`).
- **Mobile Reflow:** Breakpoint `900px` memindahkan sidebar menjadi top header kompak dengan tombol `Menu` berlabel eksplisit dan drawer navigasi. Seluruh tombol dan kontrol memenuhi target sentuh minimal `44px x 44px`.
- **Motion (MOTION 1):** Transisi hover/focus `120ms ease`. Tidak ada animasi berulang tanpa henti.

