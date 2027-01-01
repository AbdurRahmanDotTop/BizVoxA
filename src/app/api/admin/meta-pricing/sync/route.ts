import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { syncMetaWhatsAppPricing } from '@/lib/whatsapp/meta-pricing-sync';

export const maxDuration = 60;

const SyncBodySchema = z
  .object({
    force: z.boolean().optional(),
  })
  .optional();

/**
 * Manual Super Admin trigger for official Meta WhatsApp pricing synchronization.
 * Delegates to the exact same `syncMetaWhatsAppPricing()` engine used by the
 * 24-hour Cloudflare Cron Trigger — zero duplicated logic.
 */
export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const rawBody = await request.json().catch(() => undefined);
    const parsed = SyncBodySchema.safeParse(rawBody);
    const force = parsed.success ? Boolean(parsed.data?.force) : false;

    const result = await syncMetaWhatsAppPricing({
      triggerSource: 'manual',
      triggeredBy: operator.userId,
      force,
    });

    if (result.status === 'already_running') {
      return NextResponse.json({ ok: false, data: result, error: result.message }, { status: 409 });
    }
    if (result.status === 'failed') {
      return NextResponse.json({ ok: false, data: result, error: result.message }, { status: 502 });
    }
    return NextResponse.json({ ok: true, data: result });
  } catch (err) {
    return toErrorResponse(err);
  }
}
