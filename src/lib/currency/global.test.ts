import { describe, expect, it } from 'vitest';
import {
  FALLBACK_CURRENCIES,
  formatMajorAmount,
  formatMinorAmount,
  fromMinorUnits,
  getCurrencySymbol,
  resolveActiveCurrency,
  toMinorUnits,
} from './global';
import { BrandConfigSchema } from '@/lib/branding/config';

describe('Global Multi-Currency & Branding Config', () => {
  it('formats minor units honoring decimal precision and locale (INR, USD, JPY)', () => {
    const inr = formatMinorAmount(149900, 'INR', FALLBACK_CURRENCIES, { trimTrailingZeros: true });
    expect(inr).toContain('1,499');
    expect(inr).toContain('₹');

    const usd = formatMinorAmount(2950, 'USD', FALLBACK_CURRENCIES, { showCode: true });
    expect(usd).toContain('$29.50');
    expect(usd).toContain('USD');

    const jpy = formatMinorAmount(1500, 'JPY', FALLBACK_CURRENCIES);
    expect(jpy).toContain('1,500');
    expect(jpy).not.toContain('.00');
  });

  it('converts major/minor units safely for 0-decimal and 2-decimal currencies', () => {
    expect(toMinorUnits('19.99', 'USD', FALLBACK_CURRENCIES)).toBe(1999);
    expect(fromMinorUnits(1999, 'USD', FALLBACK_CURRENCIES)).toBe(19.99);
    expect(toMinorUnits('1500', 'JPY', FALLBACK_CURRENCIES)).toBe(1500);
    expect(fromMinorUnits(1500, 'JPY', FALLBACK_CURRENCIES)).toBe(1500);
  });

  it('resolves symbols and formats major deal amounts dynamically without hardcoded $', () => {
    expect(getCurrencySymbol('INR', FALLBACK_CURRENCIES)).toBe('₹');
    expect(getCurrencySymbol('USD', FALLBACK_CURRENCIES)).toBe('$');
    expect(getCurrencySymbol('EUR', FALLBACK_CURRENCIES)).toBe('€');
    expect(getCurrencySymbol('GBP', FALLBACK_CURRENCIES)).toBe('£');
    expect(getCurrencySymbol('AED', FALLBACK_CURRENCIES)).toBe('د.إ');

    const inr = formatMajorAmount(12500, 'INR', FALLBACK_CURRENCIES);
    expect(inr).toContain('₹');
    expect(inr).toContain('12,500');

    const usd = formatMajorAmount(12500, 'USD', FALLBACK_CURRENCIES);
    expect(usd).toContain('$');
    expect(usd).toContain('12,500');

    const bad = formatMajorAmount(500, 'ZZZ', FALLBACK_CURRENCIES);
    expect(bad).toContain('ZZZ');
    expect(bad).toContain('500');
  });

  it('rejects inactive currencies and falls back to Super Admin default', () => {
    const custom = [
      { ...FALLBACK_CURRENCIES[0], code: 'INR', isActive: true, isDefault: false },
      { ...FALLBACK_CURRENCIES[1], code: 'USD', isActive: true, isDefault: true },
      { ...FALLBACK_CURRENCIES[2], code: 'EUR', isActive: false, isDefault: false },
    ];
    expect(resolveActiveCurrency('EUR', custom)).toBe('USD');
    expect(resolveActiveCurrency('ZZZ', custom)).toBe('USD');
    expect(resolveActiveCurrency('INR', custom)).toBe('INR');
  });

  it('blocks unsafe javascript:/data: logo URLs and allows /brand/ and https://', () => {
    expect(
      BrandConfigSchema.safeParse({
        brandName: 'BizVoxa',
        iconUrl: '/brand/bizvoxa-icon.svg',
        fullLogoUrl: 'https://cdn.bizvoxa.top/logo.svg',
        tagline: 'Valid tagline',
      }).success
    ).toBe(true);

    expect(
      BrandConfigSchema.safeParse({
        brandName: 'BizVoxa',
        iconUrl: 'javascript:alert(1)',
        fullLogoUrl: '/brand/bizvoxa-logo.svg',
        tagline: 'XSS attempt',
      }).success
    ).toBe(false);

    expect(
      BrandConfigSchema.safeParse({
        brandName: 'BizVoxa',
        iconUrl: 'data:text/html,<script>alert(1)</script>',
        fullLogoUrl: '/brand/bizvoxa-logo.svg',
        tagline: 'Data URI attempt',
      }).success
    ).toBe(false);
  });
});
