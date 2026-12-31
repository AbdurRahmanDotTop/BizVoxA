import { NextResponse } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import {
  ALL_LIFECYCLE_EVENTS,
  getSupabaseAuthEmailTemplates,
  renderLifecycleEmail,
} from '@/lib/email/templates';
import { DEFAULT_EMAIL_FROM } from '@/lib/email/adapter';

export const dynamic = 'force-dynamic';

/**
 * Super Admin Email Templates Preview & Supabase Auth Go-Template Export API.
 * Strictly read-only, zero secrets exposed.
 */
export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const siteOrigin = (process.env.NEXT_PUBLIC_SITE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const sampleVars = {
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

    return NextResponse.json({
      brevoConfigured: Boolean(process.env.BREVO_API_KEY),
      senderAddress: DEFAULT_EMAIL_FROM,
      smtpDisclosure:
        'Transmitted app lifecycle emails use Brevo (when BREVO_API_KEY is configured). To change Supabase Auth emails from "Supabase Auth <noreply@mail.app.supabase.io>" to "BizVoxa <Support@BizVoxa.Top>", paste the Supabase Auth templates below AND enable Custom SMTP (e.g., Brevo SMTP) under Supabase Dashboard → Authentication → SMTP Settings.',
      lifecycleTemplates: ALL_LIFECYCLE_EVENTS.map((ev) => renderLifecycleEmail(ev, sampleVars, siteOrigin)),
      supabaseAuthTemplates: getSupabaseAuthEmailTemplates(siteOrigin),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
