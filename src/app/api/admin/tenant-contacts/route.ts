import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { resolveTenantAccountOwner } from '@/lib/contacts/public-forms-server';

const CreateContactSchema = z.object({
  tenantId: z.string().uuid(),
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(32).default(''),
  email: z.string().trim().email().optional().or(z.literal('')),
  company: z.string().trim().max(160).optional().nullable(),
  tagNames: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
});

const PatchContactSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  name: z.string().trim().min(1).max(160).optional(),
  phone: z.string().trim().max(32).optional(),
  email: z.string().trim().email().nullable().optional().or(z.literal('')),
  company: z.string().trim().max(160).nullable().optional(),
  tagNames: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
});

/**
 * Super Admin cross-tenant Contacts & Tags CRUD API.
 * Strictly guarded by `requirePlatformRole('super_admin')` and audited on every write.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const tenantId = (request.nextUrl.searchParams.get('tenantId') ?? '').trim();
    const search = (request.nextUrl.searchParams.get('search') ?? '').trim().toLowerCase();

    const admin = createServiceClient();
    const { data: tenants } = await admin.from('tenants').select('id, name, slug, legacy_account_id').order('name');
    if (!tenantId || !z.string().uuid().safeParse(tenantId).success) {
      return NextResponse.json({ data: [], tags: [], tenants: tenants ?? [] });
    }

    const meta = await resolveTenantAccountOwner(admin, tenantId);
    if (!meta) return NextResponse.json({ data: [], tags: [], tenants: tenants ?? [] });

    const [contactsRes, tagsRes] = await Promise.all([
      admin
        .from('contacts')
        .select('id, name, phone, email, company, opt_in_status, created_at, updated_at')
        .eq('account_id', meta.accountId)
        .order('created_at', { ascending: false })
        .limit(200),
      admin.from('tags').select('id, name, color').eq('account_id', meta.accountId).order('name'),
    ]);

    const contacts = (contactsRes.data ?? []).filter((c) =>
      !search
        ? true
        : [c.name, c.phone, c.email, c.company].filter(Boolean).some((v) => String(v).toLowerCase().includes(search))
    );

    const cIds = contacts.map((c) => c.id);
    const tagsById = new Map((tagsRes.data ?? []).map((t) => [t.id, t]));
    const contactTagsMap = new Map<string, Array<{ id: string; name: string; color: string }>>();
    if (cIds.length > 0) {
      const { data: ctRows } = await admin.from('contact_tags').select('contact_id, tag_id').in('contact_id', cIds);
      for (const ct of ctRows ?? []) {
        const tag = tagsById.get(ct.tag_id);
        if (tag) {
          const list = contactTagsMap.get(ct.contact_id) ?? [];
          list.push(tag);
          contactTagsMap.set(ct.contact_id, list);
        }
      }
    }

    return NextResponse.json({
      data: contacts.map((c) => ({ ...c, tags: contactTagsMap.get(c.id) ?? [] })),
      tags: tagsRes.data ?? [],
      tenants: tenants ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

async function replaceContactTags(
  admin: ReturnType<typeof createServiceClient>,
  accountId: string,
  ownerUserId: string,
  contactId: string,
  tagNames: string[]
) {
  const { data: existing } = await admin.from('tags').select('id, name').eq('account_id', accountId);
  const byName = new Map((existing ?? []).map((t) => [t.name.toLowerCase(), t.id]));
  const desiredIds: string[] = [];

  for (const raw of tagNames) {
    const clean = raw.trim().slice(0, 60);
    if (!clean) continue;
    let tid = byName.get(clean.toLowerCase());
    if (!tid) {
      const { data: created } = await admin
        .from('tags')
        .insert({ account_id: accountId, user_id: ownerUserId, name: clean, color: '#006B5C' })
        .select('id')
        .maybeSingle();
      if (created?.id) {
        tid = created.id;
        byName.set(clean.toLowerCase(), created.id);
      }
    }
    if (tid && !desiredIds.includes(tid)) desiredIds.push(tid);
  }

  await admin.from('contact_tags').delete().eq('contact_id', contactId);
  if (desiredIds.length > 0) {
    await admin
      .from('contact_tags')
      .insert(desiredIds.map((tag_id) => ({ contact_id: contactId, tag_id })));
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateContactSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid contact payload.' }, { status: 400 });
    }
    const admin = createServiceClient();
    const meta = await resolveTenantAccountOwner(admin, parsed.data.tenantId);
    if (!meta) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });

    const { data: created, error } = await admin
      .from('contacts')
      .insert({
        account_id: meta.accountId,
        user_id: meta.ownerUserId,
        name: parsed.data.name,
        phone: parsed.data.phone || '',
        email: parsed.data.email || null,
        company: parsed.data.company || null,
      })
      .select('*')
      .single();

    if (error || !created) {
      return NextResponse.json({ error: error?.code === '23505' ? 'Contact with this phone already exists in this company.' : 'Could not create contact.' }, { status: error?.code === '23505' ? 409 : 500 });
    }

    if (parsed.data.tagNames.length > 0) {
      await replaceContactTags(admin, meta.accountId, meta.ownerUserId, created.id, parsed.data.tagNames);
    }

    await admin.from('audit_logs').insert({
      tenant_id: meta.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_contact.created',
      target_type: 'contact',
      target_id: created.id,
      metadata: { tenantName: meta.tenantName },
    });

    return NextResponse.json({ ok: true, data: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = PatchContactSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' }, { status: 400 });
    }
    const admin = createServiceClient();
    const meta = await resolveTenantAccountOwner(admin, parsed.data.tenantId);
    if (!meta) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.phone !== undefined) patch.phone = parsed.data.phone;
    if (parsed.data.email !== undefined) patch.email = parsed.data.email || null;
    if (parsed.data.company !== undefined) patch.company = parsed.data.company || null;

    const { data: updated, error } = await admin
      .from('contacts')
      .update(patch)
      .eq('id', parsed.data.id)
      .eq('account_id', meta.accountId)
      .select('*')
      .maybeSingle();

    if (error || !updated) return NextResponse.json({ error: 'Contact not found.' }, { status: 404 });

    if (parsed.data.tagNames !== undefined) {
      await replaceContactTags(admin, meta.accountId, meta.ownerUserId, updated.id, parsed.data.tagNames);
    }

    await admin.from('audit_logs').insert({
      tenant_id: meta.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_contact.updated',
      target_type: 'contact',
      target_id: updated.id,
    });

    return NextResponse.json({ ok: true, data: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    const tenantId = (request.nextUrl.searchParams.get('tenantId') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success || !z.string().uuid().safeParse(tenantId).success) {
      return NextResponse.json({ error: 'Invalid contact or tenant id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const meta = await resolveTenantAccountOwner(admin, tenantId);
    if (!meta) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });

    const { data: deleted } = await admin
      .from('contacts')
      .delete()
      .eq('id', id)
      .eq('account_id', meta.accountId)
      .select('id')
      .maybeSingle();
    if (!deleted) return NextResponse.json({ error: 'Contact not found.' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: meta.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_contact.deleted',
      target_type: 'contact',
      target_id: deleted.id,
    });

    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
