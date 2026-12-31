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
  throw new Error('Could not parse superadmin password');
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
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

  let starterPlanId = '';
  let usdPriceRowId = '';

  try {
    // 1. Verify official BizVoxa logo on ALL auth pages + zero "CRM Template for WhatsApp"
    for (const route of ['/login', '/signup', '/forgot-password']) {
      await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle' });
      const imgs = await page.locator('img[src*="/brand/bizvoxa-"]').count();
      assert(imgs >= 1, `Expected official BizVoxa logo on ${route}, found ${imgs}`);
      const text = await page.locator('body').innerText();
      assert(!/CRM Template for WhatsApp/i.test(text), `Legacy WACRM tagline found on ${route}`);
    }
    console.log('1. AUTH_LOGOS_AND_COPY_OK (/login, /signup, /forgot-password)');

    // 2. Public global-config exposes active currencies ONLY (excludes inactive seeded CNY)
    const gcRes = await fetch(`${BASE}/api/public/global-config`);
    assert(gcRes.status === 200, 'GET /api/public/global-config 200');
    const gc = await gcRes.json();
    assert(gc.defaultCurrency === 'INR', `Expected default INR, got ${gc.defaultCurrency}`);
    assert(gc.currencies.some((c) => c.code === 'USD'), 'USD is active');
    assert(!gc.currencies.some((c) => c.code === 'CNY'), 'Inactive CNY excluded from public config');
    console.log('2. PUBLIC_GLOBAL_CONFIG_OK active=', gc.currencies.length);

    // 3. Login & inspect Branding & Currencies tab + axe-core
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel(/Email/i).fill('superadmin@bizvoxa.top');
    await page.getByLabel(/Password/i).fill(pw);
    await page.getByRole('button', { name: /Sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });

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

    await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle' });
    await page.getByRole('complementary', { name: 'Super Admin navigation' }).getByRole('button', { name: 'Branding & Currencies' }).click();
    await page.getByText(/Centralized Platform Logo & Identity/i).waitFor({ timeout: 5000 });
    const tabAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const serious = tabAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log('3. BRANDING_CURRENCIES_TAB_OK AXE_SERIOUS=', serious.length, serious.map((v) => v.id));
    assert(serious.length === 0, `Branding & Currencies axe violations: ${serious.map((v) => v.id).join(',')}`);

    // 4. XSS guard on branding logo URL
    const badBrand = await api('/api/admin/branding', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        brand: { brandName: 'BizVoxa', iconUrl: 'javascript:alert(1)', fullLogoUrl: '/brand/bizvoxa-logo.svg', tagline: 'Test' },
      }),
    });
    assert(badBrand.status === 400, `Expected 400 on javascript: logo URL, got ${badBrand.status}`);
    console.log('4. BRAND_XSS_GUARD_OK');

    // 5. Full Currency CRUD: Add CHF -> active -> deactivate -> excluded -> delete; cannot delete default INR
    const addChf = await api('/api/admin/currencies', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'CHF', name: 'Swiss Franc', symbol: 'Fr', decimalDigits: 2, formatLocale: 'de-CH' }),
    });
    assert(addChf.status === 201, `Add CHF 201 (got ${addChf.status})`);
    const gcWithChf = await (await fetch(`${BASE}/api/public/global-config`)).json();
    assert(gcWithChf.currencies.some((c) => c.code === 'CHF'), 'Active CHF visible globally');

    const offChf = await api('/api/admin/currencies', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'CHF', isActive: false }),
    });
    assert(offChf.status === 200, 'Deactivate CHF 200');
    const gcNoChf = await (await fetch(`${BASE}/api/public/global-config`)).json();
    assert(!gcNoChf.currencies.some((c) => c.code === 'CHF'), 'Deactivated CHF hidden from selectors');

    const delDefault = await api('/api/admin/currencies?code=INR', { method: 'DELETE' });
    assert(delDefault.status === 409, 'Deleting default INR blocked 409');

    const delChf = await api('/api/admin/currencies?code=CHF', { method: 'DELETE' });
    assert(delChf.status === 200, 'Delete CHF 200');
    console.log('5. CURRENCY_CRUD_AND_DEFAULT_GUARD_OK');

    // 6. Per-Currency Plan Pricing Matrix + live /pricing dropdown switch
    const plansRes = await api('/api/admin/plans');
    const starter = plansRes.json.data.find((p) => p.code === 'starter');
    starterPlanId = starter.id;

    const putInr = await api('/api/admin/plan-prices', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ planId: starterPlanId, currencyCode: 'INR', monthlyPriceMinor: 149900, annualPriceMinor: 1499000 }),
    });
    const putUsd = await api('/api/admin/plan-prices', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ planId: starterPlanId, currencyCode: 'USD', monthlyPriceMinor: 1900, annualPriceMinor: 19000 }),
    });
    assert(putInr.status === 200 && putUsd.status === 200, 'PUT INR & USD plan_prices 200');
    usdPriceRowId = putUsd.json.data.id;

    const cmsInr = await (await fetch(`${BASE}/api/public/cms/pricing?currency=INR`)).json();
    const cmsUsd = await (await fetch(`${BASE}/api/public/cms/pricing?currency=USD`)).json();
    assert(cmsInr.plans.find((p) => p.code === 'starter').monthlyLabel.includes('1,499'), 'INR shows ₹1,499');
    assert(cmsUsd.plans.find((p) => p.code === 'starter').monthlyLabel.includes('$19'), 'USD shows $19');

    await page.goto(`${BASE}/pricing`, { waitUntil: 'networkidle' });
    await page.getByLabel('Pricing display currency').selectOption('USD');
    await page.waitForTimeout(300);
    const pricingTextUsd = await page.locator('main').innerText();
    assert(pricingTextUsd.includes('$19 / mo'), '/pricing switches live to USD $19 / mo');
    await page.getByLabel('Pricing display currency').selectOption('INR');
    await page.waitForTimeout(300);
    const pricingTextInr = await page.locator('main').innerText();
    assert(pricingTextInr.includes('1,499 / mo'), '/pricing switches live back to INR ₹1,499 / mo');
    console.log('6. MULTI_CURRENCY_PLAN_PRICING_SWITCH_OK');

    // 7. Verify /bookings & /payments consume centralized active currencies with 0 axe violations
    for (const dashRoute of ['/bookings', '/payments']) {
      await page.goto(`${BASE}${dashRoute}`, { waitUntil: 'networkidle' });
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const s = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      assert(s.length === 0, `${dashRoute} axe violations: ${s.map((v) => v.id).join(',')}`);
    }
    console.log('7. DASHBOARD_CURRENCY_MODULES_AXE_OK — ALL v2.1 CHECKS PASSED!');
  } finally {
    if (usdPriceRowId) await adminDb.from('plan_prices').delete().eq('id', usdPriceRowId);
    if (starterPlanId) {
      await adminDb.from('plan_prices').update({ monthly_price_minor: null, annual_price_minor: null }).eq('plan_id', starterPlanId).eq('currency_code', 'INR');
      await adminDb.from('plans').update({ monthly_price_minor: null, annual_price_minor: null }).eq('id', starterPlanId);
    }
    await adminDb.from('currencies').delete().eq('code', 'CHF');
    await adminDb.from('audit_logs').delete().is('tenant_id', null).in('action', ['currency.created', 'currency.updated', 'currency.deleted', 'plan_price.upserted']);
    await browser.close();
  }
}

main().catch((err) => {
  console.error('LIVE_V21_FAILED:', err);
  process.exit(1);
});
