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
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  offlineReferenceNote: z.string().trim().max(400).optional(),
});

const VerifyOfflinePlatformSchema = z.object({
  action: z.enum(['verify_offline', 'reject_offline', 'refund']),
  intentId: z.string().uuid(),
  reason: z.string().trim().min(3).max(400),
});

export async function GET() {
  try {
    await requirePlatformRole('billing_operator');
    const admin = createServiceClient();

    const [intentsRes, invoicesRes, refundsRes, rulesRes, tenantsRes] = await Promise.all([
      admin.from('platform_payment_intents').select('*').order('created_at', { ascending: false }).limit(200),
      admin.from('platform_invoices').select('*').order('issued_at', { ascending: false }).limit(200),
      admin.from('platform_refunds').select('*').order('created_at', { ascending: false }).limit(100),
      admin.from('platform_fee_rules').select('*').order('revenue_stream').order('code'),
      admin.from('tenants').select('id, name, slug'),
    ]);

    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const intents = (intentsRes.data ?? []).map((i) => ({ ...i, tenantName: tMap.get(i.tenant_id)?.name ?? i.tenant_id }));
    const invoices = (invoicesRes.data ?? []).map((i) => ({ ...i, tenantName: tMap.get(i.tenant_id)?.name ?? i.tenant_id }));

    const collectedByCurrency: Record<string, number> = {};
    for (const i of intents) {
      if (i.status === 'paid' || i.status === 'offline_verified') {
        collectedByCurrency[i.currency] = (collectedByCurrency[i.currency] ?? 0) + Number(i.amount_paid_minor || i.amount_minor);
      }
    }

    return NextResponse.json({
      collectedByCurrency,
      intents,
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

    const invNumber = `BVX-SAAS-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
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

    const isOffline = parsed.data.provider === 'bank_transfer' || parsed.data.provider === 'cash';
    const { data: intent, error: intentErr } = await admin
      .from('platform_payment_intents')
      .insert({
        tenant_id: parsed.data.tenantId,
        platform_invoice_id: inv.id,
        provider: parsed.data.provider,
        purpose: parsed.data.purpose,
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
      action: 'platform_invoice.created',
      target_type: 'platform_invoice',
      target_id: inv.id,
      metadata: { provider: parsed.data.provider, amount_minor: parsed.data.amountMinor, currency: parsed.data.currency },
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
    if (!parsed.success) return NextResponse.json({ error: 'Invalid verification/refund payload' }, { status: 400 });

    const admin = createServiceClient();
    const { data: intent } = await admin.from('platform_payment_intents').select('*').eq('id', parsed.data.intentId).maybeSingle();
    if (!intent) return NextResponse.json({ error: 'Platform payment intent not found' }, { status: 404 });

    const nowIso = new Date().toISOString();
    if (parsed.data.action === 'verify_offline') {
      if (intent.status !== 'offline_awaiting_verification') {
        return NextResponse.json({ error: 'Only pending offline payments can be verified.' }, { status: 409 });
      }
      await admin.from('platform_payment_intents').update({
        status: 'offline_verified',
        amount_paid_minor: intent.amount_minor,
        offline_reference_note: parsed.data.reason,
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
        offline_reference_note: parsed.data.reason,
        rejection_reason: parsed.data.reason,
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
