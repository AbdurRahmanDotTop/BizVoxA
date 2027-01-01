import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { resolveTenantAccountOwner } from '@/lib/contacts/public-forms-server';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';

const CreateContactSchema = z.object({
  tenantId: z.string().uuid(),
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(32).default(''),
  email: z.string().trim().email().optional().or(z.literal('')),
  company: z.string().trim().max(160).optional().nullable(),
  optInStatus: z.enum(['opted_in', 'opted_out', 'unknown', 'pending']).optional(),
  tagNames: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
});

const PatchContactSchema = z.object({
  action: z.enum(['update', 'bulk_update']).default('update'),
  id: z.string().uuid().optional(),
  tenantId: z.string().uuid().optional(),
  targetTenantId: z.string().uuid().optional(),
  reassignMode: z.enum(['move', 'copy']).default('move'),
  items: z.array(z.object({ id: z.string().uuid(), tenantId: z.string().uuid() })).min(1).max(200).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  phone: z.string().trim().max(32).optional(),
  email: z.string().trim().email().nullable().optional().or(z.literal('')),
  company: z.string().trim().max(160).nullable().optional(),
  optInStatus: z.enum(['opted_in', 'opted_out', 'unknown', 'pending']).optional(),
  tagNames: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  addTagName: z.string().trim().min(1).max(60).optional(),
});

const BulkDeleteSchema = z.object({
  items: z.array(z.object({ id: z.string().uuid(), tenantId: z.string().uuid() })).min(1).max(200),
});

async function replaceContactTags(
  admin: ReturnType<typeof createServiceClient>,
  accountId: string,
  ownerUserId: string,
  contactId: string,
  tagNames: string[],
  appendOnly = false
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

  if (!appendOnly) {
    await admin.from('contact_tags').delete().eq('contact_id', contactId);
  }
  if (desiredIds.length > 0) {
    await admin
      .from('contact_tags')
      .upsert(
        desiredIds.map((tag_id) => ({ contact_id: contactId, tag_id })),
        { onConflict: 'contact_id,tag_id', ignoreDuplicates: true }
      );
  }
}

async function getContactTagNames(admin: ReturnType<typeof createServiceClient>, contactId: string): Promise<string[]> {
  const { data } = await admin.from('contact_tags').select('tags(name)').eq('contact_id', contactId);
  return (data ?? [])
    .map((r) => {
      const t = (r as { tags?: { name?: string } | Array<{ name?: string }> | null }).tags;
      return Array.isArray(t) ? t[0]?.name : t?.name;
    })
    .filter((n): n is string => Boolean(n));
}

async function reassignContactToTenant(params: {
  admin: ReturnType<typeof createServiceClient>;
  contactId: string;
  fromTenantId: string;
  targetTenantId: string;
  mode: 'move' | 'copy';
  actorUserId: string;
}): Promise<{ ok: true; newId: string } | { ok: false; status: number; error: string }> {
  const { admin, contactId, fromTenantId, targetTenantId, mode, actorUserId } = params;
  if (fromTenantId === targetTenantId) {
    return { ok: true, newId: contactId };
  }
  const [srcMeta, dstMeta] = await Promise.all([
    resolveTenantAccountOwner(admin, fromTenantId),
    resolveTenantAccountOwner(admin, targetTenantId),
  ]);
  if (!srcMeta || !dstMeta) return { ok: false, status: 404, error: 'Source or target company not found.' };

  const { data: src } = await admin
    .from('contacts')
    .select('id, name, phone, phone_normalized, email, company, opt_in_status, locale')
    .eq('id', contactId)
    .eq('account_id', srcMeta.accountId)
    .maybeSingle();
  if (!src) return { ok: false, status: 404, error: 'Contact not found.' };

  const tagNames = await getContactTagNames(admin, src.id);

  if (mode === 'copy') {
    const { data: cloned, error: cloneErr } = await admin
      .from('contacts')
      .insert({
        account_id: dstMeta.accountId,
        user_id: dstMeta.ownerUserId,
        name: src.name,
        phone: src.phone || '',
        email: src.email,
        company: src.company,
        ...(src.opt_in_status ? { opt_in_status: src.opt_in_status } : {}),
        ...(src.locale ? { locale: src.locale } : {}),
      })
      .select('id')
      .single();
    if (cloneErr || !cloned) {
      return {
        ok: false,
        status: cloneErr?.code === '23505' ? 409 : 500,
        error: cloneErr?.code === '23505' ? `Phone already exists in ${dstMeta.tenantName}.` : 'Could not copy contact.',
      };
    }
    if (tagNames.length > 0) {
      await replaceContactTags(admin, dstMeta.accountId, dstMeta.ownerUserId, cloned.id, tagNames);
    }
    await admin.from('audit_logs').insert({
      tenant_id: targetTenantId,
      actor_user_id: actorUserId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_contact.copied',
      target_type: 'contact',
      target_id: cloned.id,
      metadata: { fromTenantId, toTenantId: targetTenantId, sourceContactId: contactId },
    });
    return { ok: true, newId: cloned.id };
  }

  // Guard composite cross-tenant FKs on conversations & deals (`(contact_id, account_id)`)
  const [{ count: convCount }, { count: dealCount }] = await Promise.all([
    admin.from('conversations').select('id', { count: 'exact', head: true }).eq('contact_id', src.id).eq('account_id', srcMeta.accountId),
    admin.from('deals').select('id', { count: 'exact', head: true }).eq('contact_id', src.id).eq('account_id', srcMeta.accountId),
  ]);
  if ((convCount ?? 0) > 0 || (dealCount ?? 0) > 0) {
    return {
      ok: false,
      status: 409,
      error: `Cannot move: contact has ${convCount ?? 0} chat conversation(s) and ${dealCount ?? 0} deal(s) in ${srcMeta.tenantName}. Use "Copy to Company" instead so history stays intact.`,
    };
  }

  // Check phone uniqueness in destination account before mutating
  if (src.phone_normalized) {
    const { data: clash } = await admin
      .from('contacts')
      .select('id')
      .eq('account_id', dstMeta.accountId)
      .eq('phone_normalized', src.phone_normalized)
      .maybeSingle();
    if (clash?.id) {
      return { ok: false, status: 409, error: `A contact with this phone number already exists in ${dstMeta.tenantName}.` };
    }
  }

  // Clear cross-tenant nullable links on source company so historical snapshots remain safe
  await Promise.all([
    admin.from('bookings').update({ contact_id: null }).eq('contact_id', src.id).eq('tenant_id', fromTenantId),
    admin.from('orders').update({ contact_id: null }).eq('contact_id', src.id).eq('tenant_id', fromTenantId),
    admin.from('contact_tags').delete().eq('contact_id', src.id),
  ]);

  const { error: moveErr } = await admin
    .from('contacts')
    .update({ account_id: dstMeta.accountId, user_id: dstMeta.ownerUserId, updated_at: new Date().toISOString() })
    .eq('id', src.id)
    .eq('account_id', srcMeta.accountId);
  if (moveErr) {
    return {
      ok: false,
      status: moveErr.code === '23505' ? 409 : 500,
      error: moveErr.code === '23505' ? `Duplicate phone in ${dstMeta.tenantName}.` : 'Could not reassign contact.',
    };
  }

  if (tagNames.length > 0) {
    await replaceContactTags(admin, dstMeta.accountId, dstMeta.ownerUserId, src.id, tagNames);
  }

  await admin.from('audit_logs').insert({
    tenant_id: targetTenantId,
    actor_user_id: actorUserId,
    actor_platform_role: 'super_admin',
    action: 'admin.tenant_contact.reassigned',
    target_type: 'contact',
    target_id: src.id,
    metadata: { fromTenantId, fromTenantName: srcMeta.tenantName, toTenantId: targetTenantId, toTenantName: dstMeta.tenantName },
  });
  return { ok: true, newId: src.id };
}

/**
 * Super Admin cross-tenant Contacts & Tags FULL CRUD API.
 * Supports `tenantId=all`, opt-in/tag filters, A–Z / Z–A sorting, pagination,
 * profile detail, safe tenant reassignment (move/copy), bulk ops, and stats.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const sp = request.nextUrl.searchParams;
    const tenantId = (sp.get('tenantId') ?? 'all').trim();
    const search = (sp.get('search') ?? '').trim().toLowerCase();
    const optInFilter = (sp.get('optInStatus') ?? '').trim().toLowerCase();
    const tagFilter = (sp.get('tag') ?? '').trim().toLowerCase();
    const sort = (sp.get('sort') ?? 'newest').trim().toLowerCase();
    const detailId = (sp.get('detailId') ?? '').trim();
    const pageSize = Math.min(100, Math.max(5, Number(sp.get('pageSize') ?? '25') || 25));
    const pageReq = Math.max(1, Number(sp.get('page') ?? '1') || 1);

    const admin = createServiceClient();
    const { data: tenantsRaw } = await admin
      .from('tenants')
      .select('id, name, slug, legacy_account_id')
      .order('name');
    const tenants = tenantsRaw ?? [];

    // Single-contact detail profile view with linked orders/bookings/notes count
    if (detailId && z.string().uuid().safeParse(detailId).success && tenantId && tenantId !== 'all' && z.string().uuid().safeParse(tenantId).success) {
      const meta = await resolveTenantAccountOwner(admin, tenantId);
      if (!meta) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });
      const { data: contact } = await admin
        .from('contacts')
        .select('id, name, phone, phone_normalized, email, company, opt_in_status, locale, created_at, updated_at')
        .eq('id', detailId)
        .eq('account_id', meta.accountId)
        .maybeSingle();
      if (!contact) return NextResponse.json({ error: 'Contact not found.' }, { status: 404 });

      const phoneE164 = contact.phone ? normalizeToE164(contact.phone, 'IN') : null;
      const [ctRes, notesRes, ordRes, bkRes] = await Promise.all([
        admin.from('contact_tags').select('tag_id, tags(id, name, color)').eq('contact_id', contact.id),
        admin.from('contact_notes').select('id, body, created_at').eq('contact_id', contact.id).order('created_at', { ascending: false }).limit(20),
        phoneE164
          ? admin.from('orders').select('id, order_number, total_minor, currency, payment_status, fulfillment_status, created_at').eq('tenant_id', meta.tenantId).eq('customer_phone_e164', phoneE164).order('created_at', { ascending: false }).limit(10)
          : Promise.resolve({ data: [] }),
        phoneE164
          ? admin.from('bookings').select('id, starts_at, status, price_minor, currency, booking_services(name)').eq('tenant_id', meta.tenantId).eq('customer_phone_e164', phoneE164).order('starts_at', { ascending: false }).limit(10)
          : Promise.resolve({ data: [] }),
      ]);
      const tags = (ctRes.data ?? [])
        .map((r) => {
          const t = (r as { tags?: { id: string; name: string; color: string } | Array<{ id: string; name: string; color: string }> | null }).tags;
          return Array.isArray(t) ? t[0] : t;
        })
        .filter((t): t is { id: string; name: string; color: string } => Boolean(t));

      return NextResponse.json({
        detail: {
          ...contact,
          tenantId: meta.tenantId,
          tenantName: meta.tenantName,
          tenantSlug: tenants.find((t) => t.id === meta.tenantId)?.slug ?? '',
          tags,
          notes: notesRes.data ?? [],
          orders: ordRes.data ?? [],
          bookings: bkRes.data ?? [],
        },
      });
    }

    const targetTenants =
      tenantId && tenantId !== 'all' && z.string().uuid().safeParse(tenantId).success
        ? tenants.filter((t) => t.id === tenantId)
        : tenants;

    const accountMap = new Map<string, { tenantId: string; tenantName: string; tenantSlug: string }>();
    for (const t of tenants) {
      if (t.legacy_account_id) {
        accountMap.set(t.legacy_account_id, { tenantId: t.id, tenantName: t.name, tenantSlug: t.slug });
      }
    }

    const resolvedAccountIds: string[] = [];
    for (const t of targetTenants) {
      if (t.legacy_account_id) {
        resolvedAccountIds.push(t.legacy_account_id);
      } else {
        const meta = await resolveTenantAccountOwner(admin, t.id);
        if (meta?.accountId) {
          accountMap.set(meta.accountId, { tenantId: t.id, tenantName: t.name, tenantSlug: t.slug });
          resolvedAccountIds.push(meta.accountId);
        }
      }
    }

    const uniqueAccountIds = Array.from(new Set(resolvedAccountIds));
    if (uniqueAccountIds.length === 0) {
      return NextResponse.json({ data: [], totalCount: 0, page: 1, pageSize, totalPages: 1, tags: [], tenants, tenantStats: [] });
    }

    const [contactsRes, tagsRes] = await Promise.all([
      admin
        .from('contacts')
        .select('id, account_id, name, phone, email, company, opt_in_status, created_at, updated_at')
        .in('account_id', uniqueAccountIds)
        .order('created_at', { ascending: false })
        .limit(2000),
      admin.from('tags').select('id, account_id, name, color').in('account_id', uniqueAccountIds).order('name'),
    ]);

    const rawContacts = contactsRes.data ?? [];
    const cIds = rawContacts.map((c) => c.id);
    const tagsById = new Map((tagsRes.data ?? []).map((t) => [t.id, t]));
    const contactTagsMap = new Map<string, Array<{ id: string; name: string; color: string }>>();
    if (cIds.length > 0) {
      const { data: ctRows } = await admin.from('contact_tags').select('contact_id, tag_id').in('contact_id', cIds);
      for (const ct of ctRows ?? []) {
        const tag = tagsById.get(ct.tag_id);
        if (tag) {
          const list = contactTagsMap.get(ct.contact_id) ?? [];
          list.push({ id: tag.id, name: tag.name, color: tag.color });
          contactTagsMap.set(ct.contact_id, list);
        }
      }
    }

    const statsByTenant = new Map<string, { tenantId: string; tenantName: string; tenantSlug: string; total: number; optedIn: number; optedOut: number; withEmail: number }>();
    for (const t of tenants) {
      statsByTenant.set(t.id, { tenantId: t.id, tenantName: t.name, tenantSlug: t.slug, total: 0, optedIn: 0, optedOut: 0, withEmail: 0 });
    }
    for (const c of rawContacts) {
      const meta = accountMap.get(c.account_id);
      if (!meta) continue;
      const st = statsByTenant.get(meta.tenantId);
      if (!st) continue;
      st.total += 1;
      if (c.opt_in_status === 'opted_in') st.optedIn += 1;
      if (c.opt_in_status === 'opted_out') st.optedOut += 1;
      if (c.email) st.withEmail += 1;
    }

    let rows = rawContacts.map((c) => {
      const meta = accountMap.get(c.account_id);
      return {
        ...c,
        tenantId: meta?.tenantId ?? '',
        tenantName: meta?.tenantName ?? 'Unknown',
        tenantSlug: meta?.tenantSlug ?? '',
        tags: contactTagsMap.get(c.id) ?? [],
      };
    });

    if (optInFilter && optInFilter !== 'all') {
      rows = rows.filter((c) => (c.opt_in_status ?? 'unknown').toLowerCase() === optInFilter);
    }
    if (tagFilter) {
      rows = rows.filter((c) => c.tags.some((t) => t.name.toLowerCase().includes(tagFilter)));
    }
    if (search) {
      rows = rows.filter((c) =>
        [c.name, c.phone, c.email, c.company, c.tenantName, c.tenantSlug, ...c.tags.map((t) => t.name)]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(search))
      );
    }

    if (sort === 'oldest') rows.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    else if (sort === 'name' || sort === 'name_asc') rows.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
    else if (sort === 'name_desc') rows.sort((a, b) => (b.name ?? '').localeCompare(a.name ?? ''));
    else if (sort === 'company' || sort === 'company_asc') rows.sort((a, b) => a.tenantName.localeCompare(b.tenantName) || (a.name ?? '').localeCompare(b.name ?? ''));
    else if (sort === 'company_desc') rows.sort((a, b) => b.tenantName.localeCompare(a.tenantName) || (a.name ?? '').localeCompare(b.name ?? ''));
    else rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

    const totalCount = rows.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const page = Math.min(pageReq, totalPages);
    const pagedRows = rows.slice((page - 1) * pageSize, page * pageSize);

    return NextResponse.json({
      data: pagedRows,
      totalCount,
      page,
      pageSize,
      totalPages,
      tags: tagsRes.data ?? [],
      tenants,
      tenantStats: Array.from(statsByTenant.values()).filter((s) => tenantId === 'all' || s.tenantId === tenantId),
    });
  } catch (err) {
    return toErrorResponse(err);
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
        ...(parsed.data.optInStatus ? { opt_in_status: parsed.data.optInStatus } : {}),
      })
      .select('*')
      .single();

    if (error || !created) {
      return NextResponse.json(
        { error: error?.code === '23505' ? 'Contact with this phone already exists in this company.' : 'Could not create contact.' },
        { status: error?.code === '23505' ? 409 : 500 }
      );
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

    if (parsed.data.action === 'bulk_update') {
      const items = parsed.data.items ?? [];
      if (items.length === 0) return NextResponse.json({ error: 'Select at least one contact.' }, { status: 400 });
      let updatedCount = 0;
      const skipped: Array<{ id: string; reason: string }> = [];
      const metaCache = new Map<string, Awaited<ReturnType<typeof resolveTenantAccountOwner>>>();

      for (const item of items) {
        if (parsed.data.targetTenantId && parsed.data.targetTenantId !== item.tenantId) {
          const mv = await reassignContactToTenant({
            admin,
            contactId: item.id,
            fromTenantId: item.tenantId,
            targetTenantId: parsed.data.targetTenantId,
            mode: parsed.data.reassignMode,
            actorUserId: operator.userId,
          });
          if (!mv.ok) {
            skipped.push({ id: item.id, reason: mv.error });
            continue;
          }
          updatedCount += 1;
          continue;
        }
        let meta = metaCache.get(item.tenantId);
        if (meta === undefined) {
          meta = await resolveTenantAccountOwner(admin, item.tenantId);
          metaCache.set(item.tenantId, meta);
        }
        if (!meta) continue;
        if (parsed.data.optInStatus) {
          const { data } = await admin
            .from('contacts')
            .update({ opt_in_status: parsed.data.optInStatus, updated_at: new Date().toISOString() })
            .eq('id', item.id)
            .eq('account_id', meta.accountId)
            .select('id')
            .maybeSingle();
          if (data?.id) updatedCount += 1;
        }
        if (parsed.data.addTagName) {
          await replaceContactTags(admin, meta.accountId, meta.ownerUserId, item.id, [parsed.data.addTagName], true);
          if (!parsed.data.optInStatus) updatedCount += 1;
        }
      }

      await admin.from('audit_logs').insert({
        tenant_id: items.length === 1 ? (parsed.data.targetTenantId ?? items[0].tenantId) : null,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: parsed.data.targetTenantId ? 'admin.tenant_contacts.bulk_reassigned' : 'admin.tenant_contacts.bulk_updated',
        target_type: 'contact',
        target_id: 'bulk',
        metadata: {
          count: updatedCount,
          skipped: skipped.length,
          targetTenantId: parsed.data.targetTenantId ?? null,
          reassignMode: parsed.data.reassignMode,
          optInStatus: parsed.data.optInStatus ?? null,
          addTagName: parsed.data.addTagName ?? null,
        },
      });

      return NextResponse.json({ ok: true, updatedCount, skipped });
    }

    if (!parsed.data.id || !parsed.data.tenantId) {
      return NextResponse.json({ error: 'id and tenantId are required.' }, { status: 400 });
    }
    const meta = await resolveTenantAccountOwner(admin, parsed.data.tenantId);
    if (!meta) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.phone !== undefined) patch.phone = parsed.data.phone;
    if (parsed.data.email !== undefined) patch.email = parsed.data.email || null;
    if (parsed.data.company !== undefined) patch.company = parsed.data.company || null;
    if (parsed.data.optInStatus !== undefined) patch.opt_in_status = parsed.data.optInStatus;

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

    let reassignedTo: string | null = null;
    if (parsed.data.targetTenantId && parsed.data.targetTenantId !== parsed.data.tenantId) {
      const mv = await reassignContactToTenant({
        admin,
        contactId: updated.id,
        fromTenantId: parsed.data.tenantId,
        targetTenantId: parsed.data.targetTenantId,
        mode: parsed.data.reassignMode,
        actorUserId: operator.userId,
      });
      if (!mv.ok) return NextResponse.json({ error: mv.error }, { status: mv.status });
      reassignedTo = parsed.data.targetTenantId;
    }

    await admin.from('audit_logs').insert({
      tenant_id: reassignedTo ?? meta.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_contact.updated',
      target_type: 'contact',
      target_id: updated.id,
    });

    return NextResponse.json({ ok: true, data: updated, reassignedTo });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const admin = createServiceClient();

    const idParam = (request.nextUrl.searchParams.get('id') ?? '').trim();
    const tenantParam = (request.nextUrl.searchParams.get('tenantId') ?? '').trim();

    if (idParam && tenantParam) {
      if (!z.string().uuid().safeParse(idParam).success || !z.string().uuid().safeParse(tenantParam).success) {
        return NextResponse.json({ error: 'Invalid contact or tenant id' }, { status: 400 });
      }
      const meta = await resolveTenantAccountOwner(admin, tenantParam);
      if (!meta) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });

      const { data: deleted } = await admin
        .from('contacts')
        .delete()
        .eq('id', idParam)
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
    }

    const parsed = BulkDeleteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Provide id & tenantId query params or items[] JSON body.' }, { status: 400 });
    }

    let deletedCount = 0;
    const metaCache = new Map<string, Awaited<ReturnType<typeof resolveTenantAccountOwner>>>();
    for (const item of parsed.data.items) {
      let meta = metaCache.get(item.tenantId);
      if (meta === undefined) {
        meta = await resolveTenantAccountOwner(admin, item.tenantId);
        metaCache.set(item.tenantId, meta);
      }
      if (!meta) continue;
      const { data: del } = await admin
        .from('contacts')
        .delete()
        .eq('id', item.id)
        .eq('account_id', meta.accountId)
        .select('id')
        .maybeSingle();
      if (del?.id) deletedCount += 1;
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_contacts.bulk_deleted',
      target_type: 'contact',
      target_id: 'bulk',
      metadata: { count: deletedCount },
    });

    return NextResponse.json({ ok: true, deletedCount });
  } catch (err) {
    return toErrorResponse(err);
  }
}
