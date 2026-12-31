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
});

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requirePermission('bookings:configure');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const parsed = UpdateServiceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid service update' }, { status: 400 });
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
    const admin = createServiceClient();
    const { data } = await admin.from('booking_services').update(patch).eq('id', id).eq('tenant_id', ctx.tenantId).select('*').maybeSingle();
    if (!data) return NextResponse.json({ error: 'Service not found' }, { status: 404 });
    return NextResponse.json({ ok: true, data });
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
    await admin.from('booking_services').delete().eq('id', id).eq('tenant_id', ctx.tenantId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
