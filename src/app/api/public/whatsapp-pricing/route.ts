import { NextResponse, type NextRequest } from 'next/server';
import { getPublicMetaWhatsAppPricing } from '@/lib/whatsapp/meta-pricing-sync';
import { META_SUPPORTED_CURRENCIES } from '@/lib/whatsapp/meta-pricing-catalog';

export const dynamic = 'force-dynamic';

/** Public read-only endpoint returning verified Meta WhatsApp rate cards only. */
export async function GET(request: NextRequest) {
  const rawCur = (request.nextUrl.searchParams.get('currency') ?? 'INR').toUpperCase();
  const currency = META_SUPPORTED_CURRENCIES.includes(rawCur as (typeof META_SUPPORTED_CURRENCIES)[number])
    ? rawCur
    : 'INR';
  const market = (request.nextUrl.searchParams.get('market') ?? '').trim().slice(0, 100) || undefined;

  const payload = await getPublicMetaWhatsAppPricing(currency, market);
  return NextResponse.json(payload, {
    headers: { 'Cache-Control': 'public, max-age=300, s-maxage=300' },
  });
}
