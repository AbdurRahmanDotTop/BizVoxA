/**
 * Super Admin Managed Tracking Tags & Tawk.to Theme Configuration.
 *
 * Security design:
 * - Zero arbitrary raw `<script>` HTML is ever stored or injected (no stored XSS).
 * - Only strictly regex-validated provider IDs + typed JSON presentation config
 *   are accepted and rendered into deterministic script tags.
 */

import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';

export const TRACKING_PROVIDERS = ['gtm', 'ga4', 'tawk_to', 'meta_pixel'] as const;
export type TrackingProvider = (typeof TRACKING_PROVIDERS)[number];

export const TRACKING_SCOPES = ['all', 'public', 'dashboard'] as const;
export type TrackingScope = (typeof TRACKING_SCOPES)[number];

export const LOAD_STRATEGIES = ['afterInteractive', 'lazyOnload'] as const;
export type LoadStrategy = (typeof LOAD_STRATEGIES)[number];

export const TAWK_POSITIONS = ['br', 'bl', 'tr', 'tl'] as const;
export type TawkPosition = (typeof TAWK_POSITIONS)[number];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const PROVIDER_ID_PATTERNS: Record<TrackingProvider, { regex: RegExp; hint: string }> = {
  gtm: {
    regex: /^GTM-[A-Z0-9]{4,16}$/,
    hint: 'Format: GTM-XXXXXXXX (e.g. GTM-583K2T7V)',
  },
  ga4: {
    regex: /^G-[A-Z0-9]{4,16}$/,
    hint: 'Format: G-XXXXXXXXXX',
  },
  tawk_to: {
    regex: /^[a-f0-9]{20,32}\/[a-z0-9]{6,20}$/i,
    hint: 'Accepts <propertyId>/<widgetId>, full embed.tawk.to URL, or pasted Tawk.to <script> snippet',
  },
  meta_pixel: {
    regex: /^\d{10,20}$/,
    hint: 'Format: 10–20 digit numeric Meta Pixel ID',
  },
};

/**
 * Safely extracts only the validated provider ID from raw IDs, full embed URLs,
 * or pasted vendor `<script>` snippets. Never stores or returns arbitrary HTML/JS.
 */
export function normalizeProviderContainerId(provider: TrackingProvider, raw: string): string {
  const trimmed = raw.trim();
  if (provider === 'tawk_to') {
    // Reject obvious script injection payloads unless they match the exact official Tawk.to embed loader shape.
    if (/^\s*https?:\/\/embed\.tawk\.to\/([a-f0-9]{20,32}\/[a-z0-9]{6,20})(?:[/?#].*)?\s*$/i.test(trimmed)) {
      const m = trimmed.match(/^https?:\/\/embed\.tawk\.to\/([a-f0-9]{20,32}\/[a-z0-9]{6,20})/i);
      if (m?.[1]) return m[1];
    }
    const isOfficialTawkSnippet =
      /var\s+Tawk_API\s*=\s*Tawk_API/i.test(trimmed) &&
      /s1\.src\s*=\s*['"]https:\/\/embed\.tawk\.to\/([a-f0-9]{20,32}\/[a-z0-9]{6,20})['"]/i.test(trimmed) &&
      !/onerror\s*=|javascript:|alert\s*\(|eval\s*\(/i.test(trimmed);
    if (isOfficialTawkSnippet) {
      const m = trimmed.match(/s1\.src\s*=\s*['"]https:\/\/embed\.tawk\.to\/([a-f0-9]{20,32}\/[a-z0-9]{6,20})['"]/i);
      if (m?.[1]) return m[1];
    }
    return trimmed.replace(/^\/+|\/+$/g, '');
  }
  return trimmed;
}

export const TawkThemeConfigSchema = z.object({
  enabled: z.boolean().default(true),
  desktopPosition: z.enum(TAWK_POSITIONS).default('br'),
  desktopXOffset: z.number().int().min(0).max(200).default(24),
  desktopYOffset: z.number().int().min(0).max(200).default(24),
  mobilePosition: z.enum(TAWK_POSITIONS).default('br'),
  mobileXOffset: z.number().int().min(0).max(120).default(16),
  mobileYOffset: z.number().int().min(0).max(120).default(16),
  zIndex: z.number().int().min(10).max(2147483000).default(9990),
  accentHex: z.string().regex(HEX_COLOR_RE).default('#009F88'),
  headerBgHex: z.string().regex(HEX_COLOR_RE).default('#101828'),
  gradientStartHex: z.string().regex(HEX_COLOR_RE).default('#00BFA6'),
  gradientEndHex: z.string().regex(HEX_COLOR_RE).default('#4F7DFF'),
  hideWhenOffline: z.boolean().default(false),
  autoStart: z.boolean().default(true),
});

export type TawkThemeConfig = z.infer<typeof TawkThemeConfigSchema>;

export const TrackingConfigJsonSchema = z.object({
  tawk: TawkThemeConfigSchema.optional(),
});

export type TrackingConfigJson = z.infer<typeof TrackingConfigJsonSchema>;

export const DEFAULT_TAWK_CONFIG: TawkThemeConfig = {
  enabled: true,
  desktopPosition: 'br',
  desktopXOffset: 24,
  desktopYOffset: 24,
  mobilePosition: 'br',
  mobileXOffset: 16,
  mobileYOffset: 16,
  zIndex: 9990,
  accentHex: '#009F88',
  headerBgHex: '#101828',
  gradientStartHex: '#00BFA6',
  gradientEndHex: '#4F7DFF',
  hideWhenOffline: false,
  autoStart: true,
};

export interface TrackingTagRecord {
  id: string;
  name: string;
  provider: TrackingProvider;
  container_id: string;
  enabled: boolean;
  scope: TrackingScope;
  load_strategy: LoadStrategy;
  sort_order: number;
  config_json: TrackingConfigJson;
  created_at?: string;
  updated_at?: string;
}

export const CreateTrackingTagSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    provider: z.enum(TRACKING_PROVIDERS),
    containerId: z.string().trim().min(4).max(2000),
    enabled: z.boolean().default(true),
    scope: z.enum(TRACKING_SCOPES).default('all'),
    loadStrategy: z.enum(LOAD_STRATEGIES).default('afterInteractive'),
    sortOrder: z.number().int().min(0).max(999).default(0),
    configJson: TrackingConfigJsonSchema.default({}),
  })
  .transform((val) => ({
    ...val,
    containerId: normalizeProviderContainerId(val.provider, val.containerId),
  }))
  .superRefine((val, ctx) => {
    const spec = PROVIDER_ID_PATTERNS[val.provider];
    if (!spec.regex.test(val.containerId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['containerId'],
        message: `Invalid ${val.provider} container ID. ${spec.hint}`,
      });
    }
  });

export const UpdateTrackingTagSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    provider: z.enum(TRACKING_PROVIDERS).optional(),
    containerId: z.string().trim().min(4).max(2000).optional(),
    enabled: z.boolean().optional(),
    scope: z.enum(TRACKING_SCOPES).optional(),
    loadStrategy: z.enum(LOAD_STRATEGIES).optional(),
    sortOrder: z.number().int().min(0).max(999).optional(),
    configJson: TrackingConfigJsonSchema.optional(),
  })
  .transform((val) => ({
    ...val,
    ...(val.provider && val.containerId
      ? { containerId: normalizeProviderContainerId(val.provider, val.containerId) }
      : {}),
  }))
  .superRefine((val, ctx) => {
    if (val.provider && val.containerId) {
      const spec = PROVIDER_ID_PATTERNS[val.provider];
      if (!spec.regex.test(val.containerId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['containerId'],
          message: `Invalid ${val.provider} container ID. ${spec.hint}`,
        });
      }
    }
  });

/** Default fallback seed when Supabase env is placeholder/offline or migration 083 isn't applied yet. */
export const DEFAULT_TRACKING_TAGS: readonly TrackingTagRecord[] = [
  {
    id: 'default-gtm-583k2t7v',
    name: 'BizVoxa Global Google Tag Manager (includes Tawk.to)',
    provider: 'gtm',
    container_id: 'GTM-583K2T7V',
    enabled: true,
    scope: 'all',
    load_strategy: 'afterInteractive',
    sort_order: 0,
    config_json: { tawk: DEFAULT_TAWK_CONFIG },
  },
];

const DASHBOARD_PREFIXES = [
  '/dashboard',
  '/inbox',
  '/contacts',
  '/pipelines',
  '/broadcasts',
  '/automations',
  '/flows',
  '/agents',
  '/bookings',
  '/payments',
  '/commerce',
  '/agency',
  '/notifications',
  '/settings',
  '/admin',
] as const;

export function isDashboardPath(pathname: string): boolean {
  if (pathname.startsWith('/payments/result/')) return false;
  return DASHBOARD_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function shouldLoadTagOnPath(scope: TrackingScope, pathname: string): boolean {
  if (scope === 'all') return true;
  const onDashboard = isDashboardPath(pathname);
  return scope === 'dashboard' ? onDashboard : !onDashboard;
}

export function buildGtmInitSnippet(): string {
  return `window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
if (!window.__bvxGtmStarted) {
  window.__bvxGtmStarted = true;
  window.dataLayer.push({'gtm.start': new Date().getTime(), event: 'gtm.js'});
}
gtag('js', new Date());`;
}

export function buildTawkBootstrapSnippet(config: TawkThemeConfig): string {
  const safe = TawkThemeConfigSchema.parse(config);
  return `window.Tawk_API = window.Tawk_API || {};
window.Tawk_LoadStart = new Date();
window.Tawk_API.autoStart = ${safe.autoStart ? 'true' : 'false'};
window.Tawk_API.customStyle = {
  zIndex: ${safe.zIndex},
  visibility: {
    desktop: {
      position: ${JSON.stringify(safe.desktopPosition)},
      xOffset: ${safe.desktopXOffset},
      yOffset: ${safe.desktopYOffset}
    },
    mobile: {
      position: ${JSON.stringify(safe.mobilePosition)},
      xOffset: ${safe.mobileXOffset},
      yOffset: ${safe.mobileYOffset}
    }
  }
};
window.Tawk_API.onLoad = function () {
  try {
    if (typeof window.Tawk_API.setAttributes === 'function') {
      window.Tawk_API.setAttributes({ 'brand-theme': 'BizVoxa' }, function () {});
    }
    var iframes = document.querySelectorAll('iframe[title*="chat" i], .widget-visible iframe');
    iframes.forEach(function (el) {
      el.style.borderRadius = '18px';
      el.style.boxShadow = '0 20px 50px -18px rgba(16, 24, 40, 0.35), 0 0 0 1px rgba(0, 191, 166, 0.25)';
    });
  } catch (_e) {}
};`;
}

function hasLiveSupabaseConfig(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return Boolean(url && serviceKey && !url.includes('placeholder.supabase.co'));
}

export async function getActiveTrackingTags(): Promise<{
  tags: TrackingTagRecord[];
  source: 'database' | 'default_seed';
}> {
  if (!hasLiveSupabaseConfig()) {
    return { tags: [...DEFAULT_TRACKING_TAGS], source: 'default_seed' };
  }
  try {
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('tracking_tags')
      .select('id, name, provider, container_id, enabled, scope, load_strategy, sort_order, config_json, created_at, updated_at')
      .eq('enabled', true)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });

    if (error || !data) {
      return { tags: [...DEFAULT_TRACKING_TAGS], source: 'default_seed' };
    }
    return {
      tags: data as TrackingTagRecord[],
      source: 'database',
    };
  } catch {
    return { tags: [...DEFAULT_TRACKING_TAGS], source: 'default_seed' };
  }
}

export function extractTawkConfig(tags: readonly TrackingTagRecord[]): TawkThemeConfig {
  for (const tag of tags) {
    const candidate = tag.config_json?.tawk;
    if (candidate) {
      const parsed = TawkThemeConfigSchema.safeParse(candidate);
      if (parsed.success) return parsed.data;
    }
  }
  return DEFAULT_TAWK_CONFIG;
}
