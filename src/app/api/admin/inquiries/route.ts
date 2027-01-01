import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  ALL_INQUIRY_STATUSES,
  INQUIRY_KINDS,
  fromMinutes,
  generateReferenceCode,
  isActiveBlockingStatus,
  rangesOverlap,
  toMinutes,
  type InquiryKind,
} from '@/lib/booking/platform-schedule';
import { loadPlatformScheduleConfig } from '@/lib/booking/platform-schedule-server';

const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

const CreateInquirySchema = z.object({
  kind: z.enum(INQUIRY_KINDS),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(180),
  phone: z.string().trim().max(24).optional().nullable(),
  company: z.string().trim().max(160).optional().nullable(),
  subject: z.string().trim().max(160).optional().nullable(),
  message: z.string().trim().max(2000).optional().nullable(),
  team_size: z.string().trim().max(40).optional().nullable(),
  admin_notes: z.string().trim().max(2000).optional().nullable(),
  timezone: z.string().trim().min(3).max(64).default('Asia/Kolkata'),
  status: z.enum(ALL_INQUIRY_STATUSES).optional(),
  booking_date: z.string().regex(DATE_ISO_RE).optional().nullable(),
  slot_start: z.string().regex(TIME_HHMM_RE).optional().nullable(),
  slot_end: z.string().regex(TIME_HHMM_RE).optional().nullable(),
  duration_minutes: z.number().int().min(5).max(480).optional().nullable(),
  ignoreConflict: z.boolean().optional(),
});

const UpdateInquirySchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(INQUIRY_KINDS).optional(),
  status: z.enum(ALL_INQUIRY_STATUSES).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(180).optional(),
  phone: z.string().trim().max(24).nullable().optional(),
  company: z.string().trim().max(160).nullable().optional(),
  subject: z.string().trim().max(160).nullable().optional(),
  message: z.string().trim().max(2000).nullable().optional(),
  team_size: z.string().trim().max(40).nullable().optional(),
  admin_notes: z.string().trim().max(2000).nullable().optional(),
  timezone: z.string().trim().min(3).max(64).optional(),
  booking_date: z.string().regex(DATE_ISO_RE).nullable().optional(),
  slot_start: z.string().regex(TIME_HHMM_RE).nullable().optional(),
  slot_end: z.string().regex(TIME_HHMM_RE).nullable().optional(),
  duration_minutes: z.number().int().min(5).max(480).nullable().optional(),
  ignoreConflict: z.boolean().optional(),
});

function normalizePhone(raw: string | null | undefined): { value: string | null; error?: string } {
  if (!raw || !raw.trim()) return { value: null };
  const parsed = parsePhoneNumberFromString(raw.trim(), 'IN');
  if (!parsed?.isValid()) return { value: null, error: 'Please enter a valid phone number.' };
  return { value: parsed.number };
}

export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();

    const kindFilter = (request.nextUrl.searchParams.get('kind') ?? '').trim();
    const statusFilter = (request.nextUrl.searchParams.get('status') ?? '').trim();
    const search = (request.nextUrl.searchParams.get('search') ?? '').trim().toLowerCase();
    const sort = (request.nextUrl.searchParams.get('sort') ?? 'newest').trim();
    const limitRaw = Number(request.nextUrl.searchParams.get('limit') ?? '500');
    const limit = Math.min(Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 500), 1000);

    let query = admin.from('public_inquiries').select('*');
    if ((INQUIRY_KINDS as readonly string[]).includes(kindFilter)) {
      query = query.eq('kind', kindFilter);
    }
    if ((ALL_INQUIRY_STATUSES as readonly string[]).includes(statusFilter)) {
      query = query.eq('status', statusFilter);
    }

    if (sort === 'oldest') {
      query = query.order('created_at', { ascending: true });
    } else if (sort === 'date_asc') {
      query = query.order('booking_date', { ascending: true, nullsFirst: false }).order('slot_start', { ascending: true, nullsFirst: false });
    } else if (sort === 'date_desc') {
      query = query.order('booking_date', { ascending: false, nullsFirst: false }).order('slot_start', { ascending: false, nullsFirst: false });
    } else {
      query = query.order('created_at', { ascending: false });
    }

    const [{ data, error }, { data: countRows }] = await Promise.all([
      query.limit(limit),
      admin.from('public_inquiries').select('kind, status').limit(5000),
    ]);

    if (error) return NextResponse.json({ error: 'Could not load inquiries' }, { status: 500 });

    const counts = {
      contact: 0,
      book_demo: 0,
      meeting: 0,
      appointment: 0,
      total: 0,
      newContact: 0,
      activeBookings: 0,
    };
    for (const r of countRows ?? []) {
      counts.total += 1;
      if (r.kind === 'contact') {
        counts.contact += 1;
        if (r.status === 'new' || r.status === 'pending') counts.newContact += 1;
      } else if (r.kind === 'book_demo') {
        counts.book_demo += 1;
        if (isActiveBlockingStatus(String(r.status))) counts.activeBookings += 1;
      } else if (r.kind === 'meeting') {
        counts.meeting += 1;
        if (isActiveBlockingStatus(String(r.status))) counts.activeBookings += 1;
      } else if (r.kind === 'appointment') {
        counts.appointment += 1;
        if (isActiveBlockingStatus(String(r.status))) counts.activeBookings += 1;
      }
    }

    let rows = (data ?? []) as Array<Record<string, unknown>>;
    if (search) {
      rows = rows.filter((row) =>
        [
          row.name,
          row.email,
          row.phone_e164,
          row.company,
          row.subject,
          row.message,
          row.reference_code,
          row.admin_notes,
        ]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(search))
      );
    }

    return NextResponse.json({ data: rows, counts });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const raw = await request.json().catch(() => null);
    const parsed = CreateInquirySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid inquiry payload' },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const phone = normalizePhone(d.phone);
    if (phone.error) return NextResponse.json({ error: phone.error }, { status: 400 });

    const admin = createServiceClient();
    const referenceCode = generateReferenceCode(d.kind as InquiryKind, crypto.randomUUID().replaceAll('-', ''));
    const config = await loadPlatformScheduleConfig();

    if (d.kind === 'contact') {
      const nowIso = new Date().toISOString();
      const { data: created, error } = await admin
        .from('public_inquiries')
        .insert({
          kind: 'contact',
          name: d.name,
          email: d.email,
          phone_e164: phone.value,
          company: d.company || null,
          subject: d.subject || null,
          message: d.message || null,
          admin_notes: d.admin_notes || null,
          timezone: d.timezone || config.timezone,
          status: d.status ?? 'new',
          reference_code: referenceCode,
          consent_version: 'admin-entry',
          consented_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single();

      if (error || !created) {
        return NextResponse.json({ error: 'Could not create contact enquiry.' }, { status: 500 });
      }
      await admin.from('audit_logs').insert({
        tenant_id: null,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: 'inquiry.created',
        target_type: 'public_inquiry',
        target_id: created.id,
        metadata: { kind: 'contact', reference_code: referenceCode },
      });
      return NextResponse.json({ ok: true, data: created }, { status: 201 });
    }

    if (!d.booking_date || !d.slot_start) {
      return NextResponse.json(
        { error: 'Booking date and start time are required for demos, meetings, and appointments.' },
        { status: 400 }
      );
    }

    const duration = d.duration_minutes ?? config.slotDurationMinutes;
    const slotEnd = d.slot_end && toMinutes(d.slot_end) > toMinutes(d.slot_start)
      ? d.slot_end
      : fromMinutes(toMinutes(d.slot_start) + duration);

    const { data: created, error: rpcErr } = await admin.rpc('create_platform_booking_atomic', {
      p_kind: d.kind,
      p_name: d.name,
      p_email: d.email,
      p_phone_e164: phone.value,
      p_company: d.company || null,
      p_subject: d.subject || (d.kind === 'book_demo' ? 'Product Demo' : d.kind === 'meeting' ? 'Meeting' : 'Appointment'),
      p_message: d.message || null,
      p_team_size: d.team_size || null,
      p_booking_date: d.booking_date,
      p_slot_start: d.slot_start,
      p_slot_end: slotEnd,
      p_duration_minutes: toMinutes(slotEnd) - toMinutes(d.slot_start),
      p_capacity_units: 1,
      p_max_capacity: config.capacityPerSlot,
      p_timezone: d.timezone || config.timezone,
      p_status: d.status ?? 'scheduled',
      p_reference_code: referenceCode,
      p_admin_notes: d.admin_notes || null,
      p_consent_version: 'admin-entry',
      p_ip_hash: null,
      p_ignore_conflict: Boolean(d.ignoreConflict),
    });

    if (rpcErr) {
      const msg = `${rpcErr.code ?? ''} ${rpcErr.message ?? ''}`;
      if (msg.includes('23P01') || msg.includes('SLOT_UNAVAILABLE')) {
        return NextResponse.json(
          {
            error: 'Schedule conflict: another active booking already occupies this date and time slot. Choose a different slot or enable conflict override.',
            code: 'SLOT_UNAVAILABLE',
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: 'Could not create booking.' }, { status: 500 });
    }

    const row = created as { id: string; status: string };
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'inquiry.created',
      target_type: 'public_inquiry',
      target_id: row.id,
      metadata: {
        kind: d.kind,
        booking_date: d.booking_date,
        slot_start: d.slot_start,
        slot_end: slotEnd,
        override: Boolean(d.ignoreConflict),
      },
    });
    return NextResponse.json({ ok: true, data: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpdateInquirySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid inquiry update payload' },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const admin = createServiceClient();
    const { data: existing, error: existErr } = await admin
      .from('public_inquiries')
      .select('*')
      .eq('id', d.id)
      .maybeSingle();

    if (existErr || !existing) {
      return NextResponse.json({ error: 'Record not found' }, { status: 404 });
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (d.kind !== undefined) patch.kind = d.kind;
    if (d.status !== undefined) patch.status = d.status;
    if (d.name !== undefined) patch.name = d.name;
    if (d.email !== undefined) patch.email = d.email;
    if (d.phone !== undefined) {
      const phone = normalizePhone(d.phone);
      if (phone.error) return NextResponse.json({ error: phone.error }, { status: 400 });
      patch.phone_e164 = phone.value;
    }
    if (d.company !== undefined) patch.company = d.company;
    if (d.subject !== undefined) patch.subject = d.subject;
    if (d.message !== undefined) patch.message = d.message;
    if (d.team_size !== undefined) patch.team_size = d.team_size;
    if (d.admin_notes !== undefined) patch.admin_notes = d.admin_notes;
    if (d.timezone !== undefined) patch.timezone = d.timezone;

    const nextKind = (d.kind ?? existing.kind) as InquiryKind;
    const nextStatus = String(d.status ?? existing.status);
    const nextDate = d.booking_date !== undefined ? d.booking_date : existing.booking_date;
    const nextStart = d.slot_start !== undefined ? d.slot_start : existing.slot_start;
    let nextEnd = d.slot_end !== undefined ? d.slot_end : existing.slot_end;

    const rescheduled =
      d.booking_date !== undefined || d.slot_start !== undefined || d.slot_end !== undefined || d.duration_minutes !== undefined;

    if (nextKind !== 'contact' && rescheduled && nextDate && nextStart) {
      const config = await loadPlatformScheduleConfig();
      const duration = d.duration_minutes ?? existing.duration_minutes ?? config.slotDurationMinutes;
      if (!nextEnd || toMinutes(nextEnd) <= toMinutes(nextStart) || (d.duration_minutes !== undefined && d.slot_end === undefined)) {
        nextEnd = fromMinutes(toMinutes(nextStart) + duration);
      }

      if (isActiveBlockingStatus(nextStatus) && !d.ignoreConflict) {
        const { data: siblings } = await admin
          .from('public_inquiries')
          .select('id, slot_start, slot_end, capacity_units, status')
          .in('kind', ['book_demo', 'meeting', 'appointment'])
          .eq('booking_date', nextDate)
          .neq('id', existing.id)
          .not('status', 'in', '(cancelled,closed,spam)');

        const sStart = toMinutes(nextStart);
        const sEnd = toMinutes(nextEnd);
        let usedCap = 0;
        for (const sib of siblings ?? []) {
          if (sib.slot_start && sib.slot_end && rangesOverlap(sStart, sEnd, toMinutes(sib.slot_start), toMinutes(sib.slot_end))) {
            usedCap += Math.max(1, Number(sib.capacity_units ?? 1));
          }
        }
        if (usedCap + Math.max(1, Number(existing.capacity_units ?? 1)) > Math.max(1, config.capacityPerSlot)) {
          return NextResponse.json(
            {
              error: 'Schedule conflict: another active booking already occupies this date and time slot.',
              code: 'SLOT_UNAVAILABLE',
            },
            { status: 409 }
          );
        }
      }

      patch.booking_date = nextDate;
      patch.slot_start = nextStart;
      patch.slot_end = nextEnd;
      patch.duration_minutes = toMinutes(nextEnd) - toMinutes(nextStart);
      patch.preferred_slot_note = `${nextDate} ${nextStart}-${nextEnd}${patch.team_size || existing.team_size ? ` (${String(patch.team_size ?? existing.team_size)})` : ''}`;
    } else if (d.booking_date === null) {
      patch.booking_date = null;
      patch.slot_start = null;
      patch.slot_end = null;
    }

    const { data, error } = await admin
      .from('public_inquiries')
      .update(patch)
      .eq('id', d.id)
      .select('*')
      .maybeSingle();

    if (error || !data) return NextResponse.json({ error: 'Could not update record' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: rescheduled ? 'inquiry.rescheduled' : 'inquiry.updated',
      target_type: 'public_inquiry',
      target_id: data.id,
      metadata: {
        updated_fields: Object.keys(patch).filter((k) => k !== 'updated_at'),
        status: data.status,
        rescheduled,
      },
    });
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid inquiry id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data: deleted } = await admin
      .from('public_inquiries')
      .delete()
      .eq('id', id)
      .select('id, kind, reference_code')
      .maybeSingle();
    if (!deleted) return NextResponse.json({ error: 'Record not found' }, { status: 404 });
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'inquiry.deleted',
      target_type: 'public_inquiry',
      target_id: id,
      metadata: { kind: deleted.kind, reference_code: deleted.reference_code },
    });
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
