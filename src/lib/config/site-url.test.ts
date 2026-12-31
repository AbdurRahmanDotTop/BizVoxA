import { afterEach, describe, expect, it } from 'vitest';
import {
  PRODUCTION_SITE_URL,
  buildAuthCallbackUrl,
  isLocalHostname,
  isTrustedSiteHost,
  resolveSiteOrigin,
} from './site-url';

const ORIG_ENV = {
  SITE_URL: process.env.SITE_URL,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  ALLOWED_INVITE_HOSTS: process.env.ALLOWED_INVITE_HOSTS,
  NODE_ENV: process.env.NODE_ENV,
};

afterEach(() => {
  for (const [k, v] of Object.entries(ORIG_ENV)) {
    if (v === undefined) delete process.env[k];
    else (process.env as Record<string, string | undefined>)[k] = v;
  }
});

describe('site-url origin resolution', () => {
  it('never leaks baked 127.0.0.1 when handling a live bizvoxa.top request', () => {
    process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:3000';
    delete process.env.SITE_URL;
    const req = new Request('https://bizvoxa.top/api/auth/register-tenant', {
      headers: { host: 'bizvoxa.top', 'x-forwarded-proto': 'https' },
    });
    expect(resolveSiteOrigin(req)).toBe(PRODUCTION_SITE_URL);
    expect(buildAuthCallbackUrl('/onboarding/activate', req)).toBe(
      'https://bizvoxa.top/auth/callback?next=%2Fonboarding%2Factivate'
    );
  });

  it('canonicalizes www.bizvoxa.top to apex https://bizvoxa.top', () => {
    const req = new Request('https://www.bizvoxa.top/signup', {
      headers: { host: 'www.bizvoxa.top', 'x-forwarded-proto': 'https' },
    });
    expect(resolveSiteOrigin(req)).toBe(PRODUCTION_SITE_URL);
  });

  it('supports workers.dev staging origin cleanly', () => {
    process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:3000';
    const req = new Request('https://bizvoxa.bizvoxatop.workers.dev/api/onboarding/activation', {
      headers: { host: 'bizvoxa.bizvoxatop.workers.dev', 'x-forwarded-proto': 'https' },
    });
    expect(resolveSiteOrigin(req)).toBe('https://bizvoxa.bizvoxatop.workers.dev');
  });

  it('preserves local development origin on 127.0.0.1:3000 and localhost:3000', () => {
    const req = new Request('http://127.0.0.1:3000/api/auth/register-tenant', {
      headers: { host: '127.0.0.1:3000' },
    });
    expect(resolveSiteOrigin(req)).toBe('http://127.0.0.1:3000');
    expect(isLocalHostname('127.0.0.1')).toBe(true);
    expect(isLocalHostname('localhost')).toBe(true);
    expect(isLocalHostname('bizvoxa.top')).toBe(false);
  });

  it('rejects spoofed external Host headers and falls back to https://bizvoxa.top', () => {
    process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:3000';
    const req = new Request('https://bizvoxa.top/api/account/invitations', {
      headers: { host: 'evil-phishing.example', 'x-forwarded-host': 'evil-phishing.example' },
    });
    expect(resolveSiteOrigin(req)).toBe(PRODUCTION_SITE_URL);
  });

  it('honors ALLOWED_INVITE_HOSTS for custom staging domains', () => {
    process.env.ALLOWED_INVITE_HOSTS = 'staging.bizvoxa.top,app.custom.example';
    expect(isTrustedSiteHost('app.custom.example')).toBe(true);
    expect(isTrustedSiteHost('evil.example')).toBe(false);
  });

  it('falls back to https://bizvoxa.top in production without a request even if env is local', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:3000';
    delete process.env.SITE_URL;
    expect(resolveSiteOrigin()).toBe(PRODUCTION_SITE_URL);
  });
});
