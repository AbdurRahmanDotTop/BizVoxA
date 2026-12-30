import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { checkRateLimit } from '@/lib/rate-limit';
import { BrevoEmailAdapter, renderBizVoxaEmailHtml } from '@/lib/email/adapter';
import { emitLog } from '@/lib/observability/redact-logger';
import { createServiceClient } from '@/lib/supabase/service';

const ContactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(180),
  phone: z.string().trim().max(24).optional().or(z.literal('')),
  company: z.string().trim().max(160).optional().or(z.literal('')),
  message: z.string().trim().min(10).max(2000),
  consent: z.literal(true, {
    error: 'Consent is required to submit this form.',
  }),
  website: z.string().max(0).optional(), // honeypot
});

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown';
  const rl = checkRateLimit(`public-contact:${ip}`, { limit: 5, windowMs: 60_000 });
  if (!rl.success) {
    return NextResponse.json(
      { error: 'Too many requests. Please try again in a minute.' },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = ContactSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please check the form fields.', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const data = parsed.data;
  let phoneE164: string | null = null;
  if (data.phone) {
    const num = parsePhoneNumberFromString(data.phone, 'IN');
    if (!num?.isValid()) {
      return NextResponse.json(
        { error: 'Please enter a valid phone number.' },
        { status: 400 }
      );
    }
    phoneE164 = num.number;
  }

  const requestId = crypto.randomUUID();
  const ipHash = crypto.createHash('sha256').update(ip).digest('hex');

  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const admin = createServiceClient();
      await admin.from('public_inquiries').insert({
        kind: 'contact',
        name: data.name,
        email: data.email,
        phone_e164: phoneE164,
        company: data.company || null,
        message: data.message,
        timezone: 'Asia/Kolkata',
        consent_version: 'dpdp-2026-12',
        consented_at: new Date().toISOString(),
        ip_hash: ipHash,
        status: 'new',
      });
    } catch (err) {
      emitLog('warn', 'public_contact_db_persist_failed', {
        request_id: requestId,
        error_code: err instanceof Error ? err.message : 'db_error',
      });
    }
  }

  emitLog('info', 'public_contact_submitted', {
    request_id: requestId,
    meta: {
      has_phone: Boolean(phoneE164),
      has_company: Boolean(data.company),
      consent_version: 'dpdp-2026-12',
    },
  });

  // Notify ops if Brevo is configured (dry-run safe when unset).
  const mailer = new BrevoEmailAdapter(process.env.BREVO_API_KEY);
  await mailer
    .sendEmail({
      to: [{ email: 'Support@BizVoxa.Top', name: 'BizVoxa Support' }],
      replyTo: data.email,
      subject: `BizVoxa Contact Request (${requestId.slice(0, 8)})`,
      html: renderBizVoxaEmailHtml({
        heading: 'New Contact Inquiry',
        bodyHtml: `<p><strong>Name:</strong> ${escapeHtml(data.name)}</p><p><strong>Email:</strong> ${escapeHtml(data.email)}</p>${phoneE164 ? `<p><strong>Phone:</strong> ${escapeHtml(phoneE164)}</p>` : ''}${data.company ? `<p><strong>Company:</strong> ${escapeHtml(data.company)}</p>` : ''}<p>${escapeHtml(data.message)}</p>`,
      }),
      text: `Contact from ${data.name} (${data.email}): ${data.message}`,
      tags: ['public-contact'],
    })
    .catch((err) => {
      emitLog('warn', 'public_contact_email_failed', {
        request_id: requestId,
        error_code: err instanceof Error ? err.message : 'email_error',
      });
    });

  return NextResponse.json(
    {
      ok: true,
      referenceId: requestId.slice(0, 8),
      message: 'Thanks — your inquiry has been received. Our team will respond shortly.',
    },
    { status: 201 }
  );
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
