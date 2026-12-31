import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { resolveSiteOrigin } from '@/lib/config/site-url';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import {
  ALL_LIFECYCLE_EVENTS,
  sendLifecycleEmail,
  type LifecycleEmailEvent,
} from '@/lib/email/templates';

export const dynamic = 'force-dynamic';

const TestSendSchema = z.object({
  eventKey: z.enum(ALL_LIFECYCLE_EVENTS as unknown as [LifecycleEmailEvent, ...LifecycleEmailEvent[]]),
  toEmail: z.string().trim().email('Enter a valid recipient email address.'),
});

/**
 * Sends a real (or honestly marked dry-run when BREVO_API_KEY is unset) test email
 * using the active DB template override and sample variables.
 */
export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePlatformRole('super_admin');
    const rl = checkRateLimit(`admin:email-test:${ctx.userId}`, { limit: 10, windowMs: 60_000 });
    if (!rl.success) return rateLimitResponse(rl);

    const parsed = TestSendSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Enter a valid template and recipient email address.', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const siteOrigin = resolveSiteOrigin(request);
    const result = await sendLifecycleEmail(
      parsed.data.eventKey,
      { email: parsed.data.toEmail, name: 'Test Recipient' },
      {
        recipientName: 'Priya Sharma (Test)',
        companyName: 'Sunrise Dental Care (Test)',
        planName: 'Growth',
        previousPlanName: 'Starter',
        billingInterval: 'Monthly',
        amountLabel: 'INR 2,499',
        currency: 'INR',
        referenceId: 'TEST-BVX-2026',
        paymentMethod: 'UPI / QR / VPA',
        rejectionReason: 'Sample test rejection reason.',
        expiryDate: '31 Jan 2027',
        userEmail: parsed.data.toEmail,
        actionUrl: `${siteOrigin}/onboarding/activate`,
      },
      {
        tags: ['bizvoxa', 'admin_test', parsed.data.eventKey],
        siteOrigin,
      }
    );

    return NextResponse.json({
      ok: true,
      dryRun: Boolean(result.dryRun),
      provider: result.provider,
      messageId: result.messageId ?? null,
      subject: result.subject,
      customized: Boolean(result.customized),
      siteOrigin,
      message: result.dryRun
        ? 'Dry-run logged only: BREVO_API_KEY is not set in this environment, so no real email left the server.'
        : `Test email sent to ${parsed.data.toEmail} via Brevo (ID: ${result.messageId ?? 'ok'}).`,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
