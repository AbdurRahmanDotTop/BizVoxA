import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const CreateServiceSchema = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).default(''),
  priceMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  durationMinutes: z.number().int().min(5).max(1440),
  bufferBeforeMinutes: z.number().int().min(0).max(240).default(0),
  bufferAfterMinutes: z.number().int().min(0).max(240).default(0),
  paymentMode: z
    .enum(['none', 'online_full', 'deposit_fixed', 'deposit_percent', 'offline_allowed', 'pay_later'])
    .default('none'),
  depositValue: z.number().int().nonnegative().default(0),
  holdTtlMinutes: z.number().int().min(2).max(120).default(10),
  bookingKind: z.enum(['appointment', 'meeting']).default('appointment'),
  meetingType: z.enum(['in_person', 'online', 'phone', 'custom']).default('in_person'),
  assignedResourceIds: z.array(z.string().uuid()).optional(),
  assignedStaffIds: z.array(z.string().uuid()).optional(),
});

export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('booking_services')
      .select('id, name, description, price_minor, currency, duration_minutes, buffer_before_minutes, buffer_after_minutes, payment_mode, deposit_value, hold_ttl_minutes, booking_kind, meeting_type, is_active')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });
    if (error) return NextResponse.json({ error: 'Could not load services' }, { status: 500 });

    const serviceIds = (data ?? []).map((s) => s.id);
    if (serviceIds.length === 0) return NextResponse.json({ data: [] });

    const [resAssign, staffAssign] = await Promise.all([
      admin.from('resource_service_assignments').select('service_id, resource_id').in('service_id', serviceIds),
      admin.from('staff_service_assignments').select('service_id, staff_id').in('service_id', serviceIds),
    ]);
    const resMap = new Map<string, string[]>();
    for (const row of resAssign.data ?? []) {
      const list = resMap.get(row.service_id) ?? [];
      list.push(row.resource_id);
      resMap.set(row.service_id, list);
    }
    const staffMap = new Map<string, string[]>();
    for (const row of staffAssign.data ?? []) {
      const list = staffMap.get(row.service_id) ?? [];
      list.push(row.staff_id);
      staffMap.set(row.service_id, list);
    }

    const enriched = (data ?? []).map((s) => ({
      ...s,
      assignedResourceIds: resMap.get(s.id) ?? [],
      assignedStaffIds: staffMap.get(s.id) ?? [],
    }));
    return NextResponse.json({ data: enriched });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const parsed = CreateServiceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid service payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }
    const admin = createServiceClient();

    // Validate any assigned resources/staff belong strictly to THIS tenant
    let validResourceIds: string[] = [];
    if (parsed.data.assignedResourceIds && parsed.data.assignedResourceIds.length > 0) {
      const { data: ownRes } = await admin.from('resources').select('id').eq('tenant_id', ctx.tenantId).in('id', parsed.data.assignedResourceIds);
      validResourceIds = (ownRes ?? []).map((r) => r.id);
      if (validResourceIds.length !== new Set(parsed.data.assignedResourceIds).size) {
        return NextResponse.json({ error: 'One or more assigned resources do not belong to this workspace.' }, { status: 400 });
      }
    }
    let validStaffIds: string[] = [];
    if (parsed.data.assignedStaffIds && parsed.data.assignedStaffIds.length > 0) {
      const { data: ownStaff } = await admin.from('staff_members').select('id').eq('tenant_id', ctx.tenantId).in('id', parsed.data.assignedStaffIds);
      validStaffIds = (ownStaff ?? []).map((s) => s.id);
      if (validStaffIds.length !== new Set(parsed.data.assignedStaffIds).size) {
        return NextResponse.json({ error: 'One or more assigned staff members do not belong to this workspace.' }, { status: 400 });
      }
    }

    const { data, error } = await admin
      .from('booking_services')
      .insert({
        tenant_id: ctx.tenantId,
        name: parsed.data.name,
        description: parsed.data.description,
        price_minor: parsed.data.priceMinor,
        currency: parsed.data.currency,
        duration_minutes: parsed.data.durationMinutes,
        buffer_before_minutes: parsed.data.bufferBeforeMinutes,
        buffer_after_minutes: parsed.data.bufferAfterMinutes,
        payment_mode: parsed.data.paymentMode,
        deposit_value: parsed.data.depositValue,
        hold_ttl_minutes: parsed.data.holdTtlMinutes,
        booking_kind: parsed.data.bookingKind,
        meeting_type: parsed.data.meetingType,
      })
      .select('id, name, description, price_minor, currency, duration_minutes, payment_mode, booking_kind, meeting_type, is_active')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not create service' }, { status: 500 });

    if (validResourceIds.length > 0) {
      await admin.from('resource_service_assignments').insert(
        validResourceIds.map((rid) => ({ resource_id: rid, service_id: data.id }))
      );
    }
    if (validStaffIds.length > 0) {
      await admin.from('staff_service_assignments').insert(
        validStaffIds.map((sid) => ({ staff_id: sid, service_id: data.id }))
      );
    }

    return NextResponse.json(
      { data: { ...data, assignedResourceIds: validResourceIds, assignedStaffIds: validStaffIds } },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
