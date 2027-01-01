import { NextResponse, type NextRequest } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  CreateTrackingTagSchema,
  DEFAULT_TRACKING_TAGS,
} from '@/lib/tracking/tags';

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
    const hasLiveDb = Boolean(url && process.env.SUPABASE_SERVICE_ROLE_KEY && !url.includes('placeholder.supabase.co'));

    if (!hasLiveDb) {
      return NextResponse.json({
        data: DEFAULT_TRACKING_TAGS,
        source: 'default_seed',
        note: 'Connect live Supabase and run migration 083 to persist Super Admin tracking tag edits.',
      });
    }

    const admin = createServiceClient();
    const { data, error } = await admin
      .from('tracking_tags')
      .select('id, name, provider, container_id, enabled, scope, load_strategy, sort_order, config_json, created_at, updated_at')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });

    if (error) {
      return NextResponse.json({ error: 'Could not load tracking tags' }, { status: 500 });
    }
    return NextResponse.json({ data: data ?? [], source: 'database' });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateTrackingTagSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      const issues = parsed.error.flatten().fieldErrors;
      const firstMsg = Object.values(issues).flat().find(Boolean);
      return NextResponse.json(
        { error: firstMsg ?? 'Invalid tracking tag payload', issues },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: created, error } = await admin
      .from('tracking_tags')
      .insert({
        name: parsed.data.name,
        provider: parsed.data.provider,
        container_id: parsed.data.containerId,
        enabled: parsed.data.enabled,
        scope: parsed.data.scope,
        load_strategy: parsed.data.loadStrategy,
        sort_order: parsed.data.sortOrder,
        config_json: parsed.data.configJson,
        updated_by: operator.userId,
      })
      .select('id, name, provider, container_id, enabled, scope, load_strategy, sort_order, config_json, created_at, updated_at')
      .single();

    if (error || !created) {
      if (error?.code === '23505') {
        return NextResponse.json(
          { error: 'A tag with this provider and container ID already exists.' },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: 'Could not create tracking tag' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tracking_tag.created',
      target_type: 'tracking_tag',
      target_id: created.id,
      metadata: {
        provider: created.provider,
        container_id: created.container_id,
        scope: created.scope,
        enabled: created.enabled,
      },
    });

    return NextResponse.json({ ok: true, data: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
