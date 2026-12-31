import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { encrypt } from '@/lib/whatsapp/encryption';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
import { validateStripeKeyPrefix } from '@/lib/payments/stripe';
import { maskAccountNumber } from '@/lib/payments/offline-methods';

const ProviderEnum = z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]);

const CreatePlatformGatewaySchema = z.object({
  provider: ProviderEnum,
  environment: z.enum(['sandbox', 'live']).default('sandbox'),
  displayLabel: z.string().trim().min(2).max(120),
  keyId: z.string().trim().max(512).default(''),
  keySecret: z.string().trim().max(1024).default(''),
  webhookSecret: z.string().trim().max(1024).default(''),
  publicConfig: z.record(z.string(), z.unknown()).default({}),
  isDefault: z.boolean().default(false),
});

const PatchPlatformGatewaySchema = z.object({
  id: z.string().uuid(),
  displayLabel: z.string().trim().min(2).max(120).optional(),
  environment: z.enum(['sandbox', 'live']).optional(),
  isActive: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  keyId: z.string().trim().max(512).optional(),
  keySecret: z.string().trim().max(1024).optional(),
  webhookSecret: z.string().trim().max(1024).optional(),
  publicConfig: z.record(z.string(), z.unknown()).optional(),
});

/** Lists Platform-owned gateways (STRICTLY non-secret metadata only!). */
export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('platform_payment_provider_connections')
      .select('id, provider, environment, display_label, public_config, webhook_url_hint, is_active, is_default, last_tested_at, last_error, created_at, updated_at')
      .order('created_at', { ascending: false });

    if (error) return NextResponse.json({ error: 'Could not load platform gateways' }, { status: 500 });
    return NextResponse.json({ data: data ?? [], registry: GATEWAY_REGISTRY });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreatePlatformGatewaySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid platform gateway payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    if (parsed.data.provider === 'stripe' && parsed.data.keySecret && !validateStripeKeyPrefix(parsed.data.keySecret, parsed.data.environment)) {
      return NextResponse.json(
        { error: `Stripe ${parsed.data.environment} secret key must start with ${parsed.data.environment === 'sandbox' ? 'sk_test_' : 'sk_live_'}.` },
        { status: 400 }
      );
    }

    const safePublicConfig = { ...parsed.data.publicConfig };
    if (parsed.data.provider === 'bank_transfer') {
      const acctRaw = typeof safePublicConfig.accountNumber === 'string' && safePublicConfig.accountNumber.trim()
        ? safePublicConfig.accountNumber.trim()
        : parsed.data.keyId;
      if (acctRaw) {
        safePublicConfig.accountMasked = maskAccountNumber(acctRaw);
      }
    }

    const admin = createServiceClient();
    if (parsed.data.isDefault) {
      await admin.from('platform_payment_provider_connections').update({ is_default: false }).eq('is_default', true);
    }

    const { data: created, error } = await admin
      .from('platform_payment_provider_connections')
      .insert({
        provider: parsed.data.provider,
        environment: parsed.data.environment,
        display_label: parsed.data.displayLabel,
        key_id_enc: parsed.data.keyId ? encrypt(parsed.data.keyId) : '',
        key_secret_enc: parsed.data.keySecret ? encrypt(parsed.data.keySecret) : '',
        webhook_secret_enc: parsed.data.webhookSecret ? encrypt(parsed.data.webhookSecret) : '',
        key_version: 1,
        public_config: safePublicConfig,
        is_active: true,
        is_default: parsed.data.isDefault,
      })
      .select('id, provider, environment, display_label, public_config, is_active, is_default, created_at')
      .single();

    if (error || !created) return NextResponse.json({ error: 'Could not save platform gateway' }, { status: 500 });

    const webhookUrlHint = GATEWAY_REGISTRY[created.provider as keyof typeof GATEWAY_REGISTRY]?.requiresWebhook
      ? `/api/webhooks/platform-payments/${created.provider}/${created.id}`
      : null;
    if (webhookUrlHint) {
      await admin.from('platform_payment_provider_connections').update({ webhook_url_hint: webhookUrlHint }).eq('id', created.id);
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_gateway.created',
      target_type: 'platform_payment_provider_connection',
      target_id: created.id,
      metadata: { provider: created.provider, environment: created.environment, is_default: created.is_default },
    });

    return NextResponse.json({ ok: true, data: { ...created, webhook_url_hint: webhookUrlHint } }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = PatchPlatformGatewaySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid gateway update payload' }, { status: 400 });

    const admin = createServiceClient();
    if (parsed.data.isDefault) {
      await admin.from('platform_payment_provider_connections').update({ is_default: false }).eq('is_default', true);
    }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.displayLabel !== undefined) patch.display_label = parsed.data.displayLabel;
    if (parsed.data.environment !== undefined) patch.environment = parsed.data.environment;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
    if (parsed.data.isDefault !== undefined) patch.is_default = parsed.data.isDefault;
    if (parsed.data.publicConfig !== undefined) {
      const nextCfg = { ...parsed.data.publicConfig };
      if (typeof nextCfg.accountNumber === 'string' && nextCfg.accountNumber.trim()) {
        nextCfg.accountMasked = maskAccountNumber(nextCfg.accountNumber.trim());
      }
      patch.public_config = nextCfg;
    }
    if (parsed.data.keyId) patch.key_id_enc = encrypt(parsed.data.keyId);
    if (parsed.data.keySecret) patch.key_secret_enc = encrypt(parsed.data.keySecret);
    if (parsed.data.webhookSecret) patch.webhook_secret_enc = encrypt(parsed.data.webhookSecret);

    const { data, error } = await admin
      .from('platform_payment_provider_connections')
      .update(patch)
      .eq('id', parsed.data.id)
      .select('id, provider, environment, display_label, is_active, is_default, updated_at')
      .maybeSingle();

    if (error || !data) return NextResponse.json({ error: 'Platform gateway not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_gateway.updated',
      target_type: 'platform_payment_provider_connection',
      target_id: data.id,
      metadata: { is_active: data.is_active, is_default: data.is_default, environment: data.environment, rotated_keys: Boolean(parsed.data.keySecret || parsed.data.webhookSecret) },
    });

    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const admin = createServiceClient();
    await admin.from('platform_payment_provider_connections').delete().eq('id', id);
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_gateway.deleted',
      target_type: 'platform_payment_provider_connection',
      target_id: id,
    });
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
