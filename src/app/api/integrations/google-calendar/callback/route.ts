import { NextResponse, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/supabase/service';
import {
  exchangeGoogleAuthCode,
  saveGoogleCalendarTokens,
  verifyGoogleOAuthState,
} from '@/lib/booking/google-calendar';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const code = request.nextUrl.searchParams.get('code') ?? '';
  const stateParam = request.nextUrl.searchParams.get('state') ?? '';
  const oauthError = request.nextUrl.searchParams.get('error') ?? '';
  const cookieNonce = request.cookies.get('bvx_gcal_nonce')?.value ?? null;

  const clearAndRedirect = (qs: string) => {
    const res = NextResponse.redirect(`${origin}/bookings?${qs}`, { status: 302 });
    res.cookies.set('bvx_gcal_nonce', '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: 0,
    });
    return res;
  };

  if (oauthError) {
    return clearAndRedirect(`gcal=error&reason=${encodeURIComponent(oauthError.slice(0, 80))}`);
  }
  if (!code || !stateParam) {
    return clearAndRedirect('gcal=error&reason=missing_params');
  }

  const verified = verifyGoogleOAuthState(stateParam, cookieNonce);
  if (!verified) {
    return clearAndRedirect('gcal=error&reason=invalid_state');
  }

  try {
    const tokens = await exchangeGoogleAuthCode({ code, origin });
    await saveGoogleCalendarTokens({
      tenantId: verified.tenantId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAtIso: tokens.expiresAtIso,
      email: tokens.email,
    });
    const admin = createServiceClient();
    await admin.from('audit_logs').insert({
      tenant_id: verified.tenantId,
      actor_user_id: verified.userId,
      action: 'google_calendar.connected',
      target_type: 'meeting_integrations',
      target_id: verified.tenantId,
      metadata: { email: tokens.email },
    });
    return clearAndRedirect('gcal=connected');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'oauth_failed';
    return clearAndRedirect(`gcal=error&reason=${encodeURIComponent(msg.slice(0, 120))}`);
  }
}
