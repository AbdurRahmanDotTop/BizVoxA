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
const SA_EMAIL = `zz-v39-sa-${STAMP}@bizvoxa.invalid`;
const SA_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const TEN_EMAIL = `zz-v39-ten-${STAMP}@bizvoxa.invalid`;
const TEN_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;

let saUserId = null;
let tenUserId = null;
let tenTenantId = null;
let createdLinkId = null;
let browser = null;

function decrypt(stored) {
  const [ivHex, ctHex, tagHex] = stored.split(':');
  const key = Buffer.from(env.ENCRYPTION_KEY, 'hex');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  d.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([d.update(Buffer.from(ctHex, 'hex')), d.final()]).toString('utf8');
}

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
  const saRes = await admin.auth.admin.createUser({
    email: SA_EMAIL,
    password: SA_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V39 Cashfree SA' },
  });
  if (saRes.error || !saRes.data.user) throw saRes.error ?? new Error('SA create failed');
  saUserId = saRes.data.user.id;
  await admin.from('platform_role_assignments').insert({ user_id: saUserId, role: 'super_admin' });

  const { data: starter } = await admin.from('plans').select('id').eq('code', 'starter').single();
  const tenRes = await admin.auth.admin.createUser({
    email: TEN_EMAIL,
    password: TEN_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V39 Cashfree Tenant' },
  });
  if (tenRes.error || !tenRes.data.user) throw tenRes.error ?? new Error('Tenant create failed');
  tenUserId = tenRes.data.user.id;
  const { data: tenRow, error: tenErr } = await admin
    .from('tenants')
    .insert({
      name: `ZZ V39 CashfreeCo ${STAMP}`,
      slug: `zz-v39-cfco-${STAMP}`,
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

  // === PART A: TENANT USD CASHFREE -> HTTP 422 CURRENCY_UNSUPPORTED (NOT 502!) ===
  const tCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tPage = await tCtx.newPage();
  await tPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await tPage.fill('input[type="email"]', TEN_EMAIL);
  await tPage.fill('input[type="password"]', TEN_PASS);
  await Promise.all([tPage.waitForURL((u) => !u.pathname.includes('/login')), tPage.click('button[type="submit"]')]);

  await tPage.goto(`${BASE}/onboarding/activate`, { waitUntil: 'domcontentloaded' });
  await tPage.waitForSelector('label:has-text("Select Payment Method") select', { timeout: 15000 });
  const curSel = tPage.locator('select').first();
  const methodSel = tPage.locator('label:has-text("Select Payment Method") select');
  const cfOpt = await methodSel.locator('option', { hasText: 'Cashfree' }).first().getAttribute('value');
  assert(cfOpt, 'Cashfree option must exist');

  await curSel.selectOption('USD');
  await tPage.waitForSelector('text=$19.00', { timeout: 10000 }).catch(() => null);
  await methodSel.selectOption(cfOpt);

  const [usdResp] = await Promise.all([
    tPage.waitForResponse((r) => r.url().includes('/api/onboarding/activation') && r.request().method() === 'POST', { timeout: 15000 }),
    tPage.click('button:has-text("Proceed to Verified Gateway Payment")'),
  ]);
  const usdJson = await usdResp.json();
  console.log('CASHFREE USD RESP:', usdResp.status(), usdJson);
  assert.equal(usdResp.status(), 422, `Expected 422 instead of 502 for Cashfree USD, got ${usdResp.status()}`);
  assert.equal(usdJson.errorCode, 'CURRENCY_UNSUPPORTED');
  assert(String(usdJson.error ?? '').includes('USD') && String(usdJson.error ?? '').includes('INR'));
  console.log('PASS Cashfree USD returns HTTP 422 CURRENCY_UNSUPPORTED (no 502!)');

  // === PART B: TENANT INR CASHFREE -> REAL 201 SANDBOX CHECKOUT URL! ===
  await curSel.selectOption('INR');
  await tPage.waitForSelector('text=₹999.00', { timeout: 10000 }).catch(() => null);
  await methodSel.selectOption(cfOpt);

  // Capture navigation to Cashfree's real hosted checkout domain safely without leaving localhost
  let redirectedUrl = null;
  await tPage.route('**/*', (r) => {
    const u = r.request().url();
    if (!u.startsWith('http://127.0.0.1:3000') && !u.startsWith('data:') && !u.startsWith('blob:')) {
      if (r.request().isNavigationRequest() && /cashfree|cfre/i.test(u)) redirectedUrl = u;
      return r.abort();
    }
    return r.continue();
  });

  const [inrResp] = await Promise.all([
    tPage.waitForResponse((r) => r.url().includes('/api/onboarding/activation') && r.request().method() === 'POST', { timeout: 15000 }),
    tPage.click('button:has-text("Proceed to Verified Gateway Payment")'),
  ]);
  assert.equal(inrResp.status(), 201, `Expected 201 Created for Cashfree Sandbox INR, got ${inrResp.status()}`);
  await tPage.waitForTimeout(1200);
  // Read authoritative DB record instead of navigating browser body (since app immediately redirected!)
  const { data: latestIntent } = await admin
    .from('platform_payment_intents')
    .select('id, status, provider_reference_id, checkout_mode, checkout_url, currency, amount_minor')
    .eq('tenant_id', tenTenantId)
    .eq('currency', 'INR')
    .order('created_at', { ascending: false })
    .limit(1)
    .single();
  console.log('CASHFREE INR INTENT:', latestIntent, 'REDIRECTED_URL:', redirectedUrl);
  assert.equal(latestIntent?.checkout_mode, 'redirect');
  assert.equal(latestIntent?.amount_minor, 99900);
  assert(String(latestIntent?.checkout_url ?? '').includes('cashfree.com'), 'DB must store real Cashfree hosted checkout URL');
  assert(redirectedUrl && /cashfree|cfre/i.test(redirectedUrl), `Browser must redirect immediately to Cashfree hosted checkout, got ${redirectedUrl}`);
  createdLinkId = latestIntent?.provider_reference_id ?? null;
  console.log('PASS Cashfree Sandbox INR created REAL checkout link & redirected browser!');
  await tCtx.close();

  // === PART C: ADMIN LIVE TEST RESTORES HONEST CONNECTED STATUS ON CASHFREE ROW ===
  const saCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const saPage = await saCtx.newPage();
  await saPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await saPage.fill('input[type="email"]', SA_EMAIL);
  await saPage.fill('input[type="password"]', SA_PASS);
  await Promise.all([saPage.waitForURL((u) => !u.pathname.includes('/login'), { waitUntil: 'domcontentloaded', timeout: 20000 }), saPage.click('button[type="submit"]')]);
  await saPage.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
  await saPage.waitForSelector('tr:has-text("Cashfree")', { timeout: 15000 });
  await saPage.locator('tr', { hasText: 'Cashfree' }).first().locator('button:has-text("Test")').click();
  await saPage.waitForSelector('text=Cashfree sandbox API authenticated', { timeout: 15000 });
  console.log('PASS Admin live Test marks Cashfree Sandbox Connected honestly');
  await saCtx.close();

  console.log('ALL V3.9.0 LIVE CASHFREE SANDBOX VERIFICATIONS PASSED!');
} finally {
  if (browser) try { await browser.close(); } catch {}
  if (createdLinkId) {
    try {
      const { data: cfRow } = await admin.from('platform_payment_provider_connections').select('key_id_enc, key_secret_enc').eq('provider', 'cashfree').eq('environment', 'sandbox').maybeSingle();
      if (cfRow?.key_id_enc && cfRow?.key_secret_enc) {
        await fetch(`https://sandbox.cashfree.com/pg/links/${encodeURIComponent(createdLinkId)}/cancel`, {
          method: 'POST',
          headers: {
            'x-client-id': decrypt(cfRow.key_id_enc),
            'x-client-secret': decrypt(cfRow.key_secret_enc),
            'x-api-version': '2023-08-01',
          },
        });
      }
    } catch {}
  }
  if (tenTenantId) {
    await admin.from('platform_payment_intents').delete().eq('tenant_id', tenTenantId);
    await admin.from('platform_invoices').delete().eq('tenant_id', tenTenantId);
    await admin.from('tenant_memberships').delete().eq('tenant_id', tenTenantId);
    await admin.from('tenants').delete().eq('id', tenTenantId);
  }
  if (tenUserId) await safeDeleteAuthUser(tenUserId);
  if (saUserId) await safeDeleteAuthUser(saUserId);
}
