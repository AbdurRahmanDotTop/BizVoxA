import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { encrypt } from '@/lib/whatsapp/encryption';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
import { validateStripeKeyPrefix } from '@/lib/payments/stripe';
import { maskAccountNumber } from '@/lib/payments/offline-methods';
import { parsePayGlocalCreds, validateGatewayConfiguration } from '@/lib/payments/checkout-engine';
import { normalizePemKey } from '@/lib/payments/payglocal';
import type { PaymentProvider } from '@/lib/payments/adapter';

const ProviderEnum = z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]);

const CreateTenantGatewaySchema = z.object({
  provider: ProviderEnum,
  environment: z.enum(['sandbox', 'live']).default('sandbox'),
  displayLabel: z.string().trim().min(2).max(120),
  keyId: z.string().trim().max(512).default(''),
  keySecret: z.string().trim().max(16384).default(''),
  webhookSecret: z.string().trim().max(1024).default(''),
  publicConfig: z.record(z.string(), z.unknown()).default({}),
});

const PatchTenantGatewaySchema = z.object({
  id: z.string().uuid(),
  displayLabel: z.string().trim().min(2).max(120).optional(),
  environment: z.enum(['sandbox', 'live']).optional(),
  isActive: z.boolean().optional(),
  keyId: z.string().trim().max(512).optional(),
  keySecret: z.string().trim().max(16384).optional(),
  webhookSecret: z.string().trim().max(1024).optional(),
  publicConfig: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Tenant-owned Payment Gateway CRUD (System B — strictly isolated per `ctx.tenantId`).
 * NEVER touches `platform_payment_provider_connections` and NEVER returns secret ciphertexts.
 */
export async function GET() {
  try {
    const ctx = await requirePermission('payments:read');
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('payment_provider_connections')
      .select('id, tenant_id, provider, environment, display_label, public_config, webhook_url_hint, is_active, health_status, diagnostics_json, last_tested_at, last_error, created_at, updated_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: 'Could not load tenant payment gateways' }, { status: 500 });
    }
    return NextResponse.json({ data: data ?? [], registry: GATEWAY_REGISTRY });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const parsed = CreateTenantGatewaySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid payment gateway payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    if (
      parsed.data.provider === 'stripe' &&
      parsed.data.keySecret &&
      !validateStripeKeyPrefix(parsed.data.keySecret, parsed.data.environment)
    ) {
      return NextResponse.json(
        {
          error: `Stripe ${parsed.data.environment} secret key must start with ${
            parsed.data.environment === 'sandbox' ? 'sk_test_' : 'sk_live_'
          }.`,
        },
        { status: 400 }
      );
    }

    const providerKey = parsed.data.provider as PaymentProvider;
    const normalizedSecret =
      providerKey === 'payglocal' ? normalizePemKey(parsed.data.keySecret) : parsed.data.keySecret;
    const safePublicConfig = { ...parsed.data.publicConfig };
    if (providerKey === 'bank_transfer') {
      const acctRaw =
        typeof safePublicConfig.accountNumber === 'string' && safePublicConfig.accountNumber.trim()
          ? safePublicConfig.accountNumber.trim()
          : parsed.data.keyId;
      if (acctRaw) safePublicConfig.accountMasked = maskAccountNumber(acctRaw);
    }
    if (providerKey === 'payglocal') {
      if (typeof safePublicConfig.payglocalPublicKeyPem === 'string') {
        safePublicConfig.payglocalPublicKeyPem = normalizePemKey(safePublicConfig.payglocalPublicKeyPem);
      }
      if (typeof safePublicConfig.webhookPublicKeyPem === 'string') {
        safePublicConfig.webhookPublicKeyPem = normalizePemKey(safePublicConfig.webhookPublicKeyPem);
      }
      if (typeof safePublicConfig.defaultCountry === 'string' && safePublicConfig.defaultCountry.trim()) {
        safePublicConfig.defaultCountry = safePublicConfig.defaultCountry.trim().toUpperCase();
      }
      const pg = parsePayGlocalCreds({
        rawKeyId: parsed.data.keyId,
        rawSecret: normalizedSecret,
        webhookSecret: parsed.data.webhookSecret,
        publicConfig: safePublicConfig,
        environment: parsed.data.environment,
      });
      if (pg.merchantId) safePublicConfig.merchantId = pg.merchantId;
      if (pg.keyId) safePublicConfig.keyId = pg.keyId;
      safePublicConfig.encryptionMode = pg.encryptionMode;
      safePublicConfig.webhookMode = pg.webhookMode;
    }

    const validation = validateGatewayConfiguration({
      provider: providerKey,
      environment: parsed.data.environment,
      keyId: parsed.data.keyId,
      keySecret: normalizedSecret,
      webhookSecret: parsed.data.webhookSecret,
      publicConfig: safePublicConfig,
    });
    const healthStatus = validation.valid
      ? GATEWAY_REGISTRY[providerKey].isOffline
        ? 'operational'
        : 'configured'
      : 'configuration_invalid';
    const webhookConfigured = Boolean(
      parsed.data.webhookSecret.trim() ||
        (providerKey === 'payglocal' &&
          typeof safePublicConfig.webhookPublicKeyPem === 'string' &&
          safePublicConfig.webhookPublicKeyPem.trim())
    );
    const startActive = validation.valid || GATEWAY_REGISTRY[providerKey].isOffline;

    const admin = createServiceClient();
    const { data: created, error } = await admin
      .from('payment_provider_connections')
      .insert({
        tenant_id: ctx.tenantId,
        provider: providerKey,
        environment: parsed.data.environment,
        display_label: parsed.data.displayLabel,
        key_id_enc: parsed.data.keyId ? encrypt(parsed.data.keyId) : '',
        key_secret_enc: normalizedSecret ? encrypt(normalizedSecret) : '',
        webhook_secret_enc: parsed.data.webhookSecret ? encrypt(parsed.data.webhookSecret) : '',
        key_version: 1,
        public_config: safePublicConfig,
        is_active: startActive,
        health_status: healthStatus,
        last_error: validation.valid ? null : validation.issues.join(' '),
        diagnostics_json: {
          issues: validation.issues,
          warnings: validation.warnings,
          webhookConfigured,
        },
      })
      .select('id, tenant_id, provider, environment, display_label, public_config, is_active, health_status, diagnostics_json, last_error, created_at')
      .single();

    if (error || !created) {
      return NextResponse.json({ error: 'Could not save payment gateway' }, { status: 500 });
    }

    const webhookUrlHint = GATEWAY_REGISTRY[created.provider as keyof typeof GATEWAY_REGISTRY]?.requiresWebhook
      ? `/api/webhooks/payments/${created.provider}/${created.id}`
      : null;

    if (webhookUrlHint) {
      await admin
        .from('payment_provider_connections')
        .update({ webhook_url_hint: webhookUrlHint })
        .eq('id', created.id)
        .eq('tenant_id', ctx.tenantId);
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'tenant_gateway.created',
      target_type: 'payment_provider_connection',
      target_id: created.id,
      metadata: { provider: created.provider, environment: created.environment },
    });

    return NextResponse.json({ ok: true, data: { ...created, webhook_url_hint: webhookUrlHint } }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const parsed = PatchTenantGatewaySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid gateway update payload' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: existing } = await admin
      .from('payment_provider_connections')
      .select('id, provider, environment, key_id_enc, key_secret_enc, webhook_secret_enc, public_config')
      .eq('id', parsed.data.id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: 'Payment gateway not found' }, { status: 404 });
    }

    const providerKey = existing.provider as PaymentProvider;
    const nextEnv = (parsed.data.environment ?? existing.environment) as 'sandbox' | 'live';
    if (
      providerKey === 'stripe' &&
      parsed.data.keySecret &&
      !validateStripeKeyPrefix(parsed.data.keySecret, nextEnv)
    ) {
      return NextResponse.json(
        { error: `Stripe ${nextEnv} secret key must start with ${nextEnv === 'sandbox' ? 'sk_test_' : 'sk_live_'}.` },
        { status: 400 }
      );
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.displayLabel !== undefined) patch.display_label = parsed.data.displayLabel;
    if (parsed.data.environment !== undefined) patch.environment = parsed.data.environment;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
    const nextCfg = parsed.data.publicConfig !== undefined
      ? { ...parsed.data.publicConfig }
      : { ...((existing.public_config ?? {}) as Record<string, unknown>) };
    if (parsed.data.publicConfig !== undefined) {
      if (providerKey === 'payglocal') {
        if (typeof nextCfg.payglocalPublicKeyPem === 'string') {
          nextCfg.payglocalPublicKeyPem = normalizePemKey(nextCfg.payglocalPublicKeyPem);
        }
        if (typeof nextCfg.webhookPublicKeyPem === 'string') {
          nextCfg.webhookPublicKeyPem = normalizePemKey(nextCfg.webhookPublicKeyPem);
        }
        if (typeof nextCfg.defaultCountry === 'string' && nextCfg.defaultCountry.trim()) {
          nextCfg.defaultCountry = nextCfg.defaultCountry.trim().toUpperCase();
        }
      }
      patch.public_config = nextCfg;
    }
    const nextKeySecretRaw =
      parsed.data.keySecret
        ? providerKey === 'payglocal'
          ? normalizePemKey(parsed.data.keySecret)
          : parsed.data.keySecret
        : undefined;
    if (providerKey === 'bank_transfer') {
      const acctRaw =
        typeof nextCfg.accountNumber === 'string' && nextCfg.accountNumber.trim()
          ? nextCfg.accountNumber.trim()
          : parsed.data.keyId;
      if (acctRaw) nextCfg.accountMasked = maskAccountNumber(acctRaw);
      patch.public_config = nextCfg;
    }
    if (parsed.data.keyId) patch.key_id_enc = encrypt(parsed.data.keyId);
    if (nextKeySecretRaw) patch.key_secret_enc = encrypt(nextKeySecretRaw);
    if (parsed.data.webhookSecret) patch.webhook_secret_enc = encrypt(parsed.data.webhookSecret);

    if (
      parsed.data.keyId ||
      nextKeySecretRaw ||
      parsed.data.webhookSecret ||
      parsed.data.environment ||
      parsed.data.publicConfig ||
      parsed.data.isActive === true
    ) {
      const { decrypt } = await import('@/lib/whatsapp/encryption');
      const effKeyId = parsed.data.keyId ?? (existing.key_id_enc ? decrypt(existing.key_id_enc) : '');
      const effKeySec = nextKeySecretRaw ?? (existing.key_secret_enc ? decrypt(existing.key_secret_enc) : '');
      const effWh = parsed.data.webhookSecret ?? (existing.webhook_secret_enc ? decrypt(existing.webhook_secret_enc) : '');
      if (providerKey === 'payglocal') {
        const pg = parsePayGlocalCreds({
          rawKeyId: effKeyId,
          rawSecret: effKeySec,
          webhookSecret: effWh,
          publicConfig: nextCfg,
          environment: nextEnv,
        });
        if (pg.merchantId) nextCfg.merchantId = pg.merchantId;
        if (pg.keyId) nextCfg.keyId = pg.keyId;
        nextCfg.encryptionMode = pg.encryptionMode;
        nextCfg.webhookMode = pg.webhookMode;
        patch.public_config = nextCfg;
      }
      const v = validateGatewayConfiguration({
        provider: providerKey,
        environment: nextEnv,
        keyId: effKeyId,
        keySecret: effKeySec,
        webhookSecret: effWh,
        publicConfig: nextCfg,
      });
      if (parsed.data.isActive === true && !v.valid && !GATEWAY_REGISTRY[providerKey].isOffline) {
        return NextResponse.json(
          {
            error: `Cannot enable ${GATEWAY_REGISTRY[providerKey].name}: ${v.issues.join(' ')}`,
            issues: v.issues,
          },
          { status: 422 }
        );
      }
      if (parsed.data.keyId || nextKeySecretRaw || parsed.data.webhookSecret || parsed.data.environment || parsed.data.publicConfig) {
        patch.health_status = v.valid
          ? GATEWAY_REGISTRY[providerKey].isOffline
            ? 'operational'
            : 'configured'
          : 'configuration_invalid';
        patch.last_error = v.valid ? null : v.issues.join(' ');
        patch.diagnostics_json = {
          issues: v.issues,
          warnings: v.warnings,
          webhookConfigured: Boolean(
            effWh.trim() ||
              (providerKey === 'payglocal' &&
                typeof nextCfg.webhookPublicKeyPem === 'string' &&
                nextCfg.webhookPublicKeyPem.trim())
          ),
        };
      }
    }

    const { data, error } = await admin
      .from('payment_provider_connections')
      .update(patch)
      .eq('id', parsed.data.id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, tenant_id, provider, environment, display_label, public_config, webhook_url_hint, is_active, health_status, diagnostics_json, last_tested_at, last_error, created_at, updated_at')
      .maybeSingle();

    if (error || !data) {
      return NextResponse.json({ error: 'Could not update payment gateway' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'tenant_gateway.updated',
      target_type: 'payment_provider_connection',
      target_id: data.id,
      metadata: {
        is_active: data.is_active,
        environment: data.environment,
        rotated_keys: Boolean(parsed.data.keySecret || parsed.data.webhookSecret),
      },
    });

    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid gateway id' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: deleted } = await admin
      .from('payment_provider_connections')
      .delete()
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, provider')
      .maybeSingle();

    if (!deleted) {
      return NextResponse.json({ error: 'Payment gateway not found' }, { status: 404 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'tenant_gateway.deleted',
      target_type: 'payment_provider_connection',
      target_id: deleted.id,
      metadata: { provider: deleted.provider },
    });

    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
