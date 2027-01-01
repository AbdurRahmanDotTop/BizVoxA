import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { syncMetaWhatsAppPricing } from '@/lib/whatsapp/meta-pricing-sync';

export const maxDuration = 60;

function isAuthorizedCron(request: Request): { ok: boolean; status: 401 | 503; error: string } {
  const expected = process.env.META_PRICING_CRON_SECRET || process.env.AUTOMATION_CRON_SECRET;
  if (!expected) {
    return { ok: false, status: 503, error: 'cron not configured' };
  }
  const supplied = request.headers.get('x-cron-secret') ?? '';
  const suppliedBuf = Buffer.from(supplied);
  const expectedBuf = Buffer.from(expected);
  if (suppliedBuf.length !== expectedBuf.length || !timingSafeEqual(suppliedBuf, expectedBuf)) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  return { ok: true, status: 401, error: '' };
}

/**
 * Protected 24-hour cron endpoint sharing the exact same `syncMetaWhatsAppPricing()`
 * engine as the manual Super Admin button and Cloudflare Cron Trigger.
 */
async function handleCron(request: Request) {
  const auth = isAuthorizedCron(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const result = await syncMetaWhatsAppPricing({ triggerSource: 'api_cron' });
  const status =
    result.status === 'already_running' ? 409 : result.status === 'failed' ? 502 : 200;
  return NextResponse.json({ ok: result.status !== 'failed' && result.status !== 'already_running', data: result }, { status });
}

export async function GET(request: Request) {
  return handleCron(request);
}

export async function POST(request: Request) {
  return handleCron(request);
}
