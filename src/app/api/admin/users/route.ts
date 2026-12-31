import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const PLATFORM_ROLE_VALUES = ['super_admin', 'platform_support', 'billing_operator', 'security_audit'] as const;
const TENANT_ROLE_VALUES = ['owner', 'admin', 'manager', 'agent', 'sales', 'booking_desk', 'finance', 'analyst_viewer', 'developer'] as const;

const CreateUserSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  fullName: z.string().trim().min(2).max(120),
  platformRole: z.enum(PLATFORM_ROLE_VALUES).nullable().optional(),
  tenantId: z.string().uuid().nullable().optional(),
  tenantRole: z.enum(TENANT_ROLE_VALUES).optional(),
});

export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const q = (request.nextUrl.searchParams.get('q') ?? '').trim().toLowerCase();
    const admin = createServiceClient();

    const [usersRes, platformRolesRes, membershipsRes, tenantsRes] = await Promise.all([
      admin.auth.admin.listUsers({ perPage: 500 }),
      admin.from('platform_role_assignments').select('user_id, role'),
      admin.from('tenant_memberships').select('id, tenant_id, user_id, role, is_active'),
      admin.from('tenants').select('id, name, slug'),
    ]);

    if (usersRes.error) {
      return NextResponse.json({ error: 'Could not load users' }, { status: 500 });
    }

    const tenantMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const pRolesByUser = new Map<string, string[]>();
    for (const r of platformRolesRes.data ?? []) {
      const arr = pRolesByUser.get(r.user_id) ?? [];
      arr.push(r.role);
      pRolesByUser.set(r.user_id, arr);
    }

    const memsByUser = new Map<string, Array<{ id: string; tenantId: string; tenantName: string; tenantSlug: string; role: string; isActive: boolean }>>();
    for (const m of membershipsRes.data ?? []) {
      const t = tenantMap.get(m.tenant_id);
      const arr = memsByUser.get(m.user_id) ?? [];
      arr.push({
        id: m.id,
        tenantId: m.tenant_id,
        tenantName: t?.name ?? m.tenant_id,
        tenantSlug: t?.slug ?? '',
        role: m.role,
        isActive: m.is_active,
      });
      memsByUser.set(m.user_id, arr);
    }

    const rows = (usersRes.data?.users ?? [])
      .map((u) => {
        const bannedUntil = (u as unknown as { banned_until?: string | null }).banned_until ?? null;
        return {
          id: u.id,
          email: u.email ?? '',
          fullName: (u.user_metadata?.full_name as string | undefined) ?? '',
          emailConfirmed: Boolean(u.email_confirmed_at),
          isBanned: Boolean(bannedUntil && Date.parse(bannedUntil) > Date.now()),
          bannedUntil,
          lastSignInAt: u.last_sign_in_at ?? null,
          createdAt: u.created_at,
          platformRoles: pRolesByUser.get(u.id) ?? [],
          memberships: memsByUser.get(u.id) ?? [],
        };
      })
      .filter((u) => !q || u.email.toLowerCase().includes(q) || u.fullName.toLowerCase().includes(q));

    return NextResponse.json({ data: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateUserSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid user payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: uData, error: uErr } = await admin.auth.admin.createUser({
      email: parsed.data.email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName },
    });

    if (uErr || !uData.user) {
      return NextResponse.json({ error: uErr?.message ?? 'Could not create user' }, { status: 400 });
    }

    const userId = uData.user.id;
    if (parsed.data.platformRole) {
      await admin.from('platform_role_assignments').upsert(
        { user_id: userId, role: parsed.data.platformRole, granted_by: operator.userId },
        { onConflict: 'user_id,role' }
      );
    }

    if (parsed.data.tenantId) {
      await admin.from('tenant_memberships').insert({
        tenant_id: parsed.data.tenantId,
        user_id: userId,
        role: parsed.data.tenantRole ?? 'agent',
        is_active: true,
        invited_by: operator.userId,
      });
    }

    await admin.from('audit_logs').insert({
      tenant_id: parsed.data.tenantId ?? null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'user.created',
      target_type: 'auth_user',
      target_id: userId,
      metadata: {
        email: parsed.data.email,
        platform_role: parsed.data.platformRole ?? null,
        tenant_role: parsed.data.tenantRole ?? null,
      },
    });

    return NextResponse.json({ ok: true, data: { id: userId, email: uData.user.email } }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
