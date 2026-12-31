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
  persistAccount = false,
  disabled = false,
}: {
  value?: string;
  onChange?: (code: string) => void;
  ariaLabel?: string;
  className?: string;
  compact?: boolean;
  persistAccount?: boolean;
  disabled?: boolean;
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
    if (persistAccount) {
      // Persist to `accounts.default_currency` + cookie on the backend for cross-session sync
      // (silently ignored for non-admin roles who retain cookie/localStorage persistence).
      void fetch('/api/account', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ defaultCurrency: nextCode }),
      }).catch(() => undefined);
    }
  }

  return (
    <select
      aria-label={ariaLabel}
      disabled={disabled}
      value={active.some((c) => c.code === effectiveValue) ? effectiveValue : (active[0]?.code ?? 'INR')}
      onChange={(e) => handleChange(e.target.value)}
      className={
        className ||
        (compact
          ? 'rounded-lg border border-border bg-card px-2.5 py-1.5 font-mono text-xs font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-[#006B5C] disabled:cursor-not-allowed disabled:opacity-60'
          : 'rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-2 focus-visible:outline-[#006B5C] disabled:cursor-not-allowed disabled:opacity-60')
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
