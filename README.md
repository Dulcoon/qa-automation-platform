# AI-Powered Blackbox QA Automation Platform

Monorepo TypeScript (`npm workspaces`) untuk platform Blackbox QA Automation berbasis Playwright Chromium, NestJS Modular Monolith, TanStack Start + React 19, Drizzle ORM (PostgreSQL), dan Redis/BullMQ pada deployment native Ubuntu 24.04 LTS (`systemd`, tanpa kewajiban Docker).

## Cakupan 10 Modul End-to-End

1. **Auth, Workspace & RBAC**: Autentikasi sesi lokal (`scrypt` + `HttpOnly` cookie + `X-CSRF-Token`) dengan 4 role internal (`owner`, `admin`, `member`, `viewer`).
2. **Project, Environment, Target Roles & Fixtures**: Konfigurasi Base URL staging, allowlist domain anti-SSRF, kredensial akun testing terenkripsi AES-256-GCM, dan data uji (`test_fixtures`).
3. **Autonomous Discovery Worker**: Eksplorasi browser terisolasi per role (tanpa klik kontrol destruktif) dengan normalisasi dynamic route dan tangkapan layar.
4. **Application Knowledge Base (AKB)**: Penyimpanan berversi atas rute, halaman, elemen interaktif + locator hint, endpoint API teramati, dan matriks akses role.
5. **Test Case Generation**: Sintesis kandidat `TestCaseDslV1` melalui **AI BYOK** (`openai`, `gemini`, `anthropic`, `openai_compatible`) maupun **Grounded Baseline Deterministik** langsung dari AKB tanpa kuota API eksternal.
6. **Test Case Management, Versioning & Suites**: Visual Step/Assertion Builder + JSON DSL editor, riwayat versi immutable, approval gate wajib sebelum eksekusi, dan pengelompokan Test Suites.
7. **Playwright Execution Worker**: Eksekusi deterministik Step DSL dengan login prasyarat otomatis, perekaman jaringan/console teredaksi, evaluasi assertion Expected vs Actual, retry item, dan diff perbandingan 2 run.
8. **Artifacts & Evidence Storage**: Penyimpanan lokal aman (`SHA-256`, proteksi path traversal, redaksi secret) untuk screenshot, log jaringan, log console, dan file laporan.
9. **Failure Analysis**: Diagnostik berbasis bukti yang memisahkan *Confirmed Evidence Facts* dari *Likely Root Cause* (mendukung AI BYOK maupun heuristik deterministik).
10. **Dashboard, Execution History & QA Reports**: Metrik Pass Rate jujur (`PASS / (PASS + FAIL)`), histori lintas project, streaming progres real-time via SSE, dan ekspor laporan (`HTML`, `CSV`, `JSON`).

## Struktur Workspace

- `docs/` - Spesifikasi produk, PRD, FSD, ERD, API Spec, Security, Roadmap, dan JSON Schema contracts.
- `packages/shared-types/` - Enum domain, tipe API, RBAC matrix, dan event SSE (dual ESM + CJS).
- `packages/test-step-schema/` - Validator Zod untuk Test Step DSL v1 dan Failure Analysis v1.
- `packages/db/` - Drizzle ORM PostgreSQL schema (35 tabel), migrasi, dan enkripsi AES-256-GCM.
- `packages/browser-core/` - Validasi SSRF/DNS/allowlist host dan redaksi secret pada URL/header/teks.
- `packages/ai-provider-adapter/` - Adapter BYOK (`openai`, `gemini`, `anthropic`, `openai_compatible`).
- `apps/api/` - NestJS Modular Monolith API (`:3001`) + Internal Worker API (`/internal/v1/workers/*`).
- `apps/workers/` - Proses worker Playwright terpisah (`discovery-worker`, `execution-worker`) tanpa Master Key.
- `apps/web/` - TanStack Start + React 19 Web Workbench (`:3000`).
- `deploy/systemd/` - Unit `systemd` non-root dan konfigurasi reverse proxy Nginx.

## Menjalankan Secara Lokal

1. Pastikan **PostgreSQL** dan **Redis** aktif, serta salin konfigurasi `.env`:
   ```bash
   cp .env.example .env
   npm install
   npx playwright install chromium
   npm run db:migrate
   ```
2. Jalankan seluruh layanan (**API + Web UI + Discovery Worker + Execution Worker**) dalam satu perintah:
   ```bash
   npm run dev
   ```
   Buka `http://localhost:3000` di browser.

> Catatan pengembangan lokal: Secara default proteksi SSRF memblokir `localhost` dan IP privat (`127.0.0.1`). Jika Anda ingin menguji aplikasi web target yang juga berjalan di komputer lokal Anda selama development, set `ALLOW_PRIVATE_TARGETS_IN_DEV=true` di `.env` (hanya aktif ketika `NODE_ENV` bukan `production`; endpoint cloud metadata `169.254.169.254` tetap selalu diblokir).

## Perintah Build & Verifikasi

```bash
npm run build
npm run typecheck
npm test
```
