import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { BrandConfigSchema, getGlobalBrandConfig } from '@/lib/branding/config';
import { GlobalPricingRulesSchema, getGlobalCurrencyConfig } from '@/lib/currency/global';

const PatchBrandingAndRulesSchema = z.object({
  brand: BrandConfigSchema.optional(),
  pricingRules: GlobalPricingRulesSchema.optional(),
});

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const [brand, cur] = await Promise.all([
      getGlobalBrandConfig(),
      getGlobalCurrencyConfig(),
    ]);
    return NextResponse.json({
      brand,
      pricingRules: cur.pricingRules,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = PatchBrandingAndRulesSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid branding or pricing rules payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const nowIso = new Date().toISOString();

    if (parsed.data.brand) {
      await admin.from('platform_settings').upsert(
        {
          key: 'brand.identity',
          category: 'brand',
          label: 'Global Brand Identity & Logos',
          description: 'Single source of truth for platform icon, full wordmark logo, name, and tagline.',
          value_json: parsed.data.brand,
          is_public: true,
          updated_at: nowIso,
        },
        { onConflict: 'key' }
      );
    }

    if (parsed.data.pricingRules) {
      await admin.from('platform_settings').upsert(
        {
          key: 'pricing.rules',
          category: 'billing',
          label: 'Global Multi-Currency Pricing Rules',
          description: 'Controls user currency selector, explicit per-currency pricing, and fee note.',
          value_json: parsed.data.pricingRules,
          is_public: true,
          updated_at: nowIso,
        },
        { onConflict: 'key' }
      );
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'global_branding_or_rules.updated',
      target_type: 'platform_settings',
      target_id: null,
      metadata: {
        updated_brand: Boolean(parsed.data.brand),
        updated_pricing_rules: Boolean(parsed.data.pricingRules),
      },
    });

    const [brand, cur] = await Promise.all([
      getGlobalBrandConfig(),
      getGlobalCurrencyConfig(),
    ]);
    return NextResponse.json({ ok: true, brand, pricingRules: cur.pricingRules });
  } catch (err) {
    return toErrorResponse(err);
  }
}
