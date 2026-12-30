import { describe, expect, it } from 'vitest';
import {
  CreateTrackingTagSchema,
  DEFAULT_TAWK_CONFIG,
  DEFAULT_TRACKING_TAGS,
  buildTawkBootstrapSnippet,
  shouldLoadTagOnPath,
} from './tags';

describe('tracking tags validation and routing', () => {
  it('accepts owner-supplied GTM-583K2T7V and rejects arbitrary XSS/invalid IDs', () => {
    const ok = CreateTrackingTagSchema.safeParse({
      name: 'Main GTM',
      provider: 'gtm',
      containerId: 'GTM-583K2T7V',
      scope: 'all',
    });
    expect(ok.success).toBe(true);

    const xss = CreateTrackingTagSchema.safeParse({
      name: 'Evil',
      provider: 'gtm',
      containerId: 'GTM-1234"><script>alert(1)</script>',
    });
    expect(xss.success).toBe(false);

    const badGa = CreateTrackingTagSchema.safeParse({
      name: 'Bad GA',
      provider: 'ga4',
      containerId: 'GTM-583K2T7V',
    });
    expect(badGa.success).toBe(false);
  });

  it('scopes tracking tags cleanly across all/public/dashboard while keeping /payments/result public', () => {
    expect(shouldLoadTagOnPath('all', '/')).toBe(true);
    expect(shouldLoadTagOnPath('all', '/dashboard')).toBe(true);
    expect(shouldLoadTagOnPath('public', '/pricing')).toBe(true);
    expect(shouldLoadTagOnPath('public', '/payments/result/tok_123')).toBe(true);
    expect(shouldLoadTagOnPath('public', '/payments')).toBe(false);
    expect(shouldLoadTagOnPath('dashboard', '/bookings')).toBe(true);
    expect(shouldLoadTagOnPath('dashboard', '/payments-qr')).toBe(false);
  });

  it('seeds GTM-583K2T7V enabled globally with bottom-right Tawk.to opposite left Back-to-Top', () => {
    expect(DEFAULT_TRACKING_TAGS[0].container_id).toBe('GTM-583K2T7V');
    expect(DEFAULT_TRACKING_TAGS[0].enabled).toBe(true);
    expect(DEFAULT_TRACKING_TAGS[0].scope).toBe('all');
    const snippet = buildTawkBootstrapSnippet(DEFAULT_TAWK_CONFIG);
    expect(snippet).toContain('"br"');
    expect(snippet).toContain('BizVoxa');
  });
});
