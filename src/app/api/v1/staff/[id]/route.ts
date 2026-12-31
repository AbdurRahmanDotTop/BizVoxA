import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';

const UpdateStaffSchema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  roleTitle: z.string().trim().max(100).optional().or(z.literal('')),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  phone: z.string().trim().max(24).optional().or(z.literal('')),
  isActive: z.boolean().optional(),
});

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requirePermission('bookings:configure');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid staff id' }, { status: 400 });
    const parsed = UpdateStaffSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid staff update' }, { status: 400 });

    const patch: Record<string, unknown> = {};
    if (parsed.data.displayName !== undefined) patch.display_name = parsed.data.displayName;
    if (parsed.data.roleTitle !== undefined) patch.role_title = parsed.data.roleTitle || null;
    if (parsed.data.email !== undefined) patch.email = parsed.data.email || null;
    if (parsed.data.phone !== undefined) patch.phone_e164 = parsed.data.phone ? normalizeToE164(parsed.data.phone, 'IN') : null;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;

    const admin = createServiceClient();
    const { data } = await admin
      .from('staff_members')
      .update(patch)
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, display_name, role_title, email, phone_e164, location_id, is_active')
      .maybeSingle();

    if (!data) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 });
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requirePermission('bookings:configure');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid staff id' }, { status: 400 });

    const admin = createServiceClient();
    const { data } = await admin
      .from('staff_members')
      .delete()
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id')
      .maybeSingle();

    if (!data) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
