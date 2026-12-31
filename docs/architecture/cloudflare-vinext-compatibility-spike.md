# Cloudflare Workers (`vinext`) Compatibility Spike Report

- **Date:** 2026-12-31
- **Branch:** `feat/cloudflare-vinext-deploy`
- **Base commit (`main`):** `52eac0b` (`v4.4.0-rules-security-audit-hardening`)
- **Decision:** **GO (conditional on post-deploy live outbound webhook smoke test)**

## 1. Why `vinext` Instead of OpenNext

- `@opennextjs/cloudflare@1.21.2` requires `next: '>=15.5.31 <16 || >=16.5.2'`, while BizVoxa runs `next@16.4.6`.
- Cloudflare's current default recommendation for Next.js on Workers is `vinext` (`compatibilityDate: "2026-12-31"`, where `nodejs_compat`, `nodejs_compat_v2`, and `process.env` population are enabled by default).
- Cloudflare Workers uncompressed bundle limit is **64 MiB** across both Free and Paid plans.

## 2. Build & Quality Gate Verification

| Check | Result |
| --- | --- |
| `npm run build:vinext` (`vite build`) | **PASS** (`Build complete.`) |
| Worker bundle size (excl. `.map`) | **9.88 MB** uncompressed (well under 64 MiB) |
| Static assets size | **4.13 MB** |
| Source maps (`.map`) | 26.01 MB |
| `npm run build` (`next build` standalone) | **PASS** (`137/137` pages, `react@19.3.1` compatible) |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** (0 errors) |
| `npm run lint` (`eslint`) | **PASS** (0 errors, 44 pre-existing warnings) |
| `npm run test` (`vitest run`) | **PASS** (`222/222` files, `2,196/2,196` tests) |
| `npm audit --omit=dev` (after `ws@^8.23.4` override) | **0 critical, 0 high**, 5 moderate (unreachable `satori -> fflate@0.7.3`; BizVoxa uses `fflate@0.8.4` directly and never imports `next/og` / `@vercel/og` / `ImageResponse`) |
| Baked client URL check | `placeholder.supabase.co`: `0`, `localhost:3000`: `0`, live Supabase host: `2` |

## 3. Local `workerd` Runtime Verification (`vite preview` on `127.0.0.1:3001`)

All 14 smoke checks passed inside real `workerd` once required bindings (`bindings.text` + `bindings.secret`) were declared in `cloudflare.config.ts` and supplied via gitignored `.dev.vars`:

- `GET /`, `/pricing`, `/login`, `/book/yisalaj860-co-8dd9` → `200 OK` (with `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`)
- `GET /dashboard` (unauthenticated) → `307` redirect to `/login`
- `GET /api/health` → `200 OK` (`{"status":"ok","version":"0.8.2","checks":{"database":"ok"}}`)
- `GET /api/public/global-config`, `/api/public/cms/pricing`, `/api/public/tracking-tags` → `200 OK` (live Supabase read)
- `GET /api/public/book/yisalaj860-co-8dd9/contact-lookup?phone=9999999999` → `200 OK` (`{"found":false}`)
- `GET /api/payments/receipt/<id>` (unauthenticated) → `401 Unauthorized`
- `POST /api/webhooks/payments/stripe/00000000-0000-0000-0000-000000000000` → `404` (strictly isolated, no env fallback)
- `POST /api/auth/register-tenant` (weak password) → `400 Bad Request`

## 4. Known Runtime Notes & Follow-ups

1. **`src/lib/webhooks/pinned-fetch.ts` (`undici` + `node:dns` + `node:net`)**: Bundled into the Worker (`529 KB`). Verify outbound customer webhook deliveries and custom AI provider calls live after deploying to `bizvoxa.bizvoxatop.workers.dev`. If `undici` `buildConnector` hits a `workerd` socket limitation at runtime, fall back per `cloudflare-opennext-edge` (keep Next.js/outbound webhook worker on Node.js behind Cloudflare DNS/SSL/WAF).
2. **`/api/webhooks/platform-payments/[provider]/[connectionId]`**: Currently falls back to `PLATFORM_WEBHOOK_SECRET_<PROVIDER>` when an unknown/inactive UUID is supplied (`503` if unset). Consider hardening to return `404` for unknown/inactive UUIDs in a follow-up patch (mirroring H3 on the tenant route).
3. **Cloudflare R2**: Not yet enabled on account (`HTTP 403 code 10042` — enable R2 in Cloudflare Dashboard before migrating media uploads/backups from Supabase Storage).
4. **Required Production Secrets** (set via `cf` CLI / Dashboard, never in Git):
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `ENCRYPTION_KEY`
   - `META_APP_SECRET`
   - *(Optional when enabling those modules: `BREVO_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OAUTH_STATE_SECRET`, `AUTOMATION_CRON_SECRET`, `META_FLOWS_PRIVATE_KEY_PEM`.)*

## 5. DNS & Domain Audit + Live Cutover (`bizvoxa.top`)

- **Zone ID:** `95a9b43531ac530764779dfb64346e3d` (`status: active`, plan: `Free Website`)
- **Nameservers:** `bruce.ns.cloudflare.com`, `lilith.ns.cloudflare.com`
- **Edge SSL/TLS:** `ssl: full` (Universal SSL active for `*.bizvoxa.top`), `always_use_https: on`, `min_tls_version: 1.2`, `tls_1_3: on`, `http3: on`, `brotli: on`, `automatic_https_rewrites: on`
- **Previous Issues Found & Fixed:**
  1. Two dead proxied apex `A` records (`54.149.79.189` id `b2551e9baee5c9fa0d09751c1fd6b574`, `34.216.117.25` id `88c71f10998566622360645af6f9d103`) timed out on HTTPS → **Deleted** (saved here for rollback).
  2. Apex `bizvoxa.top` → **Attached as Workers Custom Domain** to `bizvoxa` (domain id `bc81c103c671582b860aefee066ab4942a16b9d1`, cert id `085aff1f-df20-4ef8-8dad-5890d61cc0b7`, auto-managed `AAAA 100::` proxied).
  3. Missing `www.bizvoxa.top` → **Added** `AAAA 100::` (proxied, id `729a543de1f701d079aedee8142e01cb`) + Single Redirect ruleset (`d1b55c0d76174ea6924ba7a2cbce28ad`) issuing `301` to `https://bizvoxa.top` preserving path & query string.
- **Remaining Manual DNS / External Setup:**
  - Zero mail records (`MX`, `SPF`, `DMARC`, `DKIM`) exist — add mail DNS from Cloudflare Email Routing / Brevo / Google Workspace before expecting mail on `Support@BizVoxa.Top`.
  - Add `https://bizvoxa.top` as Site URL and `https://bizvoxa.top/auth/callback` to Supabase Auth **Redirect URLs**.
  - Add optional `META_APP_SECRET` (plus `BREVO_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OAUTH_STATE_SECRET`, `AUTOMATION_CRON_SECRET`, `META_FLOWS_PRIVATE_KEY_PEM`) via `cf workers secrets update <KEY>` when activating those modules.

## 6. Live Production Verification (2026-12-31)

- **Worker Version ID:** `2516ab79-dad6-44a0-bbcc-67b38813d946` (`9,775.05 KiB` raw / `2,959.08 KiB` gzip, `66 ms` startup, `239/239` assets)
- **`workers.dev` URL:** `https://bizvoxa.bizvoxatop.workers.dev` (`14/14` live HTTP/API checks PASS)
- **Production Domain:** `https://bizvoxa.top` (`14/14` live HTTP/API checks PASS; HTTP→HTTPS `301`; `www.bizvoxa.top`→apex `301` via `1.1.1.1`)
- **OWASP Headers:** `HSTS`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store`, `CSP-Report-Only` all verified on `https://bizvoxa.top/api/health`.
- **Headless Playwright (`1440×900`):** `/`, `/pricing`, `/login`, `/book/yisalaj860-co-8dd9` all `200`, `3` CSS sheets, `hasHOverflow: false`, `brokenImgs: []`, `gtmPresent: true`, `consoleErrors: []`, `pageErrors: []`, `failedRequests: []`.
- **Static Assets:** `/brand/bizvoxa-icon.svg`, `/brand/bizvoxa-logo.svg`, `/robots.txt` → all `200`.
