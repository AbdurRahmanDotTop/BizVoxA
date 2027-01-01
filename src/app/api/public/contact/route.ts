import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { BrevoEmailAdapter, renderBizVoxaEmailHtml } from '@/lib/email/adapter';
import { emitLog } from '@/lib/observability/redact-logger';
import { createServiceClient } from '@/lib/supabase/service';
import { generateReferenceCode } from '@/lib/booking/platform-schedule';
import { loadPlatformScheduleConfig } from '@/lib/booking/platform-schedule-server';

const ContactSchema = z.object({
  name: z.string().trim().min(2, 'Please enter your full name (at least 2 characters).').max(120),
  email: z.string().trim().email('Please enter a valid email address.').max(180),
  phone: z.string().trim().max(24).optional().or(z.literal('')),
  company: z.string().trim().max(160).optional().or(z.literal('')),
  subject: z.string().trim().max(160).optional().or(z.literal('')),
  message: z.string().trim().min(10, 'Please describe how we can help (at least 10 characters).').max(2000),
  consent: z.literal(true, {
    error: 'Consent is required to submit this form.',
  }),
  website: z.string().max(0).optional(), // honeypot
});

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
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
    const firstIssue = parsed.error.issues[0]?.message;
    return NextResponse.json(
      {
        error: firstIssue || 'Please check the form fields.',
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const data = parsed.data;
  let phoneE164: string | null = null;
  if (data.phone) {
    const num = parsePhoneNumberFromString(data.phone, 'IN');
    if (!num?.isValid()) {
      return NextResponse.json(
        { error: 'Please enter a valid phone number (e.g. +91 98000 00000).' },
        { status: 400 }
      );
    }
    phoneE164 = num.number;
  }

  const requestId = crypto.randomUUID();
  const referenceCode = generateReferenceCode('contact', requestId.replaceAll('-', ''));
  const ipHash = crypto.createHash('sha256').update(ip).digest('hex');
  const submittedAt = new Date().toISOString();
  let persistedId: string = requestId;

  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const admin = createServiceClient();
      const { data: inserted, error } = await admin
        .from('public_inquiries')
        .insert({
          kind: 'contact',
          name: data.name,
          email: data.email,
          phone_e164: phoneE164,
          company: data.company || null,
          subject: data.subject || null,
          message: data.message,
          timezone: 'Asia/Kolkata',
          reference_code: referenceCode,
          consent_version: 'dpdp-2026-12',
          consented_at: submittedAt,
          updated_at: submittedAt,
          ip_hash: ipHash,
          status: 'new',
        })
        .select('id, reference_code')
        .single();

      if (error) {
        emitLog('error', 'public_contact_db_persist_failed', {
          request_id: requestId,
          error_code: error.code ?? error.message,
        });
        return NextResponse.json(
          { error: 'Could not save your inquiry right now. Please try again in a moment.' },
          { status: 500 }
        );
      }
      if (inserted?.id) persistedId = inserted.id;
    } catch (err) {
      emitLog('error', 'public_contact_db_persist_threw', {
        request_id: requestId,
        error_code: err instanceof Error ? err.message : 'db_error',
      });
      return NextResponse.json(
        { error: 'Could not save your inquiry right now. Please try again in a moment.' },
        { status: 500 }
      );
    }
  }

  emitLog('info', 'public_contact_submitted', {
    request_id: requestId,
    meta: {
      has_phone: Boolean(phoneE164),
      has_company: Boolean(data.company),
      has_subject: Boolean(data.subject),
      consent_version: 'dpdp-2026-12',
    },
  });

  // Notify ops via Brevo (dry-run safe when BREVO_API_KEY is unset).
  const scheduleCfg = await loadPlatformScheduleConfig().catch(() => null);
  const opsEmail = scheduleCfg?.defaultNotificationEmail || 'Support@BizVoxa.Top';
  const mailer = new BrevoEmailAdapter(process.env.BREVO_API_KEY);
  await mailer
    .sendEmail({
      to: [{ email: opsEmail, name: 'BizVoxa Support' }],
      replyTo: data.email,
      subject: data.subject
        ? `Contact Inquiry: ${data.subject} (${referenceCode})`
        : `New Contact Inquiry – BizVoxa (${referenceCode})`,
      html: renderBizVoxaEmailHtml({
        preheader: `Contact inquiry from ${data.name}`,
        badgeText: 'Support Inquiry',
        badgeTone: 'blue',
        heading: 'New Contact Inquiry',
        bodyHtml: `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px 0;background:#F7F9FC;border:1px solid #E4E9F0;border-radius:10px;">
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;width:32%;">Reference</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#006B5C;text-align:right;font-family:monospace;">${escapeHtml(referenceCode)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Name</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.name)}</td></tr>
          <tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Email</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.email)}</td></tr>
          ${phoneE164 ? `<tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Phone</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(phoneE164)}</td></tr>` : ''}
          ${data.company ? `<tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Company</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.company)}</td></tr>` : ''}
          ${data.subject ? `<tr><td style="padding:9px 14px;font-size:13px;color:#667085;border-top:1px solid #E4E9F0;">Subject</td><td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;border-top:1px solid #E4E9F0;text-align:right;">${escapeHtml(data.subject)}</td></tr>` : ''}
        </table>
        <p style="margin:0;white-space:pre-wrap;">${escapeHtml(data.message)}</p>`,
      }),
      text: `Contact (${referenceCode}) from ${data.name} (${data.email})${data.subject ? ` | Subject: ${data.subject}` : ''}: ${data.message}`,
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
      id: persistedId,
      referenceId: referenceCode,
      referenceCode,
      subject: data.subject || null,
      submittedAt,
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
