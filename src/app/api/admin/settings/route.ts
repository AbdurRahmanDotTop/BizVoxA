import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const SettingSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_.-]{1,80}$/),
  category: z.enum(['general', 'brand', 'security', 'billing', 'backups', 'notifications', 'compliance']).default('general'),
  label: z.string().trim().min(2).max(120),
  description: z.string().trim().max(400).default(''),
  valueJson: z.record(z.string(), z.unknown()),
  isPublic: z.boolean().default(false),
});

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const { data, error } = await admin.from('platform_settings').select('*').order('category').order('key');
    if (error) return NextResponse.json({ error: 'Could not load settings' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = SettingSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid setting payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('platform_settings')
      .upsert(
        {
          key: parsed.data.key,
          category: parsed.data.category,
          label: parsed.data.label,
          description: parsed.data.description,
          value_json: parsed.data.valueJson,
          is_public: parsed.data.isPublic,
          updated_at: new Date().toISOString(),
          updated_by: operator.userId,
        },
        { onConflict: 'key' }
      )
      .select('*')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not save setting' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_setting.saved',
      target_type: 'platform_setting',
      target_id: data.key,
      metadata: { category: data.category, is_public: data.is_public },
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
    const { error } = await admin.from('platform_settings').delete().eq('key', key);
    if (error) return NextResponse.json({ error: 'Could not delete setting' }, { status: 500 });
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_setting.deleted',
      target_type: 'platform_setting',
      target_id: key,
    });
    return NextResponse.json({ ok: true, deletedKey: key });
  } catch (err) {
    return toErrorResponse(err);
  }
}
