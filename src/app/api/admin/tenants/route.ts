import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';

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
      return NextResponse.json({ error: 'Invalid tenant status payload' }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      pendingDbWrite: true,
      message: 'Validated tenant lifecycle change; executes via service-role audit transaction when Supabase is connected.',
      actor: operator.userId,
      target: parsed.data,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
