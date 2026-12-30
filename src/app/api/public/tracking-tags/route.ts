import { NextResponse, type NextRequest } from 'next/server';
import { getActiveTrackingTags, isDashboardPath } from '@/lib/tracking/tags';

export const dynamic = 'force-dynamic';

/** Public read of enabled, non-secret tracking tags (safe for client hydration). */
export async function GET(request: NextRequest) {
  const path = request.nextUrl.searchParams.get('path') ?? '/';
  const onDashboard = isDashboardPath(path);
  const { tags, source } = await getActiveTrackingTags();

  const matching = tags.filter((tag) => {
    if (!tag.enabled) return false;
    if (tag.scope === 'all') return true;
    return tag.scope === 'dashboard' ? onDashboard : !onDashboard;
  });

  return NextResponse.json({
    data: matching,
    source,
  });
}
