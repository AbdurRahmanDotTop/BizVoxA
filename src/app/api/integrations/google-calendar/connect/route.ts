import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import {
  buildGoogleOAuthUrl,
  getGoogleCalendarEnvConfig,
  signGoogleOAuthState,
} from '@/lib/booking/google-calendar';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    const origin = request.nextUrl.origin;
    const env = getGoogleCalendarEnvConfig(origin);

    if (!env.configured) {
      return NextResponse.redirect(
        `${origin}/bookings?gcal=not_configured`,
        { status: 302 }
      );
    }

    const { state, nonce } = signGoogleOAuthState({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      returnTo: '/bookings',
    });

    const authUrl = buildGoogleOAuthUrl({
      clientId: env.clientId,
      redirectUri: env.redirectUri,
      state,
    });

    const res = NextResponse.redirect(authUrl, { status: 302 });
    res.cookies.set('bvx_gcal_nonce', nonce, {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: 600,
    });
    return res;
  } catch (err) {
    return toErrorResponse(err);
  }
}
