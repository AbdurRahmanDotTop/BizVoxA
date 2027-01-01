import { describe, expect, it } from 'vitest';
import {
  CreateTrackingTagSchema,
  DEFAULT_TAWK_CONFIG,
  DEFAULT_TRACKING_TAGS,
  buildGtmInitSnippet,
  buildTawkBootstrapSnippet,
  normalizeProviderContainerId,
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

  it('extracts valid Tawk.to IDs from embed URLs & pasted scripts while rejecting XSS', () => {
    const rawUrl = CreateTrackingTagSchema.safeParse({
      name: 'Direct Tawk.to',
      provider: 'tawk_to',
      containerId: 'https://embed.tawk.to/6b3539518331e403d2e6ab0d/1kb3ufq8h',
    });
    expect(rawUrl.success).toBe(true);
    if (rawUrl.success) {
      expect(rawUrl.data.containerId).toBe('6b3539518331e403d2e6ab0d/1kb3ufq8h');
    }

    const snippet = `<!--Start of Tawk.to Script-->
<script type="text/javascript">
var Tawk_API=Tawk_API||{}, Tawk_LoadStart=new Date();
(function(){
var s1=document.createElement("script"),s0=document.getElementsByTagName("script")[0];
s1.async=true;
s1.src='https://embed.tawk.to/6b3539518331e403d2e6ab0d/1kb3ufq8h';
s1.charset='UTF-8';
s1.setAttribute('crossorigin','*');
s0.parentNode.insertBefore(s1,s0);
})();
</script>`;
    expect(normalizeProviderContainerId('tawk_to', snippet)).toBe('6b3539518331e403d2e6ab0d/1kb3ufq8h');
    const fromSnippet = CreateTrackingTagSchema.safeParse({
      name: 'Direct Tawk.to Script',
      provider: 'tawk_to',
      containerId: snippet,
    });
    expect(fromSnippet.success).toBe(true);

    const evil = CreateTrackingTagSchema.safeParse({
      name: 'Evil',
      provider: 'tawk_to',
      containerId: '<script>alert(1)</script>',
    });
    expect(evil.success).toBe(false);
  });

  it('pushes official gtm.start / gtm.js event inside buildGtmInitSnippet', () => {
    const gtmInit = buildGtmInitSnippet();
    expect(gtmInit).toContain("'gtm.start'");
    expect(gtmInit).toContain("event: 'gtm.js'");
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
