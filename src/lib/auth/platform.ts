/**
 * Platform / Super Admin authorization guard (PRD-02 §5.2, PRD-P1 §P1.5).
 * Enforces explicit `platform_role_assignments` row + zero plaintext secrets.
 */

import { createClient } from '@/lib/supabase/server';
import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account';
import { isPlatformRole, type PlatformRole } from '@/lib/rbac/permissions';

export interface PlatformContext {
  userId: string;
  email: string | undefined;
  roles: PlatformRole[];
}

export async function requirePlatformRole(
  required: PlatformRole
): Promise<PlatformContext> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();

  if (authErr || !user) {
    throw new UnauthorizedError();
  }

  const { data, error } = await supabase
    .from('platform_role_assignments')
    .select('role')
    .eq('user_id', user.id);

  if (error || !data || data.length === 0) {
    throw new ForbiddenError('Platform operator access required');
  }

  const roles = data
    .map((r) => r.role)
    .filter((r): r is PlatformRole => isPlatformRole(r));

  if (!roles.includes('super_admin') && !roles.includes(required)) {
    throw new ForbiddenError(`Platform role required: ${required}`);
  }

  return {
    userId: user.id,
    email: user.email,
    roles,
  };
}
