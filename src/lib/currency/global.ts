/**
 * Centralized Global Multi-Currency Engine & Pricing Rules
 * (Single Source of Truth backed by `public.currencies`, `public.plan_prices`,
 * and `public.platform_settings['pricing.rules']`).
 *
 * Rules:
 * - Changing display currency NEVER mutates or auto-converts historical records.
 * - Real payment charges always use explicit currency-specific pricing rows.
 * - `exchangeRateToBase` is strictly optional for controlled reference estimates.
 */

import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';

export interface GlobalCurrency {
  code: string;
  name: string;
  symbol: string;
  decimalDigits: number;
  formatLocale: string;
  isActive: boolean;
  isDefault: boolean;
  exchangeRateToBase: number | null;
  sortOrder: number;
}

export const GlobalPricingRulesSchema = z.object({
  allowUserCurrencySwitch: z.boolean().default(true),
  showCurrencyCode: z.boolean().default(false),
  conversionMode: z.enum(['explicit_only', 'reference_estimate']).default('explicit_only'),
  taxDisplayNote: z
    .string()
    .trim()
    .max(300)
    .default('Pass-through Meta messaging, AI provider usage, and payment-gateway fees are billed separately.'),
});
export type GlobalPricingRules = z.infer<typeof GlobalPricingRulesSchema>;

export const DEFAULT_PRICING_RULES: GlobalPricingRules = {
  allowUserCurrencySwitch: true,
  showCurrencyCode: false,
  conversionMode: 'explicit_only',
  taxDisplayNote: 'Pass-through Meta messaging, AI provider usage, and payment-gateway fees are billed separately.',
};

export const FALLBACK_CURRENCIES: readonly GlobalCurrency[] = [
  { code: 'INR', name: 'Indian Rupee', symbol: '₹', decimalDigits: 2, formatLocale: 'en-IN', isActive: true, isDefault: true, exchangeRateToBase: null, sortOrder: 1 },
  { code: 'USD', name: 'US Dollar', symbol: '$', decimalDigits: 2, formatLocale: 'en-US', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 2 },
  { code: 'EUR', name: 'Euro', symbol: '€', decimalDigits: 2, formatLocale: 'de-DE', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 3 },
  { code: 'GBP', name: 'British Pound', symbol: '£', decimalDigits: 2, formatLocale: 'en-GB', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 4 },
  { code: 'AED', name: 'UAE Dirham', symbol: 'د.إ', decimalDigits: 2, formatLocale: 'en-AE', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 5 },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', decimalDigits: 2, formatLocale: 'en-SG', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 6 },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimalDigits: 2, formatLocale: 'en-AU', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 7 },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$', decimalDigits: 2, formatLocale: 'en-CA', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 8 },
  { code: 'SAR', name: 'Saudi Riyal', symbol: '﷼', decimalDigits: 2, formatLocale: 'en-SA', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 9 },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥', decimalDigits: 0, formatLocale: 'ja-JP', isActive: true, isDefault: false, exchangeRateToBase: null, sortOrder: 10 },
];

export const CURRENCY_COOKIE_NAME = 'bvx_currency';
export const CURRENCY_STORAGE_KEY = 'bvx_selected_currency';

export function findCurrency(code: string | null | undefined, currencies: readonly GlobalCurrency[]): GlobalCurrency | undefined {
  if (!code) return undefined;
  const upper = code.trim().toUpperCase();
  return currencies.find((c) => c.code === upper);
}

/** Single source of truth for displaying a currency symbol (e.g. `₹`, `$`, `€`, `£`). */
export function getCurrencySymbol(
  code: string | null | undefined,
  currencies: readonly GlobalCurrency[] = FALLBACK_CURRENCIES
): string {
  const upper = (code || '').trim().toUpperCase();
  if (!upper) return currencies.find((c) => c.isDefault)?.symbol ?? '₹';
  const meta = findCurrency(upper, currencies);
  if (meta?.symbol) return meta.symbol;
  try {
    const part = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: upper,
      currencyDisplay: 'narrowSymbol',
    })
      .formatToParts(0)
      .find((p) => p.type === 'currency')?.value;
    if (part) return part;
  } catch {
    // Unknown / non-ISO code — fall back cleanly to upper code
  }
  return upper;
}

/**
 * Formats a major-unit monetary value (e.g. CRM deal values, KPI totals) using the
 * centralized Super Admin currency symbol, locale, and precision. Never throws on legacy codes.
 */
export function formatMajorAmount(
  majorValue: number,
  currencyCode: string | null | undefined,
  currencies: readonly GlobalCurrency[] = FALLBACK_CURRENCIES,
  options?: { maximumFractionDigits?: number; minimumFractionDigits?: number; showCode?: boolean }
): string {
  const fallback = currencies.find((c) => c.isDefault)?.code ?? 'INR';
  const code = (currencyCode || fallback).trim().toUpperCase();
  const meta = findCurrency(code, currencies);
  const amount = Number(majorValue);
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const locale = meta?.formatLocale || 'en-IN';
  const maxFrac = options?.maximumFractionDigits ?? 0;
  const minFrac = options?.minimumFractionDigits ?? 0;

  let formatted: string;
  try {
    formatted = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    }).format(safeAmount);
  } catch {
    const sym = getCurrencySymbol(code, currencies);
    formatted = `${sym} ${new Intl.NumberFormat(locale, {
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    }).format(safeAmount)}`;
  }

  if (options?.showCode && !formatted.toUpperCase().includes(code)) {
    return `${formatted} ${code}`;
  }
  return formatted;
}

/**
 * Resolves a requested currency strictly against ACTIVE currencies; if missing
 * or inactive, falls back safely to the Super Admin's configured default currency.
 */
export function resolveActiveCurrency(
  requestedCode: string | null | undefined,
  currencies: readonly GlobalCurrency[],
  defaultCurrencyCode?: string
): string {
  const active = currencies.filter((c) => c.isActive);
  if (requestedCode) {
    const match = active.find((c) => c.code === requestedCode.trim().toUpperCase());
    if (match) return match.code;
  }
  const configuredDefault = active.find((c) => c.isDefault)?.code;
  if (configuredDefault) return configuredDefault;
  if (defaultCurrencyCode && active.some((c) => c.code === defaultCurrencyCode)) return defaultCurrencyCode;
  return active[0]?.code ?? 'INR';
}

export function fromMinorUnits(
  amountMinor: number,
  currencyOrCode: GlobalCurrency | string | undefined,
  currencies: readonly GlobalCurrency[] = FALLBACK_CURRENCIES
): number {
  const meta =
    typeof currencyOrCode === 'string' || currencyOrCode === undefined
      ? findCurrency(currencyOrCode, currencies)
      : currencyOrCode;
  const digits = meta?.decimalDigits ?? 2;
  return Number(amountMinor || 0) / 10 ** digits;
}

export function toMinorUnits(
  majorValue: number | string,
  currencyOrCode: GlobalCurrency | string | undefined,
  currencies: readonly GlobalCurrency[] = FALLBACK_CURRENCIES
): number {
  const meta =
    typeof currencyOrCode === 'string' || currencyOrCode === undefined
      ? findCurrency(currencyOrCode, currencies)
      : currencyOrCode;
  const digits = meta?.decimalDigits ?? 2;
  const num = Number(majorValue);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 10 ** digits);
}

/**
 * Formats integer minor units using the centralized currency's symbol, locale,
 * and decimal precision. Never throws on unknown/legacy ISO codes.
 */
export function formatMinorAmount(
  amountMinor: number,
  currencyCode: string,
  currencies: readonly GlobalCurrency[] = FALLBACK_CURRENCIES,
  options?: { showCode?: boolean; trimTrailingZeros?: boolean }
): string {
  const code = (currencyCode || 'INR').trim().toUpperCase();
  const meta = findCurrency(code, currencies);
  const digits = meta?.decimalDigits ?? 2;
  const major = Number(amountMinor || 0) / 10 ** digits;
  const locale = meta?.formatLocale || 'en-IN';
  const showCode = Boolean(options?.showCode);

  const isWhole = Math.abs(major - Math.round(major)) < 1e-9;
  const minFrac = options?.trimTrailingZeros && isWhole ? 0 : digits;

  let formatted: string;
  try {
    formatted = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: minFrac,
      maximumFractionDigits: digits,
    }).format(major);
  } catch {
    const sym = meta?.symbol ?? code;
    formatted = `${sym} ${major.toFixed(minFrac)}`;
  }

  if (showCode && !formatted.toUpperCase().includes(code)) {
    return `${formatted} ${code}`;
  }
  return formatted;
}

function hasLiveSupabase(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return Boolean(url && key && !url.includes('placeholder.supabase.co'));
}

export function mapCurrencyRow(row: Record<string, unknown>): GlobalCurrency {
  return {
    code: String(row.code),
    name: String(row.name),
    symbol: String(row.symbol),
    decimalDigits: Number(row.decimal_digits ?? 2),
    formatLocale: String(row.format_locale ?? 'en-IN'),
    isActive: Boolean(row.is_active),
    isDefault: Boolean(row.is_default),
    exchangeRateToBase:
      row.exchange_rate_to_base === null || row.exchange_rate_to_base === undefined
        ? null
        : Number(row.exchange_rate_to_base),
    sortOrder: Number(row.sort_order ?? 100),
  };
}

export async function getGlobalCurrencyConfig(): Promise<{
  currencies: GlobalCurrency[];
  activeCurrencies: GlobalCurrency[];
  defaultCurrency: string;
  pricingRules: GlobalPricingRules;
}> {
  if (!hasLiveSupabase()) {
    return {
      currencies: [...FALLBACK_CURRENCIES],
      activeCurrencies: [...FALLBACK_CURRENCIES],
      defaultCurrency: 'INR',
      pricingRules: DEFAULT_PRICING_RULES,
    };
  }
  try {
    const admin = createServiceClient();
    const [curRes, rulesRes] = await Promise.all([
      admin.from('currencies').select('*').order('sort_order', { ascending: true }).order('code', { ascending: true }),
      admin.from('platform_settings').select('value_json').eq('key', 'pricing.rules').maybeSingle(),
    ]);

    const currencies =
      !curRes.error && curRes.data && curRes.data.length > 0
        ? curRes.data.map((r) => mapCurrencyRow(r as Record<string, unknown>))
        : [...FALLBACK_CURRENCIES];
    const activeCurrencies = currencies.filter((c) => c.isActive);
    const defaultCurrency =
      activeCurrencies.find((c) => c.isDefault)?.code ?? activeCurrencies[0]?.code ?? 'INR';
    const parsedRules = GlobalPricingRulesSchema.safeParse(rulesRes.data?.value_json);

    return {
      currencies,
      activeCurrencies,
      defaultCurrency,
      pricingRules: parsedRules.success ? parsedRules.data : DEFAULT_PRICING_RULES,
    };
  } catch {
    return {
      currencies: [...FALLBACK_CURRENCIES],
      activeCurrencies: [...FALLBACK_CURRENCIES],
      defaultCurrency: 'INR',
      pricingRules: DEFAULT_PRICING_RULES,
    };
  }
}
