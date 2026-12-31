import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { ALL_PAYMENT_PROVIDERS } from '@/lib/payments/registry';
import {
  activateTenantAfterVerifiedPayment,
  getTenantOwnerRecipient,
} from '@/lib/activation/gate';
import { sendLifecycleEmail } from '@/lib/email/templates';

const FeeRuleSchema = z.object({
  kind: z.literal('fee_rule'),
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,60}$/),
  name: z.string().trim().min(2).max(120),
  revenueStream: z.enum(['subscription', 'addon', 'setup_fee', 'commission', 'overage']),
  feeType: z.enum(['fixed_minor', 'percent_bps']),
  feeValue: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  isActive: z.boolean().default(false),
  notes: z.string().trim().max(400).default(''),
});

const PlatformChargeSchema = z.object({
  kind: z.literal('platform_invoice'),
  tenantId: z.string().uuid(),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]),
  purpose: z.enum(['subscription', 'addon', 'setup_fee', 'commission', 'custom']).default('subscription'),
  planId: z.string().uuid().optional(),
  billingInterval: z.enum(['monthly', 'quarterly', 'annual', 'custom']).default('monthly'),
  isActivationPayment: z.boolean().default(false),
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  offlineReferenceNote: z.string().trim().max(400).optional(),
});

const VerifyOfflinePlatformSchema = z.object({
  action: z.enum(['verify_offline', 'reject_offline', 'refund', 'edit']),
  intentId: z.string().uuid(),
  reason: z.string().trim().max(400).default(''),
  offlineReferenceNote: z.string().trim().max(400).optional(),
  rejectionReason: z.string().trim().max(400).optional(),
  amountMinor: z.number().int().positive().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  billingInterval: z.enum(['monthly', 'quarterly', 'annual', 'custom']).optional(),
  status: z.enum(['created', 'offline_awaiting_verification', 'offline_verified', 'paid', 'failed', 'refund_pending']).optional(),
});

export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('billing_operator');
    const q = (request.nextUrl.searchParams.get('q') ?? '').trim().toLowerCase();
    const statusFilter = (request.nextUrl.searchParams.get('status') ?? 'all').trim();
    const providerFilter = (request.nextUrl.searchParams.get('provider') ?? 'all').trim();
    const sort = (request.nextUrl.searchParams.get('sort') ?? 'newest').trim();
    const page = Math.max(1, Number(request.nextUrl.searchParams.get('page') ?? '1') || 1);
    const limit = Math.min(200, Math.max(1, Number(request.nextUrl.searchParams.get('limit') ?? '50') || 50));

    const admin = createServiceClient();

    const [intentsRes, invoicesRes, refundsRes, rulesRes, tenantsRes, plansRes, memsRes, usersRes, auditRes] =
      await Promise.all([
        admin.from('platform_payment_intents').select('*').order('created_at', { ascending: false }).limit(500),
        admin.from('platform_invoices').select('*').order('issued_at', { ascending: false }).limit(500),
        admin.from('platform_refunds').select('*').order('created_at', { ascending: false }).limit(200),
        admin.from('platform_fee_rules').select('*').order('revenue_stream').order('code'),
        admin.from('tenants').select('id, name, slug, email_verified, account_activation_status, payment_verification_status'),
        admin.from('plans').select('id, name, code'),
        admin.from('tenant_memberships').select('tenant_id, user_id, role').eq('role', 'owner').eq('is_active', true),
        admin.auth.admin.listUsers({ perPage: 500 }),
        admin
          .from('audit_logs')
          .select('id, target_id, action, actor_user_id, metadata, created_at')
          .eq('target_type', 'platform_payment_intent')
          .order('created_at', { ascending: false })
          .limit(300),
      ]);

    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const pMap = new Map((plansRes.data ?? []).map((p) => [p.id, p.name]));
    const invMap = new Map((invoicesRes.data ?? []).map((iv) => [iv.id, iv]));
    const uMap = new Map((usersRes.data?.users ?? []).map((u) => [u.id, { email: u.email ?? '', name: (u.user_metadata?.full_name as string | undefined) ?? '' }]));
    const ownerByTenant = new Map<string, { email: string; name: string }>();
    for (const m of memsRes.data ?? []) {
      const u = uMap.get(m.user_id);
      if (u && !ownerByTenant.has(m.tenant_id)) ownerByTenant.set(m.tenant_id, u);
    }

    const auditByIntent = new Map<string, Array<{ id: string; action: string; actorEmail: string; metadata: unknown; created_at: string }>>();
    for (const a of auditRes.data ?? []) {
      if (!a.target_id) continue;
      const list = auditByIntent.get(a.target_id) ?? [];
      list.push({
        id: a.id,
        action: a.action,
        actorEmail: a.actor_user_id ? (uMap.get(a.actor_user_id)?.email ?? a.actor_user_id) : 'system',
        metadata: a.metadata,
        created_at: a.created_at,
      });
      auditByIntent.set(a.target_id, list);
    }

    const allIntents = await Promise.all(
      (intentsRes.data ?? []).map(async (i) => {
        const tenant = tMap.get(i.tenant_id);
        const owner = ownerByTenant.get(i.tenant_id);
        const inv = i.platform_invoice_id ? invMap.get(i.platform_invoice_id) : undefined;
        let proofSignedUrl: string | null = null;
        if (i.payment_proof_path) {
          const { data: signed } = await admin.storage.from('payment-media').createSignedUrl(i.payment_proof_path, 600);
          proofSignedUrl = signed?.signedUrl ?? null;
        }
        return {
          ...i,
          tenantName: tenant?.name ?? i.tenant_id,
          tenantSlug: tenant?.slug ?? '',
          tenantActivationStatus: tenant?.account_activation_status ?? null,
          ownerEmail: owner?.email ?? '',
          ownerName: owner?.name ?? '',
          planName: i.plan_id ? (pMap.get(i.plan_id) ?? null) : null,
          submissionRef: inv?.invoice_number ?? i.idempotency_key,
          verifiedByEmail: i.verified_by ? (uMap.get(i.verified_by)?.email ?? i.verified_by) : null,
          proofSignedUrl,
          history: auditByIntent.get(i.id) ?? [],
        };
      })
    );

    const collectedByCurrency: Record<string, number> = {};
    for (const i of allIntents) {
      if (i.status === 'paid' || i.status === 'offline_verified') {
        collectedByCurrency[i.currency] = (collectedByCurrency[i.currency] ?? 0) + Number(i.amount_paid_minor || i.amount_minor);
      }
    }

    let filtered = allIntents.filter((i) => {
      if (statusFilter !== 'all' && i.status !== statusFilter) return false;
      if (providerFilter !== 'all' && i.provider !== providerFilter) return false;
      if (q) {
        const hay = `${i.tenantName} ${i.tenantSlug} ${i.ownerEmail} ${i.submissionRef} ${i.offline_reference_note ?? ''} ${i.planName ?? ''} ${i.provider}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sort === 'oldest') filtered = filtered.sort((a, b) => a.created_at.localeCompare(b.created_at));
    else if (sort === 'amount_desc') filtered = filtered.sort((a, b) => Number(b.amount_minor) - Number(a.amount_minor));
    else if (sort === 'amount_asc') filtered = filtered.sort((a, b) => Number(a.amount_minor) - Number(b.amount_minor));

    const totalFiltered = filtered.length;
    const pagedIntents = filtered.slice((page - 1) * limit, page * limit);
    const invoices = (invoicesRes.data ?? []).map((i) => ({ ...i, tenantName: tMap.get(i.tenant_id)?.name ?? i.tenant_id }));

    return NextResponse.json({
      collectedByCurrency,
      pendingCount: allIntents.filter((i) => i.status === 'offline_awaiting_verification').length,
      intentsTotal: totalFiltered,
      page,
      limit,
      intents: pagedIntents,
      invoices,
      refunds: refundsRes.data ?? [],
      feeRules: rulesRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const raw = await request.json().catch(() => null);
    const admin = createServiceClient();

    if (raw?.kind === 'fee_rule') {
      const parsed = FeeRuleSchema.safeParse(raw);
      if (!parsed.success) return NextResponse.json({ error: 'Invalid fee rule payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
      const { data, error } = await admin
        .from('platform_fee_rules')
        .upsert(
          {
            code: parsed.data.code,
            name: parsed.data.name,
            revenue_stream: parsed.data.revenueStream,
            fee_type: parsed.data.feeType,
            fee_value: parsed.data.feeValue,
            currency: parsed.data.currency,
            is_active: parsed.data.isActive,
            notes: parsed.data.notes,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'code' }
        )
        .select('*')
        .single();
      if (error || !data) return NextResponse.json({ error: 'Could not save fee rule' }, { status: 500 });
      await admin.from('audit_logs').insert({
        tenant_id: null,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: 'platform_fee_rule.saved',
        target_type: 'platform_fee_rule',
        target_id: data.id,
        metadata: { code: data.code, fee_type: data.fee_type, fee_value: data.fee_value, is_active: data.is_active },
      });
      return NextResponse.json({ ok: true, data }, { status: 201 });
    }

    const parsed = PlatformChargeSchema.safeParse(raw);
    if (!parsed.success) return NextResponse.json({ error: 'Invalid platform charge payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });

    const invNumber = `BVX-SUB-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const { data: inv, error: invErr } = await admin
      .from('platform_invoices')
      .insert({
        tenant_id: parsed.data.tenantId,
        invoice_number: invNumber,
        total_minor: parsed.data.amountMinor,
        currency: parsed.data.currency,
        status: 'open',
      })
      .select('*')
      .single();
    if (invErr || !inv) return NextResponse.json({ error: 'Could not create platform invoice' }, { status: 500 });

    const isOffline = ['bank_transfer', 'cash', 'upi_qr'].includes(parsed.data.provider);
    const { data: intent, error: intentErr } = await admin
      .from('platform_payment_intents')
      .insert({
        tenant_id: parsed.data.tenantId,
        platform_invoice_id: inv.id,
        provider: parsed.data.provider,
        purpose: parsed.data.purpose,
        plan_id: parsed.data.planId ?? null,
        billing_interval: parsed.data.billingInterval,
        is_activation_payment: parsed.data.isActivationPayment,
        amount_minor: parsed.data.amountMinor,
        currency: parsed.data.currency,
        status: isOffline ? 'offline_awaiting_verification' : 'created',
        idempotency_key: `plat-${inv.id}`,
        offline_reference_note: parsed.data.offlineReferenceNote ?? null,
      })
      .select('*')
      .single();
    if (intentErr || !intent) return NextResponse.json({ error: 'Could not create platform payment intent' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: parsed.data.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_payment.created',
      target_type: 'platform_payment_intent',
      target_id: intent.id,
      metadata: {
        invoice_number: invNumber,
        provider: parsed.data.provider,
        amount_minor: parsed.data.amountMinor,
        currency: parsed.data.currency,
      },
    });

    return NextResponse.json({ ok: true, invoice: inv, intent }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = VerifyOfflinePlatformSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid verification/update payload' }, { status: 400 });

    const admin = createServiceClient();
    const { data: intent } = await admin.from('platform_payment_intents').select('*').eq('id', parsed.data.intentId).maybeSingle();
    if (!intent) return NextResponse.json({ error: 'Platform payment record not found' }, { status: 404 });

    const nowIso = new Date().toISOString();
    if (parsed.data.action === 'edit') {
      const patch: Record<string, unknown> = { updated_at: nowIso };
      if (parsed.data.offlineReferenceNote !== undefined) patch.offline_reference_note = parsed.data.offlineReferenceNote;
      if (parsed.data.rejectionReason !== undefined) patch.rejection_reason = parsed.data.rejectionReason;
      if (parsed.data.amountMinor !== undefined) patch.amount_minor = parsed.data.amountMinor;
      if (parsed.data.currency !== undefined) patch.currency = parsed.data.currency;
      if (parsed.data.billingInterval !== undefined) patch.billing_interval = parsed.data.billingInterval;
      if (parsed.data.status !== undefined) patch.status = parsed.data.status;

      const { error } = await admin.from('platform_payment_intents').update(patch).eq('id', intent.id);
      if (error) return NextResponse.json({ error: 'Could not update payment record' }, { status: 500 });

      await admin.from('audit_logs').insert({
        tenant_id: intent.tenant_id,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: 'platform_payment.edited',
        target_type: 'platform_payment_intent',
        target_id: intent.id,
        metadata: { reason: parsed.data.reason || 'Admin edit', updated_fields: Object.keys(patch) },
      });
      return NextResponse.json({ ok: true });
    }

    if (parsed.data.reason.length < 3) {
      return NextResponse.json({ error: 'Verification remark / rejection reason (min 3 characters) is required.' }, { status: 400 });
    }

    if (parsed.data.action === 'verify_offline') {
      if (intent.status !== 'offline_awaiting_verification') {
        return NextResponse.json({ error: 'Only pending manual payments can be verified.' }, { status: 409 });
      }
      await admin.from('platform_payment_intents').update({
        status: 'offline_verified',
        amount_paid_minor: intent.amount_minor,
        offline_reference_note: intent.offline_reference_note
          ? `${intent.offline_reference_note} | Admin: ${parsed.data.reason}`
          : parsed.data.reason,
        rejection_reason: null,
        verified_by: operator.userId,
        verified_at: nowIso,
        updated_at: nowIso,
      }).eq('id', intent.id);
      if (intent.platform_invoice_id) {
        await admin.from('platform_invoices').update({ status: 'paid' }).eq('id', intent.platform_invoice_id);
        await admin.from('platform_payments').insert({
          platform_invoice_id: intent.platform_invoice_id,
          tenant_id: intent.tenant_id,
          amount_minor: intent.amount_minor,
          currency: intent.currency,
          provider_reference: parsed.data.reason,
        });
      }
      const amountLabel = `${intent.currency} ${(Number(intent.amount_minor) / 100).toFixed(2)}`;
      if (intent.is_activation_payment) {
        await activateTenantAfterVerifiedPayment({
          tenantId: intent.tenant_id,
          planId: intent.plan_id,
          billingInterval: intent.billing_interval ?? 'monthly',
          actorUserId: operator.userId,
          source: 'admin_manual_approval',
          referenceNote: parsed.data.reason,
          amountLabel,
        });
      } else if (intent.purpose === 'subscription' && intent.plan_id) {
        await activateTenantAfterVerifiedPayment({
          tenantId: intent.tenant_id,
          planId: intent.plan_id,
          billingInterval: intent.billing_interval ?? 'monthly',
          actorUserId: operator.userId,
          source: 'admin_manual_approval',
          referenceNote: parsed.data.reason,
          isUpgrade: true,
          amountLabel,
        });
      } else {
        const owner = await getTenantOwnerRecipient(intent.tenant_id);
        if (owner) {
          await sendLifecycleEmail('payment_approved', owner, {
            amountLabel,
            referenceId: parsed.data.reason,
          }).catch(() => null);
        }
      }
    } else if (parsed.data.action === 'reject_offline') {
      await admin.from('platform_payment_intents').update({
        status: 'failed',
        rejection_reason: parsed.data.reason,
        verified_by: operator.userId,
        verified_at: nowIso,
        updated_at: nowIso,
      }).eq('id', intent.id);
      if (intent.is_activation_payment) {
        await admin.from('tenants').update({
          payment_verification_status: 'rejected',
          account_activation_status: 'rejected',
          activation_rejection_reason: parsed.data.reason,
          updated_at: nowIso,
        }).eq('id', intent.tenant_id);
      }
      const owner = await getTenantOwnerRecipient(intent.tenant_id);
      if (owner) {
        const [{ data: tRow }, { data: pRow }] = await Promise.all([
          admin.from('tenants').select('name').eq('id', intent.tenant_id).maybeSingle(),
          intent.plan_id ? admin.from('plans').select('name').eq('id', intent.plan_id).maybeSingle() : Promise.resolve({ data: null }),
        ]);
        await sendLifecycleEmail('payment_rejected', owner, {
          companyName: tRow?.name,
          planName: pRow?.name,
          referenceId: intent.offline_reference_note ?? undefined,
          rejectionReason: parsed.data.reason,
        }).catch(() => null);
      }
    } else {
      await admin.from('platform_refunds').insert({
        intent_id: intent.id,
        tenant_id: intent.tenant_id,
        amount_minor: intent.amount_paid_minor || intent.amount_minor,
        currency: intent.currency,
        reason: parsed.data.reason,
        status: 'pending',
        requested_by: operator.userId,
      });
      await admin.from('platform_payment_intents').update({ status: 'refund_pending', updated_at: nowIso }).eq('id', intent.id);
    }

    await admin.from('audit_logs').insert({
      tenant_id: intent.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: `platform_payment.${parsed.data.action}`,
      target_type: 'platform_payment_intent',
      target_id: intent.id,
      metadata: { reason: parsed.data.reason },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const feeRuleId = (request.nextUrl.searchParams.get('feeRuleId') ?? '').trim();
    const admin = createServiceClient();

    if (feeRuleId) {
      if (!z.string().uuid().safeParse(feeRuleId).success) {
        return NextResponse.json({ error: 'Invalid fee rule id' }, { status: 400 });
      }
      const { data: rule } = await admin.from('platform_fee_rules').select('id, code, name').eq('id', feeRuleId).maybeSingle();
      if (!rule) return NextResponse.json({ error: 'Fee rule not found' }, { status: 404 });
      const { error } = await admin.from('platform_fee_rules').delete().eq('id', feeRuleId);
      if (error) return NextResponse.json({ error: 'Could not delete fee rule' }, { status: 500 });

      await admin.from('audit_logs').insert({
        tenant_id: null,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: 'platform_fee_rule.deleted',
        target_type: 'platform_fee_rule',
        target_id: rule.id,
        metadata: { code: rule.code, name: rule.name },
      });
      return NextResponse.json({ ok: true, deletedFeeRuleId: rule.id });
    }

    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    const force = request.nextUrl.searchParams.get('force') === 'true';
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid payment record id' }, { status: 400 });
    }

    const { data: intent } = await admin.from('platform_payment_intents').select('*').eq('id', id).maybeSingle();
    if (!intent) return NextResponse.json({ error: 'Payment record not found' }, { status: 404 });

    if ((intent.status === 'paid' || intent.status === 'offline_verified') && !force) {
      return NextResponse.json(
        { error: 'Verified/paid revenue records cannot be deleted without explicit force confirmation.' },
        { status: 409 }
      );
    }

    // Delete proof file ONLY if no other payment record references the same path
    if (intent.payment_proof_path) {
      const { count } = await admin
        .from('platform_payment_intents')
        .select('id', { count: 'exact', head: true })
        .eq('payment_proof_path', intent.payment_proof_path)
        .neq('id', id);
      if ((count ?? 0) === 0) {
        await admin.storage.from('payment-media').remove([intent.payment_proof_path]).catch(() => null);
      }
    }

    await admin.from('platform_payment_intents').delete().eq('id', id);

    await admin.from('audit_logs').insert({
      tenant_id: intent.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_payment.deleted',
      target_type: 'platform_payment_intent',
      target_id: id,
      metadata: {
        provider: intent.provider,
        status: intent.status,
        amount_minor: intent.amount_minor,
        currency: intent.currency,
        forced: force,
      },
    });

    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
