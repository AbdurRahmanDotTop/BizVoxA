'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  ShieldCheck,
} from 'lucide-react';
import type { PublicMetaPricingPayload } from '@/lib/whatsapp/meta-pricing-sync';
import {
  formatHumanDateUtc,
  META_SUPPORTED_CURRENCIES,
  type MetaMessageCategory,
} from '@/lib/whatsapp/meta-pricing-catalog';
import { useGlobalConfig } from './global-config-provider';

const CATEGORY_META: Array<{
  key: MetaMessageCategory;
  title: string;
  subtitle: string;
}> = [
  { key: 'marketing', title: 'Marketing', subtitle: 'Promotional templates & broadcasts' },
  { key: 'utility', title: 'Utility', subtitle: 'Transactional alerts & reminders' },
  { key: 'authentication', title: 'Authentication', subtitle: 'Domestic OTP & verification' },
  { key: 'service', title: 'Service', subtitle: '1,000 free/mo per phone number' },
  { key: 'meta_business_agent', title: 'Meta Business Agent', subtitle: 'Token-based Meta AI responses' },
];

/**
 * Dynamic Public WhatsApp Business API Pricing Explorer on `/pricing`.
 * Displays ONLY verified rates fetched from official Meta rate cards — never
 * hardcodes changeable rupee/dollar figures as current confirmed pricing.
 */
export function WhatsAppPricingExplorer({
  initialData,
}: {
  initialData: PublicMetaPricingPayload;
}) {
  const { selectedCurrency: globalCurrency } = useGlobalConfig();
  const defaultMetaCurrency = META_SUPPORTED_CURRENCIES.includes(
    globalCurrency as (typeof META_SUPPORTED_CURRENCIES)[number]
  )
    ? globalCurrency
    : 'INR';

  const [currency, setCurrency] = useState<string>(defaultMetaCurrency);
  const [market, setMarket] = useState<string>(
    initialData.markets.some((m) => m.market === 'India') ? 'India' : (initialData.markets[0]?.market ?? 'India')
  );
  const [showTiers, setShowTiers] = useState(false);
  const [loadingCurrency, setLoadingCurrency] = useState(false);
  const [ratesByCurrency, setRatesByCurrency] = useState<Record<string, PublicMetaPricingPayload['rates']>>(() => {
    const map: Record<string, PublicMetaPricingPayload['rates']> = {};
    for (const r of initialData.rates) {
      if (!map[r.currency_code]) map[r.currency_code] = [];
      map[r.currency_code].push(r);
    }
    return map;
  });

  async function handleCurrencyChange(nextCur: string) {
    setCurrency(nextCur);
    if (ratesByCurrency[nextCur] && ratesByCurrency[nextCur].length > 0) return;
    setLoadingCurrency(true);
    try {
      const res = await fetch(`/api/public/whatsapp-pricing?currency=${encodeURIComponent(nextCur)}`);
      if (!res.ok) return;
      const body = (await res.json()) as PublicMetaPricingPayload;
      if (Array.isArray(body.rates)) {
        setRatesByCurrency((prev) => ({ ...prev, [nextCur]: body.rates }));
      }
    } catch {
      // Keep honest "Pending sync" fallback silently on transient network error
    } finally {
      setLoadingCurrency(false);
    }
  }

  const marketOptions = useMemo(() => {
    if (initialData.markets.length > 0) return initialData.markets;
    return [{ market: 'India', callingCodes: ['+91'] }];
  }, [initialData.markets]);

  const currentCurrencyRates = useMemo(
    () => ratesByCurrency[currency] ?? [],
    [ratesByCurrency, currency]
  );

  const activeListRates = useMemo(() => {
    const map: Partial<Record<MetaMessageCategory, string>> = {};
    for (const r of currentCurrencyRates) {
      if (r.currency_code === currency && r.market === market && r.rate_type === 'list_rate') {
        map[r.category] = r.rate_display;
      }
    }
    return map;
  }, [currentCurrencyRates, currency, market]);

  const volumeTiers = useMemo(() => {
    return currentCurrencyRates.filter(
      (r) => r.currency_code === currency && r.market === market && r.rate_type === 'volume_tier'
    );
  }, [currentCurrencyRates, currency, market]);

  const authIntlRate = activeListRates.authentication_international;
  const statusBadge =
    initialData.verificationStatus === 'verified'
      ? {
          icon: CheckCircle2,
          cls: 'border-[#006B5C]/25 bg-[#E6F4EE] text-[#00473D]',
          label: 'Verified official Meta data',
        }
      : initialData.verificationStatus === 'pending_verification'
        ? {
            icon: AlertTriangle,
            cls: 'border-[#9A4430]/25 bg-[#FFEDE9] text-[#5D1807]',
            label: 'Update pending review',
          }
        : initialData.verificationStatus === 'stale'
          ? {
              icon: Clock,
              cls: 'border-[#9A4430]/25 bg-[#FFEDE9] text-[#5D1807]',
              label: 'Verification overdue — check Meta source',
            }
          : {
              icon: Info,
              cls: 'border-border bg-muted/60 text-[#475467]',
              label: 'Awaiting first Meta rate-card sync',
            };
  const StatusIcon = statusBadge.icon;

  return (
    <section
      id="whatsapp-api-pricing"
      aria-labelledby="wa-api-pricing-heading"
      className="mx-auto mt-16 max-w-6xl rounded-2xl border border-border bg-card p-6 sm:p-8"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <p className="inline-flex items-center gap-1.5 rounded-full border border-[#006B5C]/25 bg-[#E6F4EE] px-3 py-1 text-[11px] font-semibold text-[#00473D]">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Meta Official Source · Pass-Through Rates
          </p>
          <h2 id="wa-api-pricing-heading" className="mt-3 text-2xl font-bold text-[#101828]">
            WhatsApp Business API Pricing
          </h2>
          <p className="mt-1.5 text-sm leading-6 text-[#475467]">
            Explore Meta’s per-delivered-message rates billed directly on your own WhatsApp Business Account
            (before applicable GST/VAT). Incoming customer messages are not charged.
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${statusBadge.cls}`}
        >
          <StatusIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {statusBadge.label}
        </span>
      </div>

      {/* Interactive Market & Currency Selectors */}
      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:max-w-xl">
        <label className="text-xs font-semibold text-[#101828]">
          Recipient country / market
          <select
            aria-label="Recipient country or market"
            value={market}
            onChange={(e) => setMarket(e.target.value)}
            className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]"
          >
            {marketOptions.map((m) => (
              <option key={m.market} value={m.market}>
                {m.market} {m.callingCodes.length > 0 ? `(${m.callingCodes.join(', ')})` : ''}
              </option>
            ))}
          </select>
        </label>

        <label className="text-xs font-semibold text-[#101828]">
          Meta billing currency
          <select
            aria-label="Meta billing currency"
            value={currency}
            onChange={(e) => void handleCurrencyChange(e.target.value)}
            className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm font-medium text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673]"
          >
            {META_SUPPORTED_CURRENCIES.map((cur) => (
              <option key={cur} value={cur}>
                {cur}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* 5 Category Cards */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {CATEGORY_META.map((cat) => {
          const liveVal =
            activeListRates[cat.key] ??
            (cat.key === 'meta_business_agent'
              ? initialData.policyMarkers.metaBusinessAgentRateDisplay ||
                (initialData.rates.length > 0 ? 'Token-based (see Meta docs)' : undefined)
              : undefined);
          return (
            <div
              key={cat.key}
              className="flex flex-col rounded-xl border border-border bg-background p-4"
            >
              <p className="text-sm font-bold text-[#101828]">{cat.title}</p>
              <p className="mt-0.5 min-h-[32px] text-[11px] leading-4 text-[#475467]">
                {cat.subtitle}
              </p>
              <p className="mt-4 font-mono text-sm font-bold text-[#005144]">
                {loadingCurrency ? 'Loading…' : (liveVal ?? 'Pending sync')}
              </p>
              {cat.key === 'authentication' && authIntlRate && authIntlRate.toLowerCase() !== 'n/a' ? (
                <p className="mt-1 text-[10px] text-[#667085]">
                  Intl OTP: <span className="font-mono font-semibold text-[#101828]">{authIntlRate}</span>
                </p>
              ) : (
                <p className="mt-1 text-[10px] text-[#667085]">
                  {cat.key === 'meta_business_agent'
                    ? 'Charged per token (incl. FEP)'
                    : 'Per delivered message'}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Volume Tiers Accordion Toggle */}
      {volumeTiers.length > 0 && (
        <div className="mt-5">
          <button
            type="button"
            aria-expanded={showTiers}
            onClick={() => setShowTiers((v) => !v)}
            className="rounded-lg border border-border bg-background px-3.5 py-1.5 text-xs font-semibold text-[#101828] hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
          >
            {showTiers
              ? `Hide ${market} volume discount tiers`
              : `View ${market} Utility & Authentication volume tiers (${volumeTiers.length})`}
          </button>

          {showTiers && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-border" tabIndex={0}>
              <table className="w-full min-w-[560px] text-left text-xs">
                <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Category</th>
                    <th className="px-3 py-2">Monthly Messages</th>
                    <th className="px-3 py-2">Rate ({currency})</th>
                    <th className="px-3 py-2">vs. List Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {volumeTiers.map((t, i) => (
                    <tr key={`${t.category}-${t.tier_from}-${i}`}>
                      <td className="px-3 py-2 font-medium capitalize">{t.category.replaceAll('_', ' ')}</td>
                      <td className="px-3 py-2 font-mono">
                        {t.tier_from.toLocaleString('en-IN')} – {t.tier_to ? t.tier_to.toLocaleString('en-IN') : '∞'}
                      </td>
                      <td className="px-3 py-2 font-mono font-semibold text-[#005144]">{t.rate_display}</td>
                      <td className="px-3 py-2 font-mono text-[#475467]">
                        {t.vs_list_rate !== null ? `${(t.vs_list_rate * 100).toFixed(1)}%` : '0%'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* India Billing Policy Notice + Source Attribution Bar */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-xs text-[#475467]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            <strong className="text-[#101828]">Effective date:</strong>{' '}
            {formatHumanDateUtc(initialData.latestEffectiveDate)}
          </span>
          <span>
            <strong className="text-[#101828]">Last checked:</strong>{' '}
            {formatHumanDateUtc(initialData.lastCheckedAt || initialData.lastVerifiedAt)}
          </span>
          <span>
            <strong className="text-[#101828]">Currencies:</strong> {META_SUPPORTED_CURRENCIES.length} official Meta rate cards
          </span>
        </div>

        <a
          href={initialData.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline"
        >
          Source: Meta for Developers
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>

      <p className="mt-2 text-[11px] leading-5 text-[#667085]">
        Important for Indian businesses: Eligible accounts with India as Sold-To country require INR billing from
        January 1, 2027 (December 31, 2026 migration deadline). Utility templates inside the 24-hour window became
        chargeable again from October 1, 2026. Rates shown are before applicable GST/VAT.
      </p>
    </section>
  );
}
