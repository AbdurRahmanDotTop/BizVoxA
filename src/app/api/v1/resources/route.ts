import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const CreateResourceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['seat', 'room', 'desk', 'equipment', 'vehicle', 'capacity_pool']).default('seat'),
  capacity: z.number().int().min(1).max(1000).default(1),
  locationId: z.string().uuid().optional(),
});

export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('resources')
      .select('id, name, kind, capacity, location_id, is_active')
      .eq('tenant_id', ctx.tenantId)
      .order('name', { ascending: true });
    if (error) return NextResponse.json({ error: 'Could not load resources' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const parsed = CreateResourceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid resource payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }
    const admin = createServiceClient();
    if (parsed.data.locationId) {
      const { data: loc } = await admin
        .from('locations')
        .select('id')
        .eq('id', parsed.data.locationId)
        .eq('tenant_id', ctx.tenantId)
        .maybeSingle();
      if (!loc) return NextResponse.json({ error: 'Selected location does not belong to this workspace.' }, { status: 400 });
    }
    const { data, error } = await admin
      .from('resources')
      .insert({
        tenant_id: ctx.tenantId,
        name: parsed.data.name,
        kind: parsed.data.kind,
        capacity: parsed.data.capacity,
        location_id: parsed.data.locationId ?? null,
      })
      .select('id, name, kind, capacity, is_active')
      .single();
    if (error) return NextResponse.json({ error: 'Could not create resource' }, { status: 500 });
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
