import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const UpdateResourceSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(['seat', 'room', 'desk', 'equipment', 'vehicle', 'capacity_pool']).optional(),
  capacity: z.number().int().min(1).max(1000).optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requirePermission('bookings:configure');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const parsed = UpdateResourceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid resource update' }, { status: 400 });
    const patch: Record<string, unknown> = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.kind !== undefined) patch.kind = parsed.data.kind;
    if (parsed.data.capacity !== undefined) patch.capacity = parsed.data.capacity;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
    const admin = createServiceClient();
    const { data } = await admin.from('resources').update(patch).eq('id', id).eq('tenant_id', ctx.tenantId).select('*').maybeSingle();
    if (!data) return NextResponse.json({ error: 'Resource not found' }, { status: 404 });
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
    const { data } = await admin.from('resources').delete().eq('id', id).eq('tenant_id', ctx.tenantId).select('id').maybeSingle();
    if (!data) return NextResponse.json({ error: 'Resource not found' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
