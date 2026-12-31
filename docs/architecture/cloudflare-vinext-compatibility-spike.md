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

## 5. DNS & Domain Audit (`bizvoxa.top`)

- **Zone ID:** `95a9b43531ac530764779dfb64346e3d` (`status: active`, plan: `Free Website`)
- **Nameservers:** `bruce.ns.cloudflare.com`, `lilith.ns.cloudflare.com`
- **Edge SSL/TLS:** `ssl: full` (Universal SSL active for `*.bizvoxa.top`), `always_use_https: on`, `min_tls_version: 1.2`, `tls_1_3: on`, `http3: on`, `brotli: on`, `automatic_https_rewrites: on`
- **Issues Found:**
  1. Two proxied apex `A` records (`54.149.79.189` and `34.216.117.25`) point to an unreachable origin — `https://bizvoxa.top/` times out.
  2. `www.bizvoxa.top` has **no DNS record** (`could not be resolved`).
  3. Zero mail records (`MX`, `SPF`, `DMARC`, `DKIM`) exist — `Support@BizVoxa.Top` cannot receive or authenticate mail yet.
- **Cutover Sequence (after `cf login`):**
  1. Deploy `bizvoxa` Worker + secrets → verify `https://bizvoxa.bizvoxatop.workers.dev/api/health`.
  2. Delete the 2 dead apex `A` records (with owner confirmation).
  3. Attach Workers Custom Domain `bizvoxa.top` (and `www.bizvoxa.top` redirect/domain if desired).
  4. Verify `https://bizvoxa.top`, SSL, HTTP→HTTPS 301, OWASP headers, and Supabase Auth Site URL / Redirect URL allowlist (`https://bizvoxa.top/auth/callback`).
