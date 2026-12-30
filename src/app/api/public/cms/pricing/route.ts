import { NextResponse } from 'next/server';
import { getPublicPricingPayload } from '@/lib/cms/catalog';

export const dynamic = 'force-dynamic';

/**
 * Public read-only CMS pricing/catalog payload (PRD-P1 §P1.4, PRD-P2 §P2.3).
 * Never exposes private tenant rows, secrets, or invented rupee amounts.
 */
export async function GET() {
  const payload = getPublicPricingPayload();
  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
    },
  });
}
