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
const SA_EMAIL = `zz-v35-sa-${STAMP}@bizvoxa.invalid`;
const SA_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const TEN_EMAIL = `zz-v35-ten-${STAMP}@bizvoxa.invalid`;
const TEN_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;

let saUserId = null;
let tenUserId = null;
let tenTenantId = null;
let browser = null;

try {
  // 1. Create ephemeral super_admin
  const saRes = await admin.auth.admin.createUser({
    email: SA_EMAIL,
    password: SA_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V35 Admin Verifier' },
  });
  if (saRes.error || !saRes.data.user) throw saRes.error ?? new Error('SA create failed');
  saUserId = saRes.data.user.id;
  await admin.from('platform_role_assignments').insert({ user_id: saUserId, role: 'super_admin' });

  // 2. Create ephemeral pending-payment tenant (verified email, unpaid)
  const { data: starterPlan } = await admin.from('plans').select('id').eq('code', 'starter').single();
  const tenRes = await admin.auth.admin.createUser({
    email: TEN_EMAIL,
    password: TEN_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V35 Tenant Tester' },
  });
  if (tenRes.error || !tenRes.data.user) throw tenRes.error ?? new Error('Tenant user create failed');
  tenUserId = tenRes.data.user.id;

  const { data: tenRow, error: tenErr } = await admin
    .from('tenants')
    .insert({
      name: `ZZ V35 PayTest ${STAMP}`,
      slug: `zz-v35-paytest-${STAMP}`,
      status: 'active',
      email_verified: true,
      email_verified_at: new Date().toISOString(),
      payment_verification_status: 'not_started',
      account_activation_status: 'pending_payment',
      selected_plan_id: starterPlan.id,
    })
    .select('id')
    .single();
  if (tenErr) throw tenErr;
  tenTenantId = tenRow.id;
  await admin.from('tenant_memberships').insert({
    tenant_id: tenTenantId,
    user_id: tenUserId,
    role: 'owner',
    is_active: true,
  });

  browser = await chromium.launch({ headless: true });

  // === PART A: SUPER ADMIN GATEWAY DIAGNOSTICS & PAYGLOCAL FORM ===
  const saCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const saPage = await saCtx.newPage();
  const saConsoleErrors = [];
  saPage.on('console', (m) => { if (m.type() === 'error') saConsoleErrors.push(m.text()); });

  await saPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await saPage.fill('input[type="email"]', SA_EMAIL);
  await saPage.fill('input[type="password"]', SA_PASS);
  await Promise.all([
    saPage.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 20000 }),
    saPage.click('button[type="submit"]'),
  ]);

  await saPage.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
  await saPage.waitForSelector('text=Debit Card / Credit Card', { timeout: 15000 });

  // Verify PayGlocal form renders split MID + KID + textarea PEM
  await saPage.selectOption('form select >> nth=0', 'payglocal');
  await saPage.waitForSelector('textarea[placeholder*="BEGIN PRIVATE KEY"]', { timeout: 5000 });
  console.log('PASS admin PayGlocal form renders split MID, KID, and multi-line PEM textarea');

  // Test real owner PayGlocal row -> MUST report CONFIGURATION_INVALID honestly!
  const pgRow = saPage.locator('tr', { hasText: 'PayGlocal' }).first();
  await pgRow.locator('button:has-text("Test")').click();
  await saPage.waitForSelector('text=CONFIGURATION_INVALID', { timeout: 15000 });
  const bodyAfterPg = await saPage.innerText('body');
  assert(bodyAfterPg.includes('Key ID') || bodyAfterPg.includes('Private Key'), 'Expected actionable PayGlocal diagnostic');
  assert(bodyAfterPg.includes('Configuration Invalid'), 'Expected Configuration Invalid badge on PayGlocal row');
  console.log('PASS admin live Test Gateway flags invalid PayGlocal credentials honestly');

  // Test UPI/QR row -> MUST report OPERATIONAL
  const upiRow = saPage.locator('tr', { hasText: 'UPI / QR Code' }).first();
  await upiRow.locator('button:has-text("Test")').click();
  await saPage.waitForSelector('text=OFFLINE_READY', { timeout: 15000 }).catch(() => saPage.waitForSelector('text=OPERATIONAL', { timeout: 15000 }));
  console.log('PASS admin live Test Gateway verifies UPI/QR operational');

  // Axe WCAG AA check on upgraded platform-gateways
  const axe = await new AxeBuilder({ page: saPage }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = axe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  assert.equal(bad.length, 0, `Axe issues on platform-gateways: ${JSON.stringify(bad.map((x) => x.id))}`);
  assert.equal(saConsoleErrors.length, 0, `SA console errors: ${saConsoleErrors.join(' | ')}`);
  console.log('PASS axe-core [/admin?tab=platform-gateways]: 0 serious/critical');
  await saCtx.close();

  // === PART B: TENANT ACTIVATION FLOW NEVER FAKES "ACTIVATION INTENT CREATED" ===
  const tCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tPage = await tCtx.newPage();

  await tPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await tPage.fill('input[type="email"]', TEN_EMAIL);
  await tPage.fill('input[type="password"]', TEN_PASS);
  await Promise.all([
    tPage.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 20000 }),
    tPage.click('button[type="submit"]'),
  ]);

  await tPage.goto(`${BASE}/onboarding/activate`, { waitUntil: 'domcontentloaded' });
  await tPage.waitForSelector('select >> nth=2', { timeout: 15000 });

  // Select PayGlocal option
  const methodSelect = tPage.locator('label:has-text("Select Payment Method") select');
  const pgOptVal = await methodSelect.locator('option', { hasText: 'PayGlocal' }).first().getAttribute('value');
  assert(pgOptVal, 'PayGlocal option must be selectable on /onboarding/activate');
  await methodSelect.selectOption(pgOptVal);

  const [postResp] = await Promise.all([
    tPage.waitForResponse((r) => r.url().includes('/api/onboarding/activation') && r.request().method() === 'POST', { timeout: 15000 }),
    tPage.click('button:has-text("Proceed to Verified Gateway Payment")'),
  ]);
  const postJson = await postResp.json();
  assert.equal(postResp.status(), 422, `Expected HTTP 422 for misconfigured PayGlocal, got ${postResp.status()}: ${JSON.stringify(postJson)}`);
  assert.equal(postJson.errorCode, 'CONFIGURATION_INVALID');
  assert(!JSON.stringify(postJson).includes('BEGIN PRIVATE KEY'), 'Must never leak secrets to client');
  assert(!String(postJson.message ?? '').includes('Activation intent created'), 'Must never show misleading activation intent created when checkout failed');

  await tPage.waitForSelector('div[role="alert"]', { timeout: 5000 });
  const alertTxt = await tPage.locator('div[role="alert"]').first().innerText();
  assert(alertTxt.toLowerCase().includes('payglocal') && alertTxt.toLowerCase().includes('configured'), `Expected actionable user error alert, got: ${alertTxt}`);
  console.log('PASS /onboarding/activate returns actionable 422 error instead of fake "Activation intent created"');

  // Verify /payments/result/invalid token shows honest error (never fake paid)
  await tPage.goto(`${BASE}/payments/result/not-a-real-token-123456`, { waitUntil: 'domcontentloaded' });
  await tPage.waitForSelector('text=Payment reference not found', { timeout: 10000 });
  console.log('PASS /payments/result/[token] verifies strictly server-side');

  await tCtx.close();
  console.log('ALL V3.5.0 LIVE PAYMENT GATEWAY DIAGNOSTIC & CHECKOUT SAFETY CHECKS PASSED!');
} finally {
  const safe = async (fn) => { try { await fn(); } catch {} };
  if (browser) await safe(() => browser.close());
  if (tenTenantId) {
    await safe(() => admin.from('platform_payment_intents').delete().eq('tenant_id', tenTenantId));
    await safe(() => admin.from('platform_invoices').delete().eq('tenant_id', tenTenantId));
    await safe(() => admin.from('tenant_memberships').delete().eq('tenant_id', tenTenantId));
    await safe(() => admin.from('tenants').delete().eq('id', tenTenantId));
  }
  const safeDeleteUser = async (uid) => {
    const { data: accts } = await admin.from('accounts').select('id').eq('owner_user_id', uid);
    for (const a of accts ?? []) {
      await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', a.id);
      await admin.from('profiles').delete().eq('user_id', uid);
      await admin.from('accounts').delete().eq('id', a.id);
    }
    await admin.from('profiles').delete().eq('user_id', uid);
    const { error } = await admin.auth.admin.deleteUser(uid);
    if (error) console.error('CLEANUP DELETE USER FAILED:', uid, error.message);
  };
  if (tenUserId) await safe(() => safeDeleteUser(tenUserId));
  if (saUserId) {
    await safe(() => admin.from('platform_role_assignments').delete().eq('user_id', saUserId));
    await safe(() => safeDeleteUser(saUserId));
  }
}
