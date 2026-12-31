import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const BASE = 'http://127.0.0.1:3000';
const ENV_PATH = path.resolve(process.cwd(), '.env.local');
const env = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const STAMP = Date.now().toString(36);
const SA_EMAIL = `zz-v37-sa-${STAMP}@bizvoxa.invalid`;
const SA_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const DRAFT_LABEL = `ZZ V37 PG Draft ${STAMP}`;

let saUserId = null;
let draftGatewayId = null;
let browser = null;

async function safeDeleteAuthUser(uid) {
  await admin.from('platform_role_assignments').delete().eq('user_id', uid);
  const { data: accts } = await admin.from('accounts').select('id').eq('owner_user_id', uid);
  for (const a of accts ?? []) {
    await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', a.id);
    await admin.from('profiles').delete().eq('user_id', uid);
    await admin.from('accounts').delete().eq('id', a.id);
  }
  await admin.from('profiles').delete().eq('user_id', uid);
  const { error } = await admin.auth.admin.deleteUser(uid);
  if (error) console.error('CLEANUP DELETE FAILED:', uid, error.message);
}

async function runAxe(page, label) {
  const res = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const bad = res.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  if (bad.length > 0) {
    console.error(`AXE FAIL [${label}]:`, JSON.stringify(bad.map((b) => ({ id: b.id, impact: b.impact, help: b.help, nodes: b.nodes.slice(0, 2).map((n) => n.target) })), null, 2));
  }
  assert.equal(bad.length, 0, `Expected 0 serious/critical axe issues on ${label}, got ${bad.length}`);
  console.log(`PASS axe-core [${label}]: 0 serious/critical`);
}

async function assertNoOverflow(page, label) {
  const m = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  assert(m.sw <= m.cw + 1, `Horizontal overflow on ${label}: ${m.sw} > ${m.cw}`);
  console.log(`PASS no horizontal overflow [${label}]: ${m.sw}/${m.cw}px`);
}

try {
  const saRes = await admin.auth.admin.createUser({
    email: SA_EMAIL,
    password: SA_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V37 PayGlocal Verifier' },
  });
  if (saRes.error || !saRes.data.user) throw saRes.error ?? new Error('SA create failed');
  saUserId = saRes.data.user.id;
  await admin.from('platform_role_assignments').insert({ user_id: saUserId, role: 'super_admin' });

  browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', SA_EMAIL);
  await page.fill('input[type="password"]', SA_PASS);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 20000 }),
    page.click('button[type="submit"]'),
  ]);

  await page.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('form select', { timeout: 15000 });

  // Switch to PayGlocal & verify all official GCC sections render
  await page.selectOption('form select >> nth=0', 'payglocal');
  await page.waitForSelector('text=1. Merchant Information', { timeout: 5000 });
  await page.waitForSelector('text=2. API Credentials & Merchant RSA Key', { timeout: 5000 });
  await page.waitForSelector('text=3. Message-Level Encryption — PayGlocal Certificate', { timeout: 5000 });
  await page.waitForSelector('text=4. Webhook & Security Verification Settings', { timeout: 5000 });
  await page.waitForSelector('a[href*="dashboard-and-key-management"]', { timeout: 5000 });
  console.log('PASS PayGlocal structured sections & official docs links render');

  // Verify live MID === KID warning triggers immediately
  await page.fill('input[placeholder="e.g. ptplabdurrah9915"]', 'ptplabdurrah9915');
  await page.fill('input[placeholder="e.g. kId-cTwVPjp5l2c3xHo3"]', 'ptplabdurrah9915');
  await page.waitForSelector('text=Key ID matches Merchant ID', { timeout: 5000 });
  console.log('PASS instant MID === KID warning triggers in UI');

  // Expand collapsible 8-step setup & troubleshooting guide
  await page.click('button:has-text("PayGlocal Step-by-Step Setup & Troubleshooting Guide")');
  await page.waitForSelector('text=Common Error Troubleshooting', { timeout: 5000 });
  console.log('PASS collapsible 8-step PayGlocal Setup Guide renders');

  await assertNoOverflow(page, 'desktop PayGlocal form + guide');
  await runAxe(page, 'desktop PayGlocal form + guide');

  // Verify safety gate via real API using authenticated browser context!
  const apiCheck = await page.evaluate(async (draftLabel) => {
    const postRes = await fetch('/api/admin/platform-gateways', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'payglocal',
        environment: 'sandbox',
        displayLabel: draftLabel,
        keyId: 'mid_bad::mid_bad',
        keySecret: 'short-not-pem',
        webhookSecret: '',
        publicConfig: { merchantId: 'mid_bad', keyId: 'mid_bad', encryptionMode: 'jwe_and_jws', webhookMode: 'jws' },
        isDefault: true,
      }),
    });
    const postBody = await postRes.json();
    const id = postBody.data?.id;
    let patchStatus = 0;
    let patchBody = null;
    if (id) {
      const patchRes = await fetch('/api/admin/platform-gateways', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, isActive: true }),
      });
      patchStatus = patchRes.status;
      patchBody = await patchRes.json();
    }
    return { postStatus: postRes.status, postBody, patchStatus, patchBody };
  }, DRAFT_LABEL);

  assert.equal(apiCheck.postStatus, 201, `Expected draft save 201, got ${apiCheck.postStatus}`);
  draftGatewayId = apiCheck.postBody.data?.id;
  assert.equal(apiCheck.postBody.data?.is_active, false, 'Invalid online gateway MUST save disabled (is_active: false)');
  assert.equal(apiCheck.postBody.data?.is_default, false, 'Invalid online gateway MUST NOT become default');
  assert.equal(apiCheck.postBody.data?.health_status, 'configuration_invalid');
  assert.equal(apiCheck.patchStatus, 422, `Expected HTTP 422 blocking enable of invalid PayGlocal, got ${apiCheck.patchStatus}`);
  assert(String(apiCheck.patchBody?.error ?? '').toLowerCase().includes('cannot enable payglocal'), `Expected clear 422 message, got ${JSON.stringify(apiCheck.patchBody)}`);
  console.log('PASS API safety gate saves invalid PayGlocal disabled and blocks enable with HTTP 422');

  // Verify deleting synthetic draft cleanly
  const delStatus = await page.evaluate(async (id) => {
    const r = await fetch(`/api/admin/platform-gateways?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    return r.status;
  }, draftGatewayId);
  assert.equal(delStatus, 200);
  draftGatewayId = null;

  // Verify owner's existing PayGlocal row is untouched and Edit never leaks private key
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('table button:has-text("Edit")', { timeout: 15000 });
  const pgRow = page.locator('tr', { hasText: 'PayGlocal' }).first();
  if (await pgRow.count()) {
    await pgRow.locator('button:has-text("Edit")').click();
    await page.waitForSelector('text=1. Merchant Information', { timeout: 5000 });
    const privVal = await page.locator('textarea[placeholder*="BEGIN PRIVATE KEY"]').inputValue();
    assert.equal(privVal, '', 'Write-only private key MUST NEVER be pre-filled back into browser');
    console.log('PASS Edit PayGlocal keeps private key strictly write-only');
  }

  assert.equal(pageErrors.length, 0, `Desktop page errors: ${pageErrors.join(' | ')}`);
  const unexpectedConsole = consoleErrors.filter(
    (msg) => !msg.includes('status of 422 (Unprocessable Entity)')
  );
  assert.equal(unexpectedConsole.length, 0, `Unexpected desktop console errors: ${unexpectedConsole.join(' | ')}`);
  await ctx.close();

  // Mobile 390px responsiveness + axe check
  const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mPage = await mCtx.newPage();
  const mConsole = [];
  mPage.on('console', (m) => { if (m.type() === 'error') mConsole.push(m.text()); });

  await mPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await mPage.fill('input[type="email"]', SA_EMAIL);
  await mPage.fill('input[type="password"]', SA_PASS);
  await Promise.all([
    mPage.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 20000 }),
    mPage.click('button[type="submit"]'),
  ]);
  await mPage.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
  await mPage.waitForSelector('form select', { timeout: 15000 });
  await mPage.selectOption('form select >> nth=0', 'payglocal');
  await mPage.click('button:has-text("PayGlocal Step-by-Step Setup & Troubleshooting Guide")');
  await assertNoOverflow(mPage, 'mobile 390px PayGlocal form + guide');
  await runAxe(mPage, 'mobile 390px PayGlocal form + guide');
  assert.equal(mConsole.length, 0, `Mobile console errors: ${mConsole.join(' | ')}`);
  await mCtx.close();

  console.log('ALL V3.7.0 LIVE PAYGLOCAL CONFIGURATION & SAFETY VERIFICATIONS PASSED!');
} finally {
  if (browser) try { await browser.close(); } catch {}
  if (draftGatewayId) await admin.from('platform_payment_provider_connections').delete().eq('id', draftGatewayId);
  if (saUserId) await safeDeleteAuthUser(saUserId);
}
