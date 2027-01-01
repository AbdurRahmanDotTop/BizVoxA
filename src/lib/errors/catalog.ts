/**
 * Single Source of Truth for ALL BizVoxa Branded Error Pages.
 * Covers HTTP & application errors: 400, 401, 403, 404, 408, 419, 422, 429, 500, 502, 503, 504.
 * Reused across `not-found.tsx`, `error.tsx`, `global-error.tsx`, `(dashboard)/error.tsx`,
 * and `/error/[code]/page.tsx`.
 */

export type ErrorTone = 'info' | 'auth' | 'warn' | 'danger' | 'maintenance';

export type ErrorActionKind = 'home' | 'dashboard' | 'login' | 'back' | 'retry' | 'contact' | 'pricing';

export interface ErrorPageSpec {
  code: number;
  shortLabel: string;
  title: string;
  description: string;
  hint: string;
  tone: ErrorTone;
  primaryAction: ErrorActionKind;
  secondaryAction: ErrorActionKind;
  tertiaryAction?: ErrorActionKind;
}

export const SUPPORTED_ERROR_CODES = [400, 401, 403, 404, 408, 419, 422, 429, 500, 502, 503, 504] as const;
export type SupportedErrorCode = (typeof SUPPORTED_ERROR_CODES)[number];

export const ERROR_CATALOG: Readonly<Record<SupportedErrorCode, ErrorPageSpec>> = {
  400: {
    code: 400,
    shortLabel: 'Bad Request',
    title: "We couldn't understand that request",
    description: 'Some details in the URL or submitted form appear incomplete or formatted incorrectly.',
    hint: 'Double-check the link or form inputs and try again from the previous page.',
    tone: 'warn',
    primaryAction: 'back',
    secondaryAction: 'home',
    tertiaryAction: 'contact',
  },
  401: {
    code: 401,
    shortLabel: 'Sign In Required',
    title: 'Please sign in to continue',
    description: 'This page belongs to a protected BizVoxa workspace. Sign in with your account to access it.',
    hint: 'If you already signed in from another tab, refresh the page or log in again safely.',
    tone: 'auth',
    primaryAction: 'login',
    secondaryAction: 'home',
    tertiaryAction: 'back',
  },
  403: {
    code: 403,
    shortLabel: 'Access Denied',
    title: "You don't have permission for this page",
    description: 'Your current account role or company workspace does not have access to this resource.',
    hint: 'Switch to an authorized account or ask your workspace owner / administrator to update your permissions.',
    tone: 'auth',
    primaryAction: 'dashboard',
    secondaryAction: 'back',
    tertiaryAction: 'contact',
  },
  404: {
    code: 404,
    shortLabel: 'Page Not Found',
    title: "We couldn't find that page",
    description: 'The link you followed may be outdated, moved, typed incorrectly, or no longer available.',
    hint: 'Check the URL spelling or jump back to the BizVoxa homepage, your dashboard, or pricing.',
    tone: 'info',
    primaryAction: 'home',
    secondaryAction: 'dashboard',
    tertiaryAction: 'back',
  },
  408: {
    code: 408,
    shortLabel: 'Request Timeout',
    title: 'This request took too long to respond',
    description: 'Your connection or our server timed out before the page finished loading.',
    hint: 'Check your internet connection and tap Try Again in a moment.',
    tone: 'warn',
    primaryAction: 'retry',
    secondaryAction: 'home',
    tertiaryAction: 'back',
  },
  419: {
    code: 419,
    shortLabel: 'Session Expired',
    title: 'Your session has expired',
    description: 'For your account security, inactive sessions and form tokens expire automatically.',
    hint: 'Sign in again or go back and refresh the form to continue safely without losing access.',
    tone: 'auth',
    primaryAction: 'login',
    secondaryAction: 'back',
    tertiaryAction: 'home',
  },
  422: {
    code: 422,
    shortLabel: 'Validation Failed',
    title: 'Some details need your attention',
    description: 'We received your request, but one or more fields could not be validated or processed.',
    hint: 'Go back, review any required fields or formats (phone, email, amount, date), and submit again.',
    tone: 'warn',
    primaryAction: 'back',
    secondaryAction: 'dashboard',
    tertiaryAction: 'contact',
  },
  429: {
    code: 429,
    shortLabel: 'Too Many Requests',
    title: "You're moving a bit too fast",
    description: 'To keep BizVoxa fast and secure for every business, temporary rate limits are active right now.',
    hint: 'Please wait a few seconds before trying again.',
    tone: 'warn',
    primaryAction: 'retry',
    secondaryAction: 'home',
    tertiaryAction: 'back',
  },
  500: {
    code: 500,
    shortLabel: 'Server Error',
    title: 'Something went wrong on our side',
    description: 'An unexpected issue interrupted this request. Our platform safeguards caught it before any data was corrupted.',
    hint: 'Try again now. If the issue keeps happening, share the reference code below with BizVoxa support.',
    tone: 'danger',
    primaryAction: 'retry',
    secondaryAction: 'home',
    tertiaryAction: 'contact',
  },
  502: {
    code: 502,
    shortLabel: 'Bad Gateway',
    title: 'Temporary connection issue',
    description: 'One of our upstream services sent an invalid or incomplete response while handling your request.',
    hint: 'This is usually brief. Please wait a few seconds and retry.',
    tone: 'danger',
    primaryAction: 'retry',
    secondaryAction: 'dashboard',
    tertiaryAction: 'contact',
  },
  503: {
    code: 503,
    shortLabel: 'Service Unavailable',
    title: "We'll be right back shortly",
    description: 'BizVoxa is temporarily unavailable due to maintenance or elevated traffic.',
    hint: 'Please refresh in a minute or check back shortly — your data remains completely safe.',
    tone: 'maintenance',
    primaryAction: 'retry',
    secondaryAction: 'home',
    tertiaryAction: 'contact',
  },
  504: {
    code: 504,
    shortLabel: 'Gateway Timeout',
    title: 'A connected service did not respond in time',
    description: 'An upstream API or database operation took longer than expected to reply.',
    hint: 'Wait a few seconds and retry. Avoid resubmitting payments until you check your billing status.',
    tone: 'warn',
    primaryAction: 'retry',
    secondaryAction: 'dashboard',
    tertiaryAction: 'contact',
  },
};

export function resolveErrorSpec(codeInput: number | string | null | undefined): ErrorPageSpec {
  const num = typeof codeInput === 'string' ? Number.parseInt(codeInput.trim(), 10) : Number(codeInput);
  if (Number.isInteger(num) && num in ERROR_CATALOG) {
    return ERROR_CATALOG[num as SupportedErrorCode];
  }
  return ERROR_CATALOG[500];
}

/** Extracts a known HTTP status code from a thrown application Error when present. */
export function parseStatusFromError(error: unknown): SupportedErrorCode {
  if (error && typeof error === 'object') {
    const rec = error as { status?: unknown; statusCode?: unknown; digest?: unknown; message?: unknown };
    for (const candidate of [rec.status, rec.statusCode]) {
      if (typeof candidate === 'number' && candidate in ERROR_CATALOG) {
        return candidate as SupportedErrorCode;
      }
    }
    if (typeof rec.digest === 'string') {
      const m = rec.digest.match(/\b(400|401|403|404|408|419|422|429|500|502|503|504)\b/);
      if (m) return Number(m[1]) as SupportedErrorCode;
    }
    if (typeof rec.message === 'string') {
      const msg = rec.message.toLowerCase();
      if (msg.includes('unauthorized')) return 401;
      if (msg.includes('forbidden') || msg.includes('permission')) return 403;
      if (msg.includes('not found') || msg.includes('next_http_error_fallback;404')) return 404;
      if (msg.includes('rate limit') || msg.includes('too many requests')) return 429;
      if (msg.includes('timeout')) return 504;
      if (msg.includes('session expired')) return 419;
    }
  }
  return 500;
}
