import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { buildAuthCallbackUrl, resolveSiteOrigin } from '@/lib/config/site-url';
import { buildVerifyPageUrl } from '@/lib/auth/callback';
import { sendLifecycleEmail } from '@/lib/email/templates';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const RequestResetSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
});

/**
 * Branded Password-Reset Request Endpoint.
 *
 * - Always resolves callback redirect via `buildAuthCallbackUrl('/reset-password', request)`
 *   so production NEVER emits `http://127.0.0.1:3000` or `http://localhost:3000`.
 * - When `BREVO_API_KEY` is configured: uses `admin.auth.admin.generateLink({ type: 'recovery' })`
 *   and sends BizVoxa's Admin-Panel-configured `password_reset` email via Brevo API
 *   (bypasses Supabase Free-tier default mailer).
 * - Otherwise falls back to `supabase.auth.resetPasswordForEmail(...)`.
 * - Always returns a neutral 200 OK to prevent email enumeration.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`reset-password:${ip}`, { limit: 5, windowMs: 60_000 });
  if (!rl.success) return rateLimitResponse(rl);

  const parsed = RequestResetSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
  }

  const email = parsed.data.email.toLowerCase();
  const origin = resolveSiteOrigin(request);
  const redirectTo = buildAuthCallbackUrl('/reset-password', request);

  if (process.env.BREVO_API_KEY) {
    try {
      const admin = createServiceClient();
      const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
        type: 'recovery',
        email,
        options: { redirectTo },
      });
      if (!linkErr && (linkData?.properties?.hashed_token || linkData?.properties?.action_link)) {
        const name =
          typeof linkData.user?.user_metadata?.full_name === 'string'
            ? linkData.user.user_metadata.full_name
            : undefined;
        const resetUrl = linkData.properties?.hashed_token
          ? buildVerifyPageUrl({
              siteOrigin: origin,
              tokenHash: linkData.properties.hashed_token,
              type: 'recovery',
              next: '/reset-password',
              uid: linkData.user?.id,
            })
          : linkData.properties.action_link;
        await sendLifecycleEmail(
          'password_reset',
          { email, name },
          { actionUrl: resetUrl, userEmail: email },
          { siteOrigin: origin }
        ).catch(() => null);
      }
    } catch {
      // Neutral response prevents account enumeration
    }
    return NextResponse.json({ ok: true, sentVia: 'brevo' });
  }

  const supabase = await createClient();
  await supabase.auth.resetPasswordForEmail(email, { redirectTo }).catch(() => null);
  return NextResponse.json({ ok: true, sentVia: 'supabase' });
}
