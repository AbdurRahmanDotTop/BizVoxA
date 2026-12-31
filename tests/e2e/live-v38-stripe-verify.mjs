import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';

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
const SA_EMAIL = `zz-v38-sa-${STAMP}@bizvoxa.invalid`;
const SA_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const TEN_EMAIL = `zz-v38-ten-${STAMP}@bizvoxa.invalid`;
const TEN_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;

let saUserId = null;
let tenUserId = null;
let tenTenantId = null;
let browser = null;

async function safeDeleteAuthUser(uid) {
  await admin.from('tenant_memberships').delete().eq('user_id', uid);
  await admin.from('platform_role_assignments').delete().eq('user_id', uid);
  const { data: accts } = await admin.from('accounts').select('id').eq('owner_user_id', uid);
  for (const a of accts ?? []) {
    await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', a.id);
    await admin.from('profiles').delete().eq('user_id', uid);
    await admin.from('accounts').delete().eq('id', a.id);
  }
  await admin.from('profiles').delete().eq('user_id', uid);
  await admin.from('platform_payment_intents').update({ verified_by: null }).eq('verified_by', uid);
  const { error } = await admin.auth.admin.deleteUser(uid);
  if (error) console.error('CLEANUP DELETE FAILED:', uid, error.message);
}

try {
  // 1. Ephemeral Super Admin
  const saRes = await admin.auth.admin.createUser({
    email: SA_EMAIL,
    password: SA_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V38 Stripe SA Verifier' },
  });
  if (saRes.error || !saRes.data.user) throw saRes.error ?? new Error('SA create failed');
  saUserId = saRes.data.user.id;
  await admin.from('platform_role_assignments').insert({ user_id: saUserId, role: 'super_admin' });

  // 2. Ephemeral pending-payment tenant
  const { data: starter } = await admin.from('plans').select('id').eq('code', 'starter').single();
  const tenRes = await admin.auth.admin.createUser({
    email: TEN_EMAIL,
    password: TEN_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V38 Stripe Tenant' },
  });
  if (tenRes.error || !tenRes.data.user) throw tenRes.error ?? new Error('Tenant create failed');
  tenUserId = tenRes.data.user.id;
  const { data: tenRow, error: tenErr } = await admin
    .from('tenants')
    .insert({
      name: `ZZ V38 StripeCo ${STAMP}`,
      slug: `zz-v38-stripeco-${STAMP}`,
      status: 'active',
      email_verified: true,
      email_verified_at: new Date().toISOString(),
      payment_verification_status: 'not_started',
      account_activation_status: 'pending_payment',
      selected_plan_id: starter.id,
    })
    .select('id')
    .single();
  if (tenErr) throw tenErr;
  tenTenantId = tenRow.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenTenantId, user_id: tenUserId, role: 'owner', is_active: true });

  browser = await chromium.launch({ headless: true });

  // === PART A: SUPER ADMIN LIVE TEST BUTTON REPORTS REAL /v1/account CHARGES_DISABLED ===
  const saCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const saPage = await saCtx.newPage();
  await saPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await saPage.fill('input[type="email"]', SA_EMAIL);
  await saPage.fill('input[type="password"]', SA_PASS);
  await Promise.all([saPage.waitForURL((u) => !u.pathname.includes('/login')), saPage.click('button[type="submit"]')]);

  await saPage.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
  await saPage.waitForSelector('tr:has-text("Stripe")', { timeout: 15000 });
  const stripeRow = saPage.locator('tr', { hasText: 'Stripe' }).first();
  await stripeRow.locator('button:has-text("Test")').click();
  await saPage.waitForSelector('text=CHARGES ARE DISABLED', { timeout: 15000 });
  const saBody = await saPage.innerText('body');
  assert(saBody.includes('Configuration Invalid'), 'Admin Panel must flag Stripe as Configuration Invalid (NOT Connected/Operational) when charges_enabled=false');
  assert(saBody.includes('charges_enabled: false'), 'Admin diagnostic must show exact Stripe account readiness flag');
  assert(!saBody.includes('sk_live_'), 'Admin UI must NEVER expose secret key');
  console.log('PASS Admin live Test accurately flags Stripe CHARGES_DISABLED (Configuration Invalid)');
  await saCtx.close();

  // === PART B: TENANT /onboarding/activate RETURNS 422 WITH CLEAR REASON (ZERO 502!) ===
  const tCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tPage = await tCtx.newPage();
  await tPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await tPage.fill('input[type="email"]', TEN_EMAIL);
  await tPage.fill('input[type="password"]', TEN_PASS);
  await Promise.all([tPage.waitForURL((u) => !u.pathname.includes('/login')), tPage.click('button[type="submit"]')]);

  await tPage.goto(`${BASE}/onboarding/activate`, { waitUntil: 'domcontentloaded' });
  await tPage.waitForSelector('label:has-text("Select Payment Method") select', { timeout: 15000 });

  // Switch currency to USD to test exact cross-border diagnostic
  const curSel = tPage.locator('select[aria-label*="currency" i], select').first();
  await curSel.selectOption('USD');
  await tPage.waitForSelector('text=$19.00', { timeout: 10000 }).catch(() => null);

  const methodSel = tPage.locator('label:has-text("Select Payment Method") select');
  const stripeOpt = await methodSel.locator('option', { hasText: 'Stripe' }).first().getAttribute('value');
  assert(stripeOpt, 'Stripe option must exist');
  await methodSel.selectOption(stripeOpt);

  const [postResp] = await Promise.all([
    tPage.waitForResponse((r) => r.url().includes('/api/onboarding/activation') && r.request().method() === 'POST', { timeout: 15000 }),
    tPage.click('button:has-text("Proceed to Verified Gateway Payment")'),
  ]);
  const postJson = await postResp.json();
  console.log('STRIPE ONBOARDING RESP:', postResp.status(), postJson);
  assert.equal(postResp.status(), 422, `Expected HTTP 422 instead of 502 Bad Gateway, got ${postResp.status()}`);
  assert(['CURRENCY_UNSUPPORTED', 'CONFIGURATION_INVALID'].includes(postJson.errorCode), `Unexpected errorCode: ${postJson.errorCode}`);
  assert(!String(postJson.error ?? '').includes('sk_live_'), 'Must never leak secret key');
  await tPage.waitForSelector('div[role="alert"]', { timeout: 5000 });
  console.log('PASS /onboarding/activate Stripe USD returns actionable HTTP 422 (no 502 Bad Gateway!)');

  // Re-run Admin Test once so the owner's live DB row reflects the clean /v1/account CHARGES_DISABLED diagnostic!
  await tCtx.close();

  const saCtx2 = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const saPage2 = await saCtx2.newPage();
  await saPage2.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await saPage2.fill('input[type="email"]', SA_EMAIL);
  await saPage2.fill('input[type="password"]', SA_PASS);
  await Promise.all([saPage2.waitForURL((u) => !u.pathname.includes('/login')), saPage2.click('button[type="submit"]')]);
  await saPage2.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
  await saPage2.locator('tr', { hasText: 'Stripe' }).first().locator('button:has-text("Test")').click();
  await saPage2.waitForSelector('text=CHARGES ARE DISABLED', { timeout: 15000 });
  await saCtx2.close();

  console.log('ALL V3.8.0 LIVE STRIPE DIAGNOSTIC & CHECKOUT SAFETY CHECKS PASSED!');
} finally {
  if (browser) try { await browser.close(); } catch {}
  if (tenTenantId) {
    await admin.from('platform_payment_intents').delete().eq('tenant_id', tenTenantId);
    await admin.from('platform_invoices').delete().eq('tenant_id', tenTenantId);
    await admin.from('tenant_memberships').delete().eq('tenant_id', tenTenantId);
    await admin.from('tenants').delete().eq('id', tenTenantId);
  }
  if (tenUserId) await safeDeleteAuthUser(tenUserId);
  if (saUserId) await safeDeleteAuthUser(saUserId);
}
