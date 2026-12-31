import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { generateAndStoreBackup } from '@/lib/admin/backup-engine';

const UpdateTenantSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/).optional(),
  status: z.enum(['active', 'trialing', 'past_due', 'suspended', 'cancelled', 'archived']).optional(),
  isAgency: z.boolean().optional(),
  demoMode: z.boolean().optional(),
  suspendedReason: z.string().trim().max(500).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const DeleteTenantSchema = z.object({
  confirmSlug: z.string().trim().min(2),
  createFinalBackup: z.boolean().default(true),
});

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid company id' }, { status: 400 });
    }
    const admin = createServiceClient();

    const { data: tenant, error } = await admin.from('tenants').select('*').eq('id', id).maybeSingle();
    if (error || !tenant) return NextResponse.json({ error: 'Company not found' }, { status: 404 });

    const [
      settingsRes,
      workspacesRes,
      membersRes,
      subsRes,
      waRes,
      payRes,
      bookingsCount,
      ordersCount,
      invoicesCount,
      backupsRes,
      auditRes,
      usersRes,
      plansRes,
      payIntentsRes,
    ] = await Promise.all([
      admin.from('tenant_settings').select('*').eq('tenant_id', id).maybeSingle(),
      admin.from('workspaces').select('*').eq('tenant_id', id),
      admin.from('tenant_memberships').select('id, user_id, role, is_active, created_at').eq('tenant_id', id),
      admin.from('subscriptions').select('id, plan_id, status, billing_interval, current_period_end, created_at').eq('tenant_id', id).order('created_at', { ascending: false }),
      admin.from('wa_connections').select('id, waba_id, phone_number_id, display_phone_number, status, is_coexistence').eq('tenant_id', id),
      admin.from('payment_provider_connections').select('id, provider, environment, display_label, is_active').eq('tenant_id', id),
      admin.from('bookings').select('id', { count: 'exact', head: true }).eq('tenant_id', id),
      admin.from('orders').select('id', { count: 'exact', head: true }).eq('tenant_id', id),
      admin.from('invoices').select('id', { count: 'exact', head: true }).eq('tenant_id', id),
      admin.from('tenant_backups').select('id, scope, backup_kind, status, record_count, size_bytes, sha256_checksum, created_at').eq('tenant_id', id).order('created_at', { ascending: false }).limit(20),
      admin.from('audit_logs').select('id, action, target_type, actor_user_id, metadata, created_at').eq('tenant_id', id).order('created_at', { ascending: false }).limit(25),
      admin.auth.admin.listUsers({ perPage: 200 }),
      admin.from('plans').select('id, name, code'),
      admin
        .from('platform_payment_intents')
        .select('id, provider, purpose, amount_minor, currency, status, offline_reference_note, payment_proof_path, rejection_reason, billing_interval, plan_id, is_activation_payment, created_at')
        .eq('tenant_id', id)
        .order('created_at', { ascending: false })
        .limit(25),
    ]);

    const emailMap = new Map((usersRes.data?.users ?? []).map((u) => [u.id, u.email ?? u.id]));
    const planMap = new Map((plansRes.data ?? []).map((p) => [p.id, p.name]));
    const members = (membersRes.data ?? []).map((m) => ({
      ...m,
      email: emailMap.get(m.user_id) ?? m.user_id,
    }));
    const subscriptions = (subsRes.data ?? []).map((s) => ({
      ...s,
      planName: planMap.get(s.plan_id) ?? s.plan_id,
    }));
    const paymentVerifications = await Promise.all(
      (payIntentsRes.data ?? []).map(async (p) => {
        let proofSignedUrl: string | null = null;
        if (p.payment_proof_path) {
          const { data: signed } = await admin.storage.from('payment-media').createSignedUrl(p.payment_proof_path, 600);
          proofSignedUrl = signed?.signedUrl ?? null;
        }
        return {
          ...p,
          planName: p.plan_id ? (planMap.get(p.plan_id) ?? null) : null,
          proofSignedUrl,
        };
      })
    );

    return NextResponse.json({
      data: {
        tenant,
        settings: settingsRes.data ?? null,
        workspaces: workspacesRes.data ?? [],
        members,
        subscriptions,
        paymentVerifications,
        waConnections: waRes.data ?? [],
        paymentConnections: payRes.data ?? [],
        counts: {
          bookings: bookingsCount.count ?? 0,
          orders: ordersCount.count ?? 0,
          invoices: invoicesCount.count ?? 0,
        },
        backups: backupsRes.data ?? [],
        recentAudit: auditRes.data ?? [],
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
      return NextResponse.json({ error: 'Invalid company id' }, { status: 400 });
    }
    const parsed = UpdateTenantSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid company update payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.slug !== undefined) patch.slug = parsed.data.slug;
    if (parsed.data.status !== undefined) patch.status = parsed.data.status;
    if (parsed.data.isAgency !== undefined) patch.is_agency = parsed.data.isAgency;
    if (parsed.data.demoMode !== undefined) patch.demo_mode = parsed.data.demoMode;
    if (parsed.data.suspendedReason !== undefined) patch.suspended_reason = parsed.data.suspendedReason;
    if (parsed.data.expiresAt !== undefined) patch.expires_at = parsed.data.expiresAt;

    const admin = createServiceClient();
    const { data: updated, error } = await admin
      .from('tenants')
      .update(patch)
      .eq('id', id)
      .select('id, name, slug, status, is_agency, demo_mode, suspended_reason, expires_at, updated_at')
      .maybeSingle();

    if (error) {
      if (error.code === '23505') return NextResponse.json({ error: 'Slug already in use' }, { status: 409 });
      return NextResponse.json({ error: 'Could not update company' }, { status: 500 });
    }
    if (!updated) return NextResponse.json({ error: 'Company not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: updated.id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tenant.updated',
      target_type: 'tenant',
      target_id: updated.id,
      metadata: parsed.data,
    });

    return NextResponse.json({ ok: true, data: updated });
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
      return NextResponse.json({ error: 'Invalid company id' }, { status: 400 });
    }
    const parsed = DeleteTenantSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Explicit confirmSlug is required to delete a company.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: tenant } = await admin.from('tenants').select('id, slug, name').eq('id', id).maybeSingle();
    if (!tenant) return NextResponse.json({ error: 'Company not found' }, { status: 404 });
    if (tenant.slug !== parsed.data.confirmSlug) {
      return NextResponse.json({ error: `Confirmation slug mismatch. Type "${tenant.slug}" to confirm deletion.` }, { status: 409 });
    }

    let finalBackupId: string | null = null;
    if (parsed.data.createFinalBackup) {
      try {
        const snap = await generateAndStoreBackup({
          admin,
          scope: 'tenant',
          tenantId: tenant.id,
          backupKind: 'manual',
          actorUserId: operator.userId,
        });
        finalBackupId = snap.backupId;
      } catch {
        // Proceed only if backup fails? Fail closed so we never destroy data without safety backup!
        return NextResponse.json({ error: 'Safety backup failed — deletion aborted.' }, { status: 500 });
      }
    }

    const { error: delErr } = await admin.from('tenants').delete().eq('id', tenant.id);
    if (delErr) return NextResponse.json({ error: 'Could not delete company' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tenant.deleted',
      target_type: 'tenant',
      target_id: tenant.id,
      metadata: { slug: tenant.slug, name: tenant.name, final_backup_id: finalBackupId },
    });

    return NextResponse.json({ ok: true, deletedId: tenant.id, finalBackupId });
  } catch (err) {
    return toErrorResponse(err);
  }
}
