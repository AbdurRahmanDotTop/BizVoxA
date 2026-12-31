import { NextResponse } from 'next/server';
import { getLivePublicPricingPayload } from '@/lib/cms/live-pricing';

export const dynamic = 'force-dynamic';

/**
 * Public read-only CMS pricing/catalog payload backed by live `public.plans`.
 * Never exposes private tenant rows, secrets, or invented rupee amounts.
 */
export async function GET() {
  const payload = await getLivePublicPricingPayload();
  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
