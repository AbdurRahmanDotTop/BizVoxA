import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { encrypt } from '@/lib/whatsapp/encryption';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
import { validateStripeKeyPrefix } from '@/lib/payments/stripe';
import { maskAccountNumber } from '@/lib/payments/offline-methods';
import { parsePayGlocalCreds, validateGatewayConfiguration } from '@/lib/payments/checkout-engine';
import { normalizePemKey } from '@/lib/payments/payglocal';
import type { PaymentProvider } from '@/lib/payments/adapter';

const ProviderEnum = z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]);

const CreatePlatformGatewaySchema = z.object({
  provider: ProviderEnum,
  environment: z.enum(['sandbox', 'live']).default('sandbox'),
  displayLabel: z.string().trim().min(2).max(120),
  keyId: z.string().trim().max(512).default(''),
  keySecret: z.string().trim().max(16384).default(''),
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
  keySecret: z.string().trim().max(16384).optional(),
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
      .select('id, provider, environment, display_label, public_config, webhook_url_hint, is_active, is_default, health_status, diagnostics_json, last_tested_at, last_error, created_at, updated_at')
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

    const providerKey = parsed.data.provider as PaymentProvider;
    const normalizedSecret =
      providerKey === 'payglocal' ? normalizePemKey(parsed.data.keySecret) : parsed.data.keySecret;

    if (providerKey === 'stripe' && normalizedSecret && !validateStripeKeyPrefix(normalizedSecret, parsed.data.environment)) {
      return NextResponse.json(
        { error: `Stripe ${parsed.data.environment} secret key must start with ${parsed.data.environment === 'sandbox' ? 'sk_test_' : 'sk_live_'}.` },
        { status: 400 }
      );
    }

    const safePublicConfig = { ...parsed.data.publicConfig };
    if (providerKey === 'bank_transfer') {
      const acctRaw = typeof safePublicConfig.accountNumber === 'string' && safePublicConfig.accountNumber.trim()
        ? safePublicConfig.accountNumber.trim()
        : parsed.data.keyId;
      if (acctRaw) {
        safePublicConfig.accountMasked = maskAccountNumber(acctRaw);
      }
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
    // Safety gate: never auto-enable an invalid online gateway onto checkout.
    const startActive = validation.valid || GATEWAY_REGISTRY[providerKey].isOffline;

    const admin = createServiceClient();
    if (parsed.data.isDefault && startActive) {
      await admin.from('platform_payment_provider_connections').update({ is_default: false }).eq('is_default', true);
    }

    const { data: created, error } = await admin
      .from('platform_payment_provider_connections')
      .insert({
        provider: providerKey,
        environment: parsed.data.environment,
        display_label: parsed.data.displayLabel,
        key_id_enc: parsed.data.keyId ? encrypt(parsed.data.keyId) : '',
        key_secret_enc: normalizedSecret ? encrypt(normalizedSecret) : '',
        webhook_secret_enc: parsed.data.webhookSecret ? encrypt(parsed.data.webhookSecret) : '',
        key_version: 1,
        public_config: safePublicConfig,
        is_active: startActive,
        is_default: startActive ? parsed.data.isDefault : false,
        health_status: healthStatus,
        last_error: validation.valid ? null : validation.issues.join(' '),
        diagnostics_json: {
          issues: validation.issues,
          warnings: validation.warnings,
          webhookConfigured,
        },
      })
      .select('id, provider, environment, display_label, public_config, is_active, is_default, health_status, diagnostics_json, last_error, created_at')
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
      metadata: { provider: created.provider, environment: created.environment, is_default: created.is_default, health_status: healthStatus },
    });

    return NextResponse.json({ ok: true, data: { ...created, webhook_url_hint: webhookUrlHint }, validation }, { status: 201 });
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
    const { data: existing } = await admin
      .from('platform_payment_provider_connections')
      .select('id, provider, environment, key_id_enc, key_secret_enc, webhook_secret_enc, public_config')
      .eq('id', parsed.data.id)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Platform gateway not found' }, { status: 404 });

    if (parsed.data.isDefault) {
      await admin.from('platform_payment_provider_connections').update({ is_default: false }).eq('is_default', true);
    }
    const providerKey = existing.provider as PaymentProvider;
    const nextEnv = parsed.data.environment ?? (existing.environment as 'sandbox' | 'live');
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.displayLabel !== undefined) patch.display_label = parsed.data.displayLabel;
    if (parsed.data.environment !== undefined) patch.environment = parsed.data.environment;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
    if (parsed.data.isDefault !== undefined) patch.is_default = parsed.data.isDefault;

    const nextCfg = parsed.data.publicConfig !== undefined
      ? { ...parsed.data.publicConfig }
      : { ...((existing.public_config ?? {}) as Record<string, unknown>) };
    if (typeof nextCfg.accountNumber === 'string' && nextCfg.accountNumber.trim()) {
      nextCfg.accountMasked = maskAccountNumber(nextCfg.accountNumber.trim());
    }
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

    if (parsed.data.keyId) patch.key_id_enc = encrypt(parsed.data.keyId);
    if (nextKeySecretRaw) patch.key_secret_enc = encrypt(nextKeySecretRaw);
    if (parsed.data.webhookSecret) patch.webhook_secret_enc = encrypt(parsed.data.webhookSecret);

    // Validate whenever keys, config, environment, OR activation toggle (`isActive: true`) change.
    const needsValidation = Boolean(
      parsed.data.keyId ||
        nextKeySecretRaw ||
        parsed.data.webhookSecret ||
        parsed.data.environment ||
        parsed.data.publicConfig ||
        parsed.data.isActive === true
    );
    if (needsValidation) {
      const { decrypt } = await import('@/lib/whatsapp/encryption');
      const effKeyId = parsed.data.keyId ?? (existing.key_id_enc ? decrypt(existing.key_id_enc) : '');
      const effKeySec = nextKeySecretRaw ?? (existing.key_secret_enc ? decrypt(existing.key_secret_enc) : '');
      const effWh = parsed.data.webhookSecret ?? (existing.webhook_secret_enc ? decrypt(existing.webhook_secret_enc) : '');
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
            error: `Cannot enable ${GATEWAY_REGISTRY[providerKey].name} until configuration issues are fixed: ${v.issues.join(' ')}`,
            issues: v.issues,
          },
          { status: 422 }
        );
      }
      if (parsed.data.keyId || nextKeySecretRaw || parsed.data.webhookSecret || parsed.data.environment || parsed.data.publicConfig) {
        const whOk = Boolean(
          effWh.trim() ||
            (providerKey === 'payglocal' &&
              typeof nextCfg.webhookPublicKeyPem === 'string' &&
              nextCfg.webhookPublicKeyPem.trim())
        );
        patch.health_status = v.valid
          ? GATEWAY_REGISTRY[providerKey].isOffline
            ? 'operational'
            : 'configured'
          : 'configuration_invalid';
        patch.last_error = v.valid ? null : v.issues.join(' ');
        patch.diagnostics_json = {
          issues: v.issues,
          warnings: v.warnings,
          webhookConfigured: whOk,
        };
      }
    }

    const { data, error } = await admin
      .from('platform_payment_provider_connections')
      .update(patch)
      .eq('id', parsed.data.id)
      .select('id, provider, environment, display_label, is_active, is_default, health_status, diagnostics_json, last_error, updated_at')
      .maybeSingle();

    if (error || !data) return NextResponse.json({ error: 'Platform gateway not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_gateway.updated',
      target_type: 'platform_payment_provider_connection',
      target_id: data.id,
      metadata: { is_active: data.is_active, is_default: data.is_default, environment: data.environment, health_status: data.health_status, rotated_keys: Boolean(nextKeySecretRaw || parsed.data.webhookSecret) },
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
