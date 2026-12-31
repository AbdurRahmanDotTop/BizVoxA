'use client';

import { useGlobalConfig } from './global-config-provider';

/**
 * Reusable global currency dropdown — single UI source of truth.
 * Displays ONLY active currencies configured in Super Admin.
 * Omit `value`/`onChange` to bind directly to the global selected currency.
 */
export function CurrencySelector({
  value,
  onChange,
  ariaLabel = 'Select currency',
  className = '',
  compact = false,
}: {
  value?: string;
  onChange?: (code: string) => void;
  ariaLabel?: string;
  className?: string;
  compact?: boolean;
}) {
  const { currencies, selectedCurrency, setSelectedCurrency } = useGlobalConfig();
  const active = currencies.filter((c) => c.isActive);
  const effectiveValue = value ?? selectedCurrency;

  function handleChange(nextCode: string) {
    if (onChange) {
      onChange(nextCode);
    } else {
      setSelectedCurrency(nextCode);
    }
  }

  return (
    <select
      aria-label={ariaLabel}
      value={active.some((c) => c.code === effectiveValue) ? effectiveValue : (active[0]?.code ?? 'INR')}
      onChange={(e) => handleChange(e.target.value)}
      className={
        className ||
        (compact
          ? 'rounded-lg border border-border bg-card px-2.5 py-1.5 font-mono text-xs font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-[#006B5C]'
          : 'rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-2 focus-visible:outline-[#006B5C]')
      }
    >
      {active.map((c) => (
        <option key={c.code} value={c.code}>
          {compact ? `${c.code} (${c.symbol})` : `${c.code} · ${c.symbol} — ${c.name}`}
        </option>
      ))}
    </select>
  );
}
