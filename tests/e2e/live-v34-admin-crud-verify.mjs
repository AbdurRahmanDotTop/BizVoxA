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

const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
assert(supabaseUrl && serviceKey, 'Missing Supabase env vars in .env.local');

const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

const STAMP = Date.now().toString(36);
const TEMP_EMAIL = `zz-v34-e2e-${STAMP}@bizvoxa.invalid`;
const TEMP_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const TEMP_FEATURE = `zz_v34_feat_${STAMP}`;
const TEMP_FLAG = `zz_v34_flag_${STAMP}`;
const TEMP_CMS_KEY = `zz_v34_cms_${STAMP}`;
const TEMP_SETTING = `zz_v34_set_${STAMP}`;
const TEMP_RULE_CODE = `zz-v34-rule-${STAMP}`;
const TEMP_CO_SLUG = `zz-v34-co-${STAMP}`;

let tempUserId = null;
let tempTenantId = null;
let tempInquiryId = null;
let browser = null;

async function runAxe(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const bad = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  if (bad.length > 0) {
    console.error(`AXE FAIL [${label}]:`, JSON.stringify(bad.map((b) => ({ id: b.id, impact: b.impact, help: b.help, nodes: b.nodes.slice(0, 2).map((n) => n.target) })), null, 2));
  }
  assert.equal(bad.length, 0, `Expected 0 serious/critical axe issues on ${label}, got ${bad.length}`);
  console.log(`PASS axe-core [${label}]: 0 serious/critical`);
}

try {
  // Capture baseline counts of protected tenants
  const { data: demoTenant } = await admin.from('tenants').select('id, name').eq('slug', 'bizvoxa-demo').single();
  assert(demoTenant?.id, 'bizvoxa-demo must exist');
  const { data: protectedCo } = await admin.from('tenants').select('id, name').ilike('name', '%bahoyad313%').maybeSingle();
  const { count: beforeProtectedIntents } = protectedCo
    ? await admin.from('platform_payment_intents').select('id', { count: 'exact', head: true }).eq('tenant_id', protectedCo.id)
    : { count: 0 };

  // Create ephemeral super_admin for UI verification
  const { data: userRes, error: userErr } = await admin.auth.admin.createUser({
    email: TEMP_EMAIL,
    password: TEMP_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V34 E2E Verifier' },
  });
  if (userErr || !userRes.user) throw userErr ?? new Error('Could not create temp super_admin');
  tempUserId = userRes.user.id;
  const { error: roleErr } = await admin.from('platform_role_assignments').insert({ user_id: tempUserId, role: 'super_admin' });
  if (roleErr) throw roleErr;

  // Insert temp inquiry for Support View/Edit/Delete test
  const { data: inqRow, error: inqErr } = await admin.from('public_inquiries').insert({
    kind: 'contact',
    name: `V34 Lead ${STAMP}`,
    email: `lead-${STAMP}@bizvoxa.invalid`,
    company: 'V34 Test Co',
    message: 'Initial test inquiry message for CRUD verification.',
    consent_version: 'dpdp-2026-12',
    consented_at: new Date().toISOString(),
    status: 'new',
  }).select('id').single();
  if (inqErr) throw inqErr;
  tempInquiryId = inqRow.id;

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // Ensure zero window.confirm/alert dialogs are triggered anywhere
  let nativeDialogSeen = null;
  page.on('dialog', async (d) => { nativeDialogSeen = `${d.type()}: ${d.message()}`; await d.dismiss(); });

  // Login via real UI
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', TEMP_EMAIL);
  await page.fill('input[type="password"]', TEMP_PASS);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 20000 }),
    page.click('button[type="submit"]'),
  ]);
  console.log('PASS login ephemeral super_admin');

  // === 1. ENTITLEMENTS FULL CRUD (PRIORITY SCREENSHOT PAGE) ===
  await page.goto(`${BASE}/admin?tab=entitlements`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('th:has-text("Quota Limit")', { timeout: 15000 });
  await page.waitForSelector('input[placeholder="e.g. custom_reports"]', { timeout: 15000 });
  await page.waitForSelector('text=agency_workspaces', { timeout: 15000 });
  const entText = await page.innerText('body');
  assert(!/\bUnlimited\b/i.test(entText), 'Entitlements tab must not use unqualified "Unlimited" label');
  assert(entText.toLowerCase().includes('quota limit (blank = no cap)'), 'Expected honest Quota Limit column header');
  await runAxe(page, '/admin?tab=entitlements');

  // Create feature definition
  await page.fill('input[placeholder="e.g. custom_reports"]', TEMP_FEATURE);
  await page.fill('input[placeholder="Explain what this capability unlocks for tenants"]', 'Temporary V34 smoke feature');
  await page.click('button:has-text("Create Feature")');
  await page.waitForSelector(`text=Feature "${TEMP_FEATURE}" created`, { timeout: 15000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`text=${TEMP_FEATURE}`, { timeout: 15000 });
  console.log('PASS entitlements CREATE feature persisted after reload');

  // Edit inline quota limit for TEMP_FEATURE
  const limitInput = page.locator(`input[aria-label="Quota limit for ${TEMP_FEATURE}"]`);
  await limitInput.fill('250');
  const row = page.locator('tr', { hasText: TEMP_FEATURE });
  await row.locator('button:has-text("Save")').click();
  await page.waitForSelector(`text=limit: 250`, { timeout: 15000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator(`input[aria-label="Quota limit for ${TEMP_FEATURE}"]`).inputValue(), '250');
  console.log('PASS entitlements inline quota LIMIT persisted after reload');

  // Edit feature definition description
  await page.locator(`button[aria-label="Edit definition ${TEMP_FEATURE}"]`).click();
  await page.fill('input[placeholder="Explain what this capability unlocks for tenants"]', 'Updated V34 smoke description');
  await page.click('button:has-text("Update Feature")');
  await page.waitForSelector(`text=Feature "${TEMP_FEATURE}" updated successfully`, { timeout: 15000 });
  await page.waitForSelector('text=Updated V34 smoke description', { timeout: 10000 });
  console.log('PASS entitlements UPDATE feature definition');

  // Create + Edit + Delete tenant override
  await page.selectOption('select[aria-label="Override target company"]', demoTenant.id);
  await page.selectOption('select[aria-label="Override feature"]', TEMP_FEATURE);
  await page.selectOption('select[aria-label="Override state"]', 'true');
  await page.fill('input[placeholder="Custom cap (blank=inherit)"]', '500');
  await page.fill('input[placeholder="Reason / approval note"]', 'V34 temp test override');
  await page.click('button:has-text("Save Override")');
  await page.waitForSelector(`text=Override saved for`, { timeout: 15000 });
  await page.waitForSelector('text=FORCE ON', { timeout: 10000 });

  await page.locator(`button[aria-label="Edit override ${TEMP_FEATURE}"]`).click();
  await page.selectOption('select[aria-label="Override state"]', 'false');
  await page.fill('input[placeholder="Custom cap (blank=inherit)"]', '100');
  await page.click('button:has-text("Update Override")');
  await page.waitForSelector('text=FORCE OFF', { timeout: 15000 });
  await page.locator(`button[aria-label="Delete override ${TEMP_FEATURE}"]`).click();
  await page.click('div[role="alertdialog"] button:has-text("Remove Override")');
  await page.waitForSelector(`text=Removed override "${TEMP_FEATURE}"`, { timeout: 15000 });
  console.log('PASS entitlements override CREATE/EDIT/DELETE w/ ConfirmActionBar');

  // Delete custom feature definition
  await page.locator(`button[aria-label="Delete definition ${TEMP_FEATURE}"]`).click();
  await page.click('div[role="alertdialog"] button:has-text("Delete Feature")');
  await page.waitForSelector(`text=Feature "${TEMP_FEATURE}" deleted cleanly`, { timeout: 15000 });
  console.log('PASS entitlements DELETE feature definition w/ ConfirmActionBar');

  // === 2. COMPANIES CREATE / EDIT / DELETE ===
  await page.goto(`${BASE}/admin?tab=companies`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Companies / Tenants Directory', { timeout: 15000 });
  await runAxe(page, '/admin?tab=companies');
  await page.fill('input[placeholder="Acme Healthcare Pvt Ltd"]', `V34 Temp Co ${STAMP}`);
  await page.fill('input[placeholder="acme-healthcare"]', TEMP_CO_SLUG);
  await page.click('button:has-text("Create company")');
  await page.waitForSelector(`text=created with default workspace`, { timeout: 15000 });
  const { data: createdCo } = await admin.from('tenants').select('id').eq('slug', TEMP_CO_SLUG).single();
  tempTenantId = createdCo.id;

  const coRow = page.locator('tr', { hasText: TEMP_CO_SLUG });
  await coRow.locator('button:has-text("Edit")').click();
  const editForm = page.locator('form', { hasText: `Edit Company: V34 Temp Co ${STAMP}` });
  await editForm.locator('input').first().fill(`V34 Temp Edited ${STAMP}`);
  await editForm.locator('button:has-text("Save Company")').click();
  await page.waitForSelector(`text=Company "V34 Temp Edited ${STAMP}" updated successfully`, { timeout: 15000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`text=V34 Temp Edited ${STAMP}`, { timeout: 15000 });

  // Delete temp company without leaving safety backup behind
  const coRow2 = page.locator('tr', { hasText: TEMP_CO_SLUG });
  await coRow2.locator('button:has-text("Delete")').click();
  await page.fill(`div[role="dialog"] input[placeholder="${TEMP_CO_SLUG}"]`, TEMP_CO_SLUG);
  await page.uncheck('div[role="dialog"] input[type="checkbox"]');
  await page.click('div[role="dialog"] button:has-text("Permanently Delete")');
  await page.waitForSelector(`text=Company "${TEMP_CO_SLUG}" deleted`, { timeout: 15000 });
  tempTenantId = null;
  console.log('PASS companies CREATE/EDIT/DELETE');

  // === 3. FLAGS & CMS FULL CRUD ===
  await page.goto(`${BASE}/admin?tab=flags`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Feature Flags & CMS Content', { timeout: 15000 });
  await runAxe(page, '/admin?tab=flags');

  await page.fill('input[placeholder="e.g. module.voice_calling"]', TEMP_FLAG);
  await page.fill('input[placeholder="Description"]', 'V34 temp flag');
  await page.click('button:has-text("Save Flag")');
  await page.waitForSelector(`text=Feature flag "${TEMP_FLAG}" saved`, { timeout: 15000 });
  await page.locator(`button[aria-label="Edit flag ${TEMP_FLAG}"]`).click();
  await page.fill('input[placeholder="Description"]', 'V34 temp flag updated');
  await page.click('button:has-text("Update Flag")');
  await page.waitForSelector('text=V34 temp flag updated', { timeout: 15000 });
  await page.locator(`button[aria-label="Delete flag ${TEMP_FLAG}"]`).click();
  await page.click('div[role="alertdialog"] button:has-text("Confirm Delete")');
  await page.waitForSelector(`text=Flag "${TEMP_FLAG}" deleted`, { timeout: 15000 });

  await page.fill('input[placeholder="entry key"]', TEMP_CMS_KEY);
  await page.fill('textarea', '{"title":"V34 Smoke","body":"ok"}');
  await page.click('button:has-text("Save CMS Entry")');
  await page.waitForSelector(`text=${TEMP_CMS_KEY}`, { timeout: 15000 });
  await page.locator(`button[aria-label="Edit CMS entry ${TEMP_CMS_KEY}"]`).click();
  await page.fill('textarea', '{"title":"V34 Updated","body":"ok2"}');
  await page.click('button:has-text("Update CMS Entry")');
  await page.waitForSelector(`text=CMS entry "announcement/${TEMP_CMS_KEY}" saved`, { timeout: 15000 });
  await page.locator(`button[aria-label="Delete CMS entry ${TEMP_CMS_KEY}"]`).click();
  await page.click('div[role="alertdialog"] button:has-text("Confirm Delete")');
  await page.waitForSelector(`text=CMS entry "announcement/${TEMP_CMS_KEY}" deleted`, { timeout: 15000 });
  console.log('PASS flags & CMS CREATE/EDIT/DELETE w/ ConfirmActionBar');

  // === 4. SETTINGS FULL CRUD ===
  await page.goto(`${BASE}/admin?tab=settings`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Platform Settings & Configuration', { timeout: 15000 });
  await runAxe(page, '/admin?tab=settings');
  await page.fill('input[placeholder="setting.key"]', TEMP_SETTING);
  await page.fill('input[placeholder="Display Label"]', 'V34 Temp Setting');
  await page.fill('input[placeholder=\'{"value": true}\']', '{"value":"one"}');
  await page.click('button:has-text("Save / Update Setting")');
  await page.waitForSelector(`text=Setting "${TEMP_SETTING}" saved`, { timeout: 15000 });
  const setRow = page.locator('tr', { hasText: TEMP_SETTING });
  await setRow.locator('button:has-text("Delete")').click();
  await page.click('div[role="alertdialog"] button:has-text("Confirm Delete")');
  await page.waitForSelector(`text=Setting "${TEMP_SETTING}" deleted`, { timeout: 15000 });
  console.log('PASS settings CREATE/DELETE w/ ConfirmActionBar');

  // === 5. SUPPORT INQUIRIES VIEW/EDIT/DELETE ===
  await page.goto(`${BASE}/admin?tab=support`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`text=V34 Lead ${STAMP}`, { timeout: 15000 });
  await runAxe(page, '/admin?tab=support');
  await page.locator(`button[aria-label="Inspect or edit inquiry V34 Lead ${STAMP}"]`).click();
  await page.waitForSelector('text=Initial test inquiry message for CRUD verification.', { timeout: 10000 }).catch(() => null);
  const inqTextarea = page.locator('textarea');
  assert((await inqTextarea.inputValue()).includes('Initial test inquiry message'), 'Inquiry message must load into View/Edit form');
  await inqTextarea.fill('Updated V34 note after call.');
  await page.click('button:has-text("Save Inquiry")');
  await page.waitForSelector(`text=Inquiry for V34 Lead ${STAMP} updated`, { timeout: 15000 });
  await page.locator(`button[aria-label="Delete inquiry V34 Lead ${STAMP}"]`).click();
  await page.click('div[role="alertdialog"] button:has-text("Confirm Delete")');
  await page.waitForSelector(`text=Inquiry from V34 Lead ${STAMP} deleted`, { timeout: 15000 });
  tempInquiryId = null;
  console.log('PASS support inquiries VIEW/EDIT/DELETE w/ ConfirmActionBar');

  // === 6. PLATFORM GATEWAYS FEE RULE CRUD ===
  await page.goto(`${BASE}/admin?tab=platform-gateways`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Platform Fee & Commission Rules', { timeout: 15000 });
  await runAxe(page, '/admin?tab=platform-gateways');
  await page.fill('input[placeholder="rule-code"]', TEMP_RULE_CODE);
  await page.fill('input[placeholder="Display name"]', 'V34 Temp Rule');
  await page.click('button:has-text("Save Fee Rule")');
  await page.waitForSelector(`text=Platform fee/commission rule "V34 Temp Rule" saved`, { timeout: 15000 });
  await page.locator(`button[aria-label="Edit fee rule ${TEMP_RULE_CODE}"]`).click();
  await page.fill('input[placeholder="Value (0 = placeholder)"]', '150');
  await page.click('button:has-text("Save Fee Rule")');
  await page.waitForSelector('text=1.50%', { timeout: 15000 });
  await page.locator(`button[aria-label="Delete fee rule ${TEMP_RULE_CODE}"]`).click();
  await page.click('div[role="alertdialog"] button:has-text("Confirm Delete")');
  await page.waitForSelector(`text=Fee rule "V34 Temp Rule" deleted`, { timeout: 15000 });
  console.log('PASS platform-gateways fee rule CREATE/EDIT/DELETE w/ ConfirmActionBar');

  // === 7. SMOKE CHECK ALL REMAINING ADMIN TABS ===
  for (const tab of ['overview', 'users', 'plans', 'branding-currencies', 'integrations', 'backups', 'emails', 'tracking', 'audit']) {
    await page.goto(`${BASE}/admin?tab=${tab}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    console.log(`PASS tab loaded: /admin?tab=${tab}`);
  }

  // Verify no native dialogs, console errors, or page errors
  assert.equal(nativeDialogSeen, null, `Unexpected native browser dialog: ${nativeDialogSeen}`);
  assert.equal(pageErrors.length, 0, `Page errors detected: ${pageErrors.join(' | ')}`);
  assert.equal(consoleErrors.length, 0, `Console errors detected: ${consoleErrors.join(' | ')}`);

  // Verify protected tenant intact
  if (protectedCo) {
    const { count: afterProtectedIntents } = await admin
      .from('platform_payment_intents')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', protectedCo.id);
    assert.equal(afterProtectedIntents, beforeProtectedIntents, 'Protected tenant payment records must remain intact');
  }
  console.log('ALL V3.4.0 LIVE SUPER ADMIN CRUD + FEEDBACK + AXE CHECKS PASSED!');
} finally {
  const safe = async (fn) => { try { await fn(); } catch {} };
  if (browser) await safe(() => browser.close());
  if (tempTenantId) await safe(() => admin.from('tenants').delete().eq('id', tempTenantId));
  if (tempInquiryId) await safe(() => admin.from('public_inquiries').delete().eq('id', tempInquiryId));
  await safe(() => admin.from('tenant_entitlement_overrides').delete().eq('feature_key', TEMP_FEATURE));
  await safe(() => admin.from('plan_features').delete().eq('feature_key', TEMP_FEATURE));
  await safe(() => admin.from('feature_flags').delete().in('key', [TEMP_FEATURE, TEMP_FLAG]));
  await safe(() => admin.from('cms_entries').delete().eq('entry_key', TEMP_CMS_KEY));
  await safe(() => admin.from('platform_settings').delete().eq('key', TEMP_SETTING));
  await safe(() => admin.from('platform_fee_rules').delete().eq('code', TEMP_RULE_CODE));
  if (tempUserId) {
    await safe(() => admin.from('platform_role_assignments').delete().eq('user_id', tempUserId));
    await safe(async () => {
      const { data: accts } = await admin.from('accounts').select('id').eq('owner_user_id', tempUserId);
      for (const a of accts ?? []) {
        await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', a.id);
        await admin.from('profiles').delete().eq('user_id', tempUserId);
        await admin.from('accounts').delete().eq('id', a.id);
      }
      await admin.from('profiles').delete().eq('user_id', tempUserId);
      const { error } = await admin.auth.admin.deleteUser(tempUserId);
      if (error) console.error('CLEANUP DELETE USER FAILED:', error.message);
    });
  }
}
