import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';

const CreateStaffSchema = z.object({
  tenantId: z.string().uuid(),
  displayName: z.string().trim().min(2).max(120),
  roleTitle: z.string().trim().max(100).optional().nullable(),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  phone: z.string().trim().max(24).optional().or(z.literal('')),
  isActive: z.boolean().default(true),
});

const PatchStaffSchema = z.object({
  action: z.enum(['update', 'bulk_update']).default('update'),
  id: z.string().uuid().optional(),
  tenantId: z.string().uuid().optional(),
  targetTenantId: z.string().uuid().optional(),
  reassignMode: z.enum(['move', 'copy']).default('move'),
  items: z.array(z.object({ id: z.string().uuid(), tenantId: z.string().uuid() })).min(1).max(200).optional(),
  displayName: z.string().trim().min(2).max(120).optional(),
  roleTitle: z.string().trim().max(100).optional().nullable(),
  email: z.string().trim().email().max(160).nullable().optional().or(z.literal('')),
  phone: z.string().trim().max(24).nullable().optional().or(z.literal('')),
  isActive: z.boolean().optional(),
});

const BulkDeleteSchema = z.object({
  items: z.array(z.object({ id: z.string().uuid(), tenantId: z.string().uuid() })).min(1).max(200),
});

async function reassignStaffToTenant(params: {
  admin: ReturnType<typeof createServiceClient>;
  staffId: string;
  fromTenantId: string;
  targetTenantId: string;
  mode: 'move' | 'copy';
  actorUserId: string;
}): Promise<{ ok: true; newId: string } | { ok: false; status: number; error: string }> {
  const { admin, staffId, fromTenantId, targetTenantId, mode, actorUserId } = params;
  if (fromTenantId === targetTenantId) return { ok: true, newId: staffId };

  const [{ data: src }, { data: dstTenant }] = await Promise.all([
    admin.from('staff_members').select('id, tenant_id, display_name, role_title, email, phone_e164, is_active').eq('id', staffId).eq('tenant_id', fromTenantId).maybeSingle(),
    admin.from('tenants').select('id, name').eq('id', targetTenantId).maybeSingle(),
  ]);
  if (!src) return { ok: false, status: 404, error: 'Staff member not found.' };
  if (!dstTenant) return { ok: false, status: 404, error: 'Target company not found.' };

  if (mode === 'copy') {
    const { data: cloned, error } = await admin
      .from('staff_members')
      .insert({
        tenant_id: targetTenantId,
        display_name: src.display_name,
        role_title: src.role_title,
        email: src.email,
        phone_e164: src.phone_e164,
        is_active: src.is_active,
      })
      .select('id')
      .single();
    if (error || !cloned) return { ok: false, status: 500, error: 'Could not copy staff member.' };
    await admin.from('audit_logs').insert({
      tenant_id: targetTenantId,
      actor_user_id: actorUserId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_staff.copied',
      target_type: 'staff_member',
      target_id: cloned.id,
      metadata: { fromTenantId, toTenantId: targetTenantId, sourceStaffId: staffId },
    });
    return { ok: true, newId: cloned.id };
  }

  // Respect composite FK `bookings(staff_id, tenant_id) -> staff_members(id, tenant_id)`
  const { count: bkCount } = await admin
    .from('bookings')
    .select('id', { count: 'exact', head: true })
    .eq('staff_id', src.id)
    .eq('tenant_id', fromTenantId);
  if ((bkCount ?? 0) > 0) {
    return {
      ok: false,
      status: 409,
      error: `Cannot move: ${src.display_name} has ${bkCount} linked booking(s) in the current company. Use "Copy to Company" instead so historical bookings remain isolated.`,
    };
  }

  // Clean old tenant-scoped assignments & schedules before moving tenant ownership
  await Promise.all([
    admin.from('staff_service_assignments').delete().eq('staff_id', src.id),
    admin.from('availability_rules').delete().eq('staff_id', src.id),
    admin.from('availability_exceptions').delete().eq('staff_id', src.id),
  ]);

  const { error: moveErr } = await admin
    .from('staff_members')
    .update({ tenant_id: targetTenantId, location_id: null })
    .eq('id', src.id)
    .eq('tenant_id', fromTenantId);
  if (moveErr) return { ok: false, status: 500, error: 'Could not reassign staff member.' };

  await admin.from('audit_logs').insert({
    tenant_id: targetTenantId,
    actor_user_id: actorUserId,
    actor_platform_role: 'super_admin',
    action: 'admin.tenant_staff.reassigned',
    target_type: 'staff_member',
    target_id: src.id,
    metadata: { fromTenantId, toTenantId: targetTenantId, toTenantName: dstTenant.name },
  });
  return { ok: true, newId: src.id };
}

/**
 * Super Admin Cross-Tenant Staff Management FULL CRUD API.
 * Supports pagination, A–Z / Z–A sorting, safe tenant reassignment (move/copy),
 * bulk actions, booking statistics, and full audit logging.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const sp = request.nextUrl.searchParams;
    const tenantId = (sp.get('tenantId') ?? 'all').trim();
    const search = (sp.get('search') ?? '').trim().toLowerCase();
    const statusFilter = (sp.get('status') ?? 'all').trim().toLowerCase();
    const sort = (sp.get('sort') ?? 'name_asc').trim().toLowerCase();
    const pageSize = Math.min(100, Math.max(5, Number(sp.get('pageSize') ?? '25') || 25));
    const pageReq = Math.max(1, Number(sp.get('page') ?? '1') || 1);

    const admin = createServiceClient();
    let staffQ = admin
      .from('staff_members')
      .select('id, tenant_id, display_name, role_title, email, phone_e164, location_id, is_active, tenants(name, slug)')
      .order('display_name', { ascending: true })
      .limit(2000);
    if (tenantId && tenantId !== 'all' && z.string().uuid().safeParse(tenantId).success) {
      staffQ = staffQ.eq('tenant_id', tenantId);
    }

    const [tenantsRes, staffRes, bkRes] = await Promise.all([
      admin.from('tenants').select('id, name, slug').order('name'),
      staffQ,
      admin.from('bookings').select('staff_id, status').not('staff_id', 'is', null).limit(5000),
    ]);

    if (staffRes.error) return NextResponse.json({ error: 'Could not load staff records.' }, { status: 500 });

    const bkStats = new Map<string, { total: number; completed: number }>();
    for (const b of bkRes.data ?? []) {
      if (!b.staff_id) continue;
      const st = bkStats.get(b.staff_id) ?? { total: 0, completed: 0 };
      st.total += 1;
      if (b.status === 'completed') st.completed += 1;
      bkStats.set(b.staff_id, st);
    }

    const tenants = tenantsRes.data ?? [];
    const tenantStatsMap = new Map<string, { tenantId: string; tenantName: string; tenantSlug: string; total: number; active: number; inactive: number }>();
    for (const t of tenants) {
      tenantStatsMap.set(t.id, { tenantId: t.id, tenantName: t.name, tenantSlug: t.slug, total: 0, active: 0, inactive: 0 });
    }

    let rows = (staffRes.data ?? []).map((s) => {
      const ten = (s as { tenants?: { name?: string; slug?: string } | Array<{ name?: string; slug?: string }> | null }).tenants;
      const tObj = Array.isArray(ten) ? ten[0] : ten;
      const ts = tenantStatsMap.get(s.tenant_id);
      if (ts) {
        ts.total += 1;
        if (s.is_active) ts.active += 1;
        else ts.inactive += 1;
      }
      const bs = bkStats.get(s.id) ?? { total: 0, completed: 0 };
      return {
        id: s.id,
        tenantId: s.tenant_id,
        tenantName: tObj?.name ?? 'Unknown',
        tenantSlug: tObj?.slug ?? '',
        displayName: s.display_name,
        roleTitle: s.role_title,
        email: s.email,
        phone: s.phone_e164,
        isActive: s.is_active,
        totalBookings: bs.total,
        completedBookings: bs.completed,
      };
    });

    if (statusFilter === 'active') rows = rows.filter((r) => r.isActive);
    else if (statusFilter === 'inactive') rows = rows.filter((r) => !r.isActive);

    if (search) {
      rows = rows.filter((r) =>
        [r.displayName, r.roleTitle, r.email, r.phone, r.tenantName, r.tenantSlug]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(search))
      );
    }

    if (sort === 'company' || sort === 'company_asc') rows.sort((a, b) => a.tenantName.localeCompare(b.tenantName) || a.displayName.localeCompare(b.displayName));
    else if (sort === 'company_desc') rows.sort((a, b) => b.tenantName.localeCompare(a.tenantName) || a.displayName.localeCompare(b.displayName));
    else if (sort === 'name_desc') rows.sort((a, b) => b.displayName.localeCompare(a.displayName));
    else if (sort === 'bookings') rows.sort((a, b) => b.totalBookings - a.totalBookings);
    else rows.sort((a, b) => a.displayName.localeCompare(b.displayName));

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
      tenants,
      tenantStats: Array.from(tenantStatsMap.values()).filter((s) => tenantId === 'all' || s.tenantId === tenantId),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateStaffSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid staff payload.' }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data: created, error } = await admin
      .from('staff_members')
      .insert({
        tenant_id: parsed.data.tenantId,
        display_name: parsed.data.displayName,
        role_title: parsed.data.roleTitle || null,
        email: parsed.data.email || null,
        phone_e164: parsed.data.phone ? normalizeToE164(parsed.data.phone, 'IN') : null,
        is_active: parsed.data.isActive,
      })
      .select('id, tenant_id, display_name, role_title, email, phone_e164, is_active')
      .single();

    if (error || !created) return NextResponse.json({ error: 'Could not create staff member.' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: parsed.data.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_staff.created',
      target_type: 'staff_member',
      target_id: created.id,
    });
    return NextResponse.json({ ok: true, data: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = PatchStaffSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' }, { status: 400 });
    }
    const admin = createServiceClient();

    if (parsed.data.action === 'bulk_update') {
      const items = parsed.data.items ?? [];
      if (items.length === 0) return NextResponse.json({ error: 'Select at least one staff member.' }, { status: 400 });

      let updatedCount = 0;
      const skipped: Array<{ id: string; reason: string }> = [];

      for (const item of items) {
        if (parsed.data.targetTenantId && parsed.data.targetTenantId !== item.tenantId) {
          const mv = await reassignStaffToTenant({
            admin,
            staffId: item.id,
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
        if (parsed.data.isActive !== undefined) {
          const { data } = await admin
            .from('staff_members')
            .update({ is_active: parsed.data.isActive })
            .eq('id', item.id)
            .eq('tenant_id', item.tenantId)
            .select('id')
            .maybeSingle();
          if (data?.id) updatedCount += 1;
        }
      }

      await admin.from('audit_logs').insert({
        tenant_id: items.length === 1 ? (parsed.data.targetTenantId ?? items[0].tenantId) : null,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: parsed.data.targetTenantId ? 'admin.tenant_staff.bulk_reassigned' : 'admin.tenant_staff.bulk_updated',
        target_type: 'staff_member',
        target_id: 'bulk',
        metadata: { count: updatedCount, skipped: skipped.length, targetTenantId: parsed.data.targetTenantId ?? null, reassignMode: parsed.data.reassignMode, isActive: parsed.data.isActive ?? null },
      });
      return NextResponse.json({ ok: true, updatedCount, skipped });
    }

    if (!parsed.data.id || !parsed.data.tenantId) {
      return NextResponse.json({ error: 'id and tenantId are required.' }, { status: 400 });
    }
    const patch: Record<string, unknown> = {};
    if (parsed.data.displayName !== undefined) patch.display_name = parsed.data.displayName;
    if (parsed.data.roleTitle !== undefined) patch.role_title = parsed.data.roleTitle || null;
    if (parsed.data.email !== undefined) patch.email = parsed.data.email || null;
    if (parsed.data.phone !== undefined) patch.phone_e164 = parsed.data.phone ? normalizeToE164(parsed.data.phone, 'IN') : null;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;

    if (Object.keys(patch).length > 0) {
      const { data: updated, error } = await admin
        .from('staff_members')
        .update(patch)
        .eq('id', parsed.data.id)
        .eq('tenant_id', parsed.data.tenantId)
        .select('id, display_name, is_active')
        .maybeSingle();
      if (error || !updated) return NextResponse.json({ error: 'Staff member not found.' }, { status: 404 });
    }

    let reassignedTo: string | null = null;
    if (parsed.data.targetTenantId && parsed.data.targetTenantId !== parsed.data.tenantId) {
      const mv = await reassignStaffToTenant({
        admin,
        staffId: parsed.data.id,
        fromTenantId: parsed.data.tenantId,
        targetTenantId: parsed.data.targetTenantId,
        mode: parsed.data.reassignMode,
        actorUserId: operator.userId,
      });
      if (!mv.ok) return NextResponse.json({ error: mv.error }, { status: mv.status });
      reassignedTo = parsed.data.targetTenantId;
    }

    await admin.from('audit_logs').insert({
      tenant_id: reassignedTo ?? parsed.data.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_staff.updated',
      target_type: 'staff_member',
      target_id: parsed.data.id,
    });
    return NextResponse.json({ ok: true, reassignedTo });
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
        return NextResponse.json({ error: 'Invalid staff or tenant id' }, { status: 400 });
      }
      const { data: del } = await admin
        .from('staff_members')
        .delete()
        .eq('id', idParam)
        .eq('tenant_id', tenantParam)
        .select('id')
        .maybeSingle();
      if (!del) return NextResponse.json({ error: 'Staff member not found.' }, { status: 404 });

      await admin.from('audit_logs').insert({
        tenant_id: tenantParam,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: 'admin.tenant_staff.deleted',
        target_type: 'staff_member',
        target_id: del.id,
      });
      return NextResponse.json({ ok: true, deletedId: del.id });
    }

    const parsed = BulkDeleteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Provide id & tenantId query params or items[] JSON body.' }, { status: 400 });
    }
    let deletedCount = 0;
    for (const item of parsed.data.items) {
      const { data: del } = await admin
        .from('staff_members')
        .delete()
        .eq('id', item.id)
        .eq('tenant_id', item.tenantId)
        .select('id')
        .maybeSingle();
      if (del?.id) deletedCount += 1;
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_staff.bulk_deleted',
      target_type: 'staff_member',
      target_id: 'bulk',
      metadata: { count: deletedCount },
    });
    return NextResponse.json({ ok: true, deletedCount });
  } catch (err) {
    return toErrorResponse(err);
  }
}
