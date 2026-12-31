/**
 * Shared Zod Schemas & Helpers for Dynamic Pricing Page CMS (`public.cms_entries`).
 * Reuses existing `cms_entries` table — ZERO new tables or duplicate APIs.
 */

import { z } from 'zod';

export const PricingFeatureItemSchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(200),
  description: z.string().trim().max(400).default(''),
  enabled: z.boolean().default(true),
  visible: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(0),
  linkedFeatureKey: z.string().trim().max(80).default(''),
});
export type PricingFeatureItem = z.infer<typeof PricingFeatureItemSchema>;

export const PlanCardCmsSchema = z.object({
  badge: z.string().trim().max(40).default(''),
  highlighted: z.boolean().default(false),
  ctaText: z.string().trim().min(1).max(60).default('Get Started'),
  ctaHref: z.string().trim().max(200).default(''),
  priceNote: z.string().trim().max(300).default(''),
  features: z.array(PricingFeatureItemSchema).default([]),
});
export type PlanCardCms = z.infer<typeof PlanCardCmsSchema>;

export const PricingPageContentSchema = z.object({
  heroTitle: z.string().trim().min(2).max(160).default('Transparent workspace plans with separate pass-through fees'),
  heroSubtitle: z
    .string()
    .trim()
    .max(500)
    .default(
      'Compare all five tiers below. Rates are managed live from the BizVoxa Super Admin Console; third-party Meta, AI, and payment-gateway charges are billed separately.'
    ),
  bannerLiveText: z
    .string()
    .trim()
    .max(240)
    .default('Live owner-managed {currency} pricing — pass-through fees billed separately.'),
  bannerPendingText: z
    .string()
    .trim()
    .max(240)
    .default('CMS-managed placeholders ({currency}) — final rates awaiting owner approval.'),
  passThroughTitle: z.string().trim().max(120).default('Third-party pass-through costs (billed separately)'),
  passThroughSubtitle: z
    .string()
    .trim()
    .max(300)
    .default('These fees are paid directly to each provider under your own account and are not hidden inside BizVoxa subscriptions.'),
  addonsTitle: z.string().trim().max(120).default('Optional BizVoxa add-ons'),
  addonsSubtitle: z
    .string()
    .trim()
    .max(300)
    .default('Optional capacity packs offered by BizVoxa on top of your base workspace plan.'),
  faqSectionTitle: z.string().trim().max(120).default('Pricing FAQ'),
  showComparisonTable: z.boolean().default(true),
});
export type PricingPageContent = z.infer<typeof PricingPageContentSchema>;

export const DEFAULT_PRICING_PAGE_CONTENT: PricingPageContent = PricingPageContentSchema.parse({});

export const AddonCmsSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(400).default(''),
  priceLabel: z.string().trim().max(120).default('Add-on · Admin-set price pending'),
  sortOrder: z.number().int().min(0).max(999).default(0),
  visible: z.boolean().default(true),
});
export type AddonCms = z.infer<typeof AddonCmsSchema>;

export const PassThroughCmsSchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(160),
  detail: z.string().trim().max(500).default(''),
  sortOrder: z.number().int().min(0).max(999).default(0),
  visible: z.boolean().default(true),
});
export type PassThroughCms = z.infer<typeof PassThroughCmsSchema>;

export const FaqCmsSchema = z.object({
  id: z.string().trim().min(1).max(80),
  question: z.string().trim().min(2).max(240),
  answer: z.string().trim().min(2).max(1200),
  sortOrder: z.number().int().min(0).max(999).default(0),
  visible: z.boolean().default(true),
  showOnPricing: z.boolean().default(true),
});
export type FaqCms = z.infer<typeof FaqCmsSchema>;

/** Validates safe relative or https CTA links (blocks `javascript:`/`data:` XSS). */
export function sanitizeCtaHref(raw: string | null | undefined, fallback: string): string {
  const s = String(raw ?? '').trim();
  if (!s) return fallback;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return s;
  } catch {
    return fallback;
  }
  return fallback;
}
