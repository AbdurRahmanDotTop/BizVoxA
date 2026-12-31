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
const SA_EMAIL = `zz-v36-sa-${STAMP}@bizvoxa.invalid`;
const SA_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const TARGET_EMAIL = `zz-v36-target-${STAMP}@bizvoxa.invalid`;
const TARGET_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const TARGET_NAME = `V36 Modal User ${STAMP}`;
const TARGET_NAME_EDITED = `V36 Modal Edited ${STAMP}`;

let saUserId = null;
let targetUserId = null;
let browser = null;

async function safeDeleteAuthUser(uid) {
  const { data: mems } = await admin.from('tenant_memberships').select('id, tenant_id').eq('user_id', uid);
  for (const m of mems ?? []) {
    await admin.from('tenant_memberships').delete().eq('id', m.id);
  }
  await admin.from('platform_role_assignments').delete().eq('user_id', uid);
  const { data: accts } = await admin.from('accounts').select('id').eq('owner_user_id', uid);
  for (const a of accts ?? []) {
    const { data: other } = await admin.from('profiles').select('user_id').eq('account_id', a.id).neq('user_id', uid).limit(1);
    if (other?.length) {
      await admin.from('accounts').update({ owner_user_id: other[0].user_id }).eq('id', a.id);
    } else {
      await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', a.id);
      await admin.from('profiles').delete().eq('user_id', uid);
      await admin.from('accounts').delete().eq('id', a.id);
    }
  }
  await admin.from('profiles').delete().eq('user_id', uid);
  await admin.from('platform_payment_intents').update({ verified_by: null }).eq('verified_by', uid);
  const { error } = await admin.auth.admin.deleteUser(uid);
  if (error) console.error('CLEANUP DELETE FAILED:', uid, error.message);
}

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

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
  assert(metrics.scrollW <= metrics.clientW + 1, `Horizontal overflow on ${label}: scrollWidth=${metrics.scrollW} > clientWidth=${metrics.clientW}`);
  console.log(`PASS no horizontal overflow [${label}]: ${metrics.scrollW}/${metrics.clientW}px`);
}

try {
  // Fetch demo tenant to test company assignment inside Roles modal
  const { data: demoTenant } = await admin.from('tenants').select('id, name, slug').eq('slug', 'bizvoxa-demo').single();
  assert(demoTenant?.id, 'bizvoxa-demo tenant must exist');

  // Create ephemeral super_admin
  const saRes = await admin.auth.admin.createUser({
    email: SA_EMAIL,
    password: SA_PASS,
    email_confirm: true,
    user_metadata: { full_name: 'V36 SA Verifier' },
  });
  if (saRes.error || !saRes.data.user) throw saRes.error ?? new Error('Could not create temp super_admin');
  saUserId = saRes.data.user.id;
  await admin.from('platform_role_assignments').insert({ user_id: saUserId, role: 'super_admin' });

  browser = await chromium.launch({ headless: true });

  // ==========================================================
  // PART A: DESKTOP (1366x900) FULL POPUP MODAL CRUD LIFECYCLE
  // ==========================================================
  const deskCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await deskCtx.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  let nativeDialog = null;
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('dialog', async (d) => { nativeDialog = `${d.type()}: ${d.message()}`; await d.dismiss(); });

  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', SA_EMAIL);
  await page.fill('input[type="password"]', SA_PASS);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 20000 }),
    page.click('button[type="submit"]'),
  ]);

  await page.goto(`${BASE}/admin?tab=users`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('table', { timeout: 15000 });
  await page.waitForSelector('text=bizvoxa-demo', { timeout: 15000 }).catch(() => null);
  await assertNoHorizontalOverflow(page, 'desktop /admin?tab=users');

  // Assert zero leftover v34/v35 orphan emails in UI
  const pageText = await page.innerText('body');
  assert(!/zz-v3[45]-.*@bizvoxa\.invalid/i.test(pageText), 'Found leftover v34/v35 orphan test users in UI!');
  console.log('PASS zero leftover v34/v35 orphan test users');

  // Assert inline create form is NOT rendered above table (only popup button exists)
  assert.equal(await page.locator('form#bizvoxa-create-user-form').count(), 0, 'Create form must stay inside modal until opened');
  await runAxe(page, 'desktop /admin?tab=users');

  // --- 1. CREATE USER MODAL + DIRTY GUARD ---
  await page.click('button:has-text("Create User")');
  const createDialog = page.locator('[role="dialog"][aria-modal="true"]');
  await createDialog.waitFor({ state: 'visible', timeout: 5000 });
  await runAxe(page, 'desktop Create User modal');

  await createDialog.locator('input[placeholder="e.g. Ayesha Khan"]').fill(TARGET_NAME);
  await page.keyboard.press('Escape');
  await createDialog.locator('text=You have unsaved changes. Discard them?').waitFor({ state: 'visible', timeout: 3000 });
  await createDialog.locator('button:has-text("Keep editing")').click();
  assert.equal(await createDialog.locator('input[placeholder="e.g. Ayesha Khan"]').inputValue(), TARGET_NAME);
  console.log('PASS Create modal dirty-state Escape guard preserves unsaved input');

  await createDialog.locator('input[type="email"]').fill(TARGET_EMAIL);
  await createDialog.locator('input[type="password"]').fill(TARGET_PASS);
  await createDialog.locator('button:has-text("Create User")').click();
  await createDialog.waitFor({ state: 'hidden', timeout: 15000 });
  await page.waitForSelector(`text=created & email-confirmed`, { timeout: 10000 });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`text=${TARGET_EMAIL}`, { timeout: 15000 });
  const { data: listed } = await admin.auth.admin.listUsers({ perPage: 500 });
  const createdUser = (listed?.users ?? []).find((u) => (u.email ?? '').toLowerCase() === TARGET_EMAIL.toLowerCase());
  assert(createdUser?.id, 'Newly created user must exist in auth.users');
  targetUserId = createdUser.id;
  console.log('PASS Create User modal persisted user in DB & UI after reload');

  // --- 2. VIEW USER MODAL ---
  await page.locator(`button[aria-label="View ${TARGET_EMAIL}"]`).click();
  const viewDialog = page.locator('[role="dialog"][aria-modal="true"]');
  await viewDialog.waitFor({ state: 'visible', timeout: 5000 });
  await viewDialog.locator('text=Email Verified').waitFor({ state: 'visible', timeout: 10000 });
  await viewDialog.locator('text=Audit Events').waitFor({ state: 'visible', timeout: 10000 });
  await runAxe(page, 'desktop View User modal');
  console.log('PASS View User modal displays live /api/admin/users/[id] details');

  // --- 3. EDIT USER MODAL (jumping directly from View modal footer!) ---
  await viewDialog.locator('button:has-text("Edit User")').click();
  const editDialog = page.locator('[role="dialog"][aria-modal="true"]');
  await editDialog.locator('text=Edit User Profile').waitFor({ state: 'visible', timeout: 5000 });
  await editDialog.locator('input[type="text"], input:not([type])').first().fill(TARGET_NAME_EDITED);
  await editDialog.locator('button[aria-label="Close modal"]').click();
  await editDialog.locator('text=You have unsaved changes. Discard them?').waitFor({ state: 'visible', timeout: 3000 });
  await editDialog.locator('button:has-text("Keep editing")').click();
  await editDialog.locator('button:has-text("Save Changes")').click();
  await editDialog.waitFor({ state: 'hidden', timeout: 15000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`text=${TARGET_NAME_EDITED}`, { timeout: 15000 });
  console.log('PASS Edit User modal dirty guard + live update persisted after reload');

  // --- 4. MANAGE ROLES & COMPANIES MODAL ---
  await page.locator(`button[aria-label="Manage roles for ${TARGET_EMAIL}"]`).click();
  const rolesDialog = page.locator('[role="dialog"][aria-modal="true"]');
  await rolesDialog.locator('text=Manage Roles & Companies').waitFor({ state: 'visible', timeout: 5000 });
  await rolesDialog.locator('select').nth(0).selectOption('platform_support');
  await rolesDialog.locator('button:has-text("Grant Role")').click();
  await rolesDialog.locator('button[aria-label="Revoke platform role platform_support"]').waitFor({ state: 'visible', timeout: 15000 });
  await rolesDialog.locator('button[aria-label="Revoke platform role platform_support"]').click();
  await rolesDialog.locator('button[aria-label="Revoke platform role platform_support"]').waitFor({ state: 'hidden', timeout: 15000 });

  await rolesDialog.locator('select').nth(1).selectOption(demoTenant.id);
  await rolesDialog.locator('select').nth(2).selectOption('analyst_viewer');
  await rolesDialog.locator('button:has-text("Assign")').click();
  await rolesDialog.locator(`button[aria-label="Remove ${TARGET_EMAIL} from ${demoTenant.slug}"]`).waitFor({ state: 'visible', timeout: 15000 });
  await rolesDialog.locator(`button[aria-label="Remove ${TARGET_EMAIL} from ${demoTenant.slug}"]`).click();
  await rolesDialog.locator(`button[aria-label="Remove ${TARGET_EMAIL} from ${demoTenant.slug}"]`).waitFor({ state: 'hidden', timeout: 15000 });
  await rolesDialog.locator('button:has-text("Done")').click();
  await rolesDialog.waitFor({ state: 'hidden', timeout: 5000 });
  console.log('PASS Roles & Companies modal grant/revoke + assign/remove live updates');

  // --- 5. SUSPEND / ACTIVATE CONFIRMATION MODAL ---
  await page.locator(`button[aria-label="Suspend ${TARGET_EMAIL}"]`).click();
  const suspDialog = page.locator('[role="alertdialog"][aria-modal="true"]');
  await suspDialog.waitFor({ state: 'visible', timeout: 5000 });
  await suspDialog.locator('button:has-text("Confirm Suspend")').click();
  await suspDialog.waitFor({ state: 'hidden', timeout: 15000 });
  const targetRow = page.locator('tr', { hasText: TARGET_EMAIL });
  await targetRow.locator('text=suspended').waitFor({ state: 'visible', timeout: 10000 });

  await page.locator(`button[aria-label="Activate ${TARGET_EMAIL}"]`).click();
  const actDialog = page.locator('[role="alertdialog"][aria-modal="true"]');
  await actDialog.waitFor({ state: 'visible', timeout: 5000 });
  await actDialog.locator('button:has-text("Confirm Activate")').click();
  await actDialog.waitFor({ state: 'hidden', timeout: 15000 });
  await targetRow.locator('text=active').waitFor({ state: 'visible', timeout: 10000 });
  console.log('PASS Suspend & Activate alertdialog modals updated status live');

  // --- 6. DELETE USER MODAL (TYPED EMAIL SAFEGUARD + REAL DB DELETE) ---
  await page.locator(`button[aria-label="Delete ${TARGET_EMAIL}"]`).click();
  const delDialog = page.locator('[role="alertdialog"][aria-modal="true"]');
  await delDialog.waitFor({ state: 'visible', timeout: 5000 });
  await runAxe(page, 'desktop Delete User modal');

  const confirmBtn = delDialog.locator('button:has-text("Permanently Delete")');
  assert.equal(await confirmBtn.isDisabled(), true, 'Delete button must be disabled before confirmation email matches');
  await delDialog.locator(`input[placeholder="${TARGET_EMAIL}"]`).fill('wrong@example.com');
  assert.equal(await confirmBtn.isDisabled(), true, 'Delete button must stay disabled on mismatched email');
  await delDialog.locator(`input[placeholder="${TARGET_EMAIL}"]`).fill(TARGET_EMAIL);
  assert.equal(await confirmBtn.isDisabled(), false, 'Delete button must enable when confirmation email matches');
  await confirmBtn.click();
  await delDialog.waitFor({ state: 'hidden', timeout: 20000 });
  await page.waitForSelector(`text=deleted cleanly`, { timeout: 10000 });

  const { data: checkGone } = await admin.auth.admin.getUserById(targetUserId);
  assert(!checkGone?.user, 'Deleted user must truly be gone from auth.users!');
  targetUserId = null;
  console.log('PASS Delete User modal truly removed user from auth.users & UI');

  assert.equal(nativeDialog, null, `Unexpected native dialog: ${nativeDialog}`);
  assert.equal(pageErrors.length, 0, `Desktop page errors: ${pageErrors.join(' | ')}`);
  assert.equal(consoleErrors.length, 0, `Desktop console errors: ${consoleErrors.join(' | ')}`);
  await deskCtx.close();

  // ==========================================================
  // PART B: MOBILE (390x844) ADAPTIVE BOTTOM-SHEET & CARDS
  // ==========================================================
  const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mPage = await mobCtx.newPage();
  const mErrors = [];
  mPage.on('console', (m) => { if (m.type() === 'error') mErrors.push(m.text()); });

  await mPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await mPage.fill('input[type="email"]', SA_EMAIL);
  await mPage.fill('input[type="password"]', SA_PASS);
  await Promise.all([
    mPage.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 20000 }),
    mPage.click('button[type="submit"]'),
  ]);

  await mPage.goto(`${BASE}/admin?tab=users`, { waitUntil: 'domcontentloaded' });
  await mPage.waitForSelector('article', { timeout: 15000 });
  await assertNoHorizontalOverflow(mPage, 'mobile 390px /admin?tab=users');

  await mPage.click('button:has-text("Create User")');
  const mDialog = mPage.locator('[role="dialog"][aria-modal="true"]');
  await mDialog.waitFor({ state: 'visible', timeout: 5000 });
  const box = await mDialog.boundingBox();
  assert(box && box.width >= 380 && box.y + box.height <= 845, `Expected mobile bottom-sheet sizing, got ${JSON.stringify(box)}`);
  await runAxe(mPage, 'mobile 390px Create User bottom-sheet');
  await assertNoHorizontalOverflow(mPage, 'mobile 390px Create User bottom-sheet open');
  await mPage.keyboard.press('Escape');
  await mDialog.waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(mErrors.length, 0, `Mobile console errors: ${mErrors.join(' | ')}`);
  console.log('PASS mobile 390px cards + adaptive bottom-sheet modal');
  await mobCtx.close();

  console.log('ALL V3.6.0 LIVE RESPONSIVE USER MANAGEMENT MODAL CHECKS PASSED!');
} finally {
  if (browser) try { await browser.close(); } catch {}
  if (targetUserId) await safeDeleteAuthUser(targetUserId);
  if (saUserId) await safeDeleteAuthUser(saUserId);
}
