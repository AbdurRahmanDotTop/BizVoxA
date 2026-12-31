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
    // 1. Public /signup 5-step plan-first UI + /signup?invite= bypass + axe-core
    const pubCtx = await browser.newContext();
    const pubPage = await pubCtx.newPage();
    await pubPage.goto(`${BASE}/signup`, { waitUntil: 'networkidle' });
    await pubPage.getByText(/Step 1 of 5/i).waitFor({ timeout: 10000 });
    await pubPage.getByRole('heading', { name: 'Starter' }).waitFor({ timeout: 5000 });
    const signupAxe = await new AxeBuilder({ page: pubPage }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const signupSerious = signupAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /signup (step 1): serious=${signupSerious.length}`, signupSerious.map((v) => v.id));
    assert(signupSerious.length === 0, `/signup step 1 axe violations: ${signupSerious.map((v) => v.id).join(',')}`);

    // Select Starter & advance to Step 2
    await pubPage.getByRole('button', { name: /Select Starter/i }).click();
    await pubPage.getByRole('button', { name: /Continue to Business Details/i }).click();
    await pubPage.getByLabel(/Company \/ Business Name/i).waitFor({ timeout: 5000 });
    assert(await pubPage.getByText(/Selected Plan:\s*Starter/i).isVisible(), 'Selected plan badge shown in Step 2');

    // Invite bypass must still work without forcing plan selection
    await pubPage.goto(`${BASE}/signup?invite=sample-invite-token`, { waitUntil: 'networkidle' });
    assert(await pubPage.getByLabel(/Full name/i).isVisible(), 'Invite signup preserves direct form');
    await pubCtx.close();
    console.log('1. SIGNUP_5_STEP_AND_INVITE_BYPASS_OK');

    // 2. Super Admin: Email Templates tab + CompaniesPanel subscription columns + axe-core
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

    const tplRes = await adminApi('/api/admin/email-templates');
    assert(tplRes.status === 200, `email-templates API 200 (got ${tplRes.status})`);
    assert(tplRes.json.lifecycleTemplates.length === 15, `expected 15 lifecycle templates, got ${tplRes.json.lifecycleTemplates.length}`);
    assert(tplRes.json.supabaseAuthTemplates.length === 5, 'expected 5 supabase auth templates');
    for (const t of [...tplRes.json.lifecycleTemplates, ...tplRes.json.supabaseAuthTemplates]) {
      assert(t.subject.includes('BizVoxa'), `Subject missing BizVoxa: ${t.subject}`);
      assert(!t.html.toLowerCase().includes('powered by supabase'), `Found Supabase branding in ${t.subject}`);
    }

    const tenantsRes = await adminApi('/api/admin/tenants');
    assert(tenantsRes.status === 200, 'GET /api/admin/tenants 200');
    const demoTenant = tenantsRes.json.data.find((t) => t.slug === 'bizvoxa-demo');
    assert(demoTenant && demoTenant.email_verified === true && demoTenant.subscription?.planName === 'Enterprise', 'bizvoxa-demo enriched with email_verified + Enterprise plan');

    await adminPage.goto(`${BASE}/admin`, { waitUntil: 'networkidle' });
    await adminPage.getByRole('complementary', { name: 'Super Admin navigation' }).getByRole('button', { name: 'Email Templates' }).click();
    await adminPage.getByText(/BizVoxa Branded Email Templates/i).waitFor({ timeout: 5000 });
    const emailAxe = await new AxeBuilder({ page: adminPage }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const emailSerious = emailAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /admin (Email Templates): serious=${emailSerious.length}`, emailSerious.map((v) => v.id));
    assert(emailSerious.length === 0, `/admin Email Templates axe violations: ${emailSerious.map((v) => v.id).join(',')}`);

    await adminPage.getByRole('complementary', { name: 'Super Admin navigation' }).getByRole('button', { name: 'Companies / Tenants' }).click();
    await adminPage.getByRole('columnheader', { name: 'Activation' }).waitFor({ timeout: 5000 });
    console.log('2. ADMIN_EMAIL_TEMPLATES_AND_TENANT_SUBS_VIEW_OK');

    // 3. Provision isolated Starter user & tenant -> prove strict 403 PLAN_UPGRADE_REQUIRED + Upgrade Gate + Upgrade unlocks!
    const ts = Date.now();
    const testEmail = `e2e.starter.${ts}@bizvoxa-test.invalid`;
    const testPw = `BvX!Test${ts}`;
    const { data: starterPlan } = await adminDb.from('plans').select('id, name').eq('code', 'starter').single();
    const { data: agencyPlan } = await adminDb.from('plans').select('id, name').eq('code', 'agency').single();

    const { data: createdUser, error: uErr } = await adminDb.auth.admin.createUser({
      email: testEmail,
      password: testPw,
      email_confirm: true,
      user_metadata: { full_name: 'E2E Starter Owner' },
    });
    assert(!uErr && createdUser?.user?.id, `Temp starter user created (${uErr?.message})`);
    const userId = createdUser.user.id;
    cleanup.userIds.push(userId);

    const { data: profileRow } = await adminDb.from('profiles').select('account_id').eq('user_id', userId).maybeSingle();
    if (profileRow?.account_id) cleanup.accountIds.push(profileRow.account_id);

    const { data: sTenant, error: stErr } = await adminDb
      .from('tenants')
      .insert({
        name: 'E2E Starter Clinic',
        slug: `e2e-starter-${ts.toString().slice(-6)}`,
        status: 'active',
        legacy_account_id: profileRow?.account_id ?? null,
        selected_plan_id: starterPlan.id,
        email_verified: true,
        email_verified_at: new Date().toISOString(),
        payment_verification_status: 'verified',
        account_activation_status: 'active',
        activated_at: new Date().toISOString(),
      })
      .select('id')
      .single();
    assert(!stErr && sTenant?.id, `Temp starter tenant created (${stErr?.message})`);
    cleanup.tenantIds.push(sTenant.id);

    await adminDb.from('tenant_memberships').insert({ tenant_id: sTenant.id, user_id: userId, role: 'owner', is_active: true });
    await adminDb.from('subscriptions').insert({
      tenant_id: sTenant.id,
      plan_id: starterPlan.id,
      status: 'active',
      billing_interval: 'monthly',
      current_period_start: new Date().toISOString(),
      current_period_end: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
    });

    // Sign in as Starter user in isolated context
    const stCtx = await browser.newContext();
    const stPage = await stCtx.newPage();
    await stPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await stPage.getByLabel(/Email/i).fill(testEmail);
    await stPage.getByLabel(/Password/i).fill(testPw);
    await stPage.getByRole('button', { name: /Sign in/i }).click();
    await stPage.waitForURL((u) => u.pathname.startsWith('/dashboard'), { timeout: 15000 });

    const stApi = async (url, init) =>
      stPage.evaluate(
        async ({ url: u, init: i }) => {
          const r = await fetch(u, i);
          const text = await r.text();
          let json = null;
          try { json = JSON.parse(text); } catch { /* noop */ }
          return { status: r.status, text, json };
        },
        { url, init }
      );

    // Backend API MUST block Agency & AI Agents with 403 PLAN_UPGRADE_REQUIRED
    const agencyBlocked = await stApi('/api/v1/agency/clients');
    assert(agencyBlocked.status === 403 && agencyBlocked.json?.code === 'PLAN_UPGRADE_REQUIRED', `Expected 403 PLAN_UPGRADE_REQUIRED on agency, got ${agencyBlocked.status} ${agencyBlocked.text}`);
    assert(agencyBlocked.json.currentPlanName === 'Starter', 'currentPlanName must be Starter');
    assert(agencyBlocked.json.eligiblePlans.some((p) => p.code === 'agency'), 'eligiblePlans must include Agency');

    const aiBlocked = await stApi('/api/ai/config');
    assert(aiBlocked.status === 403 && aiBlocked.json?.code === 'PLAN_UPGRADE_REQUIRED', `Expected 403 PLAN_UPGRADE_REQUIRED on AI, got ${aiBlocked.status}`);

    // Frontend Upgrade Gate on direct URL /agency + axe-core
    await stPage.goto(`${BASE}/agency`, { waitUntil: 'domcontentloaded' });
    await stPage.getByText(/requires a plan upgrade/i).waitFor({ timeout: 10000 });
    assert(await stPage.getByText(/Current Plan: Starter/i).isVisible(), 'Upgrade gate shows Current Plan: Starter');
    const gateAxe = await new AxeBuilder({ page: stPage }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const gateSerious = gateAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /agency (Upgrade Gate): serious=${gateSerious.length}`, gateSerious.map((v) => v.id));
    assert(gateSerious.length === 0, `/agency upgrade gate axe violations: ${gateSerious.map((v) => v.id).join(',')}`);

    // /settings/billing page + axe-core
    await stPage.goto(`${BASE}/settings/billing`, { waitUntil: 'domcontentloaded' });
    await stPage.getByText(/Subscription, Billing & Plan Upgrades/i).waitFor({ timeout: 10000 });
    const billAxe = await new AxeBuilder({ page: stPage }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const billSerious = billAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`   AXE /settings/billing: serious=${billSerious.length}`, billSerious.map((v) => v.id));
    assert(billSerious.length === 0, `/settings/billing axe violations: ${billSerious.map((v) => v.id).join(',')}`);

    // Request upgrade to Agency via manual UPI/QR -> MUST remain 403 before approval!
    const upgRes = await stApi('/api/v1/billing/upgrade', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        planId: agencyPlan.id,
        billingInterval: 'monthly',
        currency: 'INR',
        provider: 'upi_qr',
        utrReference: `UTR-UPG-${ts}`,
      }),
    });
    assert(upgRes.status === 201 && upgRes.json?.mode === 'manual_review', `Upgrade request 201 manual_review (got ${upgRes.status} ${upgRes.text})`);
    cleanup.intentIds.push(upgRes.json.intent.id);
    cleanup.invoiceIds.push(upgRes.json.invoice.id);

    const stillBlocked = await stApi('/api/v1/agency/clients');
    assert(stillBlocked.status === 403, 'Agency MUST stay 403 while upgrade is pending manual approval!');

    // Super Admin approves manual upgrade payment -> IMMEDIATELY unlocks Agency & AI!
    const appRes = await adminApi('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId: upgRes.json.intent.id, action: 'verify_offline', reason: 'Verified E2E upgrade UTR' }),
    });
    assert(appRes.status === 200, 'Super Admin approved upgrade payment 200');

    const unlockedAgency = await stApi('/api/v1/agency/clients');
    assert(unlockedAgency.status === 200, `Agency must unlock (200) after upgrade approval, got ${unlockedAgency.status} ${unlockedAgency.text}`);
    const unlockedAi = await stApi('/api/ai/config');
    assert(unlockedAi.status === 200, `AI config must unlock (200) after upgrade approval, got ${unlockedAi.status}`);

    await stCtx.close();
    await adminCtx.close();
    console.log('3. PLAN_RBAC_403_UPGRADE_GATE_AND_APPROVAL_UNLOCK_OK');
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
  console.error('LIVE_V31_FAILED:', err);
  process.exit(1);
});
