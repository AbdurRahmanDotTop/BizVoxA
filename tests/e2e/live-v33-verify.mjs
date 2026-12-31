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
  const cleanup = { userIds: [], tenantIds: [], accountIds: [], intentIds: [], invoiceIds: [] };

  try {
    // Login as Super Admin
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    await adminPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await adminPage.getByLabel(/Email/i).fill('superadmin@bizvoxa.top');
    await adminPage.getByLabel(/Password/i).fill(adminPw);
    await adminPage.getByRole('button', { name: /Sign in/i }).click();
    await adminPage.waitForURL((u) => u.pathname.startsWith('/dashboard'), { timeout: 15000 });

    const adminApi = async (url, init) =>
      adminPage.evaluate(
        async ({ url: u, init: i }) => {
          const r = await fetch(u, i);
          const text = await r.text();
          let json = null;
          try { json = JSON.parse(text); } catch { /* noop */ }
          return { status: r.status, text, json };
        },
        { url, init }
      );

    // 1. Audit ALL 15 lifecycle + 5 Supabase Auth templates & export Go templates to supabase/templates/
    const tplRes = await adminApi('/api/admin/email-templates');
    assert(tplRes.status === 200, 'GET /api/admin/email-templates 200');
    const { lifecycleTemplates, supabaseAuthTemplates } = tplRes.json;
    assert(lifecycleTemplates.length === 15, 'Expected 15 lifecycle templates');
    assert(supabaseAuthTemplates.length === 5, 'Expected 5 Supabase Auth templates');

    for (const t of lifecycleTemplates) {
      assert(t.subject.includes('BizVoxa'), `Subject missing BizVoxa: ${t.subject}`);
      assert(t.html.includes('role="presentation"'), `Missing table layout in ${t.event}`);
      assert(t.html.includes('bgcolor="#009F88"'), `Missing bulletproof badge bgcolor in ${t.event}`);
      assert(!t.html.includes('{{'), `Raw placeholder found in ${t.event}`);
      assert(!t.html.includes('undefined'), `Undefined text found in ${t.event}`);
      assert(!t.html.toLowerCase().includes('powered by supabase'), `Supabase branding found in ${t.event}`);
      assert(t.text && t.text.length > 20, `Plain-text fallback missing in ${t.event}`);
    }

    const outDir = path.join(process.cwd(), 'supabase', 'templates');
    fs.mkdirSync(outDir, { recursive: true });
    for (const t of supabaseAuthTemplates) {
      assert(t.subject.includes('BizVoxa'), `Auth template subject missing BizVoxa: ${t.subject}`);
      assert(t.html.includes('{{ .ConfirmationURL }}'), `Auth template missing ConfirmationURL: ${t.id}`);
      assert(t.html.includes('bgcolor="#009F88"'), `Auth template missing bulletproof logo: ${t.id}`);
      fs.writeFileSync(path.join(outDir, `${t.id}.html`), t.html, 'utf8');
    }
    console.log('1. ALL_20_EMAIL_TEMPLATES_BULLETPROOF_AND_EXPORTED_OK');

    // Axe check /admin?tab=emails
    await adminPage.goto(`${BASE}/admin?tab=emails`, { waitUntil: 'domcontentloaded' });
    await adminPage.getByText(/BizVoxa Branded Email Templates/i).waitFor({ timeout: 10000 });
    const emailAxe = await new AxeBuilder({ page: adminPage }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const emailSerious = emailAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /admin?tab=emails: serious=${emailSerious.length}`, emailSerious.map((v) => v.id));
    assert(emailSerious.length === 0, `/admin?tab=emails axe violations`);

    // 2. Provision temporary unactivated user & tenant with pending manual UPI payment
    const ts = Date.now();
    const email = `v33.check.${ts}@bizvoxa-test.invalid`;
    const pw = `BvX!Chk${ts}`;
    const { data: starterPlan } = await adminDb.from('plans').select('id').eq('code', 'starter').single();
    const { data: createdU, error: uErr } = await adminDb.auth.admin.createUser({
      email,
      password: pw,
      email_confirm: true,
      user_metadata: { full_name: 'Check Status Tester' },
    });
    assert(!uErr && createdU?.user?.id, `Create test user failed: ${uErr?.message}`);
    const uid = createdU.user.id;
    cleanup.userIds.push(uid);

    const { data: prof } = await adminDb.from('profiles').select('account_id').eq('user_id', uid).maybeSingle();
    if (prof?.account_id) cleanup.accountIds.push(prof.account_id);

    const { data: tenant } = await adminDb
      .from('tenants')
      .insert({
        name: 'V33 Check Status Co',
        slug: `v33-chk-${ts.toString().slice(-6)}`,
        status: 'trialing',
        legacy_account_id: prof?.account_id ?? null,
        selected_plan_id: starterPlan.id,
        email_verified: true,
        email_verified_at: new Date().toISOString(),
        payment_verification_status: 'pending_manual_review',
        account_activation_status: 'pending_review',
      })
      .select('id')
      .single();
    cleanup.tenantIds.push(tenant.id);
    await adminDb.from('tenant_memberships').insert({ tenant_id: tenant.id, user_id: uid, role: 'owner', is_active: true });

    const { data: inv } = await adminDb
      .from('platform_invoices')
      .insert({ tenant_id: tenant.id, invoice_number: `BVX-ACT-V33-${ts.toString().slice(-4)}`, total_minor: 99900, currency: 'INR', status: 'open' })
      .select('id, invoice_number')
      .single();
    cleanup.invoiceIds.push(inv.id);

    const { data: intent } = await adminDb
      .from('platform_payment_intents')
      .insert({
        tenant_id: tenant.id,
        platform_invoice_id: inv.id,
        provider: 'upi_qr',
        purpose: 'subscription',
        plan_id: starterPlan.id,
        billing_interval: 'monthly',
        amount_minor: 99900,
        currency: 'INR',
        status: 'offline_awaiting_verification',
        idempotency_key: `act-v33-${ts}`,
        offline_reference_note: 'UTR-V33-998877',
        is_activation_payment: true,
      })
      .select('id')
      .single();
    cleanup.intentIds.push(intent.id);

    // Login as unactivated user (redirects straight to /onboarding/activate)
    const userCtx = await browser.newContext();
    const userPage = await userCtx.newPage();
    await userPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await userPage.getByLabel(/Email/i).fill(email);
    await userPage.getByLabel(/Password/i).fill(pw);
    await userPage.getByRole('button', { name: /Sign in/i }).click();
    await userPage.waitForURL((u) => u.pathname.startsWith('/onboarding/activate') || u.pathname.startsWith('/dashboard'), { timeout: 15000 });
    await userPage.goto(`${BASE}/onboarding/activate`, { waitUntil: 'domcontentloaded' });
    await userPage.getByText(inv.invoice_number).waitFor({ timeout: 10000 });

    // Test TOP "Check status" button -> shows visible pending banner + Last checked timestamp
    await userPage.getByRole('button', { name: /Check status/i }).click();
    await userPage.getByText(/still pending Super Admin verification/i).waitFor({ timeout: 10000 });
    assert(await userPage.getByText(/Last checked:/i).isVisible(), 'Last checked timestamp displayed');
    console.log('2A. CHECK_STATUS_PENDING_FEEDBACK_OK');

    // Test BOTTOM "Refresh status" button
    await userPage.getByRole('button', { name: /Refresh status/i }).click();
    await userPage.getByText(/still pending Super Admin verification/i).waitFor({ timeout: 10000 });
    console.log('2B. REFRESH_STATUS_BUTTON_OK');

    // Test network/API error handling (simulated 500) + retry recovery
    await userPage.route('**/api/onboarding/activation?check=true', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary server error' }) })
    );
    await userPage.getByRole('button', { name: /Check status/i }).click();
    await userPage.getByText(/Temporary server error/i).waitFor({ timeout: 10000 });
    await userPage.unroute('**/api/onboarding/activation?check=true');
    console.log('2C. CHECK_STATUS_ERROR_HANDLING_OK');

    // Test Rejection scenario -> Check status shows exact rejection reason
    const rejRes = await adminApi('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId: intent.id, action: 'reject_offline', reason: 'Screenshot blurred' }),
    });
    assert(rejRes.status === 200, 'Reject test intent 200');
    await userPage.getByRole('button', { name: /Check status/i }).click();
    await userPage.getByText(/Screenshot blurred/i).first().waitFor({ timeout: 10000 });
    console.log('2D. CHECK_STATUS_REJECTED_REASON_OK');

    // Reset intent & Approve via Super Admin -> Check status flips UI live to ACTIVE!
    await adminDb.from('platform_payment_intents').update({ status: 'offline_awaiting_verification' }).eq('id', intent.id);
    const appRes = await adminApi('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId: intent.id, action: 'verify_offline', reason: 'UTR matched live' }),
    });
    assert(appRes.status === 200, 'Approve test intent 200');

    await userPage.getByRole('button', { name: /Check status/i }).click();
    await userPage.getByText(/your workspace is active!/i).first().waitFor({ timeout: 10000 });
    assert(await userPage.getByRole('link', { name: /Open Dashboard/i }).isVisible(), 'Open Dashboard CTA visible immediately after Check status');

    const actAxe = await new AxeBuilder({ page: userPage }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const actSerious = actAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /onboarding/activate (active banner): serious=${actSerious.length}`, actSerious.map((v) => v.id));
    assert(actSerious.length === 0, `/onboarding/activate axe violations`);

    console.log('2E. CHECK_STATUS_AUTO_SYNC_ACTIVE_OK');

    await userCtx.close();
    await adminCtx.close();
  } finally {
    for (const id of cleanup.intentIds) await adminDb.from('platform_payment_intents').delete().eq('id', id);
    for (const id of cleanup.invoiceIds) await adminDb.from('platform_invoices').delete().eq('id', id);
    for (const id of cleanup.tenantIds) {
      await adminDb.from('platform_payments').delete().eq('tenant_id', id);
      await adminDb.from('audit_logs').delete().eq('tenant_id', id);
      await adminDb.from('subscriptions').delete().eq('tenant_id', id);
      await adminDb.from('tenant_memberships').delete().eq('tenant_id', id);
      await adminDb.from('tenants').delete().eq('id', id);
    }
    for (const id of cleanup.userIds) {
      try { await adminDb.auth.admin.deleteUser(id); } catch { /* ignore */ }
    }
    for (const id of cleanup.accountIds) {
      try { await adminDb.from('accounts').delete().eq('id', id); } catch { /* ignore */ }
    }
    await browser.close();
  }
}

main().catch((err) => {
  console.error('LIVE_V33_FAILED:', err);
  process.exit(1);
});
