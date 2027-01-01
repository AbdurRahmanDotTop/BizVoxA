import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { ContactFormPayloadSchema, SUBMISSION_STATUSES } from '@/lib/contacts/public-forms';
import { ensureUniqueFormSlug, getPublicSiteOrigin } from '@/lib/contacts/public-forms-server';

const AdminPatchSchema = ContactFormPayloadSchema.partial().extend({
  submissionUpdate: z
    .object({ id: z.string().uuid(), status: z.enum(SUBMISSION_STATUSES) })
    .optional(),
});

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const [{ data: form }, { data: tags }, { data: submissions }] = await Promise.all([
      admin.from('contact_forms').select('*').eq('id', id).maybeSingle(),
      admin.from('contact_forms').select('account_id').eq('id', id).maybeSingle().then(async (r) =>
        r.data?.account_id
          ? admin.from('tags').select('id, name, color').eq('account_id', r.data.account_id).order('name')
          : { data: [] }
      ),
      admin
        .from('contact_form_submissions')
        .select('*')
        .eq('form_id', id)
        .order('created_at', { ascending: false })
        .limit(200),
    ]);
    if (!form) return NextResponse.json({ error: 'Contact form not found' }, { status: 404 });

    return NextResponse.json({
      data: { ...form, publicUrl: `${getPublicSiteOrigin()}/form/${form.slug}` },
      tags: tags ?? [],
      submissions: submissions ?? [],
    });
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
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }

    const parsed = AdminPatchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    if (parsed.data.submissionUpdate) {
      const { id: subId, status } = parsed.data.submissionUpdate;
      const { data: sub, error: subErr } = await admin
        .from('contact_form_submissions')
        .update({ status })
        .eq('id', subId)
        .eq('form_id', id)
        .select('*')
        .maybeSingle();
      if (subErr || !sub) return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
      return NextResponse.json({ ok: true, submission: sub });
    }

    const { data: existing } = await admin
      .from('contact_forms')
      .select('id, tenant_id, account_id, slug')
      .eq('id', id)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Contact form not found' }, { status: 404 });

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
      .eq('id', id)
      .select('*')
      .single();

    if (error || !updated) return NextResponse.json({ error: 'Could not update form.' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: existing.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.contact_form.updated',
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
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    const submissionId = (request.nextUrl.searchParams.get('submissionId') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }

    const admin = createServiceClient();
    if (submissionId) {
      if (!z.string().uuid().safeParse(submissionId).success) {
        return NextResponse.json({ error: 'Invalid submission id' }, { status: 400 });
      }
      const { data: delSub } = await admin
        .from('contact_form_submissions')
        .delete()
        .eq('id', submissionId)
        .eq('form_id', id)
        .select('id, tenant_id')
        .maybeSingle();
      if (!delSub) return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
      await admin.from('audit_logs').insert({
        tenant_id: delSub.tenant_id,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: 'admin.contact_form_submission.deleted',
        target_type: 'contact_form_submission',
        target_id: delSub.id,
      });
      return NextResponse.json({ ok: true, deletedId: delSub.id });
    }

    const { data: deleted } = await admin
      .from('contact_forms')
      .delete()
      .eq('id', id)
      .select('id, tenant_id, slug')
      .maybeSingle();
    if (!deleted) return NextResponse.json({ error: 'Contact form not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: deleted.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.contact_form.deleted',
      target_type: 'contact_form',
      target_id: deleted.id,
      metadata: { slug: deleted.slug },
    });

    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
