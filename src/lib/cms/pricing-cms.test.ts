import { describe, expect, it } from 'vitest';
import { PlanCardCmsSchema, PricingPageContentSchema, sanitizeCtaHref } from './pricing-cms';

describe('dynamic pricing CMS schemas & CTA sanitization', () => {
  it('blocks javascript: and protocol-relative CTA links while allowing safe relative/https URLs', () => {
    expect(sanitizeCtaHref('/contact', '/signup')).toBe('/contact');
    expect(sanitizeCtaHref('https://bizvoxa.top/contact', '/signup')).toBe('https://bizvoxa.top/contact');
    expect(sanitizeCtaHref('javascript:alert(1)', '/signup')).toBe('/signup');
    expect(sanitizeCtaHref('//evil.example/phish', '/signup')).toBe('/signup');
    expect(sanitizeCtaHref('', '/signup')).toBe('/signup');
  });

  it('validates plan card features & page content payloads', () => {
    const pc = PricingPageContentSchema.safeParse({ heroTitle: 'Plans & Pricing' });
    expect(pc.success).toBe(true);

    const card = PlanCardCmsSchema.safeParse({
      badge: 'Best Value',
      highlighted: true,
      ctaText: 'Start Now',
      features: [{ id: 'f1', label: 'Official WhatsApp Cloud API', enabled: true, visible: true, sortOrder: 1 }],
    });
    expect(card.success).toBe(true);
  });
});
