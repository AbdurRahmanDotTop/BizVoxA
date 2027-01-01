import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { ForbiddenError, toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { ContactFormPayloadSchema } from '@/lib/contacts/public-forms';
import {
  ensureDefaultContactForm,
  ensureUniqueFormSlug,
  getPublicSiteOrigin,
  resolveTenantAccountOwner,
} from '@/lib/contacts/public-forms-server';

const FORM_ADMIN_ROLES = new Set(['owner', 'admin', 'manager']);

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('contacts:read');
    const admin = createServiceClient();
    const meta = await resolveTenantAccountOwner(admin, ctx.tenantId);
    if (!meta) {
      return NextResponse.json({ error: 'Tenant account not linked' }, { status: 404 });
    }

    // Lazily ensure every tenant immediately has one default shareable form + QR ready.
    await ensureDefaultContactForm(admin, ctx.tenantId, ctx.userId);

    const includeSubmissions = request.nextUrl.searchParams.get('includeSubmissions') === '1';
    const [formsRes, tagsRes, fieldsRes, subsRes] = await Promise.all([
      admin
        .from('contact_forms')
        .select('*')
        .eq('tenant_id', ctx.tenantId)
        .order('is_default', { ascending: false })
        .order('created_at', { ascending: false }),
      admin
        .from('tags')
        .select('id, name, color')
        .eq('account_id', meta.accountId)
        .order('name', { ascending: true }),
      admin
        .from('custom_fields')
        .select('id, field_name, field_type')
        .eq('account_id', meta.accountId)
        .order('field_name', { ascending: true }),
      includeSubmissions
        ? admin
            .from('contact_form_submissions')
            .select('*')
            .eq('tenant_id', ctx.tenantId)
            .order('created_at', { ascending: false })
            .limit(200)
        : Promise.resolve({ data: [] }),
    ]);

    if (formsRes.error) {
      return NextResponse.json({ error: 'Could not load contact forms.' }, { status: 500 });
    }

    const origin = getPublicSiteOrigin();
    const forms = (formsRes.data ?? []).map((f) => ({
      ...f,
      publicUrl: `${origin}/form/${f.slug}`,
      tenantName: meta.tenantName,
      tenantSlug: meta.tenantSlug,
    }));

    return NextResponse.json({
      data: forms,
      tags: tagsRes.data ?? [],
      customFields: fieldsRes.data ?? [],
      submissions: subsRes.data ?? [],
      tenant: { id: meta.tenantId, name: meta.tenantName, slug: meta.tenantSlug },
      permissions: {
        canManageForms: FORM_ADMIN_ROLES.has(ctx.role),
        canWriteContacts: true,
        role: ctx.role,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('contacts:write');
    if (!FORM_ADMIN_ROLES.has(ctx.role)) {
      throw new ForbiddenError('Only workspace owners, admins, or managers can create contact forms.');
    }

    const raw = await request.json().catch(() => null);
    const parsed = ContactFormPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid contact form configuration.' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const meta = await resolveTenantAccountOwner(admin, ctx.tenantId);
    if (!meta) return NextResponse.json({ error: 'Tenant account not linked' }, { status: 404 });

    const d = parsed.data;
    const slug = await ensureUniqueFormSlug(admin, d.slug ?? `${meta.tenantSlug}-${d.name}`);

    // Keep auto_tag_ids strictly scoped to caller's account
    let validTagIds: string[] = [];
    if (d.autoTagIds.length > 0) {
      const { data: ownedTags } = await admin
        .from('tags')
        .select('id')
        .eq('account_id', meta.accountId)
        .in('id', d.autoTagIds);
      validTagIds = (ownedTags ?? []).map((t) => t.id);
    }

    const { data: created, error } = await admin
      .from('contact_forms')
      .insert({
        tenant_id: meta.tenantId,
        account_id: meta.accountId,
        name: d.name,
        slug,
        description: d.description || null,
        is_default: false,
        is_active: d.isActive,
        fields_json: d.fields,
        appearance_json: d.appearance,
        thank_you_json: d.thankYou,
        auto_tag_ids: validTagIds,
        auto_tag_names: d.autoTagNames,
        duplicate_strategy: d.duplicateStrategy,
        created_by: ctx.userId,
      })
      .select('*')
      .single();

    if (error || !created) {
      return NextResponse.json({ error: 'Could not create contact form.' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: meta.tenantId,
      actor_user_id: ctx.userId,
      action: 'contact_form.created',
      target_type: 'contact_form',
      target_id: created.id,
      metadata: { slug: created.slug, name: created.name, fieldCount: d.fields.length },
    });

    const origin = getPublicSiteOrigin();
    return NextResponse.json(
      { ok: true, data: { ...created, publicUrl: `${origin}/form/${created.slug}` } },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
