import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const FlagSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_.-]{1,80}$/),
  description: z.string().trim().max(400).default(''),
  defaultEnabled: z.boolean().default(false),
  environments: z.array(z.string()).default(['development', 'staging', 'production']),
  planCodes: z.array(z.string()).default([]),
});

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const { data, error } = await admin.from('feature_flags').select('*').order('key', { ascending: true });
    if (error) return NextResponse.json({ error: 'Could not load feature flags' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = FlagSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid flag payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('feature_flags')
      .upsert(
        {
          key: parsed.data.key,
          description: parsed.data.description,
          default_enabled: parsed.data.defaultEnabled,
          environments: parsed.data.environments,
          plan_codes: parsed.data.planCodes,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      )
      .select('*')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not save feature flag' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'feature_flag.upserted',
      target_type: 'feature_flag',
      target_id: data.key,
      metadata: { enabled: data.default_enabled },
    });
    return NextResponse.json({ ok: true, data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const key = (request.nextUrl.searchParams.get('key') ?? '').trim();
    if (!key) return NextResponse.json({ error: 'key query param required' }, { status: 400 });
    const admin = createServiceClient();
    const { error } = await admin.from('feature_flags').delete().eq('key', key);
    if (error) return NextResponse.json({ error: 'Could not delete feature flag' }, { status: 500 });
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'feature_flag.deleted',
      target_type: 'feature_flag',
      target_id: key,
    });
    return NextResponse.json({ ok: true, deletedKey: key });
  } catch (err) {
    return toErrorResponse(err);
  }
}
