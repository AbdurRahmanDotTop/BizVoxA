import { NextResponse, type NextRequest } from 'next/server';
import { getLivePublicPricingPayload } from '@/lib/cms/live-pricing';

export const dynamic = 'force-dynamic';

/**
 * Public read-only multi-currency CMS pricing payload backed by live
 * `public.plans`, `public.currencies`, and `public.plan_prices`.
 */
export async function GET(request: NextRequest) {
  const requestedCurrency = request.nextUrl.searchParams.get('currency') ?? undefined;
  const payload = await getLivePublicPricingPayload(requestedCurrency);
  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
