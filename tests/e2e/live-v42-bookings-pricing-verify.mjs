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
const SA_EMAIL = `zz-v42-sa-${STAMP}@bizvoxa.invalid`;
const SA_PASS = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const EMAIL_A = `zz-v42-a-${STAMP}@bizvoxa.invalid`;
const PASS_A = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const EMAIL_B = `zz-v42-b-${STAMP}@bizvoxa.invalid`;
const PASS_B = `BvX#${crypto.randomBytes(10).toString('hex')}9`;

let saUserId = null;
let userA = null;
let userB = null;
let tenantA = null;
let tenantB = null;
let slugA = `zz-v42-co-a-${STAMP}`;
let slugB = `zz-v42-co-b-${STAMP}`;
let origStarterCard = null;
let origPageContent = null;
let browser = null;

async function ensureLegacyAccount(uid, name) {
  const { data: existing } = await admin.from('accounts').select('id').eq('owner_user_id', uid).maybeSingle();
  if (existing?.id) return existing.id;
  const { data: created, error } = await admin.from('accounts').insert({ name, owner_user_id: uid, default_currency: 'INR' }).select('id').single();
  if (error) throw error;
  await admin.from('account_members').upsert({ account_id: created.id, user_id: uid, role: 'owner' }, { onConflict: 'account_id,user_id' });
  return created.id;
}

async function login(ctx, email, password) {
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.waitForTimeout(200);
  try {
    await Promise.all([
      page.waitForURL((u) => !u.pathname.includes('/login'), { waitUntil: 'domcontentloaded', timeout: 30000 }),
      page.click('button[type="submit"]'),
    ]);
  } catch (err) {
    console.error('LOGIN DEBUG:', email, 'URL=', page.url(), 'BODY=', (await page.textContent('body'))?.slice(0, 300), 'ERRS=', errs);
    throw err;
  }
  return page;
}

async function cleanupUser(uid) {
  if (!uid) return;
  const { data: accts } = await admin.from('accounts').select('id').eq('owner_user_id', uid);
  for (const a of accts ?? []) {
    await admin.from('account_members').delete().eq('account_id', a.id);
    await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', a.id);
    await admin.from('profiles').delete().eq('user_id', uid);
    await admin.from('accounts').delete().eq('id', a.id);
  }
  await admin.from('audit_logs').delete().eq('actor_user_id', uid);
  await admin.from('platform_role_assignments').delete().eq('user_id', uid);
  await admin.from('tenant_memberships').delete().eq('user_id', uid);
  await admin.from('profiles').delete().eq('user_id', uid);
  const { error } = await admin.auth.admin.deleteUser(uid);
  if (error) console.error('CLEANUP DELETE FAILED:', uid, error.message);
}

async function cleanupTenant(tid) {
  if (!tid) return;
  await admin.from('bookings').delete().eq('tenant_id', tid);
  await admin.from('booking_services').delete().eq('tenant_id', tid);
  await admin.from('resources').delete().eq('tenant_id', tid);
  await admin.from('tenant_settings').delete().eq('tenant_id', tid);
  await admin.from('audit_logs').delete().eq('tenant_id', tid);
  await admin.from('subscriptions').delete().eq('tenant_id', tid);
  await admin.from('tenant_memberships').delete().eq('tenant_id', tid);
  await admin.from('tenants').delete().eq('id', tid);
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
  // Backup original CMS rows so we restore them identically after testing
  const { data: origCard } = await admin.from('cms_entries').select('*').eq('namespace', 'pricing').eq('entry_key', 'plan_card.starter').eq('locale', 'en').maybeSingle();
  origStarterCard = origCard;
  const { data: origPc } = await admin.from('cms_entries').select('*').eq('namespace', 'pricing').eq('entry_key', 'page_content').eq('locale', 'en').maybeSingle();
  origPageContent = origPc;

  const { data: growth } = await admin.from('plans').select('id').eq('code', 'growth').single();
  assert(growth, 'growth plan must exist');

  // Create SA + Tenant A + Tenant B
  const saR = await admin.auth.admin.createUser({ email: SA_EMAIL, password: SA_PASS, email_confirm: true, user_metadata: { full_name: 'V42 SA' } });
  saUserId = saR.data.user.id;
  await admin.from('platform_role_assignments').insert({ user_id: saUserId, role: 'super_admin' });

  const uAR = await admin.auth.admin.createUser({ email: EMAIL_A, password: PASS_A, email_confirm: true, user_metadata: { full_name: 'V42 Tenant A' } });
  userA = uAR.data.user.id;
  const acctA = await ensureLegacyAccount(userA, `ZZ V42 Clinic A ${STAMP}`);
  const { data: tA } = await admin.from('tenants').insert({ name: `ZZ V42 Clinic A ${STAMP}`, slug: slugA, status: 'active', email_verified: true, email_verified_at: new Date().toISOString(), payment_verification_status: 'verified', account_activation_status: 'active', selected_plan_id: growth.id, legacy_account_id: acctA }).select('id').single();
  tenantA = tA.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenantA, user_id: userA, role: 'owner', is_active: true });
  await admin.from('subscriptions').insert({ tenant_id: tenantA, plan_id: growth.id, status: 'active', billing_interval: 'monthly' });

  const uBR = await admin.auth.admin.createUser({ email: EMAIL_B, password: PASS_B, email_confirm: true, user_metadata: { full_name: 'V42 Tenant B' } });
  userB = uBR.data.user.id;
  const acctB = await ensureLegacyAccount(userB, `ZZ V42 Studio B ${STAMP}`);
  const { data: tB } = await admin.from('tenants').insert({ name: `ZZ V42 Studio B ${STAMP}`, slug: slugB, status: 'active', email_verified: true, email_verified_at: new Date().toISOString(), payment_verification_status: 'verified', account_activation_status: 'active', selected_plan_id: growth.id, legacy_account_id: acctB }).select('id').single();
  tenantB = tB.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenantB, user_id: userB, role: 'owner', is_active: true });
  await admin.from('subscriptions').insert({ tenant_id: tenantB, plan_id: growth.id, status: 'active', billing_interval: 'monthly' });

  browser = await chromium.launch({ headless: true });

  // === PART 1: BOOKING SYSTEM (APPOINTMENTS + MEETINGS + LINK + QR + WHATSAPP + TENANT ISOLATION) ===
  const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pageA = await login(ctxA, EMAIL_A, PASS_A);
  const ctxB = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await login(ctxB, EMAIL_B, PASS_B);

  // Create Appointment + Meeting + Resource in Tenant A
  const apptRes = await ctxA.request.post(`${BASE}/api/v1/services`, {
    data: { name: `Dental Checkup ${STAMP}`, bookingKind: 'appointment', meetingType: 'in_person', priceMinor: 50000, currency: 'INR', durationMinutes: 30, paymentMode: 'none' },
  });
  assert.equal(apptRes.status(), 201);
  const apptSvc = (await apptRes.json()).data;

  const meetRes = await ctxA.request.post(`${BASE}/api/v1/services`, {
    data: { name: `Strategy Call ${STAMP}`, bookingKind: 'meeting', meetingType: 'online', priceMinor: 0, currency: 'INR', durationMinutes: 45, paymentMode: 'none' },
  });
  assert.equal(meetRes.status(), 201);
  const meetSvc = (await meetRes.json()).data;

  const seatRes = await ctxA.request.post(`${BASE}/api/v1/resources`, {
    data: { name: `Room A ${STAMP}`, kind: 'room', capacity: 1 },
  });
  assert.equal(seatRes.status(), 201);
  const seatA = (await seatRes.json()).data;

  // Save Booking Page Settings for Tenant A
  const setRes = await ctxA.request.patch(`${BASE}/api/v1/booking-settings`, {
    data: {
      pageTitle: `Book with Clinic A ${STAMP}`,
      pageSubtitle: 'Appointments & Online Meetings',
      welcomeMessage: 'Choose your slot below!',
      confirmationMessage: 'See you soon!',
      whatsappNumber: '+91 9876543210',
      allowAppointments: true,
      allowMeetings: true,
      defaultKind: 'all',
    },
  });
  assert.equal(setRes.status(), 200);

  // Cross-tenant isolation: Tenant B CANNOT see Tenant A's services/resources OR delete Tenant A's service OR inject Tenant A's resource!
  const bSvcs = await (await ctxB.request.get(`${BASE}/api/v1/services`)).json();
  assert(!(bSvcs.data ?? []).some((s) => s.id === apptSvc.id), 'Tenant B must NOT list Tenant A services');
  const bSet = await (await ctxB.request.get(`${BASE}/api/v1/booking-settings`)).json();
  assert.equal(bSet.slug, slugB, 'Tenant B booking link must strictly belong to Tenant B');
  assert.equal((await ctxB.request.patch(`${BASE}/api/v1/services/${apptSvc.id}`, { data: { name: 'Hacked' } })).status(), 404);
  const crossPubBook = await fetch(`${BASE}/api/public/book/${slugB}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      serviceId: apptSvc.id,
      resourceId: seatA.id,
      customerName: 'Attacker',
      customerPhone: '+919999999999',
      startsAtIso: new Date(Date.now() + 86400_000).toISOString(),
    }),
  });
  assert.equal(crossPubBook.status, 404, 'Cross-tenant serviceId on Tenant B public link MUST fail with 404');
  console.log('PASS Strict booking multi-tenant isolation (services, links, PATCH 404, public cross-book 404)');

  // Public booking page check + real booking creation + WhatsApp confirmation link
  const pubGet = await (await fetch(`${BASE}/api/public/book/${slugA}`)).json();
  assert.equal(pubGet.found, true);
  assert.equal(pubGet.services.length, 2);
  assert(pubGet.business.waBookingUrl.includes('wa.me/919876543210'), 'Must generate real wa.me click-to-book URL');

  const slotIso = new Date(Date.now() + 2 * 86400_000).toISOString();
  const pubPost = await fetch(`${BASE}/api/public/book/${slugA}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      serviceId: meetSvc.id,
      resourceId: seatA.id,
      customerName: 'Ayesha Khan',
      customerPhone: '+919811122233',
      startsAtIso: slotIso,
    }),
  });
  assert.equal(pubPost.status, 201);
  const pubBody = await pubPost.json();
  assert.equal(pubBody.data.booking_kind, 'meeting');
  assert(pubBody.whatsappShareUrl.includes('wa.me/919876543210') && pubBody.whatsappShareUrl.includes('Meeting'), 'Booking confirmation must return WhatsApp share link');

  // Verify GiST double-booking guard returns 409 on same room & slot
  const dupBook = await fetch(`${BASE}/api/public/book/${slugA}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      serviceId: meetSvc.id,
      resourceId: seatA.id,
      customerName: 'Second User',
      customerPhone: '+919811122244',
      startsAtIso: slotIso,
    }),
  });
  assert.equal(dupBook.status, 409, 'Double-booking same room & slot MUST return HTTP 409');
  console.log('PASS Public Meeting booking + WhatsApp share link + GiST 409 double-booking guard');

  // Check /bookings UI (QR code img, booking link, WhatsApp share button, desktop+mobile a11y)
  await pageA.goto(`${BASE}/bookings`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector(`img[alt*="Booking QR code"]`, { timeout: 15000 });
  const linkVal = await pageA.locator('input[aria-label="Shareable booking page URL"]').inputValue();
  assert(linkVal.includes(`/book/${slugA}`), `Expected shareable link with ${slugA}, got ${linkVal}`);
  await checkA11yAndOverflow(pageA, '/bookings desktop');
  await pageA.setViewportSize({ width: 390, height: 844 });
  await checkA11yAndOverflow(pageA, '/bookings mobile');

  // Check public /book/[slug] UI on desktop + mobile
  await pageA.setViewportSize({ width: 1366, height: 900 });
  await pageA.goto(`${BASE}/book/${slugA}`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector(`text=Book with Clinic A ${STAMP}`, { timeout: 15000 });
  await checkA11yAndOverflow(pageA, '/book/[slug] desktop');
  await pageA.setViewportSize({ width: 390, height: 844 });
  await checkA11yAndOverflow(pageA, '/book/[slug] mobile');
  await ctxA.close();
  await ctxB.close();

  // === PART 2: DYNAMIC PRICING PAGE & PLAN FEATURES FULL CRUD (ADMIN -> /pricing) ===
  const saCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const saPage = await login(saCtx, SA_EMAIL, SA_PASS);

  const markerFeature = `V42 Dynamic Bullet ${STAMP}`;
  const markerHero = `V42 Dynamic Heading ${STAMP}`;
  const updatedCard = {
    ...(origStarterCard?.payload ?? {}),
    badge: 'V42 Hot',
    ctaText: 'Launch V42',
    features: [
      ...((origStarterCard?.payload?.features ?? [])),
      { id: `v42-${STAMP}`, label: markerFeature, description: 'Live from Admin CMS', enabled: true, visible: true, sortOrder: 99, linkedFeatureKey: '' },
    ],
  };
  const updatedPc = { ...(origPageContent?.payload ?? {}), heroTitle: markerHero };

  assert.equal((await saCtx.request.post(`${BASE}/api/admin/cms`, {
    data: { namespace: 'pricing', entryKey: 'plan_card.starter', locale: 'en', payload: updatedCard, isPublished: true },
  })).status(), 201);
  assert.equal((await saCtx.request.post(`${BASE}/api/admin/cms`, {
    data: { namespace: 'pricing', entryKey: 'page_content', locale: 'en', payload: updatedPc, isPublished: true },
  })).status(), 201);

  await saPage.goto(`${BASE}/pricing`, { waitUntil: 'networkidle' });
  const pricingText = await saPage.textContent('body');
  assert(pricingText.includes(markerHero), '/pricing hero heading must update live from Admin CMS');
  assert(pricingText.includes(markerFeature), '/pricing Starter card feature bullet must update live from Admin CMS');
  assert(pricingText.includes('V42 Hot'), '/pricing Starter badge must update live from Admin CMS');
  assert(pricingText.includes('Launch V42'), '/pricing Starter CTA button text must update live from Admin CMS');
  console.log('PASS /pricing reflects Admin CMS heading, badge, CTA, and feature bullet live!');

  await saPage.goto(`${BASE}/admin?tab=plans`, { waitUntil: 'networkidle' });
  await saPage.waitForSelector('text=Public Pricing Page & Plan Card Features CMS', { timeout: 15000 });
  await checkA11yAndOverflow(saPage, '/admin?tab=plans desktop');
  await saCtx.close();

  console.log('ALL V4.2.0 LIVE BOOKINGS, WHATSAPP, QR & DYNAMIC PRICING VERIFICATIONS PASSED!');
} finally {
  if (browser) try { await browser.close(); } catch {}
  // Restore original seeded CMS rows identically
  if (origStarterCard) {
    await admin.from('cms_entries').upsert({
      namespace: 'pricing', entry_key: 'plan_card.starter', locale: 'en', payload: origStarterCard.payload, is_published: origStarterCard.is_published,
    }, { onConflict: 'namespace,entry_key,locale' });
  }
  if (origPageContent) {
    await admin.from('cms_entries').upsert({
      namespace: 'pricing', entry_key: 'page_content', locale: 'en', payload: origPageContent.payload, is_published: origPageContent.is_published,
    }, { onConflict: 'namespace,entry_key,locale' });
  }
  await cleanupTenant(tenantA);
  await cleanupTenant(tenantB);
  await cleanupUser(saUserId);
  await cleanupUser(userA);
  await cleanupUser(userB);
  const { data: leftover } = await admin.auth.admin.listUsers({ perPage: 200 });
  const bad = (leftover?.users ?? []).filter((u) => u.email?.endsWith('@bizvoxa.invalid'));
  console.log(`LEFTOVER @bizvoxa.invalid: ${bad.length} | TOTAL USERS: ${leftover?.users?.length ?? 0}`);
}
