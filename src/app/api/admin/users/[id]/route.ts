import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const PLATFORM_ROLE_VALUES = ['super_admin', 'platform_support', 'billing_operator', 'security_audit'] as const;
const TENANT_ROLE_VALUES = ['owner', 'admin', 'manager', 'agent', 'sales', 'booking_desk', 'finance', 'analyst_viewer', 'developer'] as const;

const UpdateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  newPassword: z.string().min(8).max(128).optional(),
  action: z.enum(['suspend', 'activate', 'assign_platform_role', 'remove_platform_role', 'assign_tenant', 'remove_membership']).optional(),
  platformRole: z.enum(PLATFORM_ROLE_VALUES).optional(),
  tenantId: z.string().uuid().optional(),
  tenantRole: z.enum(TENANT_ROLE_VALUES).optional(),
  membershipId: z.string().uuid().optional(),
});

const DeleteUserSchema = z.object({
  confirmEmail: z.string().trim().email(),
});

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

    if (parsed.data.fullName || parsed.data.newPassword) {
      const attrs: { user_metadata?: Record<string, unknown>; password?: string } = {};
      if (parsed.data.fullName) attrs.user_metadata = { full_name: parsed.data.fullName };
      if (parsed.data.newPassword) attrs.password = parsed.data.newPassword;
      const { error } = await admin.auth.admin.updateUserById(id, attrs);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    }

    if (parsed.data.action === 'suspend') {
      if (id === operator.userId) {
        return NextResponse.json({ error: 'Cannot suspend your own active super_admin account.' }, { status: 409 });
      }
      await admin.auth.admin.updateUserById(id, { ban_duration: '87600h' });
    } else if (parsed.data.action === 'activate') {
      await admin.auth.admin.updateUserById(id, { ban_duration: 'none' });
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
        updated_profile: Boolean(parsed.data.fullName),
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

    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'user.deleted',
      target_type: 'auth_user',
      target_id: id,
      metadata: { email: uData.user.email },
    });

    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
