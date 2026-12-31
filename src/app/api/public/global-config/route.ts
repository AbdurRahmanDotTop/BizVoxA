import { NextResponse } from 'next/server';
import { getGlobalBrandConfig } from '@/lib/branding/config';
import { getGlobalCurrencyConfig } from '@/lib/currency/global';

export const dynamic = 'force-dynamic';

/** Public read-only endpoint for centralized brand logo, active currencies & pricing rules. */
export async function GET() {
  const [brand, cur] = await Promise.all([
    getGlobalBrandConfig(),
    getGlobalCurrencyConfig(),
  ]);
  return NextResponse.json(
    {
      brand,
      currencies: cur.activeCurrencies,
      defaultCurrency: cur.defaultCurrency,
      pricingRules: cur.pricingRules,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
