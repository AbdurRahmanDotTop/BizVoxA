import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { ForbiddenError, toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { ContactFormPayloadSchema } from '@/lib/contacts/public-forms';
import { ensureUniqueFormSlug, getPublicSiteOrigin } from '@/lib/contacts/public-forms-server';

const FORM_ADMIN_ROLES = new Set(['owner', 'admin', 'manager']);
const PatchSchema = ContactFormPayloadSchema.partial();

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('contacts:read');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('contact_forms')
      .select('*')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (error || !data) {
      return NextResponse.json({ error: 'Contact form not found' }, { status: 404 });
    }
    return NextResponse.json({ data: { ...data, publicUrl: `${getPublicSiteOrigin()}/form/${data.slug}` } });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('contacts:write');
    if (!FORM_ADMIN_ROLES.has(ctx.role)) {
      throw new ForbiddenError('Only workspace owners, admins, or managers can update contact forms.');
    }
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }

    const raw = await request.json().catch(() => null);
    const parsed = PatchSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: existing } = await admin
      .from('contact_forms')
      .select('id, tenant_id, account_id, slug')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: 'Contact form not found' }, { status: 404 });
    }

    const d = parsed.data;
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (d.name !== undefined) patch.name = d.name;
    if (d.slug !== undefined && d.slug !== existing.slug) {
      patch.slug = await ensureUniqueFormSlug(admin, d.slug, existing.id);
    }
    if (d.description !== undefined) patch.description = d.description || null;
    if (d.isActive !== undefined) patch.is_active = d.isActive;
    if (d.fields !== undefined) patch.fields_json = d.fields;
    if (d.appearance !== undefined) patch.appearance_json = d.appearance;
    if (d.thankYou !== undefined) patch.thank_you_json = d.thankYou;
    if (d.duplicateStrategy !== undefined) patch.duplicate_strategy = d.duplicateStrategy;
    if (d.autoTagNames !== undefined) patch.auto_tag_names = d.autoTagNames;
    if (d.autoTagIds !== undefined) {
      if (d.autoTagIds.length === 0) {
        patch.auto_tag_ids = [];
      } else {
        const { data: ownedTags } = await admin
          .from('tags')
          .select('id')
          .eq('account_id', existing.account_id)
          .in('id', d.autoTagIds);
        patch.auto_tag_ids = (ownedTags ?? []).map((t) => t.id);
      }
    }

    const { data: updated, error } = await admin
      .from('contact_forms')
      .update(patch)
      .eq('id', existing.id)
      .eq('tenant_id', ctx.tenantId)
      .select('*')
      .single();

    if (error || !updated) {
      return NextResponse.json({ error: 'Could not update contact form.' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'contact_form.updated',
      target_type: 'contact_form',
      target_id: updated.id,
      metadata: { updated_fields: Object.keys(patch).filter((k) => k !== 'updated_at') },
    });

    return NextResponse.json({
      ok: true,
      data: { ...updated, publicUrl: `${getPublicSiteOrigin()}/form/${updated.slug}` },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('contacts:write');
    if (!FORM_ADMIN_ROLES.has(ctx.role)) {
      throw new ForbiddenError('Only workspace owners, admins, or managers can delete contact forms.');
    }
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: deleted } = await admin
      .from('contact_forms')
      .delete()
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, slug, name')
      .maybeSingle();

    if (!deleted) {
      return NextResponse.json({ error: 'Contact form not found' }, { status: 404 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'contact_form.deleted',
      target_type: 'contact_form',
      target_id: deleted.id,
      metadata: { slug: deleted.slug, name: deleted.name },
    });

    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
