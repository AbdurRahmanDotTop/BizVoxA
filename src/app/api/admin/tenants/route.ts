import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const UpdateTenantStatusSchema = z.object({
  tenantId: z.string().uuid(),
  status: z.enum(['active', 'trialing', 'past_due', 'suspended', 'cancelled', 'archived']),
  reason: z.string().trim().min(5).max(500).optional(),
});

export async function GET() {
  try {
    await requirePlatformRole('platform_support');
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('tenants')
      .select('id, name, slug, status, is_agency, demo_mode, expires_at, created_at')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) {
      return NextResponse.json({ error: 'Could not load tenants' }, { status: 500 });
    }
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpdateTenantStatusSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid tenant status payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: updated, error: updateErr } = await admin
      .from('tenants')
      .update({
        status: parsed.data.status,
        suspended_reason: parsed.data.status === 'suspended' ? (parsed.data.reason ?? null) : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', parsed.data.tenantId)
      .select('id, name, slug, status, suspended_reason, updated_at')
      .maybeSingle();

    if (updateErr) {
      return NextResponse.json({ error: 'Could not update tenant status' }, { status: 500 });
    }
    if (!updated) {
      return NextResponse.json({ error: 'Tenant not found' }, { status: 404 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: updated.id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tenant.status_updated',
      target_type: 'tenant',
      target_id: updated.id,
      metadata: { status: parsed.data.status, reason: parsed.data.reason ?? null },
    });

    return NextResponse.json({ ok: true, data: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}
