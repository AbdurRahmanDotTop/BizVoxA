-- ============================================================================
-- Migration 083: Super Admin Managed Tracking Tags (GTM, GA4, Tawk.to, Pixel)
-- ============================================================================
-- Security:
-- - Zero raw untrusted <script> HTML storage (prevents stored XSS).
-- - Stores strictly regex-validated provider IDs + JSON visual config only.
-- - Public reads return enabled non-secret rows; full CRUD restricted strictly
--   to verified `super_admin` via server service-role routes + `audit_logs`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tracking_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  provider text NOT NULL CHECK (provider IN ('gtm', 'ga4', 'tawk_to', 'meta_pixel')),
  container_id text NOT NULL CHECK (char_length(container_id) BETWEEN 4 AND 80),
  enabled boolean NOT NULL DEFAULT true,
  scope text NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'public', 'dashboard')),
  load_strategy text NOT NULL DEFAULT 'afterInteractive'
    CHECK (load_strategy IN ('afterInteractive', 'lazyOnload')),
  sort_order integer NOT NULL DEFAULT 0,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  UNIQUE (provider, container_id)
);

CREATE INDEX IF NOT EXISTS idx_tracking_tags_enabled_scope
  ON public.tracking_tags(enabled, scope, sort_order);

ALTER TABLE public.tracking_tags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tracking_tags FROM PUBLIC, anon, authenticated;

-- Super Admins can read all rows via authenticated session when needed;
-- mutations happen exclusively through server-side service-role routes with audit logs.
GRANT SELECT ON TABLE public.tracking_tags TO authenticated;
CREATE POLICY tracking_tags_admin_read ON public.tracking_tags
  FOR SELECT TO authenticated
  USING (public.has_platform_role('super_admin'));

-- Seed the owner-supplied Google Tag Manager container (GTM-583K2T7V)
-- with BizVoxa-harmonized Tawk.to placement (bottom-right opposite Left Back-to-Top).
INSERT INTO public.tracking_tags (
  name,
  provider,
  container_id,
  enabled,
  scope,
  load_strategy,
  sort_order,
  config_json
)
VALUES (
  'BizVoxa Global Google Tag Manager (includes Tawk.to)',
  'gtm',
  'GTM-583K2T7V',
  true,
  'all',
  'afterInteractive',
  0,
  '{
    "tawk": {
      "enabled": true,
      "desktopPosition": "br",
      "desktopXOffset": 24,
      "desktopYOffset": 24,
      "mobilePosition": "br",
      "mobileXOffset": 16,
      "mobileYOffset": 16,
      "zIndex": 9990,
      "accentHex": "#009F88",
      "headerBgHex": "#101828",
      "gradientStartHex": "#00BFA6",
      "gradientEndHex": "#4F7DFF",
      "hideWhenOffline": false,
      "autoStart": true
    }
  }'::jsonb
)
ON CONFLICT (provider, container_id) DO NOTHING;
