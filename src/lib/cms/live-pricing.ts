/**
 * Live Multi-Currency CMS Pricing Loader (Single Source of Truth).
 * Merges live `public.plans`, `public.currencies`, `public.plan_prices`,
 * `public.plan_features`, and `public.cms_entries` (`pricing`, `addon`, `faq`)
 * so Super Admin has 100% CRUD control over EVERY element on `/pricing`.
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
  AddonCmsSchema,
  DEFAULT_PRICING_PAGE_CONTENT,
  FaqCmsSchema,
  PassThroughCmsSchema,
  PlanCardCmsSchema,
  PricingPageContentSchema,
  sanitizeCtaHref,
  type PricingFeatureItem,
  type PricingPageContent,
} from '@/lib/cms/pricing-cms';
import {
  DEFAULT_PRICING_RULES,
  FALLBACK_CURRENCIES,
  formatMinorAmount,
  getGlobalCurrencyConfig,
  resolveActiveCurrency,
  type GlobalCurrency,
  type GlobalPricingRules,
} from '@/lib/currency/global';
import {
  buildMetaWhatsAppPricingFaqs,
  META_OFFICIAL_PRICING_DOC_URL,
  META_SUPPORTED_CURRENCIES,
} from '@/lib/whatsapp/meta-pricing-catalog';
import {
  getPublicMetaWhatsAppPricing,
  type PublicMetaPricingPayload,
} from '@/lib/whatsapp/meta-pricing-sync';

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

export type LiveCmsPlan = Omit<CmsPlan, 'code'> & {
  id?: string;
  code: string;
  sortOrder: number;
  badge: string;
  ctaText: string;
  ctaHref: string;
  monthlyLabel: string;
  annualLabel: string;
  pricesByCurrency: Record<string, LivePlanPriceEntry>;
  cardFeatures: PricingFeatureItem[];
  liveFeatures?: LivePlanFeatureItem[];
};

export interface LivePublicPricingResult {
  pageContent: PricingPageContent;
  plans: LiveCmsPlan[];
  addons: ReturnType<typeof getPublicPricingPayload>['addons'];
  passThroughDisclosures: ReturnType<typeof getPublicPricingPayload>['passThroughDisclosures'];
  comparisonRows: ReturnType<typeof getPublicPricingPayload>['comparisonRows'];
  services: ReturnType<typeof getPublicPricingPayload>['services'];
  faqs: ReturnType<typeof getPublicPricingPayload>['faqs'];
  pricingFaqs: ReturnType<typeof getPublicPricingPayload>['faqs'];
  metaWhatsAppFaqs: ReturnType<typeof getPublicPricingPayload>['faqs'];
  metaWhatsAppPricing: PublicMetaPricingPayload;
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

function fallbackFeaturesFromQuotas(code: string, quotas: readonly string[]): PricingFeatureItem[] {
  return quotas.map((q, idx) => ({
    id: `${code}-${idx + 1}`,
    label: q,
    description: '',
    enabled: true,
    visible: true,
    sortOrder: idx + 1,
    linkedFeatureKey: '',
  }));
}

export async function getLivePublicPricingPayload(requestedCurrency?: string): Promise<LivePublicPricingResult> {
  const base = getPublicPricingPayload();
  const fallbackSelected = resolveActiveCurrency(requestedCurrency, FALLBACK_CURRENCIES, 'INR');
  const fallbackMetaFaqs = buildMetaWhatsAppPricingFaqs({
    effectiveDate: null,
    lastVerifiedAt: null,
    verificationStatus: 'awaiting_first_sync',
    currenciesCount: META_SUPPORTED_CURRENCIES.length,
    marketsCount: 47,
  }).map((f) => ({ id: f.id, question: f.question, answer: f.answer }));
  const emptyMetaPricing: PublicMetaPricingPayload = {
    sourceUrl: META_OFFICIAL_PRICING_DOC_URL,
    pricingAnalyticsUrl: 'https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/pricing_analytics/',
    officialFaqUrl: 'https://whatsappbusiness.com/resources/faq/',
    verificationStatus: 'awaiting_first_sync',
    lastVerifiedAt: null,
    lastCheckedAt: null,
    latestEffectiveDate: null,
    nextScheduledAt: null,
    activeVersionTag: null,
    currencies: [...META_SUPPORTED_CURRENCIES],
    markets: [{ market: 'India', callingCodes: ['+91'] }],
    rates: [],
    policyMarkers: {},
  };

  if (!hasLiveSupabase()) {
    const defaultPricingFaqs = base.faqs.filter((f) =>
      ['meta-charges', 'byok-ai', 'payment-settlement', 'pricing-pending', 'free-tier-honesty'].includes(f.id)
    );
    return {
      ...base,
      pricingFaqs: defaultPricingFaqs,
      metaWhatsAppFaqs: fallbackMetaFaqs,
      metaWhatsAppPricing: emptyMetaPricing,
      pageContent: DEFAULT_PRICING_PAGE_CONTENT,
      plans: base.plans.map((p, i) => ({
        ...p,
        sortOrder: i + 1,
        badge: p.highlighted ? 'Popular tier' : '',
        ctaText: p.isCustomQuote ? 'Talk to Sales' : 'Get Started',
        ctaHref: p.isCustomQuote ? '/contact' : '',
        cardFeatures: fallbackFeaturesFromQuotas(p.code, p.quotas),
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
    const [curConfig, plansRes, pricesRes, planFeatRes, flagsRes, cmsRes, metaWhatsAppPricing] = await Promise.all([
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
      (async () => {
        try {
          const r = await admin
            .from('cms_entries')
            .select('namespace, entry_key, payload, is_published')
            .in('namespace', ['pricing', 'addon', 'faq'])
            .eq('locale', 'en')
            .eq('is_published', true);
          return r;
        } catch {
          return { data: [] as Array<{ namespace: string; entry_key: string; payload: unknown; is_published: boolean }> };
        }
      })(),
      getPublicMetaWhatsAppPricing(
        META_SUPPORTED_CURRENCIES.includes(
          fallbackSelected as (typeof META_SUPPORTED_CURRENCIES)[number]
        )
          ? fallbackSelected
          : 'INR'
      ),
    ]);

    const activeCurrencies = curConfig.activeCurrencies;
    const defaultCurrency = curConfig.defaultCurrency;
    const selectedCurrency = resolveActiveCurrency(requestedCurrency, activeCurrencies, defaultCurrency);
    const activeCodes = new Set(activeCurrencies.map((c) => c.code));

    // Parse published dynamic CMS overrides from `cms_entries`
    let pageContent: PricingPageContent = DEFAULT_PRICING_PAGE_CONTENT;
    const planCardCmsByCode = new Map<string, ReturnType<typeof PlanCardCmsSchema.parse>>();
    const cmsPassThrough: Array<ReturnType<typeof PassThroughCmsSchema.parse>> = [];
    const cmsAddons: Array<ReturnType<typeof AddonCmsSchema.parse>> = [];
    const cmsFaqs: Array<ReturnType<typeof FaqCmsSchema.parse>> = [];

    for (const row of cmsRes.data ?? []) {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      if (row.namespace === 'pricing' && row.entry_key === 'page_content') {
        const parsed = PricingPageContentSchema.safeParse(payload);
        if (parsed.success) pageContent = parsed.data;
      } else if (row.namespace === 'pricing' && row.entry_key.startsWith('plan_card.')) {
        const planCode = row.entry_key.slice('plan_card.'.length);
        const parsed = PlanCardCmsSchema.safeParse(payload);
        if (parsed.success) planCardCmsByCode.set(planCode, parsed.data);
      } else if (row.namespace === 'pricing' && row.entry_key.startsWith('pass_through.')) {
        const parsed = PassThroughCmsSchema.safeParse({
          id: row.entry_key.slice('pass_through.'.length),
          ...payload,
        });
        if (parsed.success && parsed.data.visible) cmsPassThrough.push(parsed.data);
      } else if (row.namespace === 'addon') {
        const parsed = AddonCmsSchema.safeParse({ id: row.entry_key, ...payload });
        if (parsed.success && parsed.data.visible) cmsAddons.push(parsed.data);
      } else if (row.namespace === 'faq') {
        const parsed = FaqCmsSchema.safeParse({ id: row.entry_key, ...payload });
        if (parsed.success && parsed.data.visible && parsed.data.showOnPricing !== false) {
          cmsFaqs.push(parsed.data);
        }
      }
    }

    const rows = plansRes.data ?? [];
    if (plansRes.error || rows.length === 0) {
      const defaultPricingFaqs = base.faqs.filter((f) =>
        ['meta-charges', 'byok-ai', 'payment-settlement', 'pricing-pending', 'free-tier-honesty'].includes(f.id)
      );
      return {
        ...base,
        pricingFaqs: defaultPricingFaqs,
        metaWhatsAppFaqs: fallbackMetaFaqs,
        metaWhatsAppPricing,
        pageContent,
        plans: base.plans.map((p, i) => ({
          ...p,
          sortOrder: i + 1,
          badge: p.highlighted ? 'Popular tier' : '',
          ctaText: p.isCustomQuote ? 'Talk to Sales' : 'Get Started',
          ctaHref: p.isCustomQuote ? '/contact' : '',
          cardFeatures: fallbackFeaturesFromQuotas(p.code, p.quotas),
          pricesByCurrency: {},
        })),
        currencies: activeCurrencies,
        defaultCurrency,
        selectedCurrency,
        pricingRules: curConfig.pricingRules,
        source: 'default_catalog',
        hasLivePricing: false,
      };
    }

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
    const livePlans: LiveCmsPlan[] = rows.map((r, idx) => {
      const tpl = templateByCode.get(r.code as CmsPlan['code']);
      const cardCms = planCardCmsByCode.get(r.code);
      const isCustom = Boolean(r.is_custom_quote);
      const planCurMap = pricesIndex.get(r.id) ?? new Map();
      const pricesByCurrency: Record<string, LivePlanPriceEntry> = {};

      for (const cur of activeCurrencies) {
        const explicit = planCurMap.get(cur.code);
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

      const rawCardFeatures = cardCms
        ? [...cardCms.features].sort((a, b) => a.sortOrder - b.sortOrder)
        : fallbackFeaturesFromQuotas(
            r.code,
            tpl?.quotas ?? [
              'Official WhatsApp Business Cloud API workspace',
              'Quotas & entitlements configured in Super Admin',
              'Third-party Meta, AI & gateway fees separate',
            ]
          );

      const visibleCardFeatures = rawCardFeatures.filter((f) => f.visible && f.enabled);
      const highlighted = cardCms ? cardCms.highlighted : (tpl?.highlighted ?? false);
      const badge = cardCms ? cardCms.badge : (highlighted ? 'Popular tier' : '');
      const ctaText = cardCms?.ctaText || (isCustom ? 'Talk to Sales' : 'Get Started');
      const ctaHref = sanitizeCtaHref(cardCms?.ctaHref, isCustom ? '/contact' : '');

      return {
        id: r.id,
        code: r.code,
        sortOrder: typeof r.sort_order === 'number' ? r.sort_order : idx + 1,
        name: r.name,
        description: r.description || tpl?.description || 'Super Admin-configured BizVoxa workspace plan.',
        monthlyPriceMinor: activeEntry.monthlyPriceMinor,
        annualPriceMinor: activeEntry.annualPriceMinor,
        currency: selectedCurrency,
        isCustomQuote: isCustom,
        highlighted,
        badge,
        ctaText,
        ctaHref,
        priceNote:
          cardCms?.priceNote ||
          (isCustom || activeEntry.monthlyPriceMinor === null
            ? curConfig.pricingRules.taxDisplayNote
            : `Live owner-approved ${selectedCurrency} rate. ${curConfig.pricingRules.taxDisplayNote}`),
        quotas: visibleCardFeatures.map((f) => f.label),
        cardFeatures: rawCardFeatures,
        monthlyLabel: activeEntry.monthlyLabel,
        annualLabel: activeEntry.annualLabel,
        pricesByCurrency,
        liveFeatures: featuresByPlan.get(r.id) ?? [],
      };
    });

    const hasAnyApprovedPrice = livePlans.some(
      (p) => !p.isCustomQuote && (p.monthlyPriceMinor !== null || p.annualPriceMinor !== null)
    );

    const addons =
      cmsAddons.length > 0
        ? cmsAddons.sort((a, b) => a.sortOrder - b.sortOrder).map((a) => ({
            id: a.id,
            name: a.name,
            description: a.description,
            priceLabel: a.priceLabel,
          }))
        : base.addons;

    const passThroughDisclosures =
      cmsPassThrough.length > 0
        ? cmsPassThrough.sort((a, b) => a.sortOrder - b.sortOrder).map((pt) => ({
            id: pt.id,
            label: pt.label,
            detail: pt.detail,
          }))
        : base.passThroughDisclosures;

    // Merge CMS FAQs over base FAQs so `/api/public/cms/pricing` keeps all 16 base FAQs
    // while `pricingFaqs` strictly reflects Admin-controlled pricing FAQs (order, visibility, edits, additions).
    const cmsFaqAll = new Map<string, ReturnType<typeof FaqCmsSchema.parse>>();
    for (const row of cmsRes.data ?? []) {
      if (row.namespace !== 'faq') continue;
      const parsed = FaqCmsSchema.safeParse({ id: row.entry_key, ...(row.payload ?? {}) });
      if (parsed.success) cmsFaqAll.set(parsed.data.id, parsed.data);
    }

    const mergedAllFaqs = [
      ...base.faqs
        .filter((bf) => {
          const ov = cmsFaqAll.get(bf.id);
          return ov ? ov.visible : true;
        })
        .map((bf) => {
          const ov = cmsFaqAll.get(bf.id);
          return ov ? { id: bf.id, question: ov.question, answer: ov.answer } : bf;
        }),
      ...Array.from(cmsFaqAll.values())
        .filter((f) => f.visible && !base.faqs.some((bf) => bf.id === f.id))
        .map((f) => ({ id: f.id, question: f.question, answer: f.answer })),
    ];

    const cmsGeneralPricingFaqs = cmsFaqs.filter((f) => !f.id.startsWith('meta-wa-'));
    const cmsMetaWaFaqs = cmsFaqs.filter((f) => f.id.startsWith('meta-wa-'));

    const pricingFaqs =
      cmsGeneralPricingFaqs.length > 0
        ? cmsGeneralPricingFaqs.sort((a, b) => a.sortOrder - b.sortOrder).map((f) => ({
            id: f.id,
            question: f.question,
            answer: f.answer,
          }))
        : base.faqs.filter((f) =>
            ['meta-charges', 'byok-ai', 'payment-settlement', 'pricing-pending', 'free-tier-honesty'].includes(f.id)
          );

    const metaWhatsAppFaqs =
      cmsMetaWaFaqs.length > 0
        ? cmsMetaWaFaqs.sort((a, b) => a.sortOrder - b.sortOrder).map((f) => ({
            id: f.id,
            question: f.question,
            answer: f.answer,
          }))
        : fallbackMetaFaqs;

    return {
      ...base,
      pageContent,
      plans: livePlans,
      addons,
      passThroughDisclosures,
      faqs: mergedAllFaqs,
      pricingFaqs,
      metaWhatsAppFaqs,
      metaWhatsAppPricing,
      currencies: activeCurrencies,
      defaultCurrency,
      selectedCurrency,
      pricingRules: curConfig.pricingRules,
      source: 'database',
      hasLivePricing: hasAnyApprovedPrice,
    };
  } catch {
    const defaultPricingFaqs = base.faqs.filter((f) =>
      ['meta-charges', 'byok-ai', 'payment-settlement', 'pricing-pending', 'free-tier-honesty'].includes(f.id)
    );
    return {
      ...base,
      pricingFaqs: defaultPricingFaqs,
      metaWhatsAppFaqs: fallbackMetaFaqs,
      metaWhatsAppPricing: emptyMetaPricing,
      pageContent: DEFAULT_PRICING_PAGE_CONTENT,
      plans: base.plans.map((p, i) => ({
        ...p,
        sortOrder: i + 1,
        badge: p.highlighted ? 'Popular tier' : '',
        ctaText: p.isCustomQuote ? 'Talk to Sales' : 'Get Started',
        ctaHref: p.isCustomQuote ? '/contact' : '',
        cardFeatures: fallbackFeaturesFromQuotas(p.code, p.quotas),
        pricesByCurrency: {},
      })),
      currencies: [...FALLBACK_CURRENCIES],
      defaultCurrency: 'INR',
      selectedCurrency: fallbackSelected,
      pricingRules: DEFAULT_PRICING_RULES,
      source: 'default_catalog',
      hasLivePricing: false,
    };
  }
}
