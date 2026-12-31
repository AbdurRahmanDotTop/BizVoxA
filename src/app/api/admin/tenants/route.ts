import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const CreateTenantSchema = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, 'Slug must be 3-64 lowercase letters, numbers, or hyphens'),
  status: z.enum(['active', 'trialing', 'past_due', 'suspended', 'cancelled', 'archived']).default('active'),
  isAgency: z.boolean().default(false),
  demoMode: z.boolean().default(false),
  businessEmail: z.string().trim().email().optional().or(z.literal('')),
  businessPhone: z.string().trim().max(24).optional().or(z.literal('')),
});

const UpdateTenantStatusSchema = z.object({
  tenantId: z.string().uuid(),
  status: z.enum(['active', 'trialing', 'past_due', 'suspended', 'cancelled', 'archived']),
  reason: z.string().trim().min(5).max(500).optional(),
});

export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const q = (request.nextUrl.searchParams.get('q') ?? '').trim().toLowerCase();
    const admin = createServiceClient();

    const [tenantsRes, membershipsRes, backupsRes, subsRes, plansRes] = await Promise.all([
      admin
        .from('tenants')
        .select('id, name, slug, status, is_agency, demo_mode, suspended_reason, expires_at, email_verified, email_verified_at, payment_verification_status, account_activation_status, activation_rejection_reason, selected_plan_id, activated_at, created_at, updated_at')
        .order('created_at', { ascending: false })
        .limit(500),
      admin.from('tenant_memberships').select('tenant_id, is_active'),
      admin.from('tenant_backups').select('tenant_id, status, created_at'),
      admin.from('subscriptions').select('tenant_id, status, billing_interval, plan_id').order('created_at', { ascending: false }),
      admin.from('plans').select('id, name, code'),
    ]);

    if (tenantsRes.error) {
      return NextResponse.json({ error: 'Could not load companies' }, { status: 500 });
    }

    const planMap = new Map((plansRes.data ?? []).map((p) => [p.id, p]));

    const memberCounts = new Map<string, number>();
    for (const m of membershipsRes.data ?? []) {
      if (m.is_active) memberCounts.set(m.tenant_id, (memberCounts.get(m.tenant_id) ?? 0) + 1);
    }

    const backupCounts = new Map<string, { count: number; lastAt: string | null }>();
    for (const b of backupsRes.data ?? []) {
      if (!b.tenant_id) continue;
      const cur = backupCounts.get(b.tenant_id) ?? { count: 0, lastAt: null };
      cur.count += 1;
      if (!cur.lastAt || b.created_at > cur.lastAt) cur.lastAt = b.created_at;
      backupCounts.set(b.tenant_id, cur);
    }

    const subByTenant = new Map<string, { status: string; billing_interval: string; plan_id: string; planName?: string }>();
    for (const s of subsRes.data ?? []) {
      if (!subByTenant.has(s.tenant_id)) {
        subByTenant.set(s.tenant_id, {
          ...s,
          planName: planMap.get(s.plan_id)?.name,
        });
      }
    }

    const enriched = (tenantsRes.data ?? [])
      .filter((t) => !q || t.name.toLowerCase().includes(q) || t.slug.toLowerCase().includes(q))
      .map((t) => ({
        ...t,
        selectedPlanName: t.selected_plan_id ? (planMap.get(t.selected_plan_id)?.name ?? null) : null,
        memberCount: memberCounts.get(t.id) ?? 0,
        backupCount: backupCounts.get(t.id)?.count ?? 0,
        lastBackupAt: backupCounts.get(t.id)?.lastAt ?? null,
        subscription: subByTenant.get(t.id) ?? null,
      }));

    return NextResponse.json({ data: enriched });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateTenantSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid company payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: tenant, error } = await admin
      .from('tenants')
      .insert({
        name: parsed.data.name,
        slug: parsed.data.slug,
        status: parsed.data.status,
        is_agency: parsed.data.isAgency,
        demo_mode: parsed.data.demoMode,
      })
      .select('id, name, slug, status, is_agency, demo_mode, created_at')
      .single();

    if (error || !tenant) {
      if (error?.code === '23505') {
        return NextResponse.json({ error: 'A company with that slug already exists.' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not create company' }, { status: 500 });
    }

    await admin.from('workspaces').insert({
      tenant_id: tenant.id,
      name: 'Default Workspace',
      slug: 'default',
      is_default: true,
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      locale: 'en-IN',
    });

    await admin.from('tenant_settings').insert({
      tenant_id: tenant.id,
      business_email: parsed.data.businessEmail || null,
      business_phone_e164: parsed.data.businessPhone || null,
      country_code: 'IN',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      locale: 'en-IN',
    });

    await admin.from('audit_logs').insert({
      tenant_id: tenant.id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tenant.created',
      target_type: 'tenant',
      target_id: tenant.id,
      metadata: { name: tenant.name, slug: tenant.slug, is_agency: tenant.is_agency },
    });

    return NextResponse.json({ ok: true, data: tenant }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpdateTenantStatusSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid tenant status payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: updated, error: updateErr } = await admin
      .from('tenants')
      .update({
        status: parsed.data.status,
        suspended_reason: parsed.data.status === 'suspended' ? (parsed.data.reason ?? null) : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', parsed.data.tenantId)
      .select('id, name, slug, status, suspended_reason, updated_at')
      .maybeSingle();

    if (updateErr) return NextResponse.json({ error: 'Could not update tenant status' }, { status: 500 });
    if (!updated) return NextResponse.json({ error: 'Tenant not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: updated.id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tenant.status_updated',
      target_type: 'tenant',
      target_id: updated.id,
      metadata: { status: parsed.data.status, reason: parsed.data.reason ?? null },
    });

    return NextResponse.json({ ok: true, data: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}
