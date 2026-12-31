import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const CmsSchema = z.object({
  id: z.string().uuid().optional(),
  namespace: z.enum(['pricing', 'service_status', 'faq', 'announcement', 'addon']),
  entryKey: z.string().trim().min(2).max(120),
  locale: z.string().trim().min(2).max(10).default('en'),
  payload: z.record(z.string(), z.unknown()),
  isPublished: z.boolean().default(false),
});

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const { data, error } = await admin.from('cms_entries').select('*').order('namespace').order('entry_key');
    if (error) return NextResponse.json({ error: 'Could not load CMS entries' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CmsSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid CMS payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('cms_entries')
      .upsert(
        {
          namespace: parsed.data.namespace,
          entry_key: parsed.data.entryKey,
          locale: parsed.data.locale,
          payload: parsed.data.payload,
          is_published: parsed.data.isPublished,
          updated_by: operator.userId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'namespace,entry_key,locale' }
      )
      .select('*')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not save CMS entry' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'cms_entry.saved',
      target_type: 'cms_entry',
      target_id: data.id,
      metadata: { namespace: data.namespace, entry_key: data.entry_key, is_published: data.is_published },
    });
    return NextResponse.json({ ok: true, data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid CMS id' }, { status: 400 });
    const admin = createServiceClient();
    const { error } = await admin.from('cms_entries').delete().eq('id', id);
    if (error) return NextResponse.json({ error: 'Could not delete CMS entry' }, { status: 500 });
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'cms_entry.deleted',
      target_type: 'cms_entry',
      target_id: id,
    });
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
