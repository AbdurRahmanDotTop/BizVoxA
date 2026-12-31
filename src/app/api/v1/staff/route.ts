import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';

const CreateStaffSchema = z.object({
  displayName: z.string().trim().min(2).max(120),
  roleTitle: z.string().trim().max(100).optional(),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  phone: z.string().trim().max(24).optional().or(z.literal('')),
  locationId: z.string().uuid().optional(),
});

export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('staff_members')
      .select('id, display_name, role_title, email, phone_e164, location_id, is_active')
      .eq('tenant_id', ctx.tenantId)
      .order('display_name', { ascending: true });
    if (error) return NextResponse.json({ error: 'Could not load staff members' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const parsed = CreateStaffSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid staff payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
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

    const phoneE164 = parsed.data.phone ? normalizeToE164(parsed.data.phone, 'IN') : null;
    const { data, error } = await admin
      .from('staff_members')
      .insert({
        tenant_id: ctx.tenantId,
        display_name: parsed.data.displayName,
        role_title: parsed.data.roleTitle || null,
        email: parsed.data.email || null,
        phone_e164: phoneE164,
        location_id: parsed.data.locationId ?? null,
      })
      .select('id, display_name, role_title, email, phone_e164, location_id, is_active')
      .single();

    if (error || !data) return NextResponse.json({ error: 'Could not create staff member' }, { status: 500 });
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
