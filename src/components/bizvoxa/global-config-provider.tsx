'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { DEFAULT_BRAND_CONFIG, type BrandConfig } from '@/lib/branding/config';
import {
  CURRENCY_COOKIE_NAME,
  CURRENCY_STORAGE_KEY,
  DEFAULT_PRICING_RULES,
  FALLBACK_CURRENCIES,
  formatMinorAmount,
  resolveActiveCurrency,
  type GlobalCurrency,
  type GlobalPricingRules,
} from '@/lib/currency/global';

export interface GlobalConfigValue {
  brand: BrandConfig;
  currencies: GlobalCurrency[];
  defaultCurrency: string;
  selectedCurrency: string;
  pricingRules: GlobalPricingRules;
  setSelectedCurrency: (code: string) => void;
  refreshGlobalConfig: () => Promise<void>;
  formatMinor: (amountMinor: number, explicitCurrency?: string, trimTrailingZeros?: boolean) => string;
}

const DEFAULT_VALUE: GlobalConfigValue = {
  brand: DEFAULT_BRAND_CONFIG,
  currencies: [...FALLBACK_CURRENCIES],
  defaultCurrency: 'INR',
  selectedCurrency: 'INR',
  pricingRules: DEFAULT_PRICING_RULES,
  setSelectedCurrency: () => undefined,
  refreshGlobalConfig: async () => undefined,
  formatMinor: (amountMinor, explicitCurrency, trimTrailingZeros) =>
    formatMinorAmount(amountMinor, explicitCurrency ?? 'INR', FALLBACK_CURRENCIES, { trimTrailingZeros }),
};

const GlobalConfigContext = createContext<GlobalConfigValue>(DEFAULT_VALUE);

export function GlobalConfigProvider({
  initialBrand,
  initialCurrencies,
  initialDefaultCurrency,
  initialSelectedCurrency,
  initialPricingRules,
  children,
}: {
  initialBrand: BrandConfig;
  initialCurrencies: GlobalCurrency[];
  initialDefaultCurrency: string;
  initialSelectedCurrency?: string;
  initialPricingRules: GlobalPricingRules;
  children: ReactNode;
}) {
  const [brand, setBrand] = useState<BrandConfig>(initialBrand);
  const [currencies, setCurrencies] = useState<GlobalCurrency[]>(initialCurrencies);
  const [defaultCurrency, setDefaultCurrency] = useState<string>(initialDefaultCurrency);
  const [pricingRules, setPricingRules] = useState<GlobalPricingRules>(initialPricingRules);
  const [selectedCurrency, setSelectedCurrencyState] = useState<string>(() =>
    resolveActiveCurrency(initialSelectedCurrency, initialCurrencies, initialDefaultCurrency)
  );

  const setSelectedCurrency = useCallback(
    (code: string) => {
      const resolved = resolveActiveCurrency(code, currencies, defaultCurrency);
      setSelectedCurrencyState(resolved);
      try {
        document.cookie = `${CURRENCY_COOKIE_NAME}=${encodeURIComponent(resolved)}; path=/; max-age=31536000; SameSite=Lax`;
        window.localStorage.setItem(CURRENCY_STORAGE_KEY, resolved);
      } catch {
        // Ignore storage errors in restricted browsing modes
      }
    },
    [currencies, defaultCurrency]
  );

  const refreshGlobalConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/public/global-config', { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as {
        brand: BrandConfig;
        currencies: GlobalCurrency[];
        defaultCurrency: string;
        pricingRules: GlobalPricingRules;
      };
      setBrand(body.brand);
      setCurrencies(body.currencies);
      setDefaultCurrency(body.defaultCurrency);
      setPricingRules(body.pricingRules);
      setSelectedCurrencyState((prev) => resolveActiveCurrency(prev, body.currencies, body.defaultCurrency));
    } catch {
      // Keep current config on transient network error
    }
  }, []);

  const formatMinor = useCallback(
    (amountMinor: number, explicitCurrency?: string, trimTrailingZeros = false) =>
      formatMinorAmount(amountMinor, explicitCurrency ?? selectedCurrency, currencies, {
        showCode: pricingRules.showCurrencyCode,
        trimTrailingZeros,
      }),
    [currencies, pricingRules.showCurrencyCode, selectedCurrency]
  );

  const value = useMemo<GlobalConfigValue>(
    () => ({
      brand,
      currencies,
      defaultCurrency,
      selectedCurrency,
      pricingRules,
      setSelectedCurrency,
      refreshGlobalConfig,
      formatMinor,
    }),
    [
      brand,
      currencies,
      defaultCurrency,
      selectedCurrency,
      pricingRules,
      setSelectedCurrency,
      refreshGlobalConfig,
      formatMinor,
    ]
  );

  return <GlobalConfigContext.Provider value={value}>{children}</GlobalConfigContext.Provider>;
}

export function useGlobalConfig(): GlobalConfigValue {
  return useContext(GlobalConfigContext);
}
