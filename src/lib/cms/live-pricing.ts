/**
 * Live CMS Pricing Loader — merges authoritative `public.plans` rows from
 * Supabase directly over the static feature/FAQ catalog so any Super Admin
 * price update in `/admin` reflects LIVE on `/pricing` immediately.
 * Falls back safely to `DEFAULT_CMS_PLANS` when Supabase is offline/unconfigured.
 */

import { createServiceClient } from '@/lib/supabase/service';
import {
  DEFAULT_CMS_PLANS,
  getPublicPricingPayload,
  type CmsPlan,
} from '@/lib/cms/catalog';

function hasLiveSupabase(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return Boolean(url && serviceKey && !url.includes('placeholder.supabase.co'));
}

export async function getLivePublicPricingPayload() {
  const base = getPublicPricingPayload();
  if (!hasLiveSupabase()) return { ...base, source: 'default_catalog' as const, hasLivePricing: false };

  try {
    const admin = createServiceClient();
    const { data: rows, error } = await admin
      .from('plans')
      .select('code, name, description, monthly_price_minor, annual_price_minor, currency, is_custom_quote, is_public, is_active, sort_order')
      .eq('is_public', true)
      .eq('is_active', true)
      .order('sort_order', { ascending: true });

    if (error || !rows || rows.length === 0) {
      return { ...base, source: 'default_catalog' as const, hasLivePricing: false };
    }

    const templateByCode = new Map(DEFAULT_CMS_PLANS.map((p) => [p.code, p]));
    const livePlans = rows.map((r) => {
      const tpl = templateByCode.get(r.code);
      const monthlyLabel = r.is_custom_quote
        ? 'Custom quote'
        : r.monthly_price_minor === null
          ? 'Admin-set monthly price pending'
          : `${r.currency} ${(Number(r.monthly_price_minor) / 100).toLocaleString('en-IN')} / mo`;
      const annualLabel = r.is_custom_quote
        ? 'Custom quote'
        : r.annual_price_minor === null
          ? 'Admin-set annual price pending'
          : `${r.currency} ${(Number(r.annual_price_minor) / 100).toLocaleString('en-IN')} / yr`;
      return {
        code: (tpl?.code ?? r.code) as CmsPlan['code'],
        name: r.name,
        description: r.description || tpl?.description || 'Super Admin-configured BizVoxa workspace plan.',
        monthlyPriceMinor: r.monthly_price_minor === null ? null : Number(r.monthly_price_minor),
        annualPriceMinor: r.annual_price_minor === null ? null : Number(r.annual_price_minor),
        currency: r.currency,
        isCustomQuote: Boolean(r.is_custom_quote),
        highlighted: tpl?.highlighted ?? false,
        priceNote:
          r.is_custom_quote || r.monthly_price_minor === null
            ? (tpl?.priceNote ?? 'Third-party Meta, AI, and gateway fees billed separately.')
            : 'Live owner-approved rate. Third-party Meta, AI, and gateway fees billed separately.',
        quotas: tpl?.quotas ?? [
          'Official WhatsApp Business Cloud API workspace',
          'Quotas & entitlements configured in Super Admin',
          'Third-party Meta, AI & gateway fees separate',
        ],
        monthlyLabel,
        annualLabel,
      };
    });

    const hasAnyApprovedPrice = livePlans.some(
      (p) => !p.isCustomQuote && (p.monthlyPriceMinor !== null || p.annualPriceMinor !== null)
    );

    return {
      ...base,
      plans: livePlans.length > 0 ? livePlans : base.plans,
      source: 'database' as const,
      hasLivePricing: hasAnyApprovedPrice,
    };
  } catch {
    return { ...base, source: 'default_catalog' as const, hasLivePricing: false };
  }
}
