/**
 * Real Google Calendar OAuth 2.0 & Events / FreeBusy Sync Integration.
 *
 * Uses existing `public.meeting_integrations` (provider = 'google_calendar')
 * and existing AES-256-GCM keyring (`src/lib/whatsapp/encryption.ts`).
 *
 * Security:
 * - Authorization Code flow with HMAC-SHA256 signed `state` bound to
 *   `(tenantId, userId, nonce, exp)` verified via `crypto.timingSafeEqual`.
 * - Tokens stored encrypted at rest; never returned to client/browser.
 * - On `invalid_grant`, sets `status = 'needs_reauth'` and surfaces clear error.
 * - Honest env check: if `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are absent,
 *   reports `configured: false` without ever faking a connected account.
 */

import crypto from 'node:crypto';
import { createServiceClient } from '@/lib/supabase/service';
import { resolveSiteOrigin } from '@/lib/config/site-url';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import type { BusyInterval } from './availability';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

export interface GoogleCalendarEnvConfig {
  configured: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function getGoogleCalendarEnvConfig(originOverride?: string): GoogleCalendarEnvConfig {
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET ?? '').trim();
  const fallbackOrigin = (originOverride || resolveSiteOrigin()).replace(/\/+$/, '');
  const redirectUri = (
    process.env.GOOGLE_CALENDAR_REDIRECT_URI ?? `${fallbackOrigin}/api/integrations/google-calendar/callback`
  ).trim();
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri,
  };
}

function getOAuthStateSecret(): string {
  const raw =
    process.env.OAUTH_STATE_SECRET ||
    process.env.ENCRYPTION_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    '';
  if (!raw) throw new Error('Missing server signing key for OAuth state');
  return crypto.createHash('sha256').update(`bvx-gcal-state:${raw}`).digest('hex');
}

export interface GoogleOAuthState {
  tenantId: string;
  userId: string;
  nonce: string;
  exp: number;
  returnTo: string;
}

export function signGoogleOAuthState(payload: Omit<GoogleOAuthState, 'nonce' | 'exp'>): {
  state: string;
  nonce: string;
} {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const full: GoogleOAuthState = {
    tenantId: payload.tenantId,
    userId: payload.userId,
    returnTo: payload.returnTo.startsWith('/') && !payload.returnTo.startsWith('//') ? payload.returnTo : '/bookings',
    nonce,
    exp: Date.now() + 10 * 60_000,
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getOAuthStateSecret()).update(encoded).digest('base64url');
  return { state: `${encoded}.${sig}`, nonce };
}

export function verifyGoogleOAuthState(stateParam: string, cookieNonce?: string | null): GoogleOAuthState | null {
  try {
    const parts = stateParam.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expected = crypto.createHmac('sha256', getOAuthStateSecret()).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as GoogleOAuthState;
    if (!parsed.tenantId || !parsed.userId || !parsed.nonce || !Number.isFinite(parsed.exp)) return null;
    if (Date.now() > parsed.exp) return null;
    if (!cookieNonce) return null;
    const cnA = Buffer.from(cookieNonce, 'utf8');
    const cnB = Buffer.from(parsed.nonce, 'utf8');
    if (cnA.length !== cnB.length || !crypto.timingSafeEqual(cnA, cnB)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildGoogleOAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_SCOPES);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', params.state);
  return url.toString();
}

export async function exchangeGoogleAuthCode(params: {
  code: string;
  origin?: string;
}): Promise<{
  accessToken: string;
  refreshToken: string | null;
  expiresAtIso: string;
  email: string | null;
}> {
  const env = getGoogleCalendarEnvConfig(params.origin);
  if (!env.configured) throw new Error('Google Calendar OAuth environment variables are not configured');

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: env.clientId,
      client_secret: env.clientSecret,
      redirect_uri: env.redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !body.access_token) {
    throw new Error(body.error_description || body.error || `Google token exchange failed (HTTP ${res.status})`);
  }

  let email: string | null = null;
  try {
    const uRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { authorization: `Bearer ${body.access_token}` },
      signal: AbortSignal.timeout(6_000),
    });
    if (uRes.ok) {
      const u = (await uRes.json()) as { email?: string };
      email = u.email ?? null;
    }
  } catch {
    email = null;
  }

  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAtIso: new Date(Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000).toISOString(),
    email,
  };
}

export async function saveGoogleCalendarTokens(params: {
  tenantId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAtIso: string;
  email: string | null;
}): Promise<void> {
  const admin = createServiceClient();
  const { data: existing } = await admin
    .from('meeting_integrations')
    .select('id, refresh_token_enc')
    .eq('tenant_id', params.tenantId)
    .eq('provider', 'google_calendar')
    .maybeSingle();

  const payload = {
    tenant_id: params.tenantId,
    provider: 'google_calendar',
    external_account_email: params.email,
    access_token_enc: encrypt(params.accessToken),
    refresh_token_enc: params.refreshToken ? encrypt(params.refreshToken) : existing?.refresh_token_enc ?? null,
    status: 'connected',
    token_expires_at: params.expiresAtIso,
    last_error: null,
    last_synced_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  await admin.from('meeting_integrations').upsert(payload, { onConflict: 'tenant_id,provider' });
}

export interface GoogleIntegrationStatus {
  oauthConfigured: boolean;
  connected: boolean;
  status: 'not_configured' | 'disconnected' | 'connected' | 'needs_reauth';
  email: string | null;
  calendarId: string;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export async function getGoogleCalendarStatus(tenantId: string): Promise<GoogleIntegrationStatus> {
  const env = getGoogleCalendarEnvConfig();
  const admin = createServiceClient();
  const { data } = await admin
    .from('meeting_integrations')
    .select('status, external_account_email, calendar_id, last_synced_at, last_error')
    .eq('tenant_id', tenantId)
    .eq('provider', 'google_calendar')
    .maybeSingle();

  if (!data) {
    return {
      oauthConfigured: env.configured,
      connected: false,
      status: env.configured ? 'disconnected' : 'not_configured',
      email: null,
      calendarId: 'primary',
      lastSyncedAt: null,
      lastError: null,
    };
  }

  return {
    oauthConfigured: env.configured,
    connected: data.status === 'connected',
    status: data.status as GoogleIntegrationStatus['status'],
    email: data.external_account_email ?? null,
    calendarId: data.calendar_id ?? 'primary',
    lastSyncedAt: data.last_synced_at ?? null,
    lastError: data.last_error ?? null,
  };
}

async function getValidAccessToken(tenantId: string): Promise<{ accessToken: string; calendarId: string } | null> {
  const admin = createServiceClient();
  const { data: row } = await admin
    .from('meeting_integrations')
    .select('id, status, access_token_enc, refresh_token_enc, token_expires_at, calendar_id')
    .eq('tenant_id', tenantId)
    .eq('provider', 'google_calendar')
    .maybeSingle();

  if (!row || row.status !== 'connected') return null;

  const expiresMs = row.token_expires_at ? Date.parse(row.token_expires_at) : 0;
  const stillValid = expiresMs > Date.now() + 60_000;
  if (stillValid) {
    try {
      return { accessToken: decrypt(row.access_token_enc), calendarId: row.calendar_id || 'primary' };
    } catch {
      await admin
        .from('meeting_integrations')
        .update({ status: 'needs_reauth', last_error: 'Could not decrypt saved Google token. Reconnect Google Calendar.' })
        .eq('id', row.id);
      return null;
    }
  }

  const env = getGoogleCalendarEnvConfig();
  if (!row.refresh_token_enc || !env.configured) {
    await admin
      .from('meeting_integrations')
      .update({ status: 'needs_reauth', last_error: 'Google token expired. Please reconnect Google Calendar.' })
      .eq('id', row.id);
    return null;
  }

  try {
    const refreshToken = decrypt(row.refresh_token_enc);
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.clientId,
        client_secret: env.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !body.access_token) {
      await admin
        .from('meeting_integrations')
        .update({
          status: 'needs_reauth',
          last_error: body.error === 'invalid_grant' ? 'Google access was revoked. Please reconnect.' : `Token refresh failed (${res.status}).`,
        })
        .eq('id', row.id);
      return null;
    }
    const newExpiry = new Date(Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000).toISOString();
    await admin
      .from('meeting_integrations')
      .update({
        access_token_enc: encrypt(body.access_token),
        token_expires_at: newExpiry,
        last_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id);
    return { accessToken: body.access_token, calendarId: row.calendar_id || 'primary' };
  } catch (err) {
    await admin
      .from('meeting_integrations')
      .update({ last_error: err instanceof Error ? err.message : 'Google token refresh error' })
      .eq('id', row.id);
    return null;
  }
}

/** Fetches busy intervals from Google Calendar FreeBusy API for real-time slot blocking. */
export async function fetchGoogleCalendarBusyIntervals(
  tenantId: string,
  timeMinIso: string,
  timeMaxIso: string
): Promise<BusyInterval[]> {
  try {
    const auth = await getValidAccessToken(tenantId);
    if (!auth) return [];

    const res = await fetch(`${GOOGLE_CALENDAR_API}/freeBusy`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        timeMin: timeMinIso,
        timeMax: timeMaxIso,
        items: [{ id: auth.calendarId }],
      }),
      signal: AbortSignal.timeout(6_000),
    });

    const admin = createServiceClient();
    if (!res.ok) {
      await admin
        .from('meeting_integrations')
        .update({ last_error: `Google FreeBusy HTTP ${res.status}`, updated_at: new Date().toISOString() })
        .eq('tenant_id', tenantId)
        .eq('provider', 'google_calendar');
      return [];
    }

    const body = (await res.json()) as {
      calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
    };
    const busy = body.calendars?.[auth.calendarId]?.busy ?? [];
    await admin
      .from('meeting_integrations')
      .update({ last_synced_at: new Date().toISOString(), last_error: null })
      .eq('tenant_id', tenantId)
      .eq('provider', 'google_calendar');

    return busy
      .map((b) => ({ startMs: Date.parse(b.start), endMs: Date.parse(b.end), source: 'google_calendar' }))
      .filter((b) => Number.isFinite(b.startMs) && Number.isFinite(b.endMs) && b.endMs > b.startMs);
  } catch {
    return [];
  }
}

export async function syncBookingToGoogleCalendar(params: {
  tenantId: string;
  bookingId: string;
  action: 'upsert' | 'delete';
  summary?: string;
  description?: string;
  startsAtIso?: string;
  endsAtIso?: string;
  timeZone?: string;
  attendeeEmail?: string | null;
  attendeeName?: string;
  existingEventId?: string | null;
}): Promise<{ status: 'not_connected' | 'synced' | 'error' | 'deleted'; eventId?: string | null; error?: string }> {
  const admin = createServiceClient();
  const auth = await getValidAccessToken(params.tenantId);

  if (!auth) {
    await admin
      .from('bookings')
      .update({ calendar_sync_status: 'not_connected', calendar_sync_error: null })
      .eq('id', params.bookingId)
      .eq('tenant_id', params.tenantId);
    return { status: 'not_connected' };
  }

  try {
    if (params.action === 'delete') {
      if (!params.existingEventId) return { status: 'not_connected' };
      const res = await fetch(
        `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(auth.calendarId)}/events/${encodeURIComponent(params.existingEventId)}`,
        {
          method: 'DELETE',
          headers: { authorization: `Bearer ${auth.accessToken}` },
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (!res.ok && res.status !== 404 && res.status !== 410) {
        const msg = `Google Calendar delete failed (HTTP ${res.status})`;
        await admin.from('bookings').update({ calendar_sync_status: 'error', calendar_sync_error: msg }).eq('id', params.bookingId).eq('tenant_id', params.tenantId);
        await admin.from('meeting_integrations').update({ last_error: msg }).eq('tenant_id', params.tenantId).eq('provider', 'google_calendar');
        return { status: 'error', error: msg };
      }
      await admin.from('bookings').update({ calendar_sync_status: 'deleted', calendar_sync_error: null }).eq('id', params.bookingId).eq('tenant_id', params.tenantId);
      return { status: 'deleted', eventId: params.existingEventId };
    }

    const eventBody = {
      summary: params.summary ?? 'BizVoxa Booking',
      description: params.description ?? '',
      start: { dateTime: params.startsAtIso, timeZone: params.timeZone || 'Asia/Kolkata' },
      end: { dateTime: params.endsAtIso, timeZone: params.timeZone || 'Asia/Kolkata' },
      attendees: params.attendeeEmail ? [{ email: params.attendeeEmail, displayName: params.attendeeName }] : undefined,
      // Deterministic private metadata prevents blind duplicate creation
      extendedProperties: { private: { bizvoxaBookingId: params.bookingId } },
    };

    const url = params.existingEventId
      ? `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(auth.calendarId)}/events/${encodeURIComponent(params.existingEventId)}`
      : `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(auth.calendarId)}/events`;
    const res = await fetch(url, {
      method: params.existingEventId ? 'PATCH' : 'POST',
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(eventBody),
      signal: AbortSignal.timeout(8_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
    if (!res.ok || !body.id) {
      const msg = body.error?.message || `Google Calendar sync failed (HTTP ${res.status})`;
      await admin.from('bookings').update({ calendar_sync_status: 'error', calendar_sync_error: msg }).eq('id', params.bookingId).eq('tenant_id', params.tenantId);
      await admin.from('meeting_integrations').update({ last_error: msg }).eq('tenant_id', params.tenantId).eq('provider', 'google_calendar');
      return { status: 'error', error: msg };
    }

    await Promise.all([
      admin
        .from('bookings')
        .update({
          external_calendar_event_id: body.id,
          calendar_sync_status: 'synced',
          calendar_sync_error: null,
        })
        .eq('id', params.bookingId)
        .eq('tenant_id', params.tenantId),
      admin
        .from('meeting_integrations')
        .update({ last_synced_at: new Date().toISOString(), last_error: null })
        .eq('tenant_id', params.tenantId)
        .eq('provider', 'google_calendar'),
    ]);

    return { status: 'synced', eventId: body.id };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Google Calendar network error';
    await admin.from('bookings').update({ calendar_sync_status: 'error', calendar_sync_error: msg }).eq('id', params.bookingId).eq('tenant_id', params.tenantId);
    return { status: 'error', error: msg };
  }
}

export async function disconnectGoogleCalendar(tenantId: string): Promise<void> {
  const admin = createServiceClient();
  const { data: row } = await admin
    .from('meeting_integrations')
    .select('id, access_token_enc')
    .eq('tenant_id', tenantId)
    .eq('provider', 'google_calendar')
    .maybeSingle();

  if (row?.access_token_enc) {
    try {
      const token = decrypt(row.access_token_enc);
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        signal: AbortSignal.timeout(4_000),
      }).catch(() => undefined);
    } catch {
      // Ignore decrypt errors during disconnect
    }
  }
  await admin.from('meeting_integrations').delete().eq('tenant_id', tenantId).eq('provider', 'google_calendar');
}
