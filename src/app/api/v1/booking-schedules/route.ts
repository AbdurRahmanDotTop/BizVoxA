import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const RuleSchema = z.object({
  kind: z.literal('rule'),
  weekday: z.number().int().min(0).max(6),
  startHhmm: z.string().regex(/^\d{2}:\d{2}$/),
  endHhmm: z.string().regex(/^\d{2}:\d{2}$/),
  slotIntervalMinutes: z.number().int().min(5).max(240).default(60),
});

const HolidaySchema = z.object({
  kind: z.literal('holiday'),
  dateIso: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(2).max(200).default('Holiday / Unavailable'),
});

/** Tenant-scoped working days/hours & holiday management for WhatsApp Chat Booking. */
export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const supabase = await createClient();
    const [rulesRes, excRes] = await Promise.all([
      supabase.from('availability_rules').select('*').eq('tenant_id', ctx.tenantId).order('weekday').order('start_hhmm'),
      supabase.from('availability_exceptions').select('*').eq('tenant_id', ctx.tenantId),
    ]);
    return NextResponse.json({ rules: rulesRes.data ?? [], holidays: excRes.data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const raw = await request.json().catch(() => null);
    const admin = createServiceClient();

    if (raw?.kind === 'rule') {
      const parsed = RuleSchema.safeParse(raw);
      if (!parsed.success) return NextResponse.json({ error: 'Invalid working hours rule' }, { status: 400 });
      const { data, error } = await admin
        .from('availability_rules')
        .insert({
          tenant_id: ctx.tenantId,
          weekday: parsed.data.weekday,
          start_hhmm: parsed.data.startHhmm,
          end_hhmm: parsed.data.endHhmm,
          slot_interval_minutes: parsed.data.slotIntervalMinutes,
        })
        .select('*')
        .single();
      if (error || !data) return NextResponse.json({ error: 'Could not save working hours rule' }, { status: 500 });
      return NextResponse.json({ ok: true, data }, { status: 201 });
    }

    const parsed = HolidaySchema.safeParse(raw);
    if (!parsed.success) return NextResponse.json({ error: 'Invalid holiday date' }, { status: 400 });
    const startIso = `${parsed.data.dateIso}T00:00:00+05:30`;
    const endIso = `${parsed.data.dateIso}T23:59:59+05:30`;
    const { data, error } = await admin
      .from('availability_exceptions')
      .insert({
        tenant_id: ctx.tenantId,
        blocked_range: `[${startIso},${endIso}]`,
        reason: parsed.data.reason,
      })
      .select('*')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not save holiday' }, { status: 500 });
    return NextResponse.json({ ok: true, data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const kind = request.nextUrl.searchParams.get('kind');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const admin = createServiceClient();
    if (kind === 'rule') {
      await admin.from('availability_rules').delete().eq('id', id).eq('tenant_id', ctx.tenantId);
    } else if (kind === 'holiday') {
      await admin.from('availability_exceptions').delete().eq('id', id).eq('tenant_id', ctx.tenantId);
    } else {
      return NextResponse.json({ error: 'Invalid kind' }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
