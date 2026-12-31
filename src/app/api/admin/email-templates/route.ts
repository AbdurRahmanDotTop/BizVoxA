import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { resolveSiteOrigin } from '@/lib/config/site-url';
import { createServiceClient } from '@/lib/supabase/service';
import {
  ALL_LIFECYCLE_EVENTS,
  EMAIL_TEMPLATE_PLACEHOLDERS,
  getSupabaseAuthEmailTemplates,
  renderLifecycleEmail,
  renderLifecycleEmailWithOverride,
  type EmailTemplateOverride,
  type LifecycleEmailEvent,
} from '@/lib/email/templates';
import { DEFAULT_EMAIL_FROM } from '@/lib/email/adapter';

export const dynamic = 'force-dynamic';

const UpsertEmailTemplateSchema = z.object({
  eventKey: z.enum(ALL_LIFECYCLE_EVENTS as unknown as [LifecycleEmailEvent, ...LifecycleEmailEvent[]]),
  label: z.string().trim().min(2).max(100),
  subjectTemplate: z.string().trim().min(4).max(200),
  headingTemplate: z.string().trim().min(2).max(160),
  bodyHtmlTemplate: z.string().trim().min(10).max(5000),
  textTemplate: z.string().trim().max(5000).optional().nullable(),
  ctaLabel: z.string().trim().max(80).optional().nullable(),
  badgeText: z.string().trim().max(40).optional().nullable(),
  badgeTone: z.enum(['teal', 'amber', 'red', 'blue']).default('teal'),
  secondaryNote: z.string().trim().max(600).optional().nullable(),
  isActive: z.boolean().default(true),
});

function buildSampleVars(siteOrigin: string) {
  return {
    recipientName: 'Priya Sharma',
    companyName: 'Sunrise Dental Care',
    planName: 'Growth',
    previousPlanName: 'Starter',
    billingInterval: 'Monthly',
    amountLabel: 'INR 2,499',
    currency: 'INR',
    referenceId: 'UTR2026123100991',
    paymentMethod: 'UPI / QR / VPA',
    rejectionReason: 'UTR reference did not match bank statement amount.',
    expiryDate: '31 Jan 2027',
    userEmail: 'owner@sunrisedental.in',
    actionUrl: `${siteOrigin}/onboarding/activate`,
  };
}

/**
 * Super Admin Email Templates Management API.
 * - GET: lists all 15 lifecycle templates (merged with DB overrides), 5 Supabase Auth templates,
 *        placeholders, honest Brevo/SMTP disclosure, and recent delivery logs.
 * - PUT: creates or updates a custom DB override for a lifecycle event.
 * - DELETE: removes the custom override for `?event=<key>` (restores approved BizVoxa default).
 */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const siteOrigin = resolveSiteOrigin(request);
    const sampleVars = buildSampleVars(siteOrigin);
    const admin = createServiceClient();

    const [overridesRes, logsRes] = await Promise.all([
      admin
        .from('email_templates')
        .select('event_key, label, subject_template, heading_template, body_html_template, text_template, cta_label, badge_text, badge_tone, secondary_note, is_active, updated_at')
        .order('event_key', { ascending: true }),
      admin
        .from('email_delivery_logs')
        .select('id, event_key, recipient_email, subject, provider, status, message_id, error_code, created_at')
        .order('created_at', { ascending: false })
        .limit(40),
    ]);

    const overrideByEvent = new Map<string, EmailTemplateOverride & { updated_at?: string }>();
    for (const row of overridesRes.data ?? []) {
      overrideByEvent.set(row.event_key, row as EmailTemplateOverride & { updated_at?: string });
    }

    const lifecycleTemplates = ALL_LIFECYCLE_EVENTS.map((ev) => {
      const ov = overrideByEvent.get(ev) ?? null;
      const rendered = renderLifecycleEmailWithOverride(ev, sampleVars, ov, siteOrigin);
      const builtIn = renderLifecycleEmail(ev, sampleVars, siteOrigin);
      return {
        ...rendered,
        defaultSubject: builtIn.subject,
        override: ov
          ? {
              subjectTemplate: ov.subject_template,
              headingTemplate: ov.heading_template,
              bodyHtmlTemplate: ov.body_html_template,
              textTemplate: ov.text_template ?? '',
              ctaLabel: ov.cta_label ?? '',
              badgeText: ov.badge_text ?? '',
              badgeTone: ov.badge_tone ?? 'teal',
              secondaryNote: ov.secondary_note ?? '',
              isActive: ov.is_active,
              updatedAt: ov.updated_at ?? null,
            }
          : null,
      };
    });

    return NextResponse.json({
      brevoConfigured: Boolean(process.env.BREVO_API_KEY),
      siteOrigin,
      senderAddress: DEFAULT_EMAIL_FROM,
      placeholders: EMAIL_TEMPLATE_PLACEHOLDERS,
      smtpDisclosure:
        'App lifecycle emails (and verification/password-reset emails when BREVO_API_KEY is set) send via Brevo API using the templates configured below. On Supabase Free tier, Supabase blocks modifying Auth email templates while using the default mailer ("Supabase Auth <noreply@mail.app.supabase.io>"). Set BREVO_API_KEY in Cloudflare secrets (and enable Custom SMTP in Supabase Dashboard → Authentication → SMTP Settings) to send 100% BizVoxa-branded emails from Support@BizVoxa.Top.',
      lifecycleTemplates,
      supabaseAuthTemplates: getSupabaseAuthEmailTemplates(siteOrigin),
      deliveryLogs: logsRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const ctx = await requirePlatformRole('super_admin');
    const parsed = UpsertEmailTemplateSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Please check template fields.', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const base = renderLifecycleEmail(d.eventKey, {}, resolveSiteOrigin(request));
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('email_templates')
      .upsert(
        {
          event_key: d.eventKey,
          category: base.category,
          label: d.label,
          subject_template: d.subjectTemplate,
          heading_template: d.headingTemplate,
          body_html_template: d.bodyHtmlTemplate,
          text_template: d.textTemplate || null,
          cta_label: d.ctaLabel || null,
          badge_text: d.badgeText || null,
          badge_tone: d.badgeTone,
          secondary_note: d.secondaryNote || null,
          is_active: d.isActive,
          updated_by: ctx.userId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'event_key' }
      )
      .select('*')
      .single();

    if (error || !data) {
      return NextResponse.json({ error: 'Could not save email template override.' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      actor_user_id: ctx.userId,
      actor_platform_role: 'super_admin',
      action: 'platform.email_template_updated',
      target_type: 'email_template',
      target_id: data.id,
      metadata: { event_key: d.eventKey, is_active: d.isActive },
    });

    return NextResponse.json({ ok: true, template: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requirePlatformRole('super_admin');
    const eventKey = request.nextUrl.searchParams.get('event')?.trim() ?? '';
    if (!ALL_LIFECYCLE_EVENTS.includes(eventKey as LifecycleEmailEvent)) {
      return NextResponse.json({ error: 'Valid event query parameter is required.' }, { status: 400 });
    }
    const admin = createServiceClient();
    await admin.from('email_templates').delete().eq('event_key', eventKey);
    await admin.from('audit_logs').insert({
      actor_user_id: ctx.userId,
      actor_platform_role: 'super_admin',
      action: 'platform.email_template_reset',
      target_type: 'email_template',
      metadata: { event_key: eventKey },
    });
    return NextResponse.json({ ok: true, resetEvent: eventKey });
  } catch (err) {
    return toErrorResponse(err);
  }
}
