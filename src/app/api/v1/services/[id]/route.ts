import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const UpdateServiceSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(2000).optional(),
  priceMinor: z.number().int().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  durationMinutes: z.number().int().min(5).max(1440).optional(),
  paymentMode: z
    .enum(['none', 'online_full', 'deposit_fixed', 'deposit_percent', 'offline_allowed', 'pay_later'])
    .optional(),
  bookingKind: z.enum(['appointment', 'meeting']).optional(),
  meetingType: z.enum(['in_person', 'online', 'phone', 'custom']).optional(),
  isActive: z.boolean().optional(),
  assignedResourceIds: z.array(z.string().uuid()).optional(),
  assignedStaffIds: z.array(z.string().uuid()).optional(),
});

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requirePermission('bookings:configure');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const parsed = UpdateServiceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid service update' }, { status: 400 });

    const admin = createServiceClient();
    const { data: ownSvc } = await admin.from('booking_services').select('id').eq('id', id).eq('tenant_id', ctx.tenantId).maybeSingle();
    if (!ownSvc) return NextResponse.json({ error: 'Service not found' }, { status: 404 });

    if (parsed.data.assignedResourceIds) {
      const uniqueIds = Array.from(new Set(parsed.data.assignedResourceIds));
      if (uniqueIds.length > 0) {
        const { data: ownRes } = await admin.from('resources').select('id').eq('tenant_id', ctx.tenantId).in('id', uniqueIds);
        if ((ownRes ?? []).length !== uniqueIds.length) {
          return NextResponse.json({ error: 'One or more assigned resources do not belong to this workspace.' }, { status: 400 });
        }
      }
      await admin.from('resource_service_assignments').delete().eq('service_id', id);
      if (uniqueIds.length > 0) {
        await admin.from('resource_service_assignments').insert(uniqueIds.map((rid) => ({ resource_id: rid, service_id: id })));
      }
    }

    if (parsed.data.assignedStaffIds) {
      const uniqueIds = Array.from(new Set(parsed.data.assignedStaffIds));
      if (uniqueIds.length > 0) {
        const { data: ownStaff } = await admin.from('staff_members').select('id').eq('tenant_id', ctx.tenantId).in('id', uniqueIds);
        if ((ownStaff ?? []).length !== uniqueIds.length) {
          return NextResponse.json({ error: 'One or more assigned staff members do not belong to this workspace.' }, { status: 400 });
        }
      }
      await admin.from('staff_service_assignments').delete().eq('service_id', id);
      if (uniqueIds.length > 0) {
        await admin.from('staff_service_assignments').insert(uniqueIds.map((sid) => ({ staff_id: sid, service_id: id })));
      }
    }

    const patch: Record<string, unknown> = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    if (parsed.data.priceMinor !== undefined) patch.price_minor = parsed.data.priceMinor;
    if (parsed.data.currency !== undefined) patch.currency = parsed.data.currency;
    if (parsed.data.durationMinutes !== undefined) patch.duration_minutes = parsed.data.durationMinutes;
    if (parsed.data.paymentMode !== undefined) patch.payment_mode = parsed.data.paymentMode;
    if (parsed.data.bookingKind !== undefined) patch.booking_kind = parsed.data.bookingKind;
    if (parsed.data.meetingType !== undefined) patch.meeting_type = parsed.data.meetingType;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;

    const result = Object.keys(patch).length > 0
      ? await admin.from('booking_services').update(patch).eq('id', id).eq('tenant_id', ctx.tenantId).select('*').maybeSingle()
      : await admin.from('booking_services').select('*').eq('id', id).eq('tenant_id', ctx.tenantId).maybeSingle();

    if (!result.data) return NextResponse.json({ error: 'Service not found' }, { status: 404 });
    return NextResponse.json({ ok: true, data: result.data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requirePermission('bookings:configure');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const admin = createServiceClient();
    const { data } = await admin.from('booking_services').delete().eq('id', id).eq('tenant_id', ctx.tenantId).select('id').maybeSingle();
    if (!data) return NextResponse.json({ error: 'Service not found' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
