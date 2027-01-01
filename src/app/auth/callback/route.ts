// ============================================================
// GET & POST /auth/callback — single server handler for every
// BizVoxa emailed auth link (email verification, password reset,
// team invitation, magic link, email change).
//
// Why POST exists (reusing this route, zero duplicate APIs):
//   Email clients & scanners (Temp-Mail, Gmail, Outlook SafeLinks,
//   Brevo click tracking) pre-fetch GET links and consume one-time
//   Supabase verify tokens before the user clicks. Our verification
//   emails now point to `/auth/verify?token_hash=...&type=...`, which
//   invokes `POST /auth/callback` from the user's real browser so
//   tokens are never burned by scanners, work cross-browser without
//   PKCE cookies, and return accurate outcomes (`verified`,
//   `already_verified`, `expired`, `used`, `email_mismatch`, etc.).
//
// GET stays 100% backward-compatible for PKCE `?code=...`, direct
// `?token_hash=...&type=...`, and legacy implicit `#access_token=...`
// links (forwarding cleanly to `/auth/verify?legacy=1` so the browser
// keeps the URL `#` fragment).
// ============================================================

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { syncTenantEmailVerification } from '@/lib/activation/gate';
import {
  classifyAuthVerifyError,
  isEmailOtpType,
  loginFailurePath,
  parseEmailLink,
  parseSupabaseError,
  relativeRedirect,
  safeNextPath,
  type CallbackFailure,
  type VerificationOutcome,
} from '@/lib/auth/callback';
import type { EmailOtpType } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

const UuidSchema = z.string().uuid();

const PostVerifySchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('verify'),
    tokenHash: z.string().trim().min(6).max(512),
    type: z.string().trim(),
    next: z.string().optional(),
    uid: z.string().optional(),
  }),
  z.object({
    mode: z.literal('status'),
    uid: z.string().optional(),
    type: z.string().optional(),
  }),
  z.object({
    mode: z.literal('sync_session'),
    next: z.string().optional(),
    type: z.string().optional(),
  }),
]);

function outcomeToCallbackFailure(outcome: VerificationOutcome): CallbackFailure {
  switch (outcome) {
    case 'expired':
      return 'link_expired';
    case 'used':
      return 'link_used';
    case 'email_mismatch':
      return 'email_mismatch';
    case 'server_error':
      return 'link_server_error';
    default:
      return 'link_invalid';
  }
}

async function resolvePostVerifyDestination(params: {
  userId: string;
  emailConfirmed: boolean;
  type: EmailOtpType;
  requestedNext: string;
}): Promise<{ destination: string; canAccessDashboard: boolean; isEmailVerification: boolean }> {
  const isEmailVerification =
    params.type === 'signup' || params.type === 'email' || params.type === 'email_change';

  if (params.type === 'recovery') {
    return { destination: '/reset-password', canAccessDashboard: false, isEmailVerification: false };
  }

  let canAccessDashboard = false;
  try {
    const snap = await syncTenantEmailVerification(params.userId, params.emailConfirmed);
    canAccessDashboard = Boolean(snap?.canAccessDashboard);
    if (snap) {
      if (snap.canAccessDashboard) {
        return {
          destination: params.requestedNext === '/onboarding/activate' ? '/dashboard' : params.requestedNext,
          canAccessDashboard: true,
          isEmailVerification,
        };
      }
      return {
        destination: '/onboarding/activate',
        canAccessDashboard: false,
        isEmailVerification,
      };
    }
  } catch (err) {
    console.warn('[auth/callback] tenant email sync warning:', err instanceof Error ? err.message : 'unknown');
  }

  // Non-tenant user (e.g., team invite or platform operator)
  return {
    destination: params.requestedNext,
    canAccessDashboard,
    isEmailVerification,
  };
}

async function checkIsUidAlreadyConfirmed(uid: string | undefined): Promise<boolean> {
  if (!uid || !UuidSchema.safeParse(uid).success) return false;
  try {
    const admin = createServiceClient();
    const { data } = await admin.auth.admin.getUserById(uid);
    return Boolean(data?.user?.email_confirmed_at);
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const next = safeNextPath(searchParams.get('next'));
  const rawType = searchParams.get('type');
  const otpType: EmailOtpType = isEmailOtpType(rawType) ? rawType : 'signup';

  const upstreamError = parseSupabaseError(searchParams);
  if (upstreamError) {
    if (upstreamError === 'link_expired' || upstreamError === 'link_used') {
      const target = new URLSearchParams({
        status: upstreamError === 'link_used' ? 'used' : 'expired',
        type: otpType,
        next,
      });
      return relativeRedirect(`/auth/verify?${target.toString()}`);
    }
    return relativeRedirect(loginFailurePath(upstreamError));
  }

  const link = parseEmailLink(searchParams);
  if (!link) {
    // Older implicit Supabase links (`generateLink` action_link) put
    // `#access_token=...` or `#error=...` in the URL fragment, which HTTP
    // never sends to the server. Forward to `/auth/verify?legacy=1` so the
    // browser preserves the fragment and completes verification cleanly.
    const fwd = new URLSearchParams({ legacy: '1', next });
    if (rawType && isEmailOtpType(rawType)) fwd.set('type', rawType);
    return relativeRedirect(`/auth/verify?${fwd.toString()}`);
  }

  const supabase = await createClient();
  const { data, error } =
    link.kind === 'code'
      ? await supabase.auth.exchangeCodeForSession(link.code)
      : await supabase.auth.verifyOtp({
          type: link.type,
          token_hash: link.tokenHash,
        });

  if (error) {
    console.warn('[GET /auth/callback] session exchange failed:', {
      kind: link.kind,
      message: error.message,
    });
    const uid = searchParams.get('uid') ?? undefined;
    const isAlreadyConfirmed = await checkIsUidAlreadyConfirmed(uid);
    const outcome = classifyAuthVerifyError(error.message, {
      type: link.kind === 'token_hash' ? link.type : null,
      isAlreadyConfirmed,
    });
    if (outcome === 'already_verified') {
      return relativeRedirect(`/login?already_verified=1&next=${encodeURIComponent(next)}`);
    }
    return relativeRedirect(loginFailurePath(outcomeToCallbackFailure(outcome)));
  }

  const user = data?.user ?? data?.session?.user ?? null;
  if (user) {
    const effectiveType: EmailOtpType = link.kind === 'token_hash' ? link.type : (next === '/reset-password' ? 'recovery' : 'signup');
    const resolved = await resolvePostVerifyDestination({
      userId: user.id,
      emailConfirmed: Boolean(user.email_confirmed_at ?? true),
      type: effectiveType,
      requestedNext: next,
    });
    if (effectiveType === 'recovery') {
      return relativeRedirect('/reset-password');
    }
    if (resolved.isEmailVerification) {
      const qs = new URLSearchParams({
        status: 'verified',
        type: effectiveType,
        next: resolved.destination,
        authenticated: data?.session ? '1' : '0',
      });
      return relativeRedirect(`/auth/verify?${qs.toString()}`);
    }
    return relativeRedirect(resolved.destination);
  }

  return relativeRedirect(next);
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = PostVerifySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, outcome: 'invalid' as VerificationOutcome, authenticated: false },
      { status: 400 }
    );
  }

  const supabase = await createClient();

  if (parsed.data.mode === 'status') {
    const {
      data: { user },
    } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
    if (user?.email_confirmed_at) {
      const resolved = await resolvePostVerifyDestination({
        userId: user.id,
        emailConfirmed: true,
        type: 'signup',
        requestedNext: '/dashboard',
      });
      return NextResponse.json({
        ok: true,
        outcome: 'already_verified' as VerificationOutcome,
        authenticated: true,
        destination: resolved.destination,
      });
    }
    const confirmedByUid = await checkIsUidAlreadyConfirmed(parsed.data.uid);
    return NextResponse.json({
      ok: true,
      outcome: confirmedByUid ? ('already_verified' as VerificationOutcome) : ('unknown' as const),
      authenticated: false,
      destination: '/login?already_verified=1',
    });
  }

  if (parsed.data.mode === 'sync_session') {
    const requestedNext = safeNextPath(parsed.data.next);
    const otpType: EmailOtpType = isEmailOtpType(parsed.data.type ?? null)
      ? (parsed.data.type as EmailOtpType)
      : 'signup';
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json(
        { ok: false, outcome: 'invalid' as VerificationOutcome, authenticated: false, destination: '/login' },
        { status: 401 }
      );
    }
    const resolved = await resolvePostVerifyDestination({
      userId: user.id,
      emailConfirmed: Boolean(user.email_confirmed_at),
      type: otpType,
      requestedNext,
    });
    return NextResponse.json({
      ok: true,
      outcome: 'verified' as VerificationOutcome,
      authenticated: true,
      destination: resolved.destination,
      canAccessDashboard: resolved.canAccessDashboard,
    });
  }

  // mode === 'verify'
  if (!isEmailOtpType(parsed.data.type)) {
    return NextResponse.json(
      { ok: false, outcome: 'invalid' as VerificationOutcome, authenticated: false },
      { status: 400 }
    );
  }
  const otpType = parsed.data.type;
  const requestedNext = safeNextPath(parsed.data.next);

  try {
    const { data, error } = await supabase.auth.verifyOtp({
      type: otpType,
      token_hash: parsed.data.tokenHash,
    });

    if (error) {
      const {
        data: { user: existingSessionUser },
      } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
      const sessionConfirmed = Boolean(existingSessionUser?.email_confirmed_at);
      const uidConfirmed = sessionConfirmed || (await checkIsUidAlreadyConfirmed(parsed.data.uid));
      const outcome = classifyAuthVerifyError(error.message, {
        type: otpType,
        isAlreadyConfirmed: uidConfirmed,
        statusCode: (error as { status?: number }).status,
      });

      let destination = '/login';
      if (outcome === 'already_verified') {
        if (existingSessionUser) {
          const resolved = await resolvePostVerifyDestination({
            userId: existingSessionUser.id,
            emailConfirmed: true,
            type: otpType,
            requestedNext,
          });
          destination = resolved.destination;
        } else {
          destination = '/login?already_verified=1';
        }
      } else if (otpType === 'recovery') {
        destination = '/forgot-password';
      }

      return NextResponse.json(
        {
          ok: false,
          outcome,
          authenticated: Boolean(existingSessionUser),
          destination,
          reason: error.message,
        },
        { status: outcome === 'already_verified' ? 200 : outcome === 'server_error' ? 502 : 400 }
      );
    }

    const verifiedUser = data?.user ?? data?.session?.user ?? null;
    const authenticated = Boolean(data?.session);

    if (!verifiedUser) {
      return NextResponse.json({
        ok: true,
        outcome: 'verified' as VerificationOutcome,
        authenticated,
        destination: authenticated ? requestedNext : '/login?verified=1',
      });
    }

    const resolved = await resolvePostVerifyDestination({
      userId: verifiedUser.id,
      emailConfirmed: Boolean(verifiedUser.email_confirmed_at ?? true),
      type: otpType,
      requestedNext,
    });

    return NextResponse.json({
      ok: true,
      outcome: 'verified' as VerificationOutcome,
      authenticated,
      canAccessDashboard: resolved.canAccessDashboard,
      destination: authenticated ? resolved.destination : otpType === 'recovery' ? '/reset-password' : '/login?verified=1',
    });
  } catch (err) {
    console.warn('[POST /auth/callback] verifyOtp threw:', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json(
      {
        ok: false,
        outcome: 'server_error' as VerificationOutcome,
        authenticated: false,
        destination: '/login',
      },
      { status: 502 }
    );
  }
}
