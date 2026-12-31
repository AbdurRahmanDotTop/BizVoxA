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
const EMAIL = `zz-v41-${STAMP}@bizvoxa.invalid`;
const PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;

let userId = null;
let accountId = null;
let tenantId = null;
let subId = null;
let pipelineId = null;
let browser = null;

async function ensureLegacyAccount(uid, name) {
  const { data: existing } = await admin.from('accounts').select('id').eq('owner_user_id', uid).maybeSingle();
  if (existing?.id) return existing.id;
  const { data: created, error } = await admin.from('accounts').insert({ name, owner_user_id: uid, default_currency: 'USD' }).select('id').single();
  if (error) throw error;
  await admin.from('account_members').upsert({ account_id: created.id, user_id: uid, role: 'owner' }, { onConflict: 'account_id,user_id' });
  return created.id;
}

async function login(ctx) {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', PASS);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 25000 }),
    page.click('button[type="submit"]'),
  ]);
  return page;
}

async function checkA11yAndOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(overflow <= 2, `${label}: horizontal overflow ${overflow}px`);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  const bad = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  if (bad.length > 0) {
    console.error(`${label} A11Y VIOLATIONS:`, JSON.stringify(bad.map((b) => ({ id: b.id, impact: b.impact, nodes: b.nodes.map((n) => n.target) })), null, 2));
  }
  assert.equal(bad.length, 0, `${label}: ${bad.length} serious/critical axe violations`);
  console.log(`PASS a11y+overflow ${label} (overflow=${overflow}px, violations=0)`);
}

try {
  // Fetch authoritative DB currencies & plans
  const { data: dbCurs } = await admin.from('currencies').select('code, is_active, is_default').order('sort_order');
  const activeCodes = (dbCurs ?? []).filter((c) => c.is_active).map((c) => c.code);
  const inactiveCodes = (dbCurs ?? []).filter((c) => !c.is_active).map((c) => c.code);
  assert(activeCodes.includes('INR') && activeCodes.includes('USD'), 'INR & USD must be active');
  assert(inactiveCodes.length > 0, 'Expect inactive currencies to verify filtering');

  const { data: plans } = await admin.from('plans').select('id, code, name, sort_order, is_custom_quote').eq('is_active', true).order('sort_order');
  const planByCode = Object.fromEntries((plans ?? []).map((p) => [p.code, p]));
  assert(planByCode.starter && planByCode.growth && planByCode.business && planByCode.agency);

  // Create ephemeral tenant & user starting on Starter plan
  const uRes = await admin.auth.admin.createUser({ email: EMAIL, password: PASS, email_confirm: true, user_metadata: { full_name: 'V41 Currency Upgrade Tester' } });
  if (uRes.error || !uRes.data.user) throw uRes.error ?? new Error('user create failed');
  userId = uRes.data.user.id;
  accountId = await ensureLegacyAccount(userId, `ZZ V41 Co ${STAMP}`);

  const { data: tRow, error: tErr } = await admin.from('tenants').insert({
    name: `ZZ V41 Co ${STAMP}`,
    slug: `zz-v41-${STAMP}`,
    status: 'active',
    email_verified: true,
    email_verified_at: new Date().toISOString(),
    payment_verification_status: 'verified',
    account_activation_status: 'active',
    selected_plan_id: planByCode.starter.id,
    legacy_account_id: accountId,
  }).select('id').single();
  if (tErr) throw tErr;
  tenantId = tRow.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenantId, user_id: userId, role: 'owner', is_active: true });

  const { data: subRow, error: sErr } = await admin.from('subscriptions').insert({
    tenant_id: tenantId,
    plan_id: planByCode.starter.id,
    status: 'active',
    billing_interval: 'monthly',
  }).select('id').single();
  if (sErr) throw sErr;
  subId = subRow.id;

  // Create pipeline + stage so New Deal modal opens cleanly
  const { data: pRow, error: pErr } = await admin.from('pipelines').insert({
    user_id: userId,
    account_id: accountId,
    name: `V41 Sales Pipeline ${STAMP}`,
  }).select('id').single();
  if (pErr) throw pErr;
  pipelineId = pRow.id;
  await admin.from('pipeline_stages').insert({ pipeline_id: pipelineId, name: 'New Lead', color: '#006B5C', position: 0 });

  browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await login(ctx);

  // 1. Dynamic Currency Selection on /pipelines + New Deal Modal
  await page.goto(`${BASE}/pipelines`, { waitUntil: 'networkidle' });
  await page.waitForSelector('button:has-text("Add Deal")', { timeout: 15000 });

  // Verify inactive currencies are NOT offered in header CurrencySelector
  const headerSelect = page.locator('select[aria-label="Pipeline currency"]');
  const headerOptions = await headerSelect.locator('option').allTextContents();
  for (const inact of inactiveCodes) {
    assert(!headerOptions.some((o) => o.startsWith(`${inact} `)), `Inactive currency ${inact} MUST NOT appear in Pipeline currency selector`);
  }
  // Switch global currency to INR via header selector -> persists to DB + cookie
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/account') && r.request().method() === 'PATCH' && r.status() === 200),
    headerSelect.selectOption('INR'),
  ]);
  await page.waitForFunction(() => document.body.innerText.includes('₹0'));
  console.log('PASS /pipelines header selector updates KPI symbols to ₹0 and excludes inactive currencies');

  // Open New Deal modal & check dynamic symbol switching inside Value input (NO hardcoded $)
  await page.click('button:has-text("Add Deal")');
  const modalCur = page.locator('select[aria-label="Currency"]');
  await modalCur.waitFor({ timeout: 10000 });
  const modalOptions = await modalCur.locator('option').allTextContents();
  for (const inact of inactiveCodes) {
    assert(!modalOptions.some((o) => o.startsWith(`${inact} `)), `Inactive currency ${inact} MUST NOT appear in New Deal dropdown`);
  }
  assert(await page.locator('div.relative span:has-text("₹")').count() >= 1, 'New Deal Value input must display ₹ when INR is selected');
  await modalCur.selectOption('USD');
  assert(await page.locator('div.relative span:has-text("$")').count() >= 1, 'New Deal Value input must switch to $ when USD is selected');
  await modalCur.selectOption('EUR');
  assert(await page.locator('div.relative span:has-text("€")').count() >= 1, 'New Deal Value input must switch to € when EUR is selected');
  await page.keyboard.press('Escape');
  console.log('PASS New Deal modal symbol updates dynamically (₹ -> $ -> €) and excludes inactive currencies');

  // Confirm INR persisted across page reload AND in DB `accounts.default_currency`
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.body.innerText.includes('₹0'));
  const { data: acctCheck } = await admin.from('accounts').select('default_currency').eq('id', accountId).single();
  assert.equal(acctCheck?.default_currency, 'INR', 'accounts.default_currency must persist INR in DB');
  console.log('PASS INR persisted across reload and saved in accounts.default_currency');

  // Verify PATCH /api/account rejects inactive currency cleanly with HTTP 400
  const badCur = await ctx.request.patch(`${BASE}/api/account`, { data: { defaultCurrency: inactiveCodes[0] } });
  assert.equal(badCur.status(), 400, `Expected 400 for inactive currency ${inactiveCodes[0]}`);
  console.log(`PASS PATCH /api/account rejects inactive currency (${inactiveCodes[0]}) with HTTP 400`);

  // 2. Dynamic Next-Higher-Plan Selection across ALL 4 tiers on /settings/billing
  const transitions = [
    { current: 'starter', expectedTarget: planByCode.growth.id, label: 'Starter -> Growth' },
    { current: 'growth', expectedTarget: planByCode.business.id, label: 'Growth -> Business' },
    { current: 'business', expectedTarget: planByCode.agency.id, label: 'Business -> Agency' },
    { current: 'agency', expectedTarget: '', label: 'Agency -> No higher plan available' },
  ];

  for (const step of transitions) {
    await admin.from('subscriptions').update({ plan_id: planByCode[step.current].id }).eq('id', subId);
    await page.goto(`${BASE}/settings/billing`, { waitUntil: 'networkidle' });
    const targetSel = page.locator('select[aria-label="Target Plan"]');
    await targetSel.waitFor({ timeout: 15000 });
    await page.waitForFunction(
      (exp) => {
        const el = document.querySelector('select[aria-label="Target Plan"]');
        return el && el.value === exp;
      },
      step.expectedTarget,
      { timeout: 10000 }
    );
    const actualVal = await targetSel.inputValue();
    assert.equal(actualVal, step.expectedTarget, `${step.label}: expected targetPlanId=${step.expectedTarget}, got ${actualVal}`);
    if (step.current === 'agency') {
      assert(await page.locator('text=no higher plan available').count() >= 1, 'Agency must display highest-plan notice');
    }
    console.log(`PASS /settings/billing default upgrade: ${step.label}`);
  }

  // Test currency switch on /settings/billing changes symbol from ₹ to $ cleanly
  await page.locator('select[aria-label="Target Plan"]').selectOption(planByCode.starter.id);
  await page.locator('select[aria-label="Billing currency"]').selectOption('USD');
  await page.waitForFunction(() => document.body.innerText.includes('Payable (USD)') && document.body.innerText.includes('$'));
  await page.locator('select[aria-label="Billing currency"]').selectOption('INR');
  await page.waitForFunction(() => document.body.innerText.includes('Payable (INR)') && document.body.innerText.includes('₹'));
  console.log('PASS /settings/billing currency selector dynamically switches Payable symbol ($ <-> ₹)');

  // 3. Responsive + WCAG AA axe-core checks on Desktop & Mobile
  await checkA11yAndOverflow(page, '/settings/billing desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await checkA11yAndOverflow(page, '/settings/billing mobile');

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`${BASE}/settings?tab=deals`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=Preview:', { timeout: 15000 });
  const dealsOpts = await page.locator(`select[aria-label]`).first().locator('option').allTextContents();
  for (const inact of inactiveCodes) {
    assert(!dealsOpts.some((o) => o.startsWith(`${inact} `)), `Inactive currency ${inact} must not appear in Deals Settings`);
  }
  await checkA11yAndOverflow(page, '/settings?tab=deals desktop');
  console.log('PASS /settings?tab=deals dynamic currencies + preview + a11y');

  await ctx.close();
  console.log('ALL V4.1.0 LIVE CURRENCY & UPGRADE PLAN VERIFICATIONS PASSED!');
} finally {
  if (browser) try { await browser.close(); } catch {}
  if (pipelineId) {
    await admin.from('deals').delete().eq('pipeline_id', pipelineId);
    await admin.from('pipeline_stages').delete().eq('pipeline_id', pipelineId);
    await admin.from('pipelines').delete().eq('id', pipelineId);
  }
  if (tenantId) {
    await admin.from('audit_logs').delete().eq('tenant_id', tenantId);
    await admin.from('subscriptions').delete().eq('tenant_id', tenantId);
    await admin.from('tenant_memberships').delete().eq('tenant_id', tenantId);
    await admin.from('tenants').delete().eq('id', tenantId);
  }
  if (userId) {
    if (accountId) {
      await admin.from('account_members').delete().eq('account_id', accountId);
      await admin.from('profiles').delete().eq('user_id', userId);
      await admin.from('accounts').delete().eq('id', accountId);
    }
    const { data: extras } = await admin.from('accounts').select('id').eq('owner_user_id', userId);
    for (const a of extras ?? []) {
      await admin.from('account_members').delete().eq('account_id', a.id);
      await admin.from('profiles').delete().eq('user_id', userId);
      await admin.from('accounts').delete().eq('id', a.id);
    }
    await admin.from('profiles').delete().eq('user_id', userId);
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) console.error('CLEANUP DELETE FAILED:', userId, error.message);
  }
  const { data: leftover } = await admin.auth.admin.listUsers({ perPage: 200 });
  const bad = (leftover?.users ?? []).filter((u) => u.email?.endsWith('@bizvoxa.invalid'));
  console.log(`LEFTOVER @bizvoxa.invalid: ${bad.length} | TOTAL USERS: ${leftover?.users?.length ?? 0}`);
}
