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
  const adminPw = readSuperAdminPassword();
  const adminDb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const browser = await chromium.launch();
  const cleanup = { userIds: [], gwIds: [], intentIds: [], invoiceIds: [] };

  try {
    // 1. Pricing -> Signup exact plan/interval/currency carry-forward
    const pubCtx = await browser.newContext();
    const pubPage = await pubCtx.newPage();
    await pubPage.goto(`${BASE}/pricing`, { waitUntil: 'domcontentloaded' });
    await pubPage.getByRole('button', { name: 'Annual' }).click();
    const businessCardLink = pubPage
      .locator('a[href*="/signup?plan=business"]')
      .first();
    const href = await businessCardLink.getAttribute('href');
    assert(href && href.includes('plan=business') && href.includes('interval=annual'), `Expected business+annual signup link, got ${href}`);
    await businessCardLink.click();
    await pubPage.waitForURL((u) => u.pathname === '/signup', { timeout: 10000 });
    await pubPage.getByText(/Selected:\s*Business/i).waitFor({ timeout: 10000 });
    assert(await pubPage.getByText(/Selected:\s*Business/i).isVisible(), 'Business plan preserved on /signup');
    assert(await pubPage.getByText(/annual/i).first().isVisible(), 'Annual cycle preserved on /signup');
    await pubCtx.close();
    console.log('1. PRICING_TO_SIGNUP_PLAN_CARRY_FORWARD_OK');

    // Login as Super Admin
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel(/Email/i).fill('superadmin@bizvoxa.top');
    await page.getByLabel(/Password/i).fill(adminPw);
    await page.getByRole('button', { name: /Sign in/i }).click();
    await page.waitForURL((u) => u.pathname.startsWith('/dashboard'), { timeout: 15000 });

    const api = async (url, init) =>
      page.evaluate(
        async ({ url: u, init: i }) => {
          const r = await fetch(u, i);
          const text = await r.text();
          let json = null;
          try { json = JSON.parse(text); } catch { /* noop */ }
          return { status: r.status, text, json };
        },
        { url, init }
      );

    // 2. Sidebar URL persistence across browser refresh
    await page.goto(`${BASE}/admin?tab=users`, { waitUntil: 'domcontentloaded' });
    await page.getByText(/User & Role Management/i).waitFor({ timeout: 10000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText(/User & Role Management/i).waitFor({ timeout: 10000 });
    const usersAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const usersSerious = usersAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /admin?tab=users: serious=${usersSerious.length}`, usersSerious.map((v) => v.id));
    assert(usersSerious.length === 0, `/admin?tab=users axe violations: ${usersSerious.map((v) => v.id).join(',')}`);

    await page.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
    await page.getByText(/Payment Verification & Admin Approvals/i).waitFor({ timeout: 10000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText(/Payment Verification & Admin Approvals/i).waitFor({ timeout: 10000 });
    const pgAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const pgSerious = pgAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /admin?tab=platform-gateways: serious=${pgSerious.length}`, pgSerious.map((v) => v.id));
    assert(pgSerious.length === 0, `/admin?tab=platform-gateways axe violations: ${pgSerious.map((v) => v.id).join(',')}`);
    console.log('2. SIDEBAR_TAB_PERSISTENCE_ON_REFRESH_OK');

    // 3. Clean up real orphan test users via FIXED DELETE /api/admin/users/[id]
    const allUsersRes = await api('/api/admin/users');
    assert(allUsersRes.status === 200, 'GET /api/admin/users 200');
    const orphans = (allUsersRes.json.data || []).filter((u) => u.email.includes('e2e.starter.') && u.email.endsWith('@bizvoxa-test.invalid'));
    for (const o of orphans) {
      const dRes = await api(`/api/admin/users/${o.id}`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmEmail: o.email, deleteSoloTenant: true }),
      });
      assert(dRes.status === 200, `Expected 200 deleting orphan ${o.email}, got ${dRes.status} ${dRes.text}`);
      console.log(`   Deleted orphan user cleanly: ${o.email}`);
    }

    // Full User CRUD: Create -> Read -> Edit -> Suspend -> Activate -> Delete
    const ts = Date.now();
    const tmpEmail = `v32.crud.${ts}@bizvoxa-test.invalid`;
    const cRes = await api('/api/admin/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: tmpEmail,
        password: `BvX!Crud${ts}`,
        fullName: 'CRUD User One',
      }),
    });
    assert(cRes.status === 201, `Create user 201 (got ${cRes.status} ${cRes.text})`);
    const tmpUserId = cRes.json.data.id;
    cleanup.userIds.push(tmpUserId);

    const pRes = await api(`/api/admin/users/${tmpUserId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fullName: 'CRUD User Renamed' }),
    });
    assert(pRes.status === 200, `Edit user name 200 (got ${pRes.status} ${pRes.text})`);

    const rRes = await api(`/api/admin/users/${tmpUserId}`);
    assert(rRes.status === 200 && rRes.json.data.fullName === 'CRUD User Renamed', 'Read user reflects updated name');

    const susRes = await api(`/api/admin/users/${tmpUserId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'suspend' }),
    });
    assert(susRes.status === 200, 'Suspend user 200');
    const actRes = await api(`/api/admin/users/${tmpUserId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'activate' }),
    });
    assert(actRes.status === 200, 'Activate user 200');

    const delRes = await api(`/api/admin/users/${tmpUserId}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmEmail: tmpEmail, deleteSoloTenant: true }),
    });
    assert(delRes.status === 200, `Delete CRUD user 200 (got ${delRes.status} ${delRes.text})`);
    cleanup.userIds = cleanup.userIds.filter((x) => x !== tmpUserId);
    console.log('3. USER_MANAGEMENT_FULL_CRUD_AND_ORPHAN_DELETE_OK');

    // 4. Full Admin Payment Approvals CRUD + search/filter/audit
    const { data: demoT } = await adminDb.from('tenants').select('id').eq('slug', 'bizvoxa-demo').single();
    const { data: starterP } = await adminDb.from('plans').select('id').eq('code', 'starter').single();
    const createPay = await api('/api/admin/platform-revenue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'platform_invoice',
        tenantId: demoT.id,
        planId: starterP.id,
        billingInterval: 'monthly',
        provider: 'upi_qr',
        purpose: 'addon',
        amountMinor: 99900,
        currency: 'INR',
        offlineReferenceNote: `UTR-V32-${ts}`,
      }),
    });
    assert(createPay.status === 201, `Create approval record 201 (got ${createPay.status} ${createPay.text})`);
    const payId = createPay.json.intent.id;
    const invId = createPay.json.invoice.id;
    cleanup.intentIds.push(payId);
    cleanup.invoiceIds.push(invId);

    const searchRes = await api(`/api/admin/platform-revenue?q=UTR-V32-${ts}&status=offline_awaiting_verification`);
    assert(searchRes.status === 200 && searchRes.json.intents.some((x) => x.id === payId), 'Search+filter finds newly created approval record');

    const editPay = await api('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId: payId, action: 'edit', offlineReferenceNote: `UTR-V32-EDITED-${ts}`, reason: 'Corrected UTR typo' }),
    });
    assert(editPay.status === 200, 'Edit approval record 200');

    const rejPay = await api('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId: payId, action: 'reject_offline', reason: 'E2E rejection test reason' }),
    });
    assert(rejPay.status === 200, 'Reject approval record 200');

    const afterRejList = await api(`/api/admin/platform-revenue?q=UTR-V32-EDITED-${ts}`);
    const rowAfterRej = afterRejList.json.intents.find((x) => x.id === payId);
    assert(rowAfterRej && rowAfterRej.rejection_reason === 'E2E rejection test reason' && rowAfterRej.history.length >= 2, 'Audit history and rejection reason stored');

    const delPay = await api(`/api/admin/platform-revenue?id=${payId}`, { method: 'DELETE' });
    assert(delPay.status === 200, `Delete approval record 200 (got ${delPay.status} ${delPay.text})`);
    cleanup.intentIds = cleanup.intentIds.filter((x) => x !== payId);
    console.log('4. ADMIN_PAYMENT_APPROVALS_FULL_CRUD_OK');

    // 5. Dynamic exact-amount QR code + Bank Transfer details on /settings/billing
    await page.goto(`${BASE}/settings/billing`, { waitUntil: 'domcontentloaded' });
    await page.getByText(/Subscription, Billing & Plan Upgrades/i).waitFor({ timeout: 10000 });
    const methodSelect = page.getByLabel(/Payment Method/i);
    await methodSelect.selectOption({ label: 'UPI / QR Code / VPA (Manual Verification)' });
    const qrMonthly = await page.locator('img[alt*="Dynamic UPI QR code"]').getAttribute('src');
    assert(qrMonthly && qrMonthly.startsWith('data:image/png;base64,'), 'Monthly dynamic UPI QR PNG generated');
    const encodedMonthly = await page.getByText(/Encoded:/i).innerText();

    await page.getByLabel(/Billing Cycle/i).selectOption('annual');
    await page.waitForTimeout(300);
    const qrAnnual = await page.locator('img[alt*="Dynamic UPI QR code"]').getAttribute('src');
    const encodedAnnual = await page.getByText(/Encoded:/i).innerText();
    assert(qrAnnual && qrAnnual !== qrMonthly && encodedAnnual !== encodedMonthly, `QR must change dynamically with billing cycle (${encodedMonthly} vs ${encodedAnnual})`);
    console.log(`   Dynamic QR verified: ${encodedMonthly} -> ${encodedAnnual}`);

    // Direct Bank Transfer notice or configured details
    await methodSelect.selectOption({ label: 'Direct Bank Transfer (NEFT / RTGS / IMPS / UPI)' });
    await page.getByText(/Direct Bank Transfer Details/i).waitFor({ timeout: 5000 });

    const billAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const billSerious = billAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /settings/billing (with QR/Bank): serious=${billSerious.length}`, billSerious.map((v) => v.id));
    assert(billSerious.length === 0, `/settings/billing axe violations: ${billSerious.map((v) => v.id).join(',')}`);
    console.log('5. DYNAMIC_QR_AND_BANK_DETAILS_UI_OK');

    // Confirm bahoyad313 company's existing 3 pending submissions are untouched
    const existingRes = await api('/api/admin/platform-revenue?q=bahoyad313');
    assert(existingRes.status === 200 && existingRes.json.intents.length >= 1, 'bahoyad313 company pending submissions visible in Admin Approvals!');
    console.log(`6. EXISTING_TENANT_SUBMISSIONS_VISIBLE_OK count=${existingRes.json.intents.length}`);

    await ctx.close();
  } finally {
    for (const id of cleanup.intentIds) await adminDb.from('platform_payment_intents').delete().eq('id', id);
    for (const id of cleanup.invoiceIds) await adminDb.from('platform_invoices').delete().eq('id', id);
    for (const id of cleanup.userIds) {
      try { await adminDb.auth.admin.deleteUser(id); } catch { /* ignore */ }
    }
    await browser.close();
  }
}

main().catch((err) => {
  console.error('LIVE_V32_FAILED:', err);
  process.exit(1);
});
