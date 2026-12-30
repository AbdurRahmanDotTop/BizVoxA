/**
 * Server-side multi-tenant context resolver (PRD-P1 §P1.1–P1.2).
 * NEVER trusts a raw client-supplied `tenant_id` header/body alone — derives
 * active tenant & role strictly from authenticated session + active membership.
 */

import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account';
import {
  hasPermission,
  isTenantRole,
  mapLegacyAccountRole,
  type Permission,
  type TenantRole,
} from '@/lib/rbac/permissions';
import { isAccountRole } from '@/lib/auth/roles';

export const ACTIVE_TENANT_COOKIE = 'bvx_active_tenant';

export interface TenantContext {
  userId: string;
  tenantId: string;
  workspaceId: string | null;
  legacyAccountId: string | null;
  role: TenantRole;
  isDemoMode: boolean;
}

export async function resolveTenantContext(): Promise<TenantContext> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();

  if (authErr || !user) {
    throw new UnauthorizedError();
  }

  const cookieStore = await cookies();
  const requestedTenantId = cookieStore.get(ACTIVE_TENANT_COOKIE)?.value;

  // Prefer new `tenant_memberships` table when migration 075+ is applied.
  const membershipQuery = supabase
    .from('tenant_memberships')
    .select('tenant_id, workspace_id, role')
    .eq('user_id', user.id)
    .eq('is_active', true);

  const { data: memberships, error: memErr } = requestedTenantId
    ? await membershipQuery.eq('tenant_id', requestedTenantId).limit(1)
    : await membershipQuery.order('created_at', { ascending: true }).limit(1);

  if (!memErr && memberships && memberships.length > 0) {
    const m = memberships[0];
    if (!isTenantRole(m.role)) {
      throw new ForbiddenError('Unknown tenant role');
    }
    const { data: tenantRow } = await supabase
      .from('tenants')
      .select('legacy_account_id, demo_mode, status')
      .eq('id', m.tenant_id)
      .maybeSingle();

    if (!tenantRow || tenantRow.status === 'archived') {
      throw new ForbiddenError('Workspace is unavailable');
    }

    return {
      userId: user.id,
      tenantId: m.tenant_id,
      workspaceId: m.workspace_id ?? null,
      legacyAccountId: tenantRow.legacy_account_id ?? null,
      role: m.role,
      isDemoMode: Boolean(tenantRow.demo_mode),
    };
  }

  // Reject spoofed/unauthorized tenant switch cookie strictly.
  if (requestedTenantId && !memErr) {
    throw new ForbiddenError('You do not belong to the requested workspace');
  }

  // Seamless fallback to legacy WACRM `profiles.account_id` during expand phase.
  const { data: profile, error: profErr } = await supabase
    .from('profiles')
    .select('account_id, account_role')
    .eq('user_id', user.id)
    .maybeSingle();

  if (profErr || !profile?.account_id || !isAccountRole(profile.account_role)) {
    throw new ForbiddenError('Account context not linked');
  }

  return {
    userId: user.id,
    tenantId: profile.account_id,
    workspaceId: null,
    legacyAccountId: profile.account_id,
    role: mapLegacyAccountRole(profile.account_role),
    isDemoMode: false,
  };
}

export async function requirePermission(permission: Permission): Promise<TenantContext> {
  const ctx = await resolveTenantContext();
  if (!hasPermission(ctx.role, permission)) {
    throw new ForbiddenError(`Missing required permission: ${permission}`);
  }
  return ctx;
}
