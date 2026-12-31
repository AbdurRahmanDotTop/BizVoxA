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

  const cleanup = { tenantIds: [], gwIds: [], intentIds: [], invoiceIds: [] };
  let demoTenantId = '';

  try {
    // 1. Existing backfilled bizvoxa-demo account can log in & access /dashboard cleanly
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel(/Email/i).fill('superadmin@bizvoxa.top');
    await page.getByLabel(/Password/i).fill(pw);
    await page.getByRole('button', { name: /Sign in/i }).click();
    await page.waitForURL((u) => u.pathname.startsWith('/dashboard'), { timeout: 15000 });
    console.log('1. EXISTING_ACCOUNT_BACKFILLED_DASHBOARD_OK');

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

    // 2. PayGlocal platform gateway + x-gl-digest webhook + auto-activation test
    const glSecret = 'gl_wh_live_e2e_secret_777';
    const gwRes = await api('/api/admin/platform-gateways', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'payglocal',
        environment: 'sandbox',
        displayLabel: 'E2E PayGlocal Sandbox',
        keyId: 'mid_e2e::kid_e2e',
        keySecret: 'mock-rs256-key-placeholder',
        webhookSecret: glSecret,
      }),
    });
    assert(gwRes.status === 201, `PayGlocal create 201 (got ${gwRes.status})`);
    const glGwId = gwRes.json.data.id;
    cleanup.gwIds.push(glGwId);

    // upi_qr webhook MUST fail with 400
    const upiWh = await fetch(`${BASE}/api/webhooks/platform-payments/upi_qr/${glGwId}`, { method: 'POST', body: '{}' });
    assert(upiWh.status === 400, 'upi_qr webhook rejected 400');

    // Create temporary unactivated tenant (email verified, payment pending)
    const slug = `e2e-act-${Date.now().toString().slice(-6)}`;
    const { data: tmpTenant, error: tErr } = await adminDb
      .from('tenants')
      .insert({
        name: 'E2E Activation Corp',
        slug,
        status: 'trialing',
        email_verified: true,
        email_verified_at: new Date().toISOString(),
        payment_verification_status: 'pending_gateway',
        account_activation_status: 'pending_payment',
      })
      .select('id')
      .single();
    assert(!tErr && tmpTenant?.id, 'Temp tenant created');
    cleanup.tenantIds.push(tmpTenant.id);

    const txnKey = `act-gl-${Date.now()}`;
    const { data: tmpInv } = await adminDb
      .from('platform_invoices')
      .insert({ tenant_id: tmpTenant.id, invoice_number: `BVX-E2E-${Date.now()}`, total_minor: 99900, currency: 'INR', status: 'open' })
      .select('id')
      .single();
    cleanup.invoiceIds.push(tmpInv.id);

    const { data: tmpIntent } = await adminDb
      .from('platform_payment_intents')
      .insert({
        tenant_id: tmpTenant.id,
        platform_invoice_id: tmpInv.id,
        connection_id: glGwId,
        provider: 'payglocal',
        purpose: 'subscription',
        amount_minor: 99900,
        currency: 'INR',
        status: 'created',
        idempotency_key: txnKey,
        is_activation_payment: true,
      })
      .select('id')
      .single();
    cleanup.intentIds.push(tmpIntent.id);

    // Invalid digest -> 401 & tenant MUST stay pending_payment!
    const rawBody = JSON.stringify({ gid: `gl_${Date.now()}`, merchantTxnId: txnKey, status: 'SENT_FOR_CAPTURE' });
    const badWh = await fetch(`${BASE}/api/webhooks/platform-payments/payglocal/${glGwId}`, {
      method: 'POST',
      headers: { 'x-gl-digest': 'bad-digest' },
      body: rawBody,
    });
    assert(badWh.status === 401, 'PayGlocal bad digest rejected 401');

    // Valid digest -> 200 & tenant AUTOMATICALLY flips to active!
    const validDigest = crypto.createHmac('sha256', glSecret).update(rawBody, 'utf8').digest('hex');
    const okWh = await fetch(`${BASE}/api/webhooks/platform-payments/payglocal/${glGwId}`, {
      method: 'POST',
      headers: { 'x-gl-digest': validDigest },
      body: rawBody,
    });
    assert(okWh.status === 200, `PayGlocal valid digest 200 (got ${okWh.status})`);

    const { data: afterAuto } = await adminDb.from('tenants').select('account_activation_status, payment_verification_status').eq('id', tmpTenant.id).single();
    assert(afterAuto.account_activation_status === 'active' && afterAuto.payment_verification_status === 'verified', 'PayGlocal webhook auto-activated tenant!');
    console.log('2. PAYGLOCAL_WEBHOOK_AND_AUTO_ACTIVATION_OK');

    // 3. Manual UPI/QR/VPA rejection (with reason) & approval activation
    const { data: upiIntent } = await adminDb
      .from('platform_payment_intents')
      .insert({
        tenant_id: tmpTenant.id,
        provider: 'upi_qr',
        purpose: 'subscription',
        amount_minor: 50000,
        currency: 'INR',
        status: 'offline_awaiting_verification',
        idempotency_key: `act-upi-${Date.now()}`,
        offline_reference_note: 'UTR-445566778899',
        is_activation_payment: true,
      })
      .select('id')
      .single();
    cleanup.intentIds.push(upiIntent.id);

    await adminDb.from('tenants').update({ payment_verification_status: 'pending_manual_review', account_activation_status: 'pending_review' }).eq('id', tmpTenant.id);

    const rejRes = await api('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId: upiIntent.id, action: 'reject_offline', reason: 'UTR not found in bank statement' }),
    });
    assert(rejRes.status === 200, 'Reject manual UPI payment 200');
    const { data: afterRej } = await adminDb.from('tenants').select('account_activation_status, activation_rejection_reason').eq('id', tmpTenant.id).single();
    assert(afterRej.account_activation_status === 'rejected' && afterRej.activation_rejection_reason.includes('UTR not found'), 'Rejection reason saved!');

    // Reset intent & approve manually
    await adminDb.from('platform_payment_intents').update({ status: 'offline_awaiting_verification' }).eq('id', upiIntent.id);
    const appRes = await api('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId: upiIntent.id, action: 'verify_offline', reason: 'Verified UTR in HDFC statement' }),
    });
    assert(appRes.status === 200, 'Approve manual UPI payment 200');
    const { data: afterApp } = await adminDb.from('tenants').select('account_activation_status').eq('id', tmpTenant.id).single();
    assert(afterApp.account_activation_status === 'active', 'Manual approval activated tenant!');
    console.log('3. MANUAL_UPI_REJECT_AND_APPROVE_ACTIVATION_OK');

    // 4. Plan Entitlements & Tenant-Specific Overrides CRUD
    const entRes = await api('/api/admin/entitlements');
    assert(entRes.status === 200, 'GET /api/admin/entitlements 200');
    assert(entRes.json.features.length >= 16, `Expected >=16 seeded features, got ${entRes.json.features.length}`);
    assert(entRes.json.planFeatures.length >= 80, `Expected >=80 plan_features rows, got ${entRes.json.planFeatures.length}`);

    const { data: demoT } = await adminDb.from('tenants').select('id').eq('slug', 'bizvoxa-demo').single();
    demoTenantId = demoT.id;
    const putOv = await api('/api/admin/entitlements', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'tenant_override', tenantId: demoTenantId, featureKey: 'voice_calling', enabled: true, limitValue: 50, notes: 'E2E grant' }),
    });
    assert(putOv.status === 200, 'PUT tenant override 200');
    const delOv = await api(`/api/admin/entitlements?tenantId=${demoTenantId}&featureKey=voice_calling`, { method: 'DELETE' });
    assert(delOv.status === 200, 'DELETE tenant override 200');
    console.log('4. ENTITLEMENTS_AND_OVERRIDES_CRUD_OK features=', entRes.json.features.length, 'allocations=', entRes.json.planFeatures.length);

    // 5. UI & axe-core WCAG AA checks across new/upgraded pages
    await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle' });
    await page.getByRole('complementary', { name: 'Super Admin navigation' }).getByRole('button', { name: 'Features & Entitlements' }).click();
    await page.getByText(/Plan-Wise Feature Allocation/i).waitFor({ timeout: 5000 });
    for (const checkRoute of [
      { name: 'admin-entitlements', url: null },
      { name: 'onboarding-activate', url: `${BASE}/onboarding/activate` },
      { name: 'bookings', url: `${BASE}/bookings` },
      { name: 'payments', url: `${BASE}/payments` },
    ]) {
      if (checkRoute.url) await page.goto(checkRoute.url, { waitUntil: 'networkidle' });
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const s = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      console.log(`   AXE ${checkRoute.name}: serious=${s.length}`, s.map((v) => v.id));
      assert(s.length === 0, `${checkRoute.name} axe serious violations: ${s.map((v) => v.id).join(',')}`);
    }
    console.log('5. ALL_V3_UI_AND_AXE_CHECKS_OK');
  } finally {
    for (const id of cleanup.intentIds) await adminDb.from('platform_payment_intents').delete().eq('id', id);
    for (const id of cleanup.invoiceIds) await adminDb.from('platform_invoices').delete().eq('id', id);
    for (const id of cleanup.tenantIds) await adminDb.from('tenants').delete().eq('id', id);
    for (const id of cleanup.gwIds) {
      await adminDb.from('platform_webhook_events').delete().eq('connection_id', id);
      await adminDb.from('platform_payment_provider_connections').delete().eq('id', id);
    }
    if (demoTenantId) {
      await adminDb.from('audit_logs').delete().eq('tenant_id', demoTenantId).in('action', ['tenant_entitlement_override.updated', 'tenant_entitlement_override.deleted']);
    }
    await adminDb.from('audit_logs').delete().is('tenant_id', null).eq('action', 'platform_gateway.created');
    await browser.close();
  }
}

main().catch((err) => {
  console.error('LIVE_V3_FAILED:', err);
  process.exit(1);
});
