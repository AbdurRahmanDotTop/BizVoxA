import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { BrevoEmailAdapter, renderBizVoxaEmailHtml } from '@/lib/email/adapter';
import { emitLog } from '@/lib/observability/redact-logger';
import { createServiceClient } from '@/lib/supabase/service';
import {
  computeDayAvailability,
  formatTime12h,
  generateReferenceCode,
  safeTimeZone,
  type ExistingPlatformBooking,
} from '@/lib/booking/platform-schedule';
import { loadPlatformScheduleConfig } from '@/lib/booking/platform-schedule-server';

const BookDemoSchema = z.object({
  kind: z.enum(['book_demo', 'meeting', 'appointment']).default('book_demo'),
  name: z.string().trim().min(2, 'Please enter your full name.').max(120),
  email: z.string().trim().email('Please enter a valid work email.').max(180),
  phone: z.string().trim().min(7, 'Please enter a valid WhatsApp/phone number.').max(24),
  company: z.string().trim().min(2, 'Please enter your company name.').max(160),
  teamSize: z.enum(['1-5', '6-20', '21-100', '100+']).optional(),
  preferredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please choose an available date.'),
  slotStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  preferredSlot: z.string().trim().min(3).max(40).optional(),
  timezone: z.string().trim().min(3).max(64).default('Asia/Kolkata'),
  focus: z.string().trim().max(500).optional().or(z.literal('')),
  consent: z.literal(true, {
    error: 'Consent is required to book a demo.',
  }),
  website: z.string().max(0).optional(), // honeypot
});

function parseLegacySlotTo24h(slot: string | undefined): string | null {
  if (!slot) return null;
  const trimmed = slot.trim();
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) return trimmed;
  const m = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const period = m[3].toUpperCase();
  if (h < 1 || h > 12 || min > 59) return null;
  if (period === 'PM' && h !== 12) h += 12;
  if (period === 'AM' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`public-demo:${ip}`, { limit: 8, windowMs: 60_000 });
  if (!rl.success) {
    return NextResponse.json(
      { error: 'Too many booking attempts. Please try again shortly.' },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = BookDemoSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message;
    return NextResponse.json(
      {
        error: firstIssue || 'Please complete all required fields.',
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const data = parsed.data;
  const parsedPhone = parsePhoneNumberFromString(data.phone, 'IN');
  if (!parsedPhone?.isValid()) {
    return NextResponse.json(
      { error: 'Please enter a valid WhatsApp/phone number.' },
      { status: 400 }
    );
  }

  const requestedStart = data.slotStart ?? parseLegacySlotTo24h(data.preferredSlot);
  if (!requestedStart) {
    return NextResponse.json(
      { error: 'Please select a valid available time slot.' },
      { status: 400 }
    );
  }

  const config = await loadPlatformScheduleConfig();
  if (!config.enabledKinds[data.kind]) {
    return NextResponse.json(
      { error: 'This booking type is currently paused by the administrator.' },
      { status: 400 }
    );
  }

  const scheduleTz = safeTimeZone(config.timezone);
  const visitorTz = safeTimeZone(data.timezone);
  const hasSupabase = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

  let activeBookings: ExistingPlatformBooking[] = [];
  if (hasSupabase) {
    const admin = createServiceClient();
    const { data: rows, error: loadErr } = await admin
      .from('public_inquiries')
      .select('id, booking_date, slot_start, slot_end, capacity_units, status')
      .in('kind', ['book_demo', 'meeting', 'appointment'])
      .eq('booking_date', data.preferredDate)
      .not('status', 'in', '(cancelled,closed,spam)');
    if (loadErr) {
      return NextResponse.json(
        { error: 'Could not verify slot availability right now. Please retry.' },
        { status: 500 }
      );
    }
    activeBookings = (rows ?? []) as ExistingPlatformBooking[];
  }

  const day = computeDayAvailability({
    config,
    targetDate: data.preferredDate,
    activeBookings,
  });

  if (day.slots.length === 0) {
    return NextResponse.json(
      {
        error: day.reason
          ? `Selected date is unavailable (${day.reason}). Please choose another date.`
          : 'Selected date has no available slots. Please choose another date.',
        code: 'DATE_UNAVAILABLE',
      },
      { status: 400 }
    );
  }

  const slot = day.slots.find((s) => s.start === requestedStart);
  if (!slot) {
    return NextResponse.json(
      {
        error: 'The selected time slot is not part of our current schedule. Please refresh availability and select a listed slot.',
        code: 'SLOT_INVALID',
      },
      { status: 400 }
    );
  }

  if (slot.status === 'booked') {
    return NextResponse.json(
      {
        error: 'That time slot has already been booked. Please pick another available slot.',
        code: 'SLOT_UNAVAILABLE',
      },
      { status: 409 }
    );
  }
  if (slot.status === 'blocked') {
    return NextResponse.json(
      {
        error: `That time slot is unavailable (${slot.reason ?? 'Blocked'}). Please pick another available slot.`,
        code: 'SLOT_BLOCKED',
      },
      { status: 409 }
    );
  }
  if (slot.status === 'past') {
    return NextResponse.json(
      {
        error: 'That time slot has already passed or is inside the minimum booking notice window. Please pick a later slot.',
        code: 'SLOT_EXPIRED',
      },
      { status: 400 }
    );
  }

  const requestId = crypto.randomUUID();
  const referenceCode = generateReferenceCode(data.kind, requestId.replaceAll('-', ''));
  const ipHash = crypto.createHash('sha256').update(ip).digest('hex');
  let persistedId: string = requestId;

  if (hasSupabase) {
    const admin = createServiceClient();
    const { data: created, error: rpcErr } = await admin.rpc('create_platform_booking_atomic', {
      p_kind: data.kind,
      p_name: data.name,
      p_email: data.email,
      p_phone_e164: parsedPhone.number,
      p_company: data.company,
      p_subject: data.kind === 'book_demo' ? 'Product Demo Walkthrough' : data.kind === 'meeting' ? 'Meeting' : 'Appointment',
      p_message: data.focus || null,
      p_team_size: data.teamSize ?? null,
      p_booking_date: data.preferredDate,
      p_slot_start: slot.start,
      p_slot_end: slot.end,
      p_duration_minutes: config.slotDurationMinutes,
      p_capacity_units: 1,
      p_max_capacity: config.capacityPerSlot,
      p_timezone: visitorTz,
      p_status: 'scheduled',
      p_reference_code: referenceCode,
      p_admin_notes: null,
      p_consent_version: 'dpdp-2026-12',
      p_ip_hash: ipHash,
      p_ignore_conflict: false,
    });

    if (rpcErr) {
      const msg = `${rpcErr.code ?? ''} ${rpcErr.message ?? ''}`;
      if (msg.includes('23P01') || msg.includes('SLOT_UNAVAILABLE')) {
        return NextResponse.json(
          {
            error: 'That time slot was just booked by someone else. Please pick another available slot.',
            code: 'SLOT_UNAVAILABLE',
          },
          { status: 409 }
        );
      }
      emitLog('error', 'public_demo_rpc_failed', {
        request_id: requestId,
        error_code: rpcErr.code ?? rpcErr.message,
      });
      return NextResponse.json(
        { error: 'Could not complete your booking right now. Please try again.' },
        { status: 500 }
      );
    }
    const createdRow = created as { id?: string } | null;
    if (createdRow?.id) persistedId = createdRow.id;
  }

  emitLog('info', 'public_demo_booked', {
    request_id: requestId,
    meta: {
      kind: data.kind,
      bookingDate: data.preferredDate,
      slotStart: slot.start,
      scheduleTz,
      visitorTz,
      teamSize: data.teamSize ?? 'unspecified',
    },
  });

  const label12 = `${formatTime12h(slot.start)} – ${formatTime12h(slot.end)}`;
  const kindLabel = data.kind === 'book_demo' ? 'Product Demo' : data.kind === 'meeting' ? 'Meeting' : 'Appointment';

  // Send visitor confirmation + ops alert via Brevo (non-blocking, dry-run safe).
  const mailer = new BrevoEmailAdapter(process.env.BREVO_API_KEY);
  await Promise.all([
    mailer.sendEmail({
      to: [{ email: data.email, name: data.name }],
      subject: `Your BizVoxa ${kindLabel} Is Scheduled (${referenceCode})`,
      html: renderBizVoxaEmailHtml({
        preheader: `${kindLabel} scheduled for ${data.preferredDate} at ${label12} (${scheduleTz})`,
        badgeText: 'Booking Scheduled',
        badgeTone: 'teal',
        heading: `Your ${kindLabel} is scheduled`,
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${escapeHtml(data.name)},</p>
        <p style="margin:0 0 14px 0;">We have reserved your slot with the BizVoxa team. Our specialist will reach out via WhatsApp or email before the session.</p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px 0;background:#F7F9FC;border:1px solid #E4E9F0;border-radius:10px;">
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;width:36%;">Reference</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#006B5C;text-align:right;font-family:monospace;">${escapeHtml(referenceCode)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Company</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.company)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Date</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.preferredDate)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Time Slot</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(label12)} (${escapeHtml(scheduleTz)})</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Status</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#006B5C;border-top:1px solid #E4E9F0;text-align:right;">Scheduled</td></tr>
        </table>`,
      }),
      text: `Your BizVoxa ${kindLabel} (${referenceCode}) is scheduled for ${data.preferredDate}, ${label12} (${scheduleTz}).`,
      tags: ['public-demo-confirmation'],
    }),
    mailer.sendEmail({
      to: [{ email: config.defaultNotificationEmail || 'Support@BizVoxa.Top', name: 'BizVoxa Support' }],
      replyTo: data.email,
      subject: `New ${kindLabel} Booked: ${data.preferredDate} ${slot.start} (${referenceCode})`,
      html: renderBizVoxaEmailHtml({
        preheader: `${data.name} (${data.company}) booked ${data.preferredDate} ${label12}`,
        badgeText: kindLabel,
        badgeTone: 'blue',
        heading: `New ${kindLabel} Scheduled`,
        bodyHtml: `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px 0;background:#F7F9FC;border:1px solid #E4E9F0;border-radius:10px;">
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;width:36%;">Reference</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#006B5C;text-align:right;font-family:monospace;">${escapeHtml(referenceCode)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Visitor</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.name)} · ${escapeHtml(data.company)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Email</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.email)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Phone</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(parsedPhone.number)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Date & Slot</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.preferredDate)} · ${escapeHtml(label12)} (${escapeHtml(scheduleTz)})</td></tr>
          ${data.teamSize ? `<tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Team Size</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.teamSize)}</td></tr>` : ''}
        </table>
        ${data.focus ? `<p style="margin:0;white-space:pre-wrap;">${escapeHtml(data.focus)}</p>` : ''}`,
      }),
      text: `New ${kindLabel} (${referenceCode}) from ${data.name} (${data.company}, ${data.email}, ${parsedPhone.number}) on ${data.preferredDate} ${label12} (${scheduleTz}).`,
      tags: ['public-demo-ops'],
    }),
  ]).catch((err) => {
    emitLog('warn', 'public_demo_email_failed', {
      request_id: requestId,
      error_code: err instanceof Error ? err.message : 'email_error',
    });
  });

  return NextResponse.json(
    {
      ok: true,
      id: persistedId,
      kind: data.kind,
      referenceId: referenceCode,
      referenceCode,
      bookingDate: data.preferredDate,
      slotStart: slot.start,
      slotEnd: slot.end,
      slotLabel: label12,
      durationMinutes: config.slotDurationMinutes,
      timezone: scheduleTz,
      visitorTimezone: visitorTz,
      status: 'scheduled',
      message: `Your BizVoxa ${kindLabel.toLowerCase()} slot is reserved.`,
    },
    { status: 201 }
  );
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
