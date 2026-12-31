import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const PLATFORM_ROLE_VALUES = ['super_admin', 'platform_support', 'billing_operator', 'security_audit'] as const;
const TENANT_ROLE_VALUES = ['owner', 'admin', 'manager', 'agent', 'sales', 'booking_desk', 'finance', 'analyst_viewer', 'developer'] as const;

const UpdateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().optional(),
  newPassword: z.string().min(8).max(128).optional(),
  action: z.enum(['suspend', 'activate', 'assign_platform_role', 'remove_platform_role', 'assign_tenant', 'remove_membership']).optional(),
  platformRole: z.enum(PLATFORM_ROLE_VALUES).optional(),
  tenantId: z.string().uuid().optional(),
  tenantRole: z.enum(TENANT_ROLE_VALUES).optional(),
  membershipId: z.string().uuid().optional(),
});

const DeleteUserSchema = z.object({
  confirmEmail: z.string().trim().email(),
  deleteSoloTenant: z.boolean().default(true),
});

async function removeStorageFolder(
  admin: ReturnType<typeof createServiceClient>,
  bucket: string,
  prefix: string
): Promise<number> {
  try {
    const { data: files } = await admin.storage.from(bucket).list(prefix, { limit: 200 });
    if (!files || files.length === 0) return 0;
    const paths = files.map((f) => `${prefix}/${f.name}`);
    await admin.storage.from(bucket).remove(paths);
    return paths.length;
  } catch {
    return 0;
  }
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid user id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const [{ data: uData, error }, { data: roles }, { data: mems }, { data: profile }, { count: auditCount }, { data: lastAudit }] = await Promise.all([
      admin.auth.admin.getUserById(id),
      admin.from('platform_role_assignments').select('role, created_at').eq('user_id', id),
      admin.from('tenant_memberships').select('id, tenant_id, role, is_active, created_at').eq('user_id', id),
      admin.from('profiles').select('full_name, email, account_id, account_role, created_at').eq('user_id', id).maybeSingle(),
      admin.from('audit_logs').select('id', { count: 'exact', head: true }).or(`target_id.eq.${id},actor_user_id.eq.${id}`),
      admin.from('audit_logs').select('action, created_at').or(`target_id.eq.${id},actor_user_id.eq.${id}`).order('created_at', { ascending: false }).limit(1),
    ]);
    if (error || !uData?.user) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    const tenantIds = Array.from(new Set((mems ?? []).map((m) => m.tenant_id)));
    const { data: tenantRows } = tenantIds.length
      ? await admin.from('tenants').select('id, name, slug, status').in('id', tenantIds)
      : { data: [] };
    const tenantMap = new Map((tenantRows ?? []).map((t) => [t.id, t]));

    const user = uData.user;
    const bannedUntil = (user as unknown as { banned_until?: string | null }).banned_until ?? null;
    return NextResponse.json({
      data: {
        id: user.id,
        email: user.email ?? '',
        fullName: (user.user_metadata?.full_name as string | undefined) ?? profile?.full_name ?? '',
        phone: user.phone || null,
        emailConfirmed: Boolean(user.email_confirmed_at),
        emailConfirmedAt: user.email_confirmed_at ?? null,
        isBanned: Boolean(bannedUntil && Date.parse(bannedUntil) > Date.now()),
        bannedUntil,
        createdAt: user.created_at,
        updatedAt: user.updated_at ?? null,
        lastSignInAt: user.last_sign_in_at ?? null,
        platformRoles: (roles ?? []).map((r) => r.role),
        platformRoleDetails: roles ?? [],
        memberships: (mems ?? []).map((m) => {
          const t = tenantMap.get(m.tenant_id);
          return {
            id: m.id,
            tenantId: m.tenant_id,
            tenantName: t?.name ?? m.tenant_id,
            tenantSlug: t?.slug ?? '',
            tenantStatus: t?.status ?? 'unknown',
            role: m.role,
            isActive: m.is_active,
            createdAt: m.created_at,
          };
        }),
        profile,
        auditSummary: {
          totalEvents: auditCount ?? 0,
          lastAction: lastAudit?.[0]?.action ?? null,
          lastAt: lastAudit?.[0]?.created_at ?? null,
        },
      },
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
      return NextResponse.json({ error: 'Invalid user id' }, { status: 400 });
    }

    const parsed = UpdateUserSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid user update payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();

    if (parsed.data.fullName || parsed.data.email || parsed.data.newPassword) {
      const attrs: { user_metadata?: Record<string, unknown>; email?: string; password?: string; email_confirm?: boolean } = {};
      if (parsed.data.fullName) attrs.user_metadata = { full_name: parsed.data.fullName };
      if (parsed.data.email) {
        attrs.email = parsed.data.email;
        attrs.email_confirm = true;
      }
      if (parsed.data.newPassword) attrs.password = parsed.data.newPassword;
      const { error } = await admin.auth.admin.updateUserById(id, attrs);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      // Keep `public.profiles` synced immediately so UI tables reflect edits everywhere
      const profPatch: Record<string, unknown> = {};
      if (parsed.data.fullName) profPatch.full_name = parsed.data.fullName;
      if (parsed.data.email) profPatch.email = parsed.data.email;
      if (Object.keys(profPatch).length > 0) {
        await admin.from('profiles').update(profPatch).eq('user_id', id);
      }
    }

    if (parsed.data.action === 'suspend') {
      if (id === operator.userId) {
        return NextResponse.json({ error: 'Cannot suspend your own active super_admin account.' }, { status: 409 });
      }
      const { error } = await admin.auth.admin.updateUserById(id, { ban_duration: '87600h' });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    } else if (parsed.data.action === 'activate') {
      const { error } = await admin.auth.admin.updateUserById(id, { ban_duration: 'none' });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    } else if (parsed.data.action === 'assign_platform_role' && parsed.data.platformRole) {
      await admin.from('platform_role_assignments').upsert(
        { user_id: id, role: parsed.data.platformRole, granted_by: operator.userId },
        { onConflict: 'user_id,role' }
      );
    } else if (parsed.data.action === 'remove_platform_role' && parsed.data.platformRole) {
      if (id === operator.userId && parsed.data.platformRole === 'super_admin') {
        return NextResponse.json({ error: 'Cannot remove your own super_admin role.' }, { status: 409 });
      }
      await admin.from('platform_role_assignments').delete().eq('user_id', id).eq('role', parsed.data.platformRole);
    } else if (parsed.data.action === 'assign_tenant' && parsed.data.tenantId && parsed.data.tenantRole) {
      const { data: existing } = await admin
        .from('tenant_memberships')
        .select('id')
        .eq('tenant_id', parsed.data.tenantId)
        .eq('user_id', id)
        .is('workspace_id', null)
        .maybeSingle();
      if (existing) {
        await admin.from('tenant_memberships').update({ role: parsed.data.tenantRole, is_active: true }).eq('id', existing.id);
      } else {
        await admin.from('tenant_memberships').insert({
          tenant_id: parsed.data.tenantId,
          user_id: id,
          role: parsed.data.tenantRole,
          is_active: true,
          invited_by: operator.userId,
        });
      }
    } else if (parsed.data.action === 'remove_membership' && parsed.data.membershipId) {
      await admin.from('tenant_memberships').delete().eq('id', parsed.data.membershipId).eq('user_id', id);
    }

    await admin.from('audit_logs').insert({
      tenant_id: parsed.data.tenantId ?? null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: parsed.data.action ? `user.${parsed.data.action}` : 'user.updated',
      target_type: 'auth_user',
      target_id: id,
      metadata: {
        updated_profile: Boolean(parsed.data.fullName || parsed.data.email),
        password_reset: Boolean(parsed.data.newPassword),
        platform_role: parsed.data.platformRole ?? null,
        tenant_role: parsed.data.tenantRole ?? null,
      },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * Safely deletes a user without breaking shared companies or other tenants.
 * Fixes the `public.accounts.owner_user_id ON DELETE RESTRICT` constraint that
 * previously caused `Database error deleting user` (HTTP 500):
 * - Shared `accounts`: transfers ownership to oldest remaining member of THAT account.
 * - Solo `accounts`: detaches `tenants.legacy_account_id` (or deletes solo tenant +
 *   its uploaded `payment-media` files when `deleteSoloTenant=true` and ZERO other members exist).
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid user id' }, { status: 400 });
    }
    if (id === operator.userId) {
      return NextResponse.json({ error: 'Cannot delete your own active super_admin account.' }, { status: 409 });
    }

    const parsed = DeleteUserSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'confirmEmail is required to delete a user.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: uData } = await admin.auth.admin.getUserById(id);
    if (!uData?.user) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    if ((uData.user.email ?? '').toLowerCase() !== parsed.data.confirmEmail.toLowerCase()) {
      return NextResponse.json({ error: 'Confirmation email does not match target user.' }, { status: 409 });
    }

    const transferredAccounts: string[] = [];
    const deletedSoloAccounts: string[] = [];
    const deletedSoloTenantIds: string[] = [];
    let removedStorageFiles = 0;

    // 1. Check tenants this user belongs to (solo vs shared)
    const { data: userMems } = await admin
      .from('tenant_memberships')
      .select('id, tenant_id')
      .eq('user_id', id);

    for (const m of userMems ?? []) {
      const { count: otherMembers } = await admin
        .from('tenant_memberships')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', m.tenant_id)
        .neq('user_id', id);

      if (parsed.data.deleteSoloTenant && (otherMembers ?? 0) === 0) {
        // Delete unshared solo tenant's uploaded payment proofs/QR files cleanly
        removedStorageFiles += await removeStorageFolder(admin, 'payment-media', `activation/${m.tenant_id}/proof`);
        removedStorageFiles += await removeStorageFolder(admin, 'payment-media', `tenant/${m.tenant_id}/proof`);
        removedStorageFiles += await removeStorageFolder(admin, 'payment-media', `tenant/${m.tenant_id}/qr`);
        await admin.from('platform_payments').delete().eq('tenant_id', m.tenant_id);
        await admin.from('platform_payment_intents').delete().eq('tenant_id', m.tenant_id);
        await admin.from('platform_invoices').delete().eq('tenant_id', m.tenant_id);
        await admin.from('subscriptions').delete().eq('tenant_id', m.tenant_id);
        await admin.from('tenants').delete().eq('id', m.tenant_id);
        deletedSoloTenantIds.push(m.tenant_id);
      }
    }

    // 2. Remove user's own memberships & platform role assignments (never affects other users!)
    await admin.from('tenant_memberships').delete().eq('user_id', id);
    await admin.from('platform_role_assignments').delete().eq('user_id', id);

    // 3. Handle `public.accounts` owned by this user (`owner_user_id ON DELETE RESTRICT`)
    const { data: ownedAccounts } = await admin
      .from('accounts')
      .select('id')
      .eq('owner_user_id', id);

    for (const acct of ownedAccounts ?? []) {
      const { data: otherProfiles } = await admin
        .from('profiles')
        .select('user_id, account_role')
        .eq('account_id', acct.id)
        .neq('user_id', id)
        .order('created_at', { ascending: true })
        .limit(1);

      if (otherProfiles && otherProfiles.length > 0) {
        // Shared account: transfer ownership safely inside the SAME account
        const nextOwner = otherProfiles[0];
        await admin.from('accounts').update({ owner_user_id: nextOwner.user_id }).eq('id', acct.id);
        await admin.from('profiles').update({ account_role: 'owner' }).eq('user_id', nextOwner.user_id);
        transferredAccounts.push(acct.id);
      } else {
        // Solo account: detach any remaining tenant link & delete solo account so Auth delete succeeds cleanly
        await admin.from('tenants').update({ legacy_account_id: null }).eq('legacy_account_id', acct.id);
        await admin.from('profiles').delete().eq('user_id', id);
        await admin.from('accounts').delete().eq('id', acct.id);
        deletedSoloAccounts.push(acct.id);
      }
    }

    // Ensure profile row removed before deleting Auth user (covers non-owner users too)
    await admin.from('profiles').delete().eq('user_id', id);

    // Null out optional actor references if any
    await admin.from('platform_payment_intents').update({ verified_by: null }).eq('verified_by', id);

    const { error: delErr } = await admin.auth.admin.deleteUser(id);
    if (delErr) {
      console.error('[DELETE /api/admin/users/:id] auth delete failed:', delErr.message);
      return NextResponse.json({ error: 'Could not delete auth user.' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'user.deleted',
      target_type: 'auth_user',
      target_id: id,
      metadata: {
        email: uData.user.email,
        transferred_accounts: transferredAccounts,
        deleted_solo_accounts: deletedSoloAccounts,
        deleted_solo_tenant_ids: deletedSoloTenantIds,
        removed_storage_files: removedStorageFiles,
      },
    });

    return NextResponse.json({
      ok: true,
      deletedId: id,
      transferredAccounts,
      deletedSoloAccounts,
      deletedSoloTenantIds,
      removedStorageFiles,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
