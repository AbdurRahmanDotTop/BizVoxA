/**
 * Live Multi-Currency CMS Pricing Loader (Single Source of Truth).
 * Merges live `public.plans`, `public.currencies`, `public.plan_prices`, and
 * `platform_settings['pricing.rules']` over static feature/FAQ copy.
 *
 * Strictly explicit pricing: NEVER silently displays an INR amount with a USD
 * symbol or auto-converts real charges. If a currency has no explicit price row
 * yet, displays honest "Admin-set price pending in <CODE>".
 */

import { createServiceClient } from '@/lib/supabase/service';
import {
  DEFAULT_CMS_PLANS,
  getPublicPricingPayload,
  type CmsPlan,
} from '@/lib/cms/catalog';
import {
  DEFAULT_PRICING_RULES,
  FALLBACK_CURRENCIES,
  formatMinorAmount,
  getGlobalCurrencyConfig,
  resolveActiveCurrency,
  type GlobalCurrency,
  type GlobalPricingRules,
} from '@/lib/currency/global';

export interface LivePlanPriceEntry {
  currencyCode: string;
  monthlyPriceMinor: number | null;
  annualPriceMinor: number | null;
  monthlyLabel: string;
  annualLabel: string;
}

export interface LivePlanFeatureItem {
  key: string;
  label: string;
  enabled: boolean;
  limitValue: number | null;
}

export type LiveCmsPlan = CmsPlan & {
  id?: string;
  monthlyLabel: string;
  annualLabel: string;
  pricesByCurrency: Record<string, LivePlanPriceEntry>;
  liveFeatures?: LivePlanFeatureItem[];
};

export interface LivePublicPricingResult {
  plans: LiveCmsPlan[];
  addons: ReturnType<typeof getPublicPricingPayload>['addons'];
  passThroughDisclosures: ReturnType<typeof getPublicPricingPayload>['passThroughDisclosures'];
  comparisonRows: ReturnType<typeof getPublicPricingPayload>['comparisonRows'];
  services: ReturnType<typeof getPublicPricingPayload>['services'];
  faqs: ReturnType<typeof getPublicPricingPayload>['faqs'];
  currencies: GlobalCurrency[];
  defaultCurrency: string;
  selectedCurrency: string;
  pricingRules: GlobalPricingRules;
  source: 'database' | 'default_catalog';
  hasLivePricing: boolean;
}

function hasLiveSupabase(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return Boolean(url && serviceKey && !url.includes('placeholder.supabase.co'));
}

export async function getLivePublicPricingPayload(requestedCurrency?: string): Promise<LivePublicPricingResult> {
  const base = getPublicPricingPayload();
  const fallbackSelected = resolveActiveCurrency(requestedCurrency, FALLBACK_CURRENCIES, 'INR');

  if (!hasLiveSupabase()) {
    return {
      ...base,
      plans: base.plans.map((p) => ({
        ...p,
        pricesByCurrency: {
          [fallbackSelected]: {
            currencyCode: fallbackSelected,
            monthlyPriceMinor: p.monthlyPriceMinor,
            annualPriceMinor: p.annualPriceMinor,
            monthlyLabel: p.isCustomQuote ? 'Custom quote' : `Admin-set monthly price pending (${fallbackSelected})`,
            annualLabel: p.isCustomQuote ? 'Custom quote' : `Admin-set annual price pending (${fallbackSelected})`,
          },
        },
      })),
      currencies: [...FALLBACK_CURRENCIES],
      defaultCurrency: 'INR',
      selectedCurrency: fallbackSelected,
      pricingRules: DEFAULT_PRICING_RULES,
      source: 'default_catalog',
      hasLivePricing: false,
    };
  }

  try {
    const admin = createServiceClient();
    const [curConfig, plansRes, pricesRes, planFeatRes, flagsRes] = await Promise.all([
      getGlobalCurrencyConfig(),
      admin
        .from('plans')
        .select('id, code, name, description, monthly_price_minor, annual_price_minor, currency, is_custom_quote, is_public, is_active, sort_order')
        .eq('is_public', true)
        .eq('is_active', true)
        .order('sort_order', { ascending: true }),
      admin
        .from('plan_prices')
        .select('plan_id, currency_code, monthly_price_minor, annual_price_minor, is_active')
        .eq('is_active', true),
      admin
        .from('plan_features')
        .select('plan_id, feature_key, enabled, limit_value, display_label'),
      admin
        .from('feature_flags')
        .select('key, description'),
    ]);

    const activeCurrencies = curConfig.activeCurrencies;
    const defaultCurrency = curConfig.defaultCurrency;
    const selectedCurrency = resolveActiveCurrency(requestedCurrency, activeCurrencies, defaultCurrency);
    const activeCodes = new Set(activeCurrencies.map((c) => c.code));

    const rows = plansRes.data ?? [];
    if (plansRes.error || rows.length === 0) {
      return {
        ...base,
        plans: base.plans.map((p) => ({ ...p, pricesByCurrency: {} })),
        currencies: activeCurrencies,
        defaultCurrency,
        selectedCurrency,
        pricingRules: curConfig.pricingRules,
        source: 'default_catalog',
        hasLivePricing: false,
      };
    }

    // Index explicit plan_prices rows strictly per (plan_id -> currency_code)
    const pricesIndex = new Map<string, Map<string, { m: number | null; a: number | null }>>();
    for (const pr of pricesRes.data ?? []) {
      if (!activeCodes.has(pr.currency_code)) continue;
      let byCur = pricesIndex.get(pr.plan_id);
      if (!byCur) {
        byCur = new Map();
        pricesIndex.set(pr.plan_id, byCur);
      }
      byCur.set(pr.currency_code, {
        m: pr.monthly_price_minor === null ? null : Number(pr.monthly_price_minor),
        a: pr.annual_price_minor === null ? null : Number(pr.annual_price_minor),
      });
    }

    // Index live plan_features per plan_id
    const flagDescByKey = new Map((flagsRes.data ?? []).map((f) => [f.key, f.description]));
    const featuresByPlan = new Map<string, LivePlanFeatureItem[]>();
    for (const pf of planFeatRes.data ?? []) {
      const list = featuresByPlan.get(pf.plan_id) ?? [];
      list.push({
        key: pf.feature_key,
        label: pf.display_label || flagDescByKey.get(pf.feature_key) || pf.feature_key,
        enabled: Boolean(pf.enabled),
        limitValue: pf.limit_value === null ? null : Number(pf.limit_value),
      });
      featuresByPlan.set(pf.plan_id, list);
    }

    const templateByCode = new Map(DEFAULT_CMS_PLANS.map((p) => [p.code, p]));
    const livePlans: LiveCmsPlan[] = rows.map((r) => {
      const tpl = templateByCode.get(r.code);
      const isCustom = Boolean(r.is_custom_quote);
      const planCurMap = pricesIndex.get(r.id) ?? new Map();
      const pricesByCurrency: Record<string, LivePlanPriceEntry> = {};

      for (const cur of activeCurrencies) {
        const explicit = planCurMap.get(cur.code);
        // Legacy fallback ONLY when matching the plan row's own original currency
        const monthlyMinor =
          explicit !== undefined
            ? explicit.m
            : r.currency === cur.code && r.monthly_price_minor !== null
              ? Number(r.monthly_price_minor)
              : null;
        const annualMinor =
          explicit !== undefined
            ? explicit.a
            : r.currency === cur.code && r.annual_price_minor !== null
              ? Number(r.annual_price_minor)
              : null;

        pricesByCurrency[cur.code] = {
          currencyCode: cur.code,
          monthlyPriceMinor: monthlyMinor,
          annualPriceMinor: annualMinor,
          monthlyLabel: isCustom
            ? 'Custom quote'
            : monthlyMinor === null
              ? `Admin-set monthly price pending (${cur.code})`
              : `${formatMinorAmount(monthlyMinor, cur.code, activeCurrencies, {
                  showCode: curConfig.pricingRules.showCurrencyCode,
                  trimTrailingZeros: true,
                })} / mo`,
          annualLabel: isCustom
            ? 'Custom quote'
            : annualMinor === null
              ? `Admin-set annual price pending (${cur.code})`
              : `${formatMinorAmount(annualMinor, cur.code, activeCurrencies, {
                  showCode: curConfig.pricingRules.showCurrencyCode,
                  trimTrailingZeros: true,
                })} / yr`,
        };
      }

      const activeEntry = pricesByCurrency[selectedCurrency] ?? {
        currencyCode: selectedCurrency,
        monthlyPriceMinor: null,
        annualPriceMinor: null,
        monthlyLabel: isCustom ? 'Custom quote' : `Admin-set monthly price pending (${selectedCurrency})`,
        annualLabel: isCustom ? 'Custom quote' : `Admin-set annual price pending (${selectedCurrency})`,
      };

      return {
        id: r.id,
        code: (tpl?.code ?? r.code) as CmsPlan['code'],
        name: r.name,
        description: r.description || tpl?.description || 'Super Admin-configured BizVoxa workspace plan.',
        monthlyPriceMinor: activeEntry.monthlyPriceMinor,
        annualPriceMinor: activeEntry.annualPriceMinor,
        currency: selectedCurrency,
        isCustomQuote: isCustom,
        highlighted: tpl?.highlighted ?? false,
        priceNote:
          isCustom || activeEntry.monthlyPriceMinor === null
            ? curConfig.pricingRules.taxDisplayNote
            : `Live owner-approved ${selectedCurrency} rate. ${curConfig.pricingRules.taxDisplayNote}`,
        quotas: tpl?.quotas ?? [
          'Official WhatsApp Business Cloud API workspace',
          'Quotas & entitlements configured in Super Admin',
          'Third-party Meta, AI & gateway fees separate',
        ],
        monthlyLabel: activeEntry.monthlyLabel,
        annualLabel: activeEntry.annualLabel,
        pricesByCurrency,
        liveFeatures: featuresByPlan.get(r.id) ?? [],
      };
    });

    const hasAnyApprovedPrice = livePlans.some(
      (p) => !p.isCustomQuote && (p.monthlyPriceMinor !== null || p.annualPriceMinor !== null)
    );

    return {
      ...base,
      plans: livePlans,
      currencies: activeCurrencies,
      defaultCurrency,
      selectedCurrency,
      pricingRules: curConfig.pricingRules,
      source: 'database',
      hasLivePricing: hasAnyApprovedPrice,
    };
  } catch {
    return {
      ...base,
      plans: base.plans.map((p) => ({ ...p, pricesByCurrency: {} })),
      currencies: [...FALLBACK_CURRENCIES],
      defaultCurrency: 'INR',
      selectedCurrency: fallbackSelected,
      pricingRules: DEFAULT_PRICING_RULES,
      source: 'default_catalog',
      hasLivePricing: false,
    };
  }
}
