/**
 * Single source of truth for environment-aware application origin resolution.
 *
 * Prevents Vite / Next.js build-time `NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3000`
 * from leaking into production redirects, auth callbacks, emails, sitemaps,
 * invitations, or OAuth redirect URIs while defending against spoofed Host headers.
 */

export const PRODUCTION_SITE_URL = 'https://bizvoxa.top';

const BUILTIN_ALLOWED_HOSTS: readonly string[] = [
  'bizvoxa.top',
  'www.bizvoxa.top',
  'bizvoxa.bizvoxatop.workers.dev',
];

export function isLocalHostname(hostname: string): boolean {
  const bare = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    bare === 'localhost' ||
    bare === '127.0.0.1' ||
    bare === '::1' ||
    bare === '0.0.0.0' ||
    bare.endsWith('.localhost')
  );
}

export function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getAllowedSiteHosts(): Set<string> {
  const set = new Set<string>(BUILTIN_ALLOWED_HOSTS);
  const raw = process.env.ALLOWED_INVITE_HOSTS?.trim();
  if (raw) {
    for (const part of raw.split(',')) {
      const host = part.trim().toLowerCase().replace(/:\d+$/, '');
      if (host) set.add(host);
    }
  }
  const configured = normalizeOrigin(process.env.SITE_URL ?? process.env.NEXT_PUBLIC_SITE_URL);
  if (configured) {
    try {
      set.add(new URL(configured).hostname.toLowerCase());
    } catch {
      // ignore invalid URL
    }
  }
  return set;
}

export function isTrustedSiteHost(hostname: string, allowList: Set<string> = getAllowedSiteHosts()): boolean {
  const bare = hostname.trim().toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!bare) return false;
  if (allowList.has(bare)) return true;
  if (bare.endsWith('.bizvoxa.top')) return true;
  return false;
}

function parseHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end > 0 ? trimmed.slice(0, end + 1).toLowerCase() : trimmed.toLowerCase();
  }
  return trimmed.replace(/:\d+$/, '').toLowerCase();
}

function readRequestOrigin(request: Request): { origin: string; hostname: string } | null {
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  if (forwardedHost) {
    const proto = forwardedProto === 'http' || forwardedProto === 'https' ? forwardedProto : 'https';
    const origin = normalizeOrigin(`${proto}://${forwardedHost}`);
    if (origin) return { origin, hostname: parseHostname(forwardedHost) };
  }
  const host = request.headers.get('host')?.trim();
  if (host) {
    let proto = 'https';
    try {
      const urlProto = new URL(request.url).protocol.replace(':', '');
      if (urlProto === 'http' || urlProto === 'https') proto = urlProto;
    } catch {
      // default https
    }
    if (isLocalHostname(parseHostname(host)) && !forwardedProto) proto = 'http';
    const origin = normalizeOrigin(`${proto}://${host}`);
    if (origin) return { origin, hostname: parseHostname(host) };
  }
  try {
    const parsed = new URL(request.url);
    return { origin: parsed.origin, hostname: parsed.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

/**
 * Resolves the canonical origin for auth callbacks, emails, invites, checkout
 * returns, and OAuth redirects.
 *
 * Precedence:
 *   1. Incoming request host when it is a trusted production/staging domain
 *      (prevents a stale build-time `127.0.0.1:3000` bake from breaking prod!).
 *   2. Explicit non-local `SITE_URL` / `NEXT_PUBLIC_SITE_URL`.
 *   3. Local dev request origin (`localhost` / `127.0.0.1`).
 *   4. Canonical `https://bizvoxa.top` in production, else `http://127.0.0.1:3000`.
 */
export function resolveSiteOrigin(request?: Request): string {
  const explicitServer = normalizeOrigin(process.env.SITE_URL);
  const explicitPublic = normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL);
  const explicit = explicitServer ?? explicitPublic;
  const explicitIsLocal = explicit ? isLocalHostname(new URL(explicit).hostname) : false;

  if (request) {
    const reqInfo = readRequestOrigin(request);
    if (reqInfo) {
      if (isTrustedSiteHost(reqInfo.hostname)) {
        // Always canonicalize apex/www/worker requests over HTTPS
        if (reqInfo.hostname === 'www.bizvoxa.top' || reqInfo.hostname === 'bizvoxa.top') {
          return PRODUCTION_SITE_URL;
        }
        return reqInfo.origin;
      }
      if (isLocalHostname(reqInfo.hostname)) {
        return reqInfo.origin;
      }
    }
    // Untrusted Host header (possible spoofing): ignore request host and fall back safely.
    if (explicit && !explicitIsLocal) return explicit;
    return PRODUCTION_SITE_URL;
  }

  if (explicit && (!explicitIsLocal || process.env.NODE_ENV !== 'production')) {
    return explicit;
  }
  return process.env.NODE_ENV === 'production' ? PRODUCTION_SITE_URL : 'http://127.0.0.1:3000';
}

export function buildAuthCallbackUrl(nextPath: string, request?: Request): string {
  const origin = resolveSiteOrigin(request);
  const safeNext = nextPath.startsWith('/') && !nextPath.startsWith('//') ? nextPath : '/dashboard';
  return `${origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
}

/** Builds a safe absolute URL using canonical origin resolution (accepting Request or origin string). */
export function buildSiteUrl(path: string, originOrRequest?: Request | string | null): string {
  let baseOrigin: string;
  if (originOrRequest instanceof Request) {
    baseOrigin = resolveSiteOrigin(originOrRequest);
  } else if (typeof originOrRequest === 'string' && originOrRequest.trim()) {
    const normalized = normalizeOrigin(originOrRequest);
    if (normalized) {
      const host = new URL(normalized).hostname;
      baseOrigin =
        isTrustedSiteHost(host) || (process.env.NODE_ENV !== 'production' && isLocalHostname(host))
          ? host === 'www.bizvoxa.top' || host === 'bizvoxa.top'
            ? PRODUCTION_SITE_URL
            : normalized
          : resolveSiteOrigin();
    } else {
      baseOrigin = resolveSiteOrigin();
    }
  } else {
    baseOrigin = resolveSiteOrigin();
  }
  const safePath = path.startsWith('/') && !path.startsWith('//') ? path : `/${path.replace(/^\/+/, '')}`;
  return `${baseOrigin}${safePath}`;
}
