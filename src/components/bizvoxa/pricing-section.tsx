'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Check, Info } from 'lucide-react';
import type { BizVoxaAddon, CmsPlan } from '@/lib/cms/catalog';
import type { PassThroughDisclosure, PlanCode } from '@/lib/billing/entitlements';
import type { LivePlanPriceEntry } from '@/lib/cms/live-pricing';
import { useGlobalConfig } from './global-config-provider';
import { CurrencySelector } from './currency-selector';

export function PricingSection({
  plans,
  addons,
  passThroughDisclosures,
  comparisonRows,
  showFullComparison = true,
  hasLivePricing = false,
}: {
  plans: readonly (CmsPlan & {
    monthlyLabel: string;
    annualLabel: string;
    pricesByCurrency?: Record<string, LivePlanPriceEntry>;
  })[];
  addons: readonly BizVoxaAddon[];
  passThroughDisclosures: readonly PassThroughDisclosure[];
  comparisonRows: readonly {
    group: string;
    label: string;
    values: Record<PlanCode, string>;
  }[];
  showFullComparison?: boolean;
  hasLivePricing?: boolean;
}) {
  const [interval, setInterval] = useState<'monthly' | 'annual'>('monthly');
  const { selectedCurrency, pricingRules } = useGlobalConfig();

  const resolvedHasLiveForCurrency = plans.some((p) => {
    const entry = p.pricesByCurrency?.[selectedCurrency];
    if (entry) {
      return !p.isCustomQuote && (entry.monthlyPriceMinor !== null || entry.annualPriceMinor !== null);
    }
    return hasLivePricing && p.currency === selectedCurrency;
  });

  return (
    <div className="space-y-12">
      {/* Status Banner + Global Currency Switcher + Billing Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        {resolvedHasLiveForCurrency ? (
          <p className="inline-flex items-center gap-2 rounded-full border border-[#006B5C]/25 bg-[#E6F4EE] px-3.5 py-1.5 text-xs font-semibold text-[#00473D]">
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Live owner-managed {selectedCurrency} pricing — pass-through fees billed separately.</span>
          </p>
        ) : (
          <p className="inline-flex items-center gap-2 rounded-full border border-[#9A4430]/25 bg-[#FFEDE9] px-3.5 py-1.5 text-xs font-semibold text-[#5D1807]">
            <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>CMS-managed placeholders ({selectedCurrency}) — final rates awaiting owner approval.</span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          {pricingRules.allowUserCurrencySwitch && (
            <CurrencySelector compact ariaLabel="Pricing display currency" />
          )}

          <div
            role="group"
            aria-label="Billing interval"
            className="inline-flex rounded-lg border border-border bg-card p-1"
          >
            <button
              type="button"
              aria-pressed={interval === 'monthly'}
              onClick={() => setInterval('monthly')}
              className={`rounded-md px-3.5 py-1.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-[#008673] ${
                interval === 'monthly'
                  ? 'bg-[#006B5C] text-white'
                  : 'text-[#475467] hover:bg-muted'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              aria-pressed={interval === 'annual'}
              onClick={() => setInterval('annual')}
              className={`rounded-md px-3.5 py-1.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-[#008673] ${
                interval === 'annual'
                  ? 'bg-[#006B5C] text-white'
                  : 'text-[#475467] hover:bg-muted'
              }`}
            >
              Annual
            </button>
          </div>
        </div>
      </div>

      {/* All Plan Cards */}
      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {plans.map((plan) => {
          const curEntry = plan.pricesByCurrency?.[selectedCurrency];
          const displayLabel = curEntry
            ? (interval === 'monthly' ? curEntry.monthlyLabel : curEntry.annualLabel)
            : (interval === 'monthly' ? plan.monthlyLabel : plan.annualLabel);

          return (
            <div
              key={plan.code}
              className={`flex flex-col rounded-xl border bg-card p-5 ${
                plan.highlighted
                  ? 'border-[#008673] ring-1 ring-[#008673]/30'
                  : 'border-border'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-bold text-[#101828]">{plan.name}</h3>
                {plan.highlighted && (
                  <span className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[11px] font-semibold text-[#005144]">
                    Popular tier
                  </span>
                )}
              </div>
              <p className="mt-2 min-h-[40px] text-xs leading-5 text-[#475467]">
                {plan.description}
              </p>
              <p className="mt-4 font-mono text-sm font-semibold text-[#101828]">
                {displayLabel}
              </p>
              <p className="mt-1 text-[11px] text-[#667085]">{pricingRules.taxDisplayNote || plan.priceNote}</p>

            <ul className="mt-5 flex-1 space-y-2.5 text-xs text-[#182230]">
              {plan.quotas.map((q) => (
                <li key={q} className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#008673]" aria-hidden="true" />
                  <span>{q}</span>
                </li>
              ))}
            </ul>

              <Link
                href={
                  plan.isCustomQuote
                    ? '/contact'
                    : `/signup?plan=${encodeURIComponent(plan.code)}&interval=${encodeURIComponent(interval)}&currency=${encodeURIComponent(selectedCurrency)}`
                }
                className={`mt-6 inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#008673] ${
                  plan.highlighted
                    ? 'bg-[#006B5C] text-white hover:bg-[#00584B]'
                    : 'border border-border bg-card text-[#101828] hover:bg-muted'
                }`}
              >
                {plan.isCustomQuote ? 'Talk to Sales' : 'Get Started'}
              </Link>
            </div>
          );
        })}
      </div>

      {/* Strictly Separated Third-Party Pass-Through vs BizVoxa Add-ons */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-6">
          <h3 className="text-base font-bold text-[#101828]">
            Third-party pass-through costs (billed separately)
          </h3>
          <p className="mt-1 text-xs text-[#475467]">
            These fees are paid directly to each provider under your own account and are not hidden inside BizVoxa subscriptions.
          </p>
          <ul className="mt-4 space-y-3 text-sm">
            {passThroughDisclosures.map((item) => (
              <li key={item.id} className="rounded-lg border border-border/70 bg-background p-3">
                <p className="font-semibold text-[#101828]">{item.label}</p>
                <p className="mt-0.5 text-xs text-[#475467]">{item.detail}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-xl border border-border bg-card p-6">
          <h3 className="text-base font-bold text-[#101828]">
            Optional BizVoxa add-ons
          </h3>
          <p className="mt-1 text-xs text-[#475467]">
            Optional capacity packs offered by BizVoxa on top of your base workspace plan.
          </p>
          <ul className="mt-4 space-y-3 text-sm">
            {addons.map((addon) => (
              <li key={addon.id} className="rounded-lg border border-border/70 bg-background p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-[#101828]">{addon.name}</p>
                  <span className="font-mono text-[11px] text-[#005144]">{addon.priceLabel}</span>
                </div>
                <p className="mt-0.5 text-xs text-[#475467]">{addon.description}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Responsive Comparison Matrix */}
      {showFullComparison && (
        <section
          tabIndex={0}
          aria-label="Plan feature comparison table"
          className="overflow-x-auto rounded-xl border border-border bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
        >
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-border bg-background text-xs uppercase text-[#475467]">
              <tr>
                <th className="px-4 py-3 font-semibold">Capability</th>
                {plans.map((p) => (
                  <th key={p.code} className="px-4 py-3 font-semibold">
                    {p.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {comparisonRows.map((row) => (
                <tr key={row.label}>
                  <td className="px-4 py-3">
                    <span className="block text-[11px] font-semibold text-[#667085]">
                      {row.group}
                    </span>
                    <span className="font-medium text-[#101828]">{row.label}</span>
                  </td>
                  {plans.map((p) => (
                    <td key={p.code} className="px-4 py-3 text-xs text-[#475467]">
                      {row.values[p.code] ?? 'Configured in plan'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
