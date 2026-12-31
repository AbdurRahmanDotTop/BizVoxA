import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createClient } from '@supabase/supabase-js';

const BASE = 'http://127.0.0.1:3000';
const ROOT = path.resolve(process.cwd(), '..');

function loadLocalEnv() {
  const txt = fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8');
  const map = {};
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) map[m[1]] = m[2].trim();
  }
  return map;
}

function readSuperAdminPassword() {
  const txt = fs.readFileSync(path.join(ROOT, 'docs', 'DEV-CREDENTIALS.local.md'), 'utf8');
  for (const line of txt.split(/\r?\n/)) {
    if (line.includes('superadmin@bizvoxa.top')) {
      const cells = line.split('|').slice(1, -1).map((s) => s.trim().replace(/^`|`$/g, ''));
      if (cells[2]) return cells[2];
    }
  }
  throw new Error('Could not parse superadmin password from DEV-CREDENTIALS.local.md');
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function stripeSig(rawBody, secret, ts = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
  return `t=${ts},v1=${sig}`;
}

async function main() {
  const env = loadLocalEnv();
  const pw = readSuperAdminPassword();
  const adminDb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const t = m.text();
      if (!t.includes('googletagmanager') && !t.includes('tawk.to')) consoleErrors.push(t);
    }
  });

  const created = {
    platformGwIds: [],
    tenantGwIds: [],
    customerPlanIds: [],
    intentIds: [],
    offlineClaimIds: [],
  };
  let starterPlanId = '';
  let originalStarterMonthly = null;
  let demoTenantId = '';

  try {
    // 1. Login via real browser UI against BizVoxa-Dev
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel(/Email/i).fill('superadmin@bizvoxa.top');
    await page.getByLabel(/Password/i).fill(pw);
    await page.getByRole('button', { name: /Sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
    console.log('1. LOGIN_OK ->', page.url());

    const api = async (url, init) => {
      return await page.evaluate(
        async ({ url: u, init: i }) => {
          const r = await fetch(u, i);
          const text = await r.text();
          let json = null;
          try { json = JSON.parse(text); } catch { /* noop */ }
          return { status: r.status, text, json };
        },
        { url, init }
      );
    };

    // 2. Verify /admin UI + axe-core + Platform Gateways tab
    await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    const adminAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const adminSerious = adminAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log('2. ADMIN_AXE_SERIOUS=', adminSerious.length, adminSerious.map((v) => v.id));
    assert(adminSerious.length === 0, `Admin axe serious violations: ${adminSerious.map((v) => v.id).join(',')}`);

    await page.getByRole('button', { name: /Platform Gateways & Revenue/i }).click();
    await page.getByText(/Configure Platform Payment Gateway/i).waitFor({ timeout: 5000 });
    const platTabAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const platTabSerious = platTabAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log('3. PLATFORM_GATEWAYS_TAB_OK AXE_SERIOUS=', platTabSerious.length, platTabSerious.map((v) => v.id));
    assert(platTabSerious.length === 0, `Platform Gateways tab axe violations: ${platTabSerious.map((v) => v.id).join(',')}`);

    // 3. Live Plans Edit -> /pricing & / Live Sync -> Revert!
    const plansRes = await api('/api/admin/plans');
    assert(plansRes.status === 200, 'GET /api/admin/plans 200');
    const plans = plansRes.json.data;
    const starter = plans.find((p) => p.code === 'starter');
    assert(Boolean(starter), 'starter plan exists');
    starterPlanId = starter.id;
    originalStarterMonthly = starter.monthly_price_minor;

    const patchRes = await api(`/api/admin/plans/${starterPlanId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ monthlyPriceMinor: 149900 }),
    });
    assert(patchRes.status === 200, 'PATCH starter plan 200');

    const cmsLive = await api('/api/public/cms/pricing');
    assert(cmsLive.json.source === 'database', `Expected source=database, got ${cmsLive.json.source}`);
    assert(cmsLive.json.hasLivePricing === true, 'Expected hasLivePricing=true');
    assert(cmsLive.json.plans.find((p) => p.code === 'starter')?.monthlyLabel.includes('1,499') === true, 'Expected Starter INR 1,499 / mo');
    const pricingHtml = await (await fetch(`${BASE}/pricing`)).text();
    const homeHtml = await (await fetch(`${BASE}/`)).text();
    assert(pricingHtml.includes('1,499'), '/pricing HTML reflects live edit');
    assert(homeHtml.includes('1,499'), '/ homepage HTML reflects live edit');
    console.log('4. LIVE_PRICING_SYNC_OK (INR 1,499 on /api, /pricing, /)');

    await api(`/api/admin/plans/${starterPlanId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ monthlyPriceMinor: originalStarterMonthly }),
    });
    starterPlanId = '';
    const pricingReverted = await (await fetch(`${BASE}/pricing`)).text();
    assert(pricingReverted.includes('Admin-set monthly price pending'), '/pricing reverted cleanly to placeholder');
    console.log('5. LIVE_PRICING_REVERTED_OK');

    // 4. System A — Platform Gateway CRUD + Stripe Prefix Guard + Webhook Separation
    const badStripe = await api('/api/admin/platform-gateways', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'stripe', environment: 'sandbox', displayLabel: 'Bad', keyId: 'pk_test_1', keySecret: 'sk_live_nope', webhookSecret: 'whsec_1' }),
    });
    assert(badStripe.status === 400, 'Platform Stripe rejects sk_live_ in sandbox');

    const platSecret = 'whsec_plat_e2e_test_999';
    const pgCreate = await api('/api/admin/platform-gateways', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'stripe', environment: 'sandbox', displayLabel: 'E2E Plat Stripe', keyId: 'pk_test_e2e', keySecret: 'sk_test_e2e_secret_12345', webhookSecret: platSecret }),
    });
    assert(pgCreate.status === 201, `Platform Stripe create 201 (got ${pgCreate.status})`);
    const platGwId = pgCreate.json.data.id;
    created.platformGwIds.push(platGwId);

    const pgList = await api('/api/admin/platform-gateways');
    assert(!pgList.text.includes('sk_test_e2e_secret_12345') && !pgList.text.includes(platSecret), 'Platform GET leaks zero secrets');

    const whBody = JSON.stringify({ id: `evt_plat_${Date.now()}`, type: 'checkout.session.completed' });
    const whBad = await fetch(`${BASE}/api/webhooks/platform-payments/stripe/${platGwId}`, {
      method: 'POST',
      headers: { 'stripe-signature': stripeSig(whBody, 'wrong_secret') },
      body: whBody,
    });
    assert(whBad.status === 401, 'Platform webhook rejects bad signature 401');

    const whOffline = await fetch(`${BASE}/api/webhooks/platform-payments/bank_transfer/${platGwId}`, { method: 'POST', body: '{}' });
    assert(whOffline.status === 400, 'Platform webhook rejects bank_transfer 400');

    const whGood = await fetch(`${BASE}/api/webhooks/platform-payments/stripe/${platGwId}`, {
      method: 'POST',
      headers: { 'stripe-signature': stripeSig(whBody, platSecret) },
      body: whBody,
    });
    assert(whGood.status === 200, `Platform webhook accepts valid DB-decrypted Stripe sig (got ${whGood.status})`);

    const crossWh = await fetch(`${BASE}/api/webhooks/payments/stripe/${platGwId}`, {
      method: 'POST',
      headers: { 'stripe-signature': stripeSig(whBody, platSecret) },
      body: whBody,
    });
    assert(crossWh.status === 503 || crossWh.status === 401, `Tenant webhook isolated from Platform connection (got ${crossWh.status})`);
    console.log('6. SYSTEM_A_PLATFORM_GATEWAY_AND_WEBHOOK_OK');

    // 5. System B — Tenant Gateways, Customer Plans, Bank Transfer Offline Queue
    const tenantsRes = await api('/api/admin/tenants');
    const demoTenant = tenantsRes.json.data.find((t) => t.slug === 'bizvoxa-demo');
    demoTenantId = demoTenant.id;

    const tgCreate = await api('/api/v1/payments/connections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'bank_transfer', displayLabel: 'E2E Tenant Bank', keyId: '987654321012', keySecret: 'HDFC0001234', webhookSecret: '' }),
    });
    assert(tgCreate.status === 201, `Tenant bank_transfer create 201 (got ${tgCreate.status})`);
    const tenantGwId = tgCreate.json.data.id;
    created.tenantGwIds.push(tenantGwId);

    const tgList = await api('/api/v1/payments/connections');
    assert(!tgList.text.includes('987654321012') && tgList.text.includes('1012'), 'Tenant bank account masked');
    assert(!tgList.text.includes(platGwId), 'Tenant GET never lists Platform gateway');
    assert(!pgList.text.includes(tenantGwId), 'Platform GET never lists Tenant gateway');

    const cpCreate = await api('/api/v1/payments/customer-plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: `e2e-pass-${Date.now().toString().slice(-5)}`, name: 'E2E Customer Pass', priceMinor: 49900, currency: 'INR', billingInterval: 'monthly' }),
    });
    assert(cpCreate.status === 201, 'Tenant customer plan create 201');
    created.customerPlanIds.push(cpCreate.json.data.id);

    const cmsAfter = await api('/api/public/cms/pricing');
    assert(!cmsAfter.text.includes('E2E Customer Pass'), 'Tenant customer plan never leaks to public /pricing');

    const offIntent = await api('/api/v1/payments/links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        purposeType: 'manual',
        connectionId: tenantGwId,
        amountMinor: 50000,
        currency: 'INR',
        provider: 'bank_transfer',
        customerName: 'E2E Bank Customer',
        offlineReferenceNote: 'UTR-E2E-12345',
        idempotencyKey: `e2e-off-${crypto.randomUUID()}`,
      }),
    });
    assert(offIntent.status === 201, 'Tenant bank_transfer intent 201');
    const offData = offIntent.json.data;
    assert(offData.status === 'offline_awaiting_verification', 'Offline intent strictly awaits verification');
    created.intentIds.push(offData.id);
    if (offData.offlineClaimId) created.offlineClaimIds.push(offData.offlineClaimId);
    console.log('7. SYSTEM_B_TENANT_GATEWAY_PLAN_OFFLINE_ISOLATION_OK');

    // 6. Visit /payments and /book/bizvoxa-demo + axe-core checks
    await page.goto(`${BASE}/payments`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    const payAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const paySerious = payAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log('8. PAYMENTS_AXE_SERIOUS=', paySerious.length, paySerious.map((v) => v.id));
    await page.getByRole('button', { name: /My Gateways/i }).click();
    await page.getByText(/E2E Tenant Bank/i).waitFor({ timeout: 5000 });
    assert(paySerious.length === 0, `Payments axe serious violations: ${paySerious.map((v) => v.id).join(',')}`);

    const pubBook = await (await fetch(`${BASE}/api/public/book/bizvoxa-demo`)).json();
    assert(pubBook.found === true, '/api/public/book/bizvoxa-demo returns found=true');
    await page.goto(`${BASE}/book/bizvoxa-demo`, { waitUntil: 'networkidle' });
    const bookAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const bookSerious = bookAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log('9. PUBLIC_BOOK_OK AXE_SERIOUS=', bookSerious.length);
    assert(bookSerious.length === 0, `Public book axe serious violations: ${bookSerious.map((v) => v.id).join(',')}`);

    assert(consoleErrors.length === 0, `Browser console errors: ${consoleErrors.join(' | ')}`);
    console.log('10. ZERO_CONSOLE_ERRORS=TRUE — ALL LIVE E2E CHECKS PASSED!');
  } finally {
    if (starterPlanId) {
      await adminDb.from('plans').update({ monthly_price_minor: originalStarterMonthly }).eq('id', starterPlanId);
    }
    for (const id of created.offlineClaimIds) await adminDb.from('offline_payment_records').delete().eq('id', id);
    for (const id of created.intentIds) await adminDb.from('payment_intents').delete().eq('id', id);
    for (const id of created.customerPlanIds) await adminDb.from('tenant_customer_plans').delete().eq('id', id);
    for (const id of created.tenantGwIds) await adminDb.from('payment_provider_connections').delete().eq('id', id);
    for (const id of created.platformGwIds) {
      await adminDb.from('platform_webhook_events').delete().eq('connection_id', id);
      await adminDb.from('platform_payment_provider_connections').delete().eq('id', id);
    }
    if (demoTenantId) {
      await adminDb.from('audit_logs').delete().eq('tenant_id', demoTenantId).in('action', ['tenant_gateway.created', 'tenant_customer_plan.created']);
    }
    await adminDb.from('audit_logs').delete().is('tenant_id', null).in('action', ['platform_gateway.created', 'plan.updated']);
    await browser.close();
  }
}

main().catch((err) => {
  console.error('LIVE_E2E_FAILED:', err);
  process.exit(1);
});
