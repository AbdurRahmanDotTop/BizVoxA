import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { ContactFormPayloadSchema } from '@/lib/contacts/public-forms';
import {
  ensureUniqueFormSlug,
  getPublicSiteOrigin,
  resolveTenantAccountOwner,
} from '@/lib/contacts/public-forms-server';

const AdminCreateFormSchema = ContactFormPayloadSchema.extend({
  tenantId: z.string().uuid('Select a company / tenant'),
});

export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const tenantFilter = (request.nextUrl.searchParams.get('tenantId') ?? '').trim();
    const statusFilter = (request.nextUrl.searchParams.get('status') ?? '').trim();
    const search = (request.nextUrl.searchParams.get('search') ?? '').trim().toLowerCase();

    let formQ = admin.from('contact_forms').select('*').order('created_at', { ascending: false }).limit(500);
    if (z.string().uuid().safeParse(tenantFilter).success) formQ = formQ.eq('tenant_id', tenantFilter);
    if (statusFilter === 'active') formQ = formQ.eq('is_active', true);
    if (statusFilter === 'inactive') formQ = formQ.eq('is_active', false);

    let subQ = admin
      .from('contact_form_submissions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(300);
    if (z.string().uuid().safeParse(tenantFilter).success) subQ = subQ.eq('tenant_id', tenantFilter);

    const [formsRes, tenantsRes, subsRes] = await Promise.all([
      formQ,
      admin.from('tenants').select('id, name, slug, legacy_account_id, status').order('name'),
      subQ,
    ]);

    if (formsRes.error) return NextResponse.json({ error: 'Could not load contact forms.' }, { status: 500 });

    const tenantMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const origin = getPublicSiteOrigin();

    let forms = (formsRes.data ?? []).map((f) => {
      const t = tenantMap.get(f.tenant_id);
      return {
        ...f,
        publicUrl: `${origin}/form/${f.slug}`,
        tenantName: t?.name ?? f.tenant_id,
        tenantSlug: t?.slug ?? '',
      };
    });

    if (search) {
      forms = forms.filter((f) =>
        [f.name, f.slug, f.tenantName, f.description]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(search))
      );
    }

    const formNameMap = new Map((formsRes.data ?? []).map((f) => [f.id, f.name]));
    const submissions = (subsRes.data ?? []).map((s) => ({
      ...s,
      tenantName: tenantMap.get(s.tenant_id)?.name ?? s.tenant_id,
      formName: formNameMap.get(s.form_id) ?? 'Contact Form',
    }));

    return NextResponse.json({
      data: forms,
      submissions,
      tenants: tenantsRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const raw = await request.json().catch(() => null);
    const parsed = AdminCreateFormSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid contact form payload.' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const d = parsed.data;
    const meta = await resolveTenantAccountOwner(admin, d.tenantId);
    if (!meta) return NextResponse.json({ error: 'Selected tenant account not found.' }, { status: 404 });

    const slug = await ensureUniqueFormSlug(admin, d.slug ?? `${meta.tenantSlug}-${d.name}`);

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
        created_by: operator.userId,
      })
      .select('*')
      .single();

    if (error || !created) {
      return NextResponse.json({ error: 'Could not create tenant contact form.' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: meta.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.contact_form.created',
      target_type: 'contact_form',
      target_id: created.id,
      metadata: { tenantName: meta.tenantName, slug: created.slug },
    });

    return NextResponse.json(
      {
        ok: true,
        data: { ...created, publicUrl: `${getPublicSiteOrigin()}/form/${created.slug}`, tenantName: meta.tenantName },
      },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
