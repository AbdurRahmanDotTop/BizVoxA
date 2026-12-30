import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { checkRateLimit } from '@/lib/rate-limit';
import { emitLog } from '@/lib/observability/redact-logger';

const BookDemoSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(180),
  phone: z.string().trim().min(7).max(24),
  company: z.string().trim().min(2).max(160),
  teamSize: z.enum(['1-5', '6-20', '21-100', '100+']).optional(),
  preferredDate: z.string().trim().min(8).max(32),
  preferredSlot: z.string().trim().min(3).max(40),
  timezone: z.string().trim().min(3).max(64).default('Asia/Kolkata'),
  focus: z.string().trim().max(500).optional().or(z.literal('')),
  consent: z.literal(true, {
    error: 'Consent is required to book a demo.',
  }),
  website: z.string().max(0).optional(), // honeypot
});

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown';
  const rl = checkRateLimit(`public-demo:${ip}`, { limit: 5, windowMs: 60_000 });
  if (!rl.success) {
    return NextResponse.json(
      { error: 'Too many demo requests. Please try again shortly.' },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = BookDemoSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please complete all required fields.', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const parsedPhone = parsePhoneNumberFromString(parsed.data.phone, 'IN');
  if (!parsedPhone?.isValid()) {
    return NextResponse.json(
      { error: 'Please enter a valid WhatsApp/phone number.' },
      { status: 400 }
    );
  }

  const requestId = crypto.randomUUID();
  emitLog('info', 'public_demo_requested', {
    request_id: requestId,
    meta: {
      timezone: parsed.data.timezone,
      preferredDate: parsed.data.preferredDate,
      teamSize: parsed.data.teamSize ?? 'unspecified',
      consent_version: 'dpdp-2026-12',
    },
  });

  return NextResponse.json(
    {
      ok: true,
      referenceId: requestId.slice(0, 8),
      message:
        'Demo request recorded. Live calendar confirmation switches on once the BizVoxa booking engine is connected to production.',
    },
    { status: 201 }
  );
}
