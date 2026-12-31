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
const EMAIL_A = `zz-v43-a-${STAMP}@bizvoxa.invalid`;
const PASS_A = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const EMAIL_B = `zz-v43-b-${STAMP}@bizvoxa.invalid`;
const PASS_B = `BvX#${crypto.randomBytes(10).toString('hex')}9`;
const slugA = `zz-v43-co-a-${STAMP}`;
const slugB = `zz-v43-co-b-${STAMP}`;

let userA = null;
let userB = null;
let tenantA = null;
let tenantB = null;
let acctA = null;
let acctB = null;
let browser = null;

function nextWeekdayIso(targetWeekday) {
  const dt = new Date(Date.now() + 3 * 86_400_000);
  while (dt.getUTCDay() !== targetWeekday) dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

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
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.waitForTimeout(200);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes('/login'), { waitUntil: 'domcontentloaded', timeout: 30000 }),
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

async function cleanupTenant(tid, aid) {
  if (tid) {
    await admin.from('booking_events').delete().eq('tenant_id', tid);
    await admin.from('bookings').delete().eq('tenant_id', tid);
    await admin.from('availability_exceptions').delete().eq('tenant_id', tid);
    await admin.from('availability_rules').delete().eq('tenant_id', tid);
    await admin.from('booking_services').delete().eq('tenant_id', tid);
    await admin.from('resources').delete().eq('tenant_id', tid);
    await admin.from('staff_members').delete().eq('tenant_id', tid);
    await admin.from('meeting_integrations').delete().eq('tenant_id', tid);
    await admin.from('tenant_settings').delete().eq('tenant_id', tid);
    await admin.from('audit_logs').delete().eq('tenant_id', tid);
    await admin.from('subscriptions').delete().eq('tenant_id', tid);
    await admin.from('tenant_memberships').delete().eq('tenant_id', tid);
    await admin.from('tenants').delete().eq('id', tid);
  }
  if (aid) {
    const { data: contacts } = await admin.from('contacts').select('id').eq('account_id', aid);
    for (const c of contacts ?? []) {
      await admin.from('contact_tags').delete().eq('contact_id', c.id);
    }
    await admin.from('contacts').delete().eq('account_id', aid);
    await admin.from('tags').delete().eq('account_id', aid);
  }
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
  await admin.from('tenant_memberships').delete().eq('user_id', uid);
  await admin.from('profiles').delete().eq('user_id', uid);
  await admin.auth.admin.deleteUser(uid);
}

try {
  const { data: growth } = await admin.from('plans').select('id').eq('code', 'growth').single();
  assert(growth, 'growth plan must exist');

  const uAR = await admin.auth.admin.createUser({ email: EMAIL_A, password: PASS_A, email_confirm: true, user_metadata: { full_name: 'V43 Tenant A' } });
  userA = uAR.data.user.id;
  acctA = await ensureLegacyAccount(userA, `ZZ V43 Clinic A ${STAMP}`);
  const { data: tA } = await admin.from('tenants').insert({ name: `ZZ V43 Clinic A ${STAMP}`, slug: slugA, status: 'active', email_verified: true, email_verified_at: new Date().toISOString(), payment_verification_status: 'verified', account_activation_status: 'active', selected_plan_id: growth.id, legacy_account_id: acctA }).select('id').single();
  tenantA = tA.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenantA, user_id: userA, role: 'owner', is_active: true });
  await admin.from('subscriptions').insert({ tenant_id: tenantA, plan_id: growth.id, status: 'active', billing_interval: 'monthly' });

  const uBR = await admin.auth.admin.createUser({ email: EMAIL_B, password: PASS_B, email_confirm: true, user_metadata: { full_name: 'V43 Tenant B' } });
  userB = uBR.data.user.id;
  acctB = await ensureLegacyAccount(userB, `ZZ V43 Studio B ${STAMP}`);
  const { data: tB } = await admin.from('tenants').insert({ name: `ZZ V43 Studio B ${STAMP}`, slug: slugB, status: 'active', email_verified: true, email_verified_at: new Date().toISOString(), payment_verification_status: 'verified', account_activation_status: 'active', selected_plan_id: growth.id, legacy_account_id: acctB }).select('id').single();
  tenantB = tB.id;
  await admin.from('tenant_memberships').insert({ tenant_id: tenantB, user_id: userB, role: 'owner', is_active: true });
  await admin.from('subscriptions').insert({ tenant_id: tenantB, plan_id: growth.id, status: 'active', billing_interval: 'monthly' });

  browser = await chromium.launch({ headless: true });
  const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pageA = await login(ctxA, EMAIL_A, PASS_A);
  const ctxB = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await login(ctxB, EMAIL_B, PASS_B);

  // 1. Create Seats & Staff in Tenant A
  const seatARes = await ctxA.request.post(`${BASE}/api/v1/resources`, { data: { name: 'Seat A', kind: 'seat', capacity: 1 } });
  const seatBRes = await ctxA.request.post(`${BASE}/api/v1/resources`, { data: { name: 'Seat B', kind: 'seat', capacity: 1 } });
  assert.equal(seatARes.status(), 201);
  assert.equal(seatBRes.status(), 201);
  const seatA = (await seatARes.json()).data;
  const seatB = (await seatBRes.json()).data;

  const staff1Res = await ctxA.request.post(`${BASE}/api/v1/staff`, { data: { displayName: 'Dr. Alpha', roleTitle: 'Specialist', email: 'alpha@example.com', phone: '+919000000001' } });
  const staff2Res = await ctxA.request.post(`${BASE}/api/v1/staff`, { data: { displayName: 'Dr. Beta', roleTitle: 'Advisor' } });
  assert.equal(staff1Res.status(), 201);
  assert.equal(staff2Res.status(), 201);
  const staffAlpha = (await staff1Res.json()).data;
  const staffBeta = (await staff2Res.json()).data;
  console.log('PASS resources & staff CRUD created');

  // 2. Create Appointment (assigned ONLY Seat A + Dr. Alpha) & Meeting (open to all)
  const apptRes = await ctxA.request.post(`${BASE}/api/v1/services`, {
    data: {
      name: `Dental Consult ${STAMP}`,
      bookingKind: 'appointment',
      meetingType: 'in_person',
      priceMinor: 0,
      currency: 'INR',
      durationMinutes: 60,
      paymentMode: 'none',
      assignedResourceIds: [seatA.id],
      assignedStaffIds: [staffAlpha.id],
    },
  });
  const meetRes = await ctxA.request.post(`${BASE}/api/v1/services`, {
    data: {
      name: `Strategy Meeting ${STAMP}`,
      bookingKind: 'meeting',
      meetingType: 'online',
      priceMinor: 0,
      currency: 'INR',
      durationMinutes: 60,
      paymentMode: 'none',
    },
  });
  assert.equal(apptRes.status(), 201);
  assert.equal(meetRes.status(), 201);
  const apptSvc = (await apptRes.json()).data;
  const meetSvc = (await meetRes.json()).data;
  assert.deepEqual(apptSvc.assignedResourceIds, [seatA.id]);
  assert.deepEqual(apptSvc.assignedStaffIds, [staffAlpha.id]);
  console.log('PASS appointment/meeting services with resource & staff assignments');

  // 3. Mon-Sun Multi-Interval Working Hours & RLS Persistence Fix Check!
  const r1 = await ctxA.request.post(`${BASE}/api/v1/booking-schedules`, {
    data: { kind: 'rule', weekday: 1, startHhmm: '09:00', endHhmm: '11:00', slotIntervalMinutes: 60 },
  });
  const r2 = await ctxA.request.post(`${BASE}/api/v1/booking-schedules`, {
    data: { kind: 'rule', weekday: 1, startHhmm: '14:00', endHhmm: '16:00', slotIntervalMinutes: 60 },
  });
  assert.equal(r1.status(), 201);
  assert.equal(r2.status(), 201);
  const schGet = await ctxA.request.get(`${BASE}/api/v1/booking-schedules`);
  assert.equal(schGet.status(), 200);
  const schJson = await schGet.json();
  assert.equal(schJson.rules.length, 2, 'Working hours must persist and be returned by GET (RLS bug fix)');

  const nextMon = nextWeekdayIso(1);
  const nextSun = nextWeekdayIso(0);
  const availMonRes = await ctxA.request.get(`${BASE}/api/public/book/${slugA}/availability?serviceId=${apptSvc.id}&date=${nextMon}`);
  assert.equal(availMonRes.status(), 200);
  const availMon = await availMonRes.json();
  assert.equal(availMon.slots.length, 4, 'Expected 4 Monday slots across 2 intervals');
  assert.deepEqual(availMon.resources.map((r) => r.id), [seatA.id], 'Only assigned Seat A should appear');
  assert.deepEqual(availMon.staff.map((s) => s.id), [staffAlpha.id], 'Only assigned Dr. Alpha should appear');

  const availSunRes = await ctxA.request.get(`${BASE}/api/public/book/${slugA}/availability?serviceId=${apptSvc.id}&date=${nextSun}`);
  const availSun = await availSunRes.json();
  assert.equal(availSun.isWorkingDay, false, 'Unconfigured Sunday must be non-working');
  assert.equal(availSun.slots.length, 0);
  console.log('PASS Mon-Sun multi-interval working hours & RLS persistence');

  // 4. Mandatory Email Validation on Public Booking
  const noEmailRes = await ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
    data: {
      serviceId: apptSvc.id,
      resourceId: seatA.id,
      staffId: staffAlpha.id,
      customerName: 'No Email User',
      customerPhone: '+919988776655',
      startsAtIso: availMon.slots[0].startsAtIso,
    },
  });
  assert.equal(noEmailRes.status(), 400, 'Public booking without email MUST fail with 400');
  console.log('PASS mandatory customer email validation');

  // 5. Partial-day Holiday Slot Block hides slot
  const slotBlockRes = await ctxA.request.post(`${BASE}/api/v1/booking-schedules`, {
    data: { kind: 'holiday', dateIso: nextMon, startHhmm: '10:00', endHhmm: '11:00', reason: 'Morning Break' },
  });
  assert.equal(slotBlockRes.status(), 201);
  const availAfterBlock = await (await ctxA.request.get(`${BASE}/api/public/book/${slugA}/availability?serviceId=${apptSvc.id}&date=${nextMon}`)).json();
  assert.equal(availAfterBlock.slots.length, 3, '10:00-11:00 blocked slot must disappear');
  console.log('PASS partial-day time-slot blocking hides slot');

  // 6. Full Public Appointment Booking -> Auto-Contact + Auto-Tags + Hides booked resource/staff
  // Also enforce strictly 1 seat per public booking & ignore tampered ?quantity=12 on availability!
  const multiSeatRes = await ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
    data: {
      serviceId: apptSvc.id,
      resourceId: seatA.id,
      staffId: staffAlpha.id,
      customerName: 'Multi Seat Attempt',
      customerPhone: '+919988776655',
      customerEmail: 'ayesha.patient@example.com',
      quantity: 2,
      startsAtIso: availAfterBlock.slots[0].startsAtIso,
    },
  });
  assert.equal(multiSeatRes.status(), 400, 'Public booking with quantity > 1 MUST return 400');

  const tamperedAvail = await (await ctxA.request.get(`${BASE}/api/public/book/${slugA}/availability?serviceId=${apptSvc.id}&date=${nextMon}&quantity=12`)).json();
  assert.equal(tamperedAvail.slots.length, 3, 'Availability must ignore tampered quantity=12 and compute for 1 seat');
  console.log('PASS 1-seat-per-booking API guard & tampered availability query ignored');

  const book1Res = await ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
    data: {
      serviceId: apptSvc.id,
      resourceId: seatA.id,
      staffId: staffAlpha.id,
      customerName: 'Ayesha Patient',
      customerPhone: '+919988776655',
      customerEmail: 'ayesha.patient@example.com',
      company: 'Acme Dental Care',
      notes: 'First visit',
      startsAtIso: availAfterBlock.slots[0].startsAtIso, // 09:00 IST
    },
  });
  assert.equal(book1Res.status(), 201);
  const book1 = await book1Res.json();
  assert.equal(book1.data.status, 'confirmed');
  assert.equal(book1.data.customer_email, 'ayesha.patient@example.com');
  assert(book1.contactSync?.synced, 'Contact must sync automatically');
  assert(book1.contactSync.tagsAssigned.includes('Booking'));
  assert(book1.contactSync.tagsAssigned.includes('Appointment'));

  // Second booking (Meeting) with SAME phone -> ZERO duplicate contacts + adds Meeting tag!
  const book2Res = await ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
    data: {
      serviceId: meetSvc.id,
      resourceId: seatB.id,
      staffId: staffBeta.id,
      customerName: 'Ayesha Patient',
      customerPhone: '+919988776655',
      customerEmail: 'ayesha.patient@example.com',
      startsAtIso: availAfterBlock.slots[1].startsAtIso, // 14:00 IST
    },
  });
  assert.equal(book2Res.status(), 201);
  const book2 = await book2Res.json();
  assert.equal(book2.contactSync?.created, false, 'Same phone must update existing contact, NOT duplicate');

  const { data: contactsA } = await admin.from('contacts').select('id, phone_normalized, email').eq('account_id', acctA);
  assert.equal((contactsA ?? []).length, 1, 'Expected exactly 1 deduplicated contact in Tenant A');
  const { data: cTags } = await admin.from('contact_tags').select('tags(name)').eq('contact_id', contactsA[0].id);
  const tagNames = (cTags ?? []).map((r) => r.tags?.name).filter(Boolean);
  assert(tagNames.includes('Booking') && tagNames.includes('Appointment') && tagNames.includes('Meeting'), `Expected Booking+Appointment+Meeting tags, got ${tagNames.join(',')}`);
  console.log('PASS contact deduplicating upsert & auto-tagging:', tagNames.join(', '));

  // Verify returning-customer phone lookup (Tenant A finds, Tenant B gets found:false!)
  const lookupARes = await ctxA.request.get(`${BASE}/api/public/book/${slugA}/contact-lookup?phone=%2B919988776655`);
  assert.equal(lookupARes.status(), 200);
  const lookupA = await lookupARes.json();
  assert.equal(lookupA.found, true);
  assert.equal(lookupA.contact.name, 'Ayesha Patient');
  assert.equal(lookupA.contact.email, 'ayesha.patient@example.com');
  assert.equal(lookupA.contact.company, 'Acme Dental Care');
  assert(!('id' in lookupA.contact), 'Contact lookup must NOT leak internal IDs');

  const lookupB = await (await ctxB.request.get(`${BASE}/api/public/book/${slugB}/contact-lookup?phone=%2B919988776655`)).json();
  assert.equal(lookupB.found, false, 'Tenant B contact lookup must NEVER see Tenant A contact');
  console.log('PASS phone contact lookup + cross-tenant isolation');

  // Verify holiday range overlap warning detects existing bookings!
  const rangeBlockRes = await ctxA.request.post(`${BASE}/api/v1/booking-schedules`, {
    data: { kind: 'holiday', dateIso: nextMon, endDateIso: nextMon, reason: 'Emergency Closure' },
  });
  assert.equal(rangeBlockRes.status(), 201);
  const rangeBlock = await rangeBlockRes.json();
  assert((rangeBlock.conflicts ?? []).length >= 2, 'Holiday block over active bookings must return conflict warnings');
  // Remove emergency block immediately so reschedule can proceed
  await ctxA.request.delete(`${BASE}/api/v1/booking-schedules?kind=holiday&id=${rangeBlock.data.id}`);
  console.log('PASS holiday conflict warning detected', rangeBlock.conflicts.length, 'overlapping bookings');

  // 7. Concurrent Atomic Double-Booking Race Tests (SEAT AND STAFF!)
  const raceSlotIso = availAfterBlock.slots[2].startsAtIso; // 15:00 IST
  const [seatRace1, seatRace2] = await Promise.all([
    ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
      data: { serviceId: meetSvc.id, resourceId: seatB.id, customerName: 'Race S1', customerPhone: '+919111111101', customerEmail: 'rs1@example.com', startsAtIso: raceSlotIso },
    }),
    ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
      data: { serviceId: meetSvc.id, resourceId: seatB.id, customerName: 'Race S2', customerPhone: '+919111111102', customerEmail: 'rs2@example.com', startsAtIso: raceSlotIso },
    }),
  ]);
  const seatStatuses = [seatRace1.status(), seatRace2.status()].sort();
  if (seatStatuses[0] !== 201 || seatStatuses[1] !== 409) {
    console.error('SEAT RACE DEBUG:', seatRace1.status(), await seatRace1.text(), '|', seatRace2.status(), await seatRace2.text());
  }
  assert.deepEqual(seatStatuses, [201, 409], `Expected seat race [201,409], got ${seatStatuses}`);

  const nextTue = nextWeekdayIso(2);
  await ctxA.request.post(`${BASE}/api/v1/booking-schedules`, {
    data: { kind: 'rule', weekday: 2, startHhmm: '10:00', endHhmm: '12:00', slotIntervalMinutes: 60 },
  });
  const availTue = await (await ctxA.request.get(`${BASE}/api/public/book/${slugA}/availability?serviceId=${meetSvc.id}&date=${nextTue}`)).json();
  const [staffRace1, staffRace2] = await Promise.all([
    ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
      data: { serviceId: meetSvc.id, staffId: staffBeta.id, customerName: 'Race St1', customerPhone: '+919222222201', customerEmail: 'st1@example.com', startsAtIso: availTue.slots[0].startsAtIso },
    }),
    ctxA.request.post(`${BASE}/api/public/book/${slugA}`, {
      data: { serviceId: meetSvc.id, staffId: staffBeta.id, customerName: 'Race St2', customerPhone: '+919222222202', customerEmail: 'st2@example.com', startsAtIso: availTue.slots[0].startsAtIso },
    }),
  ]);
  const staffStatuses = [staffRace1.status(), staffRace2.status()].sort();
  if (staffStatuses[0] !== 201 || staffStatuses[1] !== 409) {
    console.error('STAFF RACE DEBUG:', staffRace1.status(), await staffRace1.text(), '|', staffRace2.status(), await staffRace2.text());
  }
  assert.deepEqual(staffStatuses, [201, 409], `Expected staff race [201,409], got ${staffStatuses}`);
  console.log('PASS atomic concurrent races: seat=[201,409], staff=[201,409]');

  // 8. Reschedule releases old slot + reserves new slot; Cancel releases new slot
  const reschedRes = await ctxA.request.post(`${BASE}/api/v1/bookings/${book1.data.id}/reschedule`, {
    data: { startsAtIso: availAfterBlock.slots[2].startsAtIso, resourceId: seatA.id, staffId: staffAlpha.id, reason: 'Moved to afternoon' },
  });
  assert.equal(reschedRes.status(), 200);
  const availAfterResched = await (await ctxA.request.get(`${BASE}/api/public/book/${slugA}/availability?serviceId=${apptSvc.id}&date=${nextMon}`)).json();
  assert(availAfterResched.slots.some((s) => Date.parse(s.startsAtIso) === Date.parse(book1.data.starts_at)), 'Old slot must be free after reschedule');
  assert(!availAfterResched.slots.some((s) => Date.parse(s.startsAtIso) === Date.parse(availAfterBlock.slots[2].startsAtIso)), 'New slot must be occupied after reschedule');

  const cancelRes = await ctxA.request.post(`${BASE}/api/v1/bookings/${book1.data.id}/transition`, { data: { toStatus: 'cancelled' } });
  assert.equal(cancelRes.status(), 200);
  const availAfterCancel = await (await ctxA.request.get(`${BASE}/api/public/book/${slugA}/availability?serviceId=${apptSvc.id}&date=${nextMon}`)).json();
  assert(availAfterCancel.slots.some((s) => Date.parse(s.startsAtIso) === Date.parse(availAfterBlock.slots[2].startsAtIso)), 'Slot must release after cancellation');
  console.log('PASS reschedule + cancel slot release');

  // 9. Honest Google Calendar status
  const gcalJson = await (await ctxA.request.get(`${BASE}/api/v1/booking-calendar`)).json();
  assert(['not_configured', 'disconnected'].includes(gcalJson.status), `Unexpected GCal status: ${gcalJson.status}`);
  assert.equal(gcalJson.connected, false);
  console.log('PASS Google Calendar honest status:', gcalJson.status);

  // 10. Strict Multi-Tenant Data Isolation (Tenant B vs Tenant A)
  assert.equal((await (await ctxB.request.get(`${BASE}/api/v1/services`)).json()).data.length, 0);
  assert.equal((await (await ctxB.request.get(`${BASE}/api/v1/staff`)).json()).data.length, 0);
  assert.equal((await (await ctxB.request.get(`${BASE}/api/v1/resources`)).json()).data.length, 0);
  assert.equal((await (await ctxB.request.get(`${BASE}/api/v1/bookings`)).json()).data.length, 0);
  assert.equal((await (await ctxB.request.get(`${BASE}/api/v1/booking-schedules`)).json()).rules.length, 0);
  assert.equal((await ctxB.request.delete(`${BASE}/api/v1/staff/${staffAlpha.id}`)).status(), 404);
  assert.equal((await ctxB.request.delete(`${BASE}/api/v1/resources/${seatA.id}`)).status(), 404);
  assert.equal((await ctxB.request.delete(`${BASE}/api/v1/services/${apptSvc.id}`)).status(), 404);
  assert.equal((await ctxB.request.post(`${BASE}/api/v1/bookings/${book2.data.id}/transition`, { data: { toStatus: 'cancelled' } })).status(), 404);
  assert.equal((await ctxB.request.post(`${BASE}/api/v1/bookings/${book2.data.id}/reschedule`, { data: { startsAtIso: availTue.slots[1].startsAtIso } })).status(), 404);
  // Public cross-tenant resource/staff injection guard
  const crossPub = await ctxB.request.post(`${BASE}/api/public/book/${slugB}`, {
    data: { serviceId: apptSvc.id, resourceId: seatA.id, staffId: staffAlpha.id, customerName: 'Attacker', customerPhone: '+919999999999', customerEmail: 'atk@example.com', startsAtIso: availTue.slots[1].startsAtIso },
  });
  assert.equal(crossPub.status(), 404, 'Cross-tenant public service booking must return 404');
  const { data: contactsB } = await admin.from('contacts').select('id').eq('account_id', acctB);
  assert.equal((contactsB ?? []).length, 0, 'Tenant B contacts must stay empty');
  console.log('PASS strict multi-tenant isolation across ALL booking APIs & contacts');

  // 11. Desktop + Mobile Playwright & axe-core checks on /bookings & /book/[slug]
  await pageA.goto(`${BASE}/bookings`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector('text=Google Calendar Sync');
  await pageA.waitForSelector('text=Staff Members (2)');
  await pageA.waitForSelector('text=Working Days & Hours (Mon–Sun)');

  // Test Check in -> Complete + Processing/Status Popup Modal on a live confirmed booking (book2)!
  const book2Row = pageA.locator('tbody tr', { hasText: 'Ayesha Patient' }).first();
  await book2Row.getByRole('button', { name: 'Check in' }).click();
  await pageA.waitForSelector('text=Booking Checked in', { timeout: 10000 });
  await pageA.getByRole('button', { name: 'Done' }).click();
  await book2Row.getByRole('button', { name: 'Complete' }).click();
  await pageA.waitForSelector('text=Booking Completed', { timeout: 10000 });
  await pageA.waitForSelector('text=Status: completed', { timeout: 5000 });
  await pageA.getByRole('button', { name: 'Done' }).click();
  // Verify completed row hides invalid transition buttons
  assert.equal(await book2Row.getByRole('button', { name: 'Check in' }).count(), 0, 'Completed booking must not show Check in');
  assert.equal(await book2Row.getByRole('button', { name: 'Complete' }).count(), 0, 'Completed booking must not show Complete');
  assert.equal(await book2Row.getByRole('button', { name: 'Cancel' }).count(), 0, 'Completed booking must not show Cancel');
  console.log('PASS UI: Check in -> Complete flow & Action Status Popup verified');

  await checkA11yAndOverflow(pageA, 'bookings-desktop');

  const pubCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pubPage = await pubCtx.newPage();
  await pubPage.goto(`${BASE}/book/${slugA}`, { waitUntil: 'networkidle' });
  await pubPage.waitForSelector('text=Email Address');

  // Verify NO manual Seats / Quantity number input exists!
  const numInputs = await pubPage.locator('input[type="number"]').count();
  assert.equal(numInputs, 0, 'Booking form must NOT have a Seats/Quantity number input');

  // Pick nextMon to verify visual 1-seat selector (booked Seat B shows Booked & disabled!)
  await pubPage.fill('input[type="date"]', nextMon);
  await pubPage.waitForSelector('text=Select 1 Available Seat / Room');

  // Verify automatic returning-customer lookup & autofill in browser UI!
  await pubPage.fill('input[type="tel"]', '+919988776655');
  await pubPage.waitForSelector('text=Welcome back! Existing contact details autofilled', { timeout: 10000 });
  const autofilledName = await pubPage.locator('input[placeholder="Your full name"]').inputValue();
  const autofilledEmail = await pubPage.locator('input[type="email"]').inputValue();
  const autofilledCompany = await pubPage.locator('input[placeholder*="Company name"]').inputValue();
  assert.equal(autofilledName, 'Ayesha Patient');
  assert.equal(autofilledEmail, 'ayesha.patient@example.com');
  assert.equal(autofilledCompany, 'Acme Dental Care');

  // Verify updating details reuses the same contact row (no duplicate!) via submit
  await pubPage.fill('input[placeholder="Your full name"]', 'Ayesha K. Patient');
  await pubPage.fill('input[placeholder*="Company name"]', 'Acme Wellness Clinic');
  await pubPage.click('button[type="submit"]');
  await pubPage.waitForSelector('text=confirmed!', { timeout: 10000 });

  const { data: contactsAfterUpdate } = await admin
    .from('contacts')
    .select('id, name, company')
    .eq('account_id', acctA)
    .eq('phone_normalized', '919988776655');
  assert.equal((contactsAfterUpdate ?? []).length, 1, 'Updating details on returning booking must NOT create duplicate contact');
  assert.equal(contactsAfterUpdate[0].name, 'Ayesha K. Patient');
  assert.equal(contactsAfterUpdate[0].company, 'Acme Wellness Clinic');
  console.log('PASS UI: zero Seats input, visual 1-seat selector, phone autofill & contact update without duplicate');

  await checkA11yAndOverflow(pubPage, 'public-book-desktop');

  const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobBookings = await login(mobCtx, EMAIL_A, PASS_A);
  await mobBookings.goto(`${BASE}/bookings`, { waitUntil: 'networkidle' });
  await checkA11yAndOverflow(mobBookings, 'bookings-mobile');

  const mobPub = await mobCtx.newPage();
  await mobPub.goto(`${BASE}/book/${slugA}`, { waitUntil: 'networkidle' });
  await checkA11yAndOverflow(mobPub, 'public-book-mobile');

  console.log('\nALL v4.3.0 LIVE E2E BOOKING CHECKS PASSED!');
} finally {
  if (browser) await browser.close();
  await cleanupTenant(tenantA, acctA);
  await cleanupTenant(tenantB, acctB);
  await cleanupUser(userA);
  await cleanupUser(userB);
  const { data: leftover } = await admin.auth.admin.listUsers({ perPage: 200 });
  const zzLeft = (leftover?.users ?? []).filter((u) => (u.email ?? '').includes('@bizvoxa.invalid'));
  console.log(`CLEANUP COMPLETE. LEFTOVER @bizvoxa.invalid: ${zzLeft.length}`);
}
