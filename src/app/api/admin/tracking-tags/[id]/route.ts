import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  PROVIDER_ID_PATTERNS,
  UpdateTrackingTagSchema,
  normalizeProviderContainerId,
  type TrackingProvider,
} from '@/lib/tracking/tags';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid tracking tag id' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data, error } = await admin
      .from('tracking_tags')
      .select('id, name, provider, container_id, enabled, scope, load_strategy, sort_order, config_json, created_at, updated_at')
      .eq('id', id)
      .maybeSingle();

    if (error) return NextResponse.json({ error: 'Could not load tracking tag' }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'Tracking tag not found' }, { status: 404 });
    return NextResponse.json({ data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid tracking tag id' }, { status: 400 });
    }

    const parsed = UpdateTrackingTagSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      const issues = parsed.error.flatten().fieldErrors;
      const firstMsg = Object.values(issues).flat().find(Boolean);
      return NextResponse.json(
        { error: firstMsg ?? 'Invalid tracking tag update payload', issues },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: existing, error: loadErr } = await admin
      .from('tracking_tags')
      .select('id, provider, container_id')
      .eq('id', id)
      .maybeSingle();

    if (loadErr) return NextResponse.json({ error: 'Could not load tracking tag' }, { status: 500 });
    if (!existing) return NextResponse.json({ error: 'Tracking tag not found' }, { status: 404 });

    const effectiveProvider = (parsed.data.provider ?? existing.provider) as TrackingProvider;
    const effectiveContainerId = normalizeProviderContainerId(
      effectiveProvider,
      parsed.data.containerId ?? existing.container_id
    );
    const spec = PROVIDER_ID_PATTERNS[effectiveProvider];
    if (!spec.regex.test(effectiveContainerId)) {
      return NextResponse.json(
        { error: `Invalid ${effectiveProvider} container ID. ${spec.hint}` },
        { status: 400 }
      );
    }

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
      updated_by: operator.userId,
    };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.provider !== undefined) patch.provider = parsed.data.provider;
    if (parsed.data.containerId !== undefined || parsed.data.provider !== undefined) patch.container_id = effectiveContainerId;
    if (parsed.data.enabled !== undefined) patch.enabled = parsed.data.enabled;
    if (parsed.data.scope !== undefined) patch.scope = parsed.data.scope;
    if (parsed.data.loadStrategy !== undefined) patch.load_strategy = parsed.data.loadStrategy;
    if (parsed.data.sortOrder !== undefined) patch.sort_order = parsed.data.sortOrder;
    if (parsed.data.configJson !== undefined) patch.config_json = parsed.data.configJson;

    const { data: updated, error: updateErr } = await admin
      .from('tracking_tags')
      .update(patch)
      .eq('id', id)
      .select('id, name, provider, container_id, enabled, scope, load_strategy, sort_order, config_json, created_at, updated_at')
      .single();

    if (updateErr || !updated) {
      if (updateErr?.code === '23505') {
        return NextResponse.json(
          { error: 'Another tag with this provider and container ID already exists.' },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: 'Could not update tracking tag' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tracking_tag.updated',
      target_type: 'tracking_tag',
      target_id: updated.id,
      metadata: {
        provider: updated.provider,
        container_id: updated.container_id,
        scope: updated.scope,
        enabled: updated.enabled,
      },
    });

    return NextResponse.json({ ok: true, data: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid tracking tag id' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: deleted, error } = await admin
      .from('tracking_tags')
      .delete()
      .eq('id', id)
      .select('id, provider, container_id')
      .maybeSingle();

    if (error) return NextResponse.json({ error: 'Could not delete tracking tag' }, { status: 500 });
    if (!deleted) return NextResponse.json({ error: 'Tracking tag not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tracking_tag.deleted',
      target_type: 'tracking_tag',
      target_id: deleted.id,
      metadata: {
        provider: deleted.provider,
        container_id: deleted.container_id,
      },
    });

    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
