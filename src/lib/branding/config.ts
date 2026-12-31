/**
 * Centralized Global Brand & Logo Configuration (Single Source of Truth).
 * Backed by `public.platform_settings` (`key = 'brand.identity'`).
 * Preserves approved defaults from `logo/` (`/brand/bizvoxa-icon.svg` and
 * `/brand/bizvoxa-logo.svg`) while letting Super Admin update centrally.
 */

import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';

function isSafeAssetUrl(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  if (v.startsWith('/') && !v.startsWith('//') && !v.includes('\\')) return true;
  try {
    const u = new URL(v);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export const BrandConfigSchema = z.object({
  brandName: z.string().trim().min(2).max(60),
  iconUrl: z.string().trim().min(1).max(500).refine(isSafeAssetUrl, {
    message: 'Logo URL must be a relative path (/brand/...) or https:// URL.',
  }),
  fullLogoUrl: z.string().trim().min(1).max(500).refine(isSafeAssetUrl, {
    message: 'Full logo URL must be a relative path (/brand/...) or https:// URL.',
  }),
  tagline: z.string().trim().min(2).max(200),
});

export type BrandConfig = z.infer<typeof BrandConfigSchema>;

export const DEFAULT_BRAND_CONFIG: BrandConfig = {
  brandName: 'BizVoxa',
  iconUrl: '/brand/bizvoxa-icon.svg',
  fullLogoUrl: '/brand/bizvoxa-logo.svg',
  tagline: 'One platform to market, manage, automate, book and get paid.',
};

function hasLiveSupabase(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return Boolean(url && key && !url.includes('placeholder.supabase.co'));
}

export async function getGlobalBrandConfig(): Promise<BrandConfig> {
  if (!hasLiveSupabase()) return DEFAULT_BRAND_CONFIG;
  try {
    const admin = createServiceClient();
    const { data } = await admin
      .from('platform_settings')
      .select('value_json')
      .eq('key', 'brand.identity')
      .maybeSingle();

    const parsed = BrandConfigSchema.safeParse(data?.value_json);
    return parsed.success ? parsed.data : DEFAULT_BRAND_CONFIG;
  } catch {
    return DEFAULT_BRAND_CONFIG;
  }
}
