import fs from 'node:fs';
import http from 'node:http';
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
const EMAIL_A = `zz-v40-a-${STAMP}@bizvoxa.invalid`;
const PASS_A = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const EMAIL_B = `zz-v40-b-${STAMP}@bizvoxa.invalid`;
const PASS_B = `BvX#${crypto.randomBytes(10).toString('hex')}9`;

let userA = null;
let userB = null;
let tenantA = null;
let tenantB = null;
let accountA = null;
let accountB = null;
let contactId = null;
let tagId = null;
let fieldId = null;
let paidIntentId = null;
let pendingIntentId = null;
let invoiceId = null;
let backupIds = [];
let browser = null;

async function ensureLegacyAccount(uid, name) {
  const { data: existing } = await admin.from('accounts').select('id').eq('owner_user_id', uid).maybeSingle();
  if (existing?.id) return existing.id;
  const { data: created, error } = await admin
    .from('accounts')
    .insert({ name, owner_user_id: uid, default_currency: 'INR' })
    .select('id')
    .single();
  if (error) throw error;
  await admin.from('account_members').upsert({ account_id: created.id, user_id: uid, role: 'owner' }, { onConflict: 'account_id,user_id' });
  return created.id;
}

async function safeDeleteTenant(tid) {
  if (!tid) return;
  const { data: bks } = await admin.from('tenant_backups').select('id, storage_bucket, storage_path').eq('tenant_id', tid);
  for (const b of bks ?? []) {
    if (b.storage_path) await admin.storage.from(b.storage_bucket || 'platform-backups').remove([b.storage_path]).catch(() => null);
  }
  await admin.from('tenant_backups').delete().eq('tenant_id', tid);
  await admin.from('audit_logs').delete().eq('tenant_id', tid);
  await admin.from('platform_payment_intents').delete().eq('tenant_id', tid);
  await admin.from('platform_invoices').delete().eq('tenant_id', tid);
  await admin.from('subscriptions').delete().eq('tenant_id', tid);
  await admin.from('tenant_memberships').delete().eq('tenant_id', tid);
  await admin.from('tenants').delete().eq('id', tid);
}

async function safeDeleteUserAndAccount(uid, aid) {
  if (!uid) return;
  if (aid) {
    await admin.from('contact_tags').delete().in('contact_id', contactId ? [contactId] : ['00000000-0000-0000-0000-000000000000']);
    await admin.from('contact_custom_values').delete().in('contact_id', contactId ? [contactId] : ['00000000-0000-0000-0000-000000000000']);
    await admin.from('contacts').delete().eq('account_id', aid);
    await admin.from('tags').delete().eq('account_id', aid);
    await admin.from('custom_fields').delete().eq('account_id', aid);
    await admin.from('account_members').delete().eq('account_id', aid);
    await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', aid);
    await admin.from('profiles').delete().eq('user_id', uid);
    await admin.from('accounts').delete().eq('id', aid);
  }
  const { data: extraAccts } = await admin.from('accounts').select('id').eq('owner_user_id', uid);
  for (const a of extraAccts ?? []) {
    await admin.from('account_members').delete().eq('account_id', a.id);
    await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', a.id);
    await admin.from('profiles').delete().eq('user_id', uid);
    await admin.from('accounts').delete().eq('id', a.id);
  }
  await admin.from('audit_logs').delete().eq('actor_user_id', uid);
  await admin.from('profiles').delete().eq('user_id', uid);
  await admin.from('tenant_memberships').delete().eq('user_id', uid);
  const { error } = await admin.auth.admin.deleteUser(uid);
  if (error) console.error('CLEANUP USER DELETE FAILED:', uid, error.message);
}

async function login(ctx, email, password) {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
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
  const { data: starter } = await admin.from('plans').select('id').eq('code', 'starter').single();
  assert(starter, 'starter plan must exist');

  // Create Owner A & Tenant A (active, bridged legacy account)
  const resA = await admin.auth.admin.createUser({ email: EMAIL_A, password: PASS_A, email_confirm: true, user_metadata: { full_name: 'V40 Owner A' } });
  if (resA.error || !resA.data.user) throw resA.error ?? new Error('create user A failed');
  userA = resA.data.user.id;
  accountA = await ensureLegacyAccount(userA, `ZZ V40 Co A ${STAMP}`);
  const { data: tA, error: eA } = await admin.from('tenants').insert({
    name: `ZZ V40 Co A ${STAMP}`,
    slug: `zz-v40-a-${STAMP}`,
    status: 'active',
    email_verified: true,
    email_verified_at: new Date().toISOString(),
    payment_verification_status: 'verified',
    account_activation_status: 'active',
    selected_plan_id: starter.id,
    legacy_account_id: accountA,
  }).select('id').single();
  if (eA) throw eA;
  tenantA = tA.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenantA, user_id: userA, role: 'owner', is_active: true });
  await admin.from('subscriptions').insert({
    tenant_id: tenantA,
    plan_id: starter.id,
    status: 'active',
    billing_interval: 'monthly',
  });

  // Create Owner B & Tenant B (isolated attacker/other tenant)
  const resB = await admin.auth.admin.createUser({ email: EMAIL_B, password: PASS_B, email_confirm: true, user_metadata: { full_name: 'V40 Owner B' } });
  if (resB.error || !resB.data.user) throw resB.error ?? new Error('create user B failed');
  userB = resB.data.user.id;
  accountB = await ensureLegacyAccount(userB, `ZZ V40 Co B ${STAMP}`);
  const { data: tB, error: eB } = await admin.from('tenants').insert({
    name: `ZZ V40 Co B ${STAMP}`,
    slug: `zz-v40-b-${STAMP}`,
    status: 'active',
    email_verified: true,
    email_verified_at: new Date().toISOString(),
    payment_verification_status: 'verified',
    account_activation_status: 'active',
    selected_plan_id: starter.id,
    legacy_account_id: accountB,
  }).select('id').single();
  if (eB) throw eB;
  tenantB = tB.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenantB, user_id: userB, role: 'owner', is_active: true });

  // Seed Invoice + Paid Intent + Pending Intent for Tenant A
  const invNum = `BVX-V40-${STAMP.toUpperCase()}`;
  const { data: inv, error: invErr } = await admin.from('platform_invoices').insert({
    tenant_id: tenantA,
    invoice_number: invNum,
    total_minor: 99900,
    currency: 'INR',
    status: 'paid',
  }).select('id').single();
  if (invErr) throw invErr;
  invoiceId = inv.id;

  const { data: pInt, error: pErr } = await admin.from('platform_payment_intents').insert({
    tenant_id: tenantA,
    plan_id: starter.id,
    platform_invoice_id: invoiceId,
    purpose: 'subscription',
    provider: 'cashfree',
    billing_interval: 'monthly',
    amount_minor: 99900,
    amount_paid_minor: 99900,
    currency: 'INR',
    status: 'paid',
    provider_reference_id: `cf_v40_${STAMP}`,
    idempotency_key: `idem-v40-paid-${STAMP}`,
    verified_at: new Date().toISOString(),
  }).select('id').single();
  if (pErr) throw pErr;
  paidIntentId = pInt.id;

  const { data: pendInt, error: pendErr } = await admin.from('platform_payment_intents').insert({
    tenant_id: tenantA,
    plan_id: starter.id,
    purpose: 'subscription',
    provider: 'upi_qr',
    billing_interval: 'monthly',
    amount_minor: 199900,
    amount_paid_minor: 0,
    currency: 'INR',
    status: 'offline_awaiting_verification',
    offline_reference_note: `UTR${STAMP}`,
    idempotency_key: `idem-v40-pend-${STAMP}`,
  }).select('id').single();
  if (pendErr) throw pendErr;
  pendingIntentId = pendInt.id;

  // Seed Contact + Tag + Custom Field + Custom Value in Tenant A's legacy account
  const uniqueName = `Aarav V40 ${STAMP}`;
  const { data: cRow, error: cErr } = await admin.from('contacts').insert({
    user_id: userA,
    account_id: accountA,
    name: uniqueName,
    phone: '+919876543210',
    email: `aarav-${STAMP}@example.com`,
    company: 'Mumbai Demo LLP',
    opt_in_status: 'opted_in',
  }).select('id').single();
  if (cErr) throw cErr;
  contactId = cRow.id;

  const { data: tagRow, error: tagErr } = await admin.from('tags').insert({
    user_id: userA,
    account_id: accountA,
    name: `VIP-${STAMP}`,
    color: '#006B5C',
  }).select('id').single();
  if (tagErr) throw tagErr;
  tagId = tagRow.id;
  await admin.from('contact_tags').insert({ contact_id: contactId, tag_id: tagId });

  const { data: cfRow, error: cfErr } = await admin.from('custom_fields').insert({
    user_id: userA,
    account_id: accountA,
    field_name: 'City',
    field_type: 'text',
  }).select('id').single();
  if (cfErr) throw cfErr;
  fieldId = cfRow.id;
  await admin.from('contact_custom_values').insert({ contact_id: contactId, custom_field_id: fieldId, value: 'Kalyan' });

  // 1. Unauthenticated receipt check on localhost vs 127.0.0.1
  const unauthHtmlRes = await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: 3000,
      path: `/api/payments/receipt/${paidIntentId}`,
      method: 'GET',
      headers: { Host: 'localhost:3000', Accept: 'text/html' },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(unauthHtmlRes.status, 401);
  const unauthHtmlBody = unauthHtmlRes.body;
  assert(unauthHtmlBody.includes('localhost') && unauthHtmlBody.includes('127.0.0.1'), 'Friendly HTML 401 must explain localhost vs 127.0.0.1 cookie isolation');
  const unauthJson = await fetch(`${BASE}/api/payments/receipt/${paidIntentId}`, {
    headers: { Accept: 'application/json' },
  });
  assert.equal(unauthJson.status, 401);
  console.log('PASS unauthenticated receipt HTML explains localhost vs 127.0.0.1 & JSON returns 401');

  browser = await chromium.launch({ headless: true });

  // Login Owner A & Owner B in separate isolated browser contexts
  const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pageA = await login(ctxA, EMAIL_A, PASS_A);
  const ctxB = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pageB = await login(ctxB, EMAIL_B, PASS_B);

  // 2. Receipt PDF + HTML + 409 gate + Cross-tenant 403
  const pdfRes = await ctxA.request.get(`${BASE}/api/payments/receipt/${paidIntentId}?format=pdf`);
  assert.equal(pdfRes.status(), 200, `Expected 200 for paid PDF receipt, got ${pdfRes.status()}`);
  assert((pdfRes.headers()['content-type'] ?? '').includes('application/pdf'));
  const pdfBuf = await pdfRes.body();
  assert(pdfBuf.subarray(0, 5).toString('latin1') === '%PDF-', 'Receipt must start with %PDF- magic header');
  assert(pdfBuf.length > 1000, 'Receipt PDF should be non-trivial');

  const htmlRes = await ctxA.request.get(`${BASE}/api/payments/receipt/${paidIntentId}?format=html`);
  assert.equal(htmlRes.status(), 200);
  const htmlBody = await htmlRes.text();
  assert(htmlBody.includes(invNum), `HTML receipt must show real invoice number ${invNum}`);

  const pendRes = await ctxA.request.get(`${BASE}/api/payments/receipt/${pendingIntentId}?format=pdf`);
  assert.equal(pendRes.status(), 409, 'Pending payment receipt MUST be blocked with HTTP 409');

  const crossReceiptRes = await ctxB.request.get(`${BASE}/api/payments/receipt/${paidIntentId}?format=pdf`);
  assert.equal(crossReceiptRes.status(), 403, 'Tenant B MUST receive 403 on Tenant A receipt');
  console.log(`PASS Receipt PDF (${pdfBuf.length}B), HTML (${invNum}), 409 pending gate, 403 cross-tenant block`);

  // 3. Contacts Export (CSV, XLSX, PDF, filtered)
  const csvRes = await ctxA.request.get(`${BASE}/api/contacts/export?format=csv`);
  assert.equal(csvRes.status(), 200);
  const csvBuf = await csvRes.body();
  assert.equal(csvBuf[0], 0xef);
  assert.equal(csvBuf[1], 0xbb);
  assert.equal(csvBuf[2], 0xbf);
  const csvText = csvBuf.toString('utf8');
  assert(csvText.includes(uniqueName) && csvText.includes(`VIP-${STAMP}`) && csvText.includes('Kalyan') && csvText.includes('Opted In'), 'CSV must include contact, tag, custom field value, and Opted In status');

  const csvNoMatch = await ctxA.request.get(`${BASE}/api/contacts/export?format=csv&search=NOMATCH_ZZZ_${STAMP}`);
  assert(!(await csvNoMatch.text()).includes(uniqueName), 'Filtered CSV must exclude non-matching contacts');

  const xlsxRes = await ctxA.request.get(`${BASE}/api/contacts/export?format=xlsx`);
  assert.equal(xlsxRes.status(), 200);
  const xlsxBuf = await xlsxRes.body();
  assert(xlsxBuf[0] === 0x50 && xlsxBuf[1] === 0x4b, 'XLSX must start with ZIP PK magic');

  const cPdfRes = await ctxA.request.get(`${BASE}/api/contacts/export?format=pdf`);
  assert.equal(cPdfRes.status(), 200);
  const cPdfBuf = await cPdfRes.body();
  assert(cPdfBuf.subarray(0, 5).toString('latin1') === '%PDF-', 'Contacts PDF must start with %PDF-');
  console.log(`PASS Contacts Export CSV (${csvBuf.length}B), XLSX (${xlsxBuf.length}B), PDF (${cPdfBuf.length}B), filter respected`);

  // 4. Complete Company Data Export (ZIP, XLSX, JSON, zero secrets)
  const expZip = await ctxA.request.get(`${BASE}/api/tenant/exports?format=zip`);
  assert.equal(expZip.status(), 200);
  const expZipBuf = await expZip.body();
  assert(expZipBuf[0] === 0x50 && expZipBuf[1] === 0x4b, 'Export ZIP must start with PK magic');

  const expXlsx = await ctxA.request.get(`${BASE}/api/tenant/exports?format=xlsx&sections=contacts_crm`);
  assert.equal(expXlsx.status(), 200);
  assert((await expXlsx.body())[0] === 0x50);

  const expJson = await ctxA.request.get(`${BASE}/api/tenant/exports?format=json&sections=contacts_crm`);
  assert.equal(expJson.status(), 200);
  const expText = await expJson.text();
  assert(expText.includes(uniqueName) && !expText.includes('access_token_enc') && !expText.includes('key_secret_enc'), 'JSON export must contain contact and exclude secret columns');
  console.log(`PASS Company Export ZIP (${expZipBuf.length}B), XLSX, JSON (zero secrets)`);

  // 5. Full Backup + Section-Wise Backup + Download + Cross-Tenant Block + Selective Restore + Delete
  const fullBkRes = await ctxA.request.post(`${BASE}/api/tenant/backups`, { data: {} });
  assert.equal(fullBkRes.status(), 201, `Full backup failed: ${await fullBkRes.text()}`);
  const fullBk = await fullBkRes.json();
  backupIds.push(fullBk.backupId);

  const secBkRes = await ctxA.request.post(`${BASE}/api/tenant/backups`, { data: { selectedSections: ['contacts_crm'] } });
  assert.equal(secBkRes.status(), 201, `Section backup failed: ${await secBkRes.text()}`);
  const secBk = await secBkRes.json();
  backupIds.push(secBk.backupId);

  const dlZip = await ctxA.request.get(`${BASE}/api/tenant/backups/${secBk.backupId}/download?format=zip`);
  assert.equal(dlZip.status(), 200);
  assert((await dlZip.body())[0] === 0x50);

  const dlJson = await ctxA.request.get(`${BASE}/api/tenant/backups/${secBk.backupId}/download?format=json`);
  assert.equal(dlJson.status(), 200);
  const secBundle = await dlJson.json();
  assert(JSON.stringify(secBundle).includes(uniqueName));

  // Cross-tenant isolation negative tests
  assert.equal((await ctxB.request.get(`${BASE}/api/tenant/backups/${secBk.backupId}/download?format=json`)).status(), 404);
  assert.equal((await ctxB.request.delete(`${BASE}/api/tenant/backups/${secBk.backupId}`)).status(), 404);
  assert.equal((await ctxB.request.post(`${BASE}/api/tenant/backups/restore`, {
    data: { backupId: secBk.backupId, confirmPhrase: 'RESTORE' },
  })).status(), 403);
  assert.equal((await ctxB.request.post(`${BASE}/api/tenant/backups/restore`, {
    data: { uploadedBundle: secBundle, confirmPhrase: 'RESTORE' },
  })).status(), 403);
  console.log('PASS Cross-tenant isolation (404 download/delete, 403 restore stored & uploaded bundle)');

  // Delete contact -> Restore section-wise -> verify restored cleanly + idempotent re-run
  await admin.from('contacts').delete().eq('id', contactId);
  const { count: afterDel } = await admin.from('contacts').select('id', { count: 'exact', head: true }).eq('id', contactId);
  assert.equal(afterDel, 0, 'Temp contact should be deleted before restore');

  const restoreRes = await ctxA.request.post(`${BASE}/api/tenant/backups/restore`, {
    data: { backupId: secBk.backupId, confirmPhrase: 'RESTORE', selectedSections: ['contacts_crm'] },
  });
  const restoreJson = await restoreRes.json();
  assert.equal(restoreRes.status(), 200, `Restore failed: ${JSON.stringify(restoreJson)}`);
  const { count: afterRestore } = await admin.from('contacts').select('id', { count: 'exact', head: true }).eq('id', contactId);
  assert.equal(afterRestore, 1, 'Temp contact must be restored cleanly!');

  // Re-run restore to verify zero duplicates
  const restoreRes2 = await ctxA.request.post(`${BASE}/api/tenant/backups/restore`, {
    data: { backupId: secBk.backupId, confirmPhrase: 'RESTORE', selectedSections: ['contacts_crm'] },
  });
  assert.equal(restoreRes2.status(), 200);
  const { count: afterRestore2 } = await admin.from('contacts').select('id', { count: 'exact', head: true }).eq('account_id', accountA);
  assert.equal(afterRestore2, 1, 'Second restore must NOT duplicate contacts');

  // Verify tags & custom value restored too
  const { count: ctCount } = await admin.from('contact_tags').select('contact_id', { count: 'exact', head: true }).eq('contact_id', contactId);
  const { count: cvCount } = await admin.from('contact_custom_values').select('id', { count: 'exact', head: true }).eq('contact_id', contactId);
  assert.equal(ctCount, 1, 'contact_tags relation must be preserved');
  assert.equal(cvCount, 1, 'contact_custom_values relation must be preserved');

  // Delete both backups via API
  for (const id of backupIds) {
    const dRes = await ctxA.request.delete(`${BASE}/api/tenant/backups/${id}`);
    assert.equal(dRes.status(), 200);
  }
  backupIds = [];
  console.log('PASS Full & Section-wise backup, download, selective restore (idempotent + FK relations), and delete');

  // 6. UI Checks (Desktop 1366x900 + Mobile 390x844)
  await pageA.goto(`${BASE}/contacts`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector('button:has-text("Export")', { timeout: 15000 });
  await checkA11yAndOverflow(pageA, '/contacts desktop');
  await pageA.setViewportSize({ width: 390, height: 844 });
  await checkA11yAndOverflow(pageA, '/contacts mobile');

  await pageA.setViewportSize({ width: 1366, height: 900 });
  await pageA.goto(`${BASE}/settings?tab=backup`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector('text=Data Export, Backup & Restore', { timeout: 15000 });
  await checkA11yAndOverflow(pageA, '/settings?tab=backup desktop');
  await pageA.setViewportSize({ width: 390, height: 844 });
  await checkA11yAndOverflow(pageA, '/settings?tab=backup mobile');

  await pageA.setViewportSize({ width: 1366, height: 900 });
  await pageA.goto(`${BASE}/settings/billing`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector('a:has-text("Download PDF")', { timeout: 15000 });
  const pdfLinks = await pageA.locator('a:has-text("Download PDF")').count();
  assert.equal(pdfLinks, 1, `Only the 1 verified paid intent should show Download PDF, found ${pdfLinks}`);
  assert.equal(await pageA.locator('a:has-text("Backup & Export")').count(), 1);
  console.log('PASS /settings/billing Download PDF link shown ONLY on verified paid row + Backup & Export link present');

  await ctxA.close();
  await ctxB.close();
  console.log('ALL V4.0.0 LIVE VERIFICATIONS PASSED!');
} finally {
  if (browser) try { await browser.close(); } catch {}
  await safeDeleteTenant(tenantA);
  await safeDeleteTenant(tenantB);
  await safeDeleteUserAndAccount(userA, accountA);
  await safeDeleteUserAndAccount(userB, accountB);
  const { data: leftover } = await admin.auth.admin.listUsers({ perPage: 200 });
  const bad = (leftover?.users ?? []).filter((u) => u.email?.endsWith('@bizvoxa.invalid'));
  console.log(`LEFTOVER @bizvoxa.invalid: ${bad.length} | TOTAL USERS: ${leftover?.users?.length ?? 0}`);
}
