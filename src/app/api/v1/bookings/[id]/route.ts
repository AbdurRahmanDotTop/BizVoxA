import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';

const PatchBookingSchema = z.object({
  customerName: z.string().trim().min(2).max(160).optional(),
  customerPhone: z.string().trim().min(7).max(24).optional(),
  customerEmail: z.string().trim().email().max(160).optional().or(z.literal('')),
  notes: z.string().trim().max(500).nullable().optional(),
  meetingUrl: z.string().trim().max(500).nullable().optional(),
});

/** Tenant-isolated single-booking Read / Edit Details / Delete. */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const { id } = await context.params;
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('bookings')
      .select('id, service_id, resource_id, staff_id, customer_name, customer_phone_e164, customer_email, notes, meeting_url, starts_at, ends_at, tenant_timezone, status, price_minor, currency, created_at')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (error || !data) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    return NextResponse.json({ data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('bookings:write');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const { id } = await context.params;
    const parsed = PatchBookingSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid booking update' }, { status: 400 });
    }
    const admin = createServiceClient();
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.customerName !== undefined) patch.customer_name = parsed.data.customerName;
    if (parsed.data.customerPhone !== undefined) {
      const e164 = normalizeToE164(parsed.data.customerPhone, 'IN');
      if (!e164) return NextResponse.json({ error: 'Invalid phone number' }, { status: 400 });
      patch.customer_phone_e164 = e164;
    }
    if (parsed.data.customerEmail !== undefined) patch.customer_email = parsed.data.customerEmail || null;
    if (parsed.data.notes !== undefined) patch.notes = parsed.data.notes;
    if (parsed.data.meetingUrl !== undefined) {
      if (!parsed.data.meetingUrl) patch.meeting_url = null;
      else {
        try {
          const u = new URL(parsed.data.meetingUrl);
          if (u.protocol === 'https:' || u.protocol === 'http:') patch.meeting_url = u.toString();
        } catch {
          return NextResponse.json({ error: 'Invalid meeting URL' }, { status: 400 });
        }
      }
    }

    const { data, error } = await admin
      .from('bookings')
      .update(patch)
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, customer_name, customer_phone_e164, customer_email, notes, meeting_url, status')
      .maybeSingle();
    if (error || !data) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'booking.updated',
      target_type: 'booking',
      target_id: id,
    });
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('bookings:write');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const { id } = await context.params;
    const admin = createServiceClient();

    const { data: existing } = await admin
      .from('bookings')
      .select('id, starts_at, ends_at, tenant_timezone, external_calendar_event_id')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });

    if (existing.external_calendar_event_id) {
      void syncBookingToGoogleCalendar({
        tenantId: ctx.tenantId,
        bookingId: existing.id,
        action: 'delete',
        summary: 'Deleted',
        description: '',
        startsAtIso: existing.starts_at,
        endsAtIso: existing.ends_at,
        timeZone: existing.tenant_timezone || 'Asia/Kolkata',
      });
    }

    await admin.from('bookings').delete().eq('id', id).eq('tenant_id', ctx.tenantId);
    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'booking.deleted',
      target_type: 'booking',
      target_id: id,
    });
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
