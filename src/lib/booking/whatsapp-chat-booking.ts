/**
 * 7-Step WhatsApp Chat-Based Meeting & Appointment Booking Engine.
 *
 * Complete conversational booking inside WhatsApp Cloud API (zero external
 * website required!):
 *   Step 1: Customer Full Name
 *   Step 2: WhatsApp / Mobile Number (auto-detected with 1-tap button)
 *   Step 3: Dynamic Service Selection + live pricing (Interactive List)
 *   Step 4: Dynamic Date Selection (configured working days minus holidays)
 *   Step 5: Dynamic Time Slot Selection (based on duration & existing bookings)
 *   Step 6: Real-time Seat / Resource Selection (GiST double-booking guarded!)
 *   Step 7: Atomic Booking Creation + Rich WhatsApp Confirmation Message
 *
 * Uses Meta WhatsApp Cloud API interactive messages (`list` & `button`) with
 * safe text fallback. Strictly tenant-isolated per `tenantId`.
 */

import crypto from 'node:crypto';
import { createServiceClient } from '@/lib/supabase/service';
import { formatMinorAmount, getGlobalCurrencyConfig } from '@/lib/currency/global';
import { computeBookingPayableMinor, generatePublicBookingToken } from '@/lib/booking/engine';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import { parseTstzRange } from '@/lib/booking/availability';
import { syncBookingContact } from '@/lib/booking/contact-sync';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';
import { buildSiteUrl } from '@/lib/config/site-url';
import { createTenantCheckoutForPurpose, listSafeTenantPaymentOptions } from '@/lib/commerce/order-server';
import { isWithinPolicyWindow, parseCommerceConfig } from '@/lib/commerce/store-config';

export { parseTstzRange };

const TRIGGER_RE = /\b(book|booking|appointment|meeting|reserve|slot|schedule)\b/i;
const MY_BOOKINGS_RE = /^(?:my\s+bookings?|track\s+booking(?:\s+([a-z0-9-]{6,12}))?|booking\s+status(?:\s+([a-z0-9-]{6,12}))?)$/i;
const CANCEL_BK_RE = /^cancel\s+booking\s+([a-z0-9-]{6,12})$/i;
const RESCHEDULE_BK_RE = /^reschedule(?:\s+booking)?\s+([a-z0-9-]{6,12})$/i;
const HINDI_TRIGGERS = ['अपॉइंटमेंट', 'बुक', 'मीटिंग', 'स्लॉट'];
const CANCEL_RE = /^(cancel|stop|exit|quit|abort|रद्द)$/i;
const META_GRAPH_VERSION = process.env.META_GRAPH_API_VERSION ?? 'v21.0';

export interface AvailabilityRule {
  weekday: number; // 0=Sun..6=Sat
  start_hhmm: string;
  end_hhmm: string;
  slot_interval_minutes: number;
}

export interface HolidayException {
  blocked_range: string; // tstzrange e.g. ["2026-12-31T00:00:00+00:00","2027-01-01T00:00:00+00:00")
  reason?: string | null;
}

export function isBookingTrigger(text: string, interactiveReplyId?: string | null): boolean {
  if (interactiveReplyId && interactiveReplyId.startsWith('bvx_bk:')) return true;
  const trimmed = text.trim();
  return (
    MY_BOOKINGS_RE.test(trimmed) ||
    CANCEL_BK_RE.test(trimmed) ||
    RESCHEDULE_BK_RE.test(trimmed) ||
    TRIGGER_RE.test(trimmed) ||
    HINDI_TRIGGERS.some((w) => trimmed.includes(w))
  );
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function minutesTo12h(totalMins: number): string {
  const h24 = Math.floor(totalMins / 60) % 24;
  const mins = totalMins % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(mins).padStart(2, '0')} ${ampm}`;
}

/**
 * Generates next selectable dates (IST/UTC safe) matching configured working
 * weekdays and excluding full-day holiday blocks.
 */
export function generateAvailableDates(
  rules: readonly AvailabilityRule[],
  exceptions: readonly HolidayException[],
  daysAhead = 14,
  nowMs = Date.now(),
  tzOffsetMinutes = 330 // IST +05:30 default
): Array<{ isoDate: string; label: string; weekday: number }> {
  const workingDays = new Set(rules.map((r) => r.weekday));
  if (workingDays.size === 0) {
    // Fallback Mon–Sat if tenant has not added explicit weekday rules yet
    [1, 2, 3, 4, 5, 6].forEach((d) => workingDays.add(d));
  }
  const blockedRanges = exceptions.map((e) => parseTstzRange(e.blocked_range)).filter((r): r is [number, number] => Boolean(r));
  const out: Array<{ isoDate: string; label: string; weekday: number }> = [];

  for (let i = 0; i < daysAhead && out.length < 7; i++) {
    const dayLocalMs = nowMs + tzOffsetMinutes * 60_000 + i * 86_400_000;
    const d = new Date(dayLocalMs);
    const weekday = d.getUTCDay();
    if (!workingDays.has(weekday)) continue;

    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const isoDate = `${yyyy}-${mm}-${dd}`;
    const dayStartUtc = Date.UTC(yyyy, d.getUTCMonth(), d.getUTCDate(), 0, 0, 0) - tzOffsetMinutes * 60_000;
    const dayEndUtc = dayStartUtc + 86_400_000;
    const fullyBlocked = blockedRanges.some(([bStart, bEnd]) => bStart <= dayStartUtc && bEnd >= dayEndUtc - 60_000);
    if (fullyBlocked) continue;

    const label = new Intl.DateTimeFormat('en-IN', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(yyyy, d.getUTCMonth(), d.getUTCDate())));
    out.push({ isoDate, label, weekday });
  }
  return out;
}

/** Generates dynamic time slots (e.g. `10:00 AM – 11:00 AM`) strictly inside configured working hours. */
export function generateTimeSlotsForDate(params: {
  isoDate: string;
  weekday: number;
  durationMinutes: number;
  rules: readonly AvailabilityRule[];
  tzOffsetMinutes?: number;
  nowMs?: number;
}): Array<{ startsAtIso: string; endsAtIso: string; label: string }> {
  const tzOff = params.tzOffsetMinutes ?? 330;
  const now = params.nowMs ?? Date.now();
  const matchingRules = params.rules.filter((r) => r.weekday === params.weekday);
  const windows =
    matchingRules.length > 0
      ? matchingRules
      : [{ weekday: params.weekday, start_hhmm: '10:00', end_hhmm: '18:00', slot_interval_minutes: params.durationMinutes }];

  const [y, m, d] = params.isoDate.split('-').map(Number);
  const slots: Array<{ startsAtIso: string; endsAtIso: string; label: string }> = [];

  for (const w of windows) {
    const startMin = hhmmToMinutes(w.start_hhmm);
    const endMin = hhmmToMinutes(w.end_hhmm);
    const step = Math.max(15, w.slot_interval_minutes || params.durationMinutes);

    for (let cur = startMin; cur + params.durationMinutes <= endMin && slots.length < 10; cur += step) {
      const startUtcMs = Date.UTC(y, m - 1, d, 0, cur, 0) - tzOff * 60_000;
      const endUtcMs = startUtcMs + params.durationMinutes * 60_000;
      if (startUtcMs <= now + 5 * 60_000) continue; // Skip past/imminent slots
      slots.push({
        startsAtIso: new Date(startUtcMs).toISOString(),
        endsAtIso: new Date(endUtcMs).toISOString(),
        label: `${minutesTo12h(cur)} – ${minutesTo12h(cur + params.durationMinutes)}`,
      });
    }
  }
  return slots;
}

export function formatConfirmationMessage(details: {
  companyName: string;
  customerName: string;
  phone: string;
  serviceName: string;
  priceLabel: string;
  dateLabel: string;
  timeLabel: string;
  seatName: string;
  bookingRef: string;
  paymentStatus: string;
}): string {
  return [
    `✅ *Appointment Confirmed!*`,
    ``,
    `🏢 *Company:* ${details.companyName}`,
    `👤 *Name:* ${details.customerName}`,
    `📱 *Mobile:* ${details.phone}`,
    `🛎️ *Service:* ${details.serviceName}`,
    `💳 *Price:* ${details.priceLabel}`,
    `📅 *Date:* ${details.dateLabel}`,
    `⏰ *Time:* ${details.timeLabel}`,
    `💺 *Seat/Resource:* ${details.seatName}`,
    `🔖 *Ref ID:* ${details.bookingRef}`,
    `📌 *Payment Status:* ${details.paymentStatus}`,
    ``,
    `Reply *BOOK* anytime to schedule another appointment.`,
  ].join('\n');
}

async function sendMetaInteractive(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  payload: Record<string, unknown>;
}) {
  const res = await fetch(`https://graph.facebook.com/${META_GRAPH_VERSION}/${params.phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to.replace(/^\+/, ''),
      ...params.payload,
    }),
  });
  return res.ok;
}

async function sendText(phoneNumberId: string, accessToken: string, to: string, body: string) {
  return sendMetaInteractive({
    phoneNumberId,
    accessToken,
    to,
    payload: { type: 'text', text: { body } },
  });
}

async function sendList(
  phoneNumberId: string,
  accessToken: string,
  to: string,
  bodyText: string,
  buttonLabel: string,
  sectionTitle: string,
  rows: Array<{ id: string; title: string; description?: string }>
) {
  return sendMetaInteractive({
    phoneNumberId,
    accessToken,
    to,
    payload: {
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: bodyText },
        action: {
          button: buttonLabel.slice(0, 20),
          sections: [
            {
              title: sectionTitle.slice(0, 24),
              rows: rows.slice(0, 10).map((r) => ({
                id: r.id.slice(0, 200),
                title: r.title.slice(0, 24),
                ...(r.description ? { description: r.description.slice(0, 72) } : {}),
              })),
            },
          ],
        },
      },
    },
  });
}

async function sendButtons(
  phoneNumberId: string,
  accessToken: string,
  to: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>
) {
  return sendMetaInteractive({
    phoneNumberId,
    accessToken,
    to,
    payload: {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: bodyText },
        action: {
          buttons: buttons.slice(0, 3).map((b) => ({
            type: 'reply',
            reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) },
          })),
        },
      },
    },
  });
}

/**
 * Main webhook dispatcher for the 7-step WhatsApp Chat Booking Engine.
 * Returns `{ consumed: true }` when the booking wizard handled the inbound message
 * so downstream AI auto-reply does not send a competing message.
 */
export async function dispatchInboundToWaBooking(input: {
  accountId: string;
  contactId: string;
  conversationId: string;
  customerPhoneE164: string;
  inboundText: string;
  interactiveReplyId?: string | null;
  phoneNumberId: string;
  accessToken: string;
}): Promise<{ consumed: boolean; step?: string; bookingId?: string }> {
  try {
    const admin = createServiceClient();
    const { data: tenant } = await admin
      .from('tenants')
      .select('id, name')
      .eq('legacy_account_id', input.accountId)
      .maybeSingle();

    const tenantId = tenant?.id ?? input.accountId;
    const companyName = tenant?.name ?? 'BizVoxa';

    // Load active session (not expired / not completed / not cancelled)
    const { data: activeSession } = await admin
      .from('wa_booking_sessions')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('customer_phone_e164', input.customerPhoneE164)
      .not('step', 'in', '(completed,cancelled)')
      .gt('expires_at', new Date().toISOString())
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const text = input.inboundText.trim();
    const replyId = input.interactiveReplyId ?? '';

    if (activeSession && CANCEL_RE.test(text)) {
      await admin
        .from('wa_booking_sessions')
        .update({ step: 'cancelled', updated_at: new Date().toISOString() })
        .eq('id', activeSession.id);
      await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Booking cancelled. Reply *BOOK* anytime to start again.');
      return { consumed: true, step: 'cancelled' };
    }

    // Self-service booking tracking, cancellation & reschedule (always allowed outside wizard!)
    const trackMatch = text.match(MY_BOOKINGS_RE);
    if (!activeSession && (trackMatch || replyId === 'bvx_bk:my')) {
      const refHint = (trackMatch?.[1] ?? trackMatch?.[2] ?? '').trim().toUpperCase();
      const { data: bks } = await admin
        .from('bookings')
        .select('id, status, starts_at, ends_at, price_minor, currency, booking_services(name), resources(name)')
        .eq('tenant_id', tenantId)
        .eq('customer_phone_e164', input.customerPhoneE164)
        .order('starts_at', { ascending: false })
        .limit(8);

      const curCfg = await getGlobalCurrencyConfig();
      const filtered = refHint ? (bks ?? []).filter((b) => b.id.slice(0, 8).toUpperCase().startsWith(refHint)) : (bks ?? []).slice(0, 5);
      if (filtered.length === 0) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `No bookings found for your number. Reply *BOOK* to schedule an appointment or meeting.`);
        return { consumed: true, step: 'tracked' };
      }
      const lines = filtered.map((b) => {
        const ref = b.id.slice(0, 8).toUpperCase();
        const svcName = (b as { booking_services?: { name?: string } }).booking_services?.name ?? 'Booking';
        const seatName = (b as { resources?: { name?: string } }).resources?.name;
        const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(b.starts_at));
        const priceTxt = Number(b.price_minor) > 0 ? formatMinorAmount(Number(b.price_minor), b.currency, curCfg.currencies, { trimTrailingZeros: true }) : 'Free';
        return [
          `📅 *${ref}* — ${b.status.toUpperCase()}`,
          `${svcName}${seatName ? ` · ${seatName}` : ''}`,
          `${when} IST · ${priceTxt}`,
          `Track: ${buildSiteUrl(`/track/${ref}`)}`,
          ...(['hold', 'pending_payment', 'confirmed'].includes(b.status) ? [`Reply *CANCEL BOOKING ${ref}* or *RESCHEDULE ${ref}*`] : []),
        ].join('\n');
      });
      await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `🗓️ *Your Bookings (${companyName})*\n\n${lines.join('\n\n')}`);
      return { consumed: true, step: 'tracked' };
    }

    const cancelBkMatch = text.match(CANCEL_BK_RE);
    if (!activeSession && cancelBkMatch) {
      const refCode = cancelBkMatch[1].toUpperCase();
      const [{ data: bks }, { data: settings }] = await Promise.all([
        admin.from('bookings').select('id, status, starts_at, ends_at, booking_services(name)').eq('tenant_id', tenantId).eq('customer_phone_e164', input.customerPhoneE164),
        admin.from('tenant_settings').select('commerce_config').eq('tenant_id', tenantId).maybeSingle(),
      ]);
      const target = (bks ?? []).find((b) => b.id.slice(0, 8).toUpperCase() === refCode);
      if (!target || !['hold', 'pending_payment', 'confirmed'].includes(target.status)) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `Active booking *${refCode}* not found for your number.`);
        return { consumed: true, step: 'tracked' };
      }
      const policyCfg = parseCommerceConfig(settings?.commerce_config);
      const win = isWithinPolicyWindow({ targetIso: target.starts_at, windowHours: policyCfg.cancelWindowHours, allow: policyCfg.allowCustomerCancel });
      if (!win.allowed) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `⚠️ Cannot cancel *${refCode}*: ${win.reason}`);
        return { consumed: true, step: 'tracked' };
      }
      await admin.from('bookings').update({ status: 'cancelled', hold_expires_at: null, updated_at: new Date().toISOString() }).eq('id', target.id).eq('tenant_id', tenantId);
      await admin.from('booking_events').insert({ booking_id: target.id, tenant_id: tenantId, event_type: 'status_changed', from_status: target.status, to_status: 'cancelled', metadata: { source: 'whatsapp_self_service' } });
      void syncBookingToGoogleCalendar({ tenantId, bookingId: target.id, action: 'delete', summary: 'Cancelled', description: '', startsAtIso: target.starts_at, endsAtIso: target.ends_at, timeZone: 'Asia/Kolkata' });
      await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `✅ Booking *${refCode}* has been cancelled and the slot released.\nReply *BOOK* anytime to book again.`);
      return { consumed: true, step: 'cancelled' };
    }

    const reschedMatch = text.match(RESCHEDULE_BK_RE);
    if (!activeSession && reschedMatch) {
      const refCode = reschedMatch[1].toUpperCase();
      const [{ data: bks }, { data: settings }, { data: tenSlug }] = await Promise.all([
        admin.from('bookings').select('id, status, starts_at').eq('tenant_id', tenantId).eq('customer_phone_e164', input.customerPhoneE164),
        admin.from('tenant_settings').select('commerce_config').eq('tenant_id', tenantId).maybeSingle(),
        admin.from('tenants').select('slug').eq('id', tenantId).maybeSingle(),
      ]);
      const target = (bks ?? []).find((b) => b.id.slice(0, 8).toUpperCase() === refCode);
      if (!target) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `Booking *${refCode}* not found for your number.`);
        return { consumed: true, step: 'tracked' };
      }
      const policyCfg = parseCommerceConfig(settings?.commerce_config);
      const win = isWithinPolicyWindow({ targetIso: target.starts_at, windowHours: policyCfg.rescheduleWindowHours, allow: policyCfg.allowCustomerReschedule });
      if (!win.allowed) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `⚠️ Cannot reschedule *${refCode}*: ${win.reason}`);
        return { consumed: true, step: 'tracked' };
      }
      await sendText(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `🔄 To reschedule *${refCode}*, pick a new date & slot here:\n${buildSiteUrl(`/track/${refCode}`)}\n\nOr reply *CANCEL BOOKING ${refCode}* and then *BOOK* to pick a fresh slot on WhatsApp. (Direct page: ${buildSiteUrl(`/book/${tenSlug?.slug ?? ''}`)})`
      );
      return { consumed: true, step: 'tracked' };
    }

    // No active session — only enter when trigger keyword matches!
    if (!activeSession) {
      if (!isBookingTrigger(text, replyId)) return { consumed: false };
      const requestedKind: 'appointment' | 'meeting' | null =
        /\bmeeting\b/i.test(text) || text.includes('मीटिंग')
          ? 'meeting'
          : /\bappointment\b/i.test(text) || text.includes('अपॉइंटमेंट')
            ? 'appointment'
            : null;
      await admin.from('wa_booking_sessions').insert({
        tenant_id: tenantId,
        contact_id: input.contactId,
        conversation_id: input.conversationId,
        customer_phone_e164: input.customerPhoneE164,
        step: 'name',
        requested_kind: requestedKind,
        expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      });
      const kindText = requestedKind === 'meeting' ? 'meeting' : requestedKind === 'appointment' ? 'appointment' : 'appointment or meeting';
      await sendText(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `👋 Welcome to *${companyName}* ${kindText} booking!\n\n*Step 1/6:* Please enter your *full name*. (Reply CANCEL anytime to stop.)`
      );
      return { consumed: true, step: 'name' };
    }

    const curConfig = await getGlobalCurrencyConfig();
    const nowIso = new Date().toISOString();

    // STEP 1 -> NAME collected -> Ask PHONE (with 1-tap auto-detected button!)
    if (activeSession.step === 'name') {
      if (text.length < 2) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Please enter a valid full name (min 2 characters).');
        return { consumed: true, step: 'name' };
      }
      await admin.from('wa_booking_sessions').update({
        collected_name: text.slice(0, 120),
        step: 'phone',
        updated_at: nowIso,
      }).eq('id', activeSession.id);
      await sendButtons(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `Thanks *${text.slice(0, 60)}*!\n\n*Step 2/6:* Tap below to confirm your WhatsApp number *${input.customerPhoneE164}*, or type a different number:`,
        [{ id: `bvx_bk:phone:${input.customerPhoneE164}`, title: 'Use this number' }]
      );
      return { consumed: true, step: 'phone' };
    }

    // STEP 2 -> PHONE collected -> Send dynamic SERVICES list with live prices!
    if (activeSession.step === 'phone') {
      const rawPhone = replyId.startsWith('bvx_bk:phone:') ? replyId.slice('bvx_bk:phone:'.length) : text;
      const phoneE164 = normalizeToE164(rawPhone, 'IN') ?? input.customerPhoneE164;

      const { data: allServices } = await admin
        .from('booking_services')
        .select('id, name, price_minor, currency, duration_minutes, booking_kind')
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .order('created_at', { ascending: true })
        .limit(20);

      const reqKind = (activeSession as { requested_kind?: string | null }).requested_kind;
      const matchingKind = reqKind
        ? (allServices ?? []).filter((s) => ((s as { booking_kind?: string }).booking_kind ?? 'appointment') === reqKind)
        : [];
      const services = (matchingKind.length > 0 ? matchingKind : (allServices ?? [])).slice(0, 10);

      if (services.length === 0) {
        await admin.from('wa_booking_sessions').update({ step: 'cancelled', updated_at: nowIso }).eq('id', activeSession.id);
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `${companyName} currently has no active booking services published. Our team will assist you shortly.`);
        return { consumed: true, step: 'cancelled' };
      }

      await admin.from('wa_booking_sessions').update({
        collected_phone_e164: phoneE164,
        step: 'service',
        updated_at: nowIso,
      }).eq('id', activeSession.id);

      await sendList(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `*Step 3/6:* Select a ${reqKind === 'meeting' ? 'meeting' : reqKind === 'appointment' ? 'appointment' : 'service'} from the list below:`,
        'Choose Service',
        reqKind === 'meeting' ? 'Available Meetings' : reqKind === 'appointment' ? 'Appointments' : 'Available Services',
        services.map((s) => ({
          id: `bvx_bk:svc:${s.id}`,
          title: s.name.slice(0, 24),
          description: `${((s as { booking_kind?: string }).booking_kind === 'meeting' ? '[Meeting] ' : '[Appt] ')}${s.price_minor === 0 ? 'Free' : formatMinorAmount(Number(s.price_minor), s.currency, curConfig.currencies, { trimTrailingZeros: true })} · ${s.duration_minutes} mins`,
        }))
      );
      return { consumed: true, step: 'service' };
    }

    // STEP 3 -> SERVICE selected -> Send dynamic available DATES list!
    if (activeSession.step === 'service') {
      const svcId = replyId.startsWith('bvx_bk:svc:') ? replyId.slice('bvx_bk:svc:'.length) : text;
      const { data: service } = await admin
        .from('booking_services')
        .select('id, name')
        .eq('tenant_id', tenantId)
        .eq('id', svcId)
        .eq('is_active', true)
        .maybeSingle();

      if (!service) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Please select a service from the interactive list above.');
        return { consumed: true, step: 'service' };
      }

      const [rulesRes, excRes] = await Promise.all([
        admin.from('availability_rules').select('weekday, start_hhmm, end_hhmm, slot_interval_minutes').eq('tenant_id', tenantId),
        admin.from('availability_exceptions').select('blocked_range, reason').eq('tenant_id', tenantId),
      ]);
      const dates = generateAvailableDates(
        (rulesRes.data ?? []) as AvailabilityRule[],
        (excRes.data ?? []) as HolidayException[]
      );

      if (dates.length === 0) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'No available dates right now. Please contact our team directly.');
        return { consumed: true, step: 'cancelled' };
      }

      await admin.from('wa_booking_sessions').update({
        selected_service_id: service.id,
        step: 'date',
        updated_at: nowIso,
      }).eq('id', activeSession.id);

      await sendList(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `*Step 4/6:* Choose your preferred date for *${service.name}*:`,
        'Choose Date',
        'Available Dates',
        dates.map((dt) => ({ id: `bvx_bk:date:${dt.isoDate}`, title: dt.label, description: dt.isoDate }))
      );
      return { consumed: true, step: 'date' };
    }

    // STEP 4 -> DATE selected -> Send dynamic TIME SLOTS list!
    if (activeSession.step === 'date') {
      const isoDate = replyId.startsWith('bvx_bk:date:') ? replyId.slice('bvx_bk:date:'.length) : text;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Please pick an available date from the list.');
        return { consumed: true, step: 'date' };
      }

      const [svcRes, rulesRes] = await Promise.all([
        admin.from('booking_services').select('duration_minutes').eq('id', activeSession.selected_service_id).single(),
        admin.from('availability_rules').select('weekday, start_hhmm, end_hhmm, slot_interval_minutes').eq('tenant_id', tenantId),
      ]);
      const [y, m, d] = isoDate.split('-').map(Number);
      const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      const slots = generateTimeSlotsForDate({
        isoDate,
        weekday,
        durationMinutes: svcRes.data?.duration_minutes ?? 60,
        rules: (rulesRes.data ?? []) as AvailabilityRule[],
      });

      if (slots.length === 0) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `No slots left on ${isoDate}. Reply BOOK to pick another date.`);
        return { consumed: true, step: 'date' };
      }

      await admin.from('wa_booking_sessions').update({
        selected_date: isoDate,
        step: 'slot',
        updated_at: nowIso,
      }).eq('id', activeSession.id);

      await sendList(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `*Step 5/6:* Select a time slot on *${isoDate}* (IST):`,
        'Choose Time',
        'Time Slots',
        slots.map((sl) => ({ id: `bvx_bk:slot:${sl.startsAtIso}|${sl.endsAtIso}`, title: sl.label.slice(0, 24) }))
      );
      return { consumed: true, step: 'slot' };
    }

    // STEP 5 -> SLOT selected -> Filter real-time AVAILABLE SEATS / RESOURCES!
    if (activeSession.step === 'slot') {
      const val = replyId.startsWith('bvx_bk:slot:') ? replyId.slice('bvx_bk:slot:'.length) : '';
      const [startsAtIso, endsAtIso] = val.split('|');
      if (!startsAtIso || !endsAtIso) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Please choose a time slot from the list.');
        return { consumed: true, step: 'slot' };
      }

      const [resRes, busyRes] = await Promise.all([
        admin.from('resources').select('id, name, kind, capacity').eq('tenant_id', tenantId).eq('is_active', true).order('name'),
        admin
          .from('bookings')
          .select('resource_id')
          .eq('tenant_id', tenantId)
          .in('status', ['hold', 'pending_payment', 'confirmed', 'checked_in'])
          .lt('starts_at', endsAtIso)
          .gt('ends_at', startsAtIso),
      ]);

      const busyIds = new Set((busyRes.data ?? []).map((b) => b.resource_id).filter(Boolean));
      const freeSeats = (resRes.data ?? []).filter((r) => !busyIds.has(r.id));

      if (resRes.data && resRes.data.length > 0 && freeSeats.length === 0) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Sorry, all seats for that time slot are already booked! Please select another time slot.');
        return { consumed: true, step: 'slot' };
      }

      await admin.from('wa_booking_sessions').update({
        selected_starts_at: startsAtIso,
        selected_ends_at: endsAtIso,
        step: 'seat',
        updated_at: nowIso,
      }).eq('id', activeSession.id);

      const seatRows =
        freeSeats.length > 0
          ? freeSeats.map((s) => ({ id: `bvx_bk:seat:${s.id}`, title: s.name.slice(0, 24), description: s.kind }))
          : [{ id: 'bvx_bk:seat:any', title: 'Standard Slot', description: 'Auto-assigned' }];

      await sendList(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        '*Step 6/6:* Select an available seat/resource:',
        'Choose Seat',
        'Available Seats',
        seatRows
      );
      return { consumed: true, step: 'seat' };
    }

    // STEP 6 -> SEAT selected -> Atomic GiST booking insert + Rich Confirmation!
    if (activeSession.step === 'seat') {
      const seatKey = replyId.startsWith('bvx_bk:seat:') ? replyId.slice('bvx_bk:seat:'.length) : 'any';
      const resourceId = seatKey !== 'any' && /^[0-9a-f-]{36}$/i.test(seatKey) ? seatKey : null;

      const [{ data: svc }, { data: resRow }] = await Promise.all([
        admin.from('booking_services').select('*').eq('id', activeSession.selected_service_id).eq('tenant_id', tenantId).single(),
        resourceId ? admin.from('resources').select('id, name').eq('id', resourceId).eq('tenant_id', tenantId).maybeSingle() : Promise.resolve({ data: null }),
      ]);

      if (!svc) return { consumed: true, step: 'cancelled' };

      const payableMinor = computeBookingPayableMinor({
        serviceUnitPriceMinor: Number(svc.price_minor),
        quantity: 1,
        paymentMode: svc.payment_mode,
        depositValue: Number(svc.deposit_value ?? 0),
      });
      const { tokenHash } = generatePublicBookingToken();

      const { data: booking, error: bkErr } = await admin
        .from('bookings')
        .insert({
          tenant_id: tenantId,
          service_id: svc.id,
          resource_id: resRow?.id ?? null,
          contact_id: input.contactId,
          customer_name: activeSession.collected_name || 'Customer',
          customer_phone_e164: activeSession.collected_phone_e164 || input.customerPhoneE164,
          starts_at: activeSession.selected_starts_at,
          ends_at: activeSession.selected_ends_at,
          tenant_timezone: 'Asia/Kolkata',
          status: payableMinor > 0 ? 'hold' : 'confirmed',
          quantity: 1,
          price_minor: payableMinor,
          currency: svc.currency,
          hold_expires_at: payableMinor > 0 ? new Date(Date.now() + (svc.hold_ttl_minutes ?? 10) * 60_000).toISOString() : null,
          idempotency_key: `wabk-${activeSession.id}-${crypto.randomBytes(3).toString('hex')}`,
          public_token_hash: tokenHash,
        })
        .select('id, status, starts_at, ends_at, price_minor, currency')
        .single();

      if (bkErr) {
        if (bkErr.code === '23P01') {
          await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, '⚠️ That seat was just taken a moment ago! Please pick another available seat.');
          return { consumed: true, step: 'seat' };
        }
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Could not complete your booking right now. Please try again.');
        return { consumed: true, step: 'seat' };
      }

      await admin.from('wa_booking_sessions').update({
        selected_resource_id: resRow?.id ?? null,
        booking_id: booking.id,
        step: 'completed',
        updated_at: nowIso,
      }).eq('id', activeSession.id);

      // Sync customer contact + tags (Booking, Appointment/Meeting) without duplicating
      void syncBookingContact({
        tenantId,
        name: activeSession.collected_name || 'Customer',
        phoneE164: activeSession.collected_phone_e164 || input.customerPhoneE164,
        bookingKind: (svc as { booking_kind?: string }).booking_kind ?? 'appointment',
        meetingType: (svc as { meeting_type?: string }).meeting_type ?? 'in_person',
      });

      if (booking.status === 'confirmed') {
        void syncBookingToGoogleCalendar({
          tenantId,
          bookingId: booking.id,
          action: 'upsert',
          summary: `${svc.name} — ${activeSession.collected_name || 'Customer'}`,
          description: `WhatsApp Booking Ref: ${booking.id.slice(0, 8).toUpperCase()}\nPhone: ${activeSession.collected_phone_e164 || input.customerPhoneE164}\nResource: ${resRow?.name ?? 'Standard Slot'}`,
          startsAtIso: booking.starts_at,
          endsAtIso: booking.ends_at,
          timeZone: 'Asia/Kolkata',
          attendeeName: activeSession.collected_name || 'Customer',
        });
      }

      const bookingRef = booking.id.slice(0, 8).toUpperCase();
      const trackingUrl = buildSiteUrl(`/track/${bookingRef}`);
      let paymentLine = '';
      let paymentStatusLabel = payableMinor > 0 ? 'HOLD (Payment pending)' : 'Confirmed (No prepay)';

      if (payableMinor > 0) {
        const payOpts = await listSafeTenantPaymentOptions(admin, tenantId);
        if (payOpts.length > 0) {
          const payRes = await createTenantCheckoutForPurpose({
            admin,
            tenantId,
            purposeType: 'booking',
            purposeId: booking.id,
            amountMinor: payableMinor,
            currency: svc.currency,
            connectionId: payOpts[0].connectionId,
            customerName: activeSession.collected_name || 'Customer',
            customerPhone: activeSession.collected_phone_e164 || input.customerPhoneE164,
            description: `${svc.name} (${bookingRef})`,
          });
          if (!('error' in payRes)) {
            if (payRes.checkoutUrl) {
              paymentLine = `\n\n💳 *Pay Now to Confirm:* ${payRes.checkoutUrl}`;
              paymentStatusLabel = 'Awaiting Online Payment';
            } else if (payRes.offlineDetails) {
              const cfg = payRes.offlineDetails.publicConfig;
              const bits = [
                cfg.vpa ? `UPI: ${String(cfg.vpa)}` : null,
                cfg.accountNumber ? `Bank: ${String(cfg.bankName ?? '')} A/c ${String(cfg.accountNumber)} IFSC ${String(cfg.ifscCode ?? '')}` : null,
              ].filter(Boolean);
              if (bits.length > 0) paymentLine = `\n\n📲 *Manual Payment Details:*\n${bits.join('\n')}\nShare UTR/ref once paid.`;
              paymentStatusLabel = 'Offline Verification Pending';
            }
          }
        }
      }

      const startFmt = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(new Date(booking.starts_at));
      const timeFmt = `${new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(booking.starts_at))} – ${new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(booking.ends_at))}`;

      await sendText(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        formatConfirmationMessage({
          companyName,
          customerName: activeSession.collected_name || 'Customer',
          phone: activeSession.collected_phone_e164 || input.customerPhoneE164,
          serviceName: svc.name,
          priceLabel: Number(svc.price_minor) === 0 ? 'Free' : formatMinorAmount(payableMinor > 0 ? payableMinor : Number(svc.price_minor), svc.currency, curConfig.currencies, { trimTrailingZeros: true }),
          dateLabel: startFmt,
          timeLabel: `${timeFmt} (IST)`,
          seatName: resRow?.name ?? 'Standard Slot',
          bookingRef,
          paymentStatus: paymentStatusLabel,
        }) + `${paymentLine}\n🔎 *Track / Manage:* ${trackingUrl}`
      );

      return { consumed: true, step: 'completed', bookingId: booking.id };
    }

    return { consumed: false };
  } catch (err) {
    console.error('[wa-booking] dispatcher error:', err);
    return { consumed: false };
  }
}
