-- ============================================================================
-- Migration 084: Super Admin Complete Platform Control Center & Backup System
-- ============================================================================
-- Adds:
-- 1. `platform_settings` — centralized platform configuration CRUD
-- 2. `tenant_backups` — logically isolated per-company & platform-wide backups
-- 3. `backup_schedules` — automatic scheduled backups + retention counts
-- 4. Private Storage bucket `platform-backups` (public = false)
-- 5. Strict RLS + REVOKE ALL (Super Admin server routes only + audit logs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.platform_settings (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_.-]{1,80}$'),
  category text NOT NULL DEFAULT 'general'
    CHECK (category IN ('general', 'brand', 'security', 'billing', 'backups', 'notifications', 'compliance')),
  label text NOT NULL,
  description text NOT NULL DEFAULT '',
  value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_public boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.tenant_backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (scope IN ('tenant', 'platform')),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  tenant_slug_snapshot text,
  backup_kind text NOT NULL DEFAULT 'manual' CHECK (backup_kind IN ('manual', 'scheduled')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'restored')),
  format text NOT NULL DEFAULT 'json_bundle',
  storage_bucket text NOT NULL DEFAULT 'platform-backups',
  storage_path text,
  record_count integer NOT NULL DEFAULT 0 CHECK (record_count >= 0),
  media_manifest_count integer NOT NULL DEFAULT 0 CHECK (media_manifest_count >= 0),
  size_bytes bigint NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  sha256_checksum text,
  included_tables text[] NOT NULL DEFAULT '{}',
  exclude_secrets boolean NOT NULL DEFAULT true,
  error_message text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  restored_at timestamptz,
  restored_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CHECK ((scope = 'platform' AND tenant_id IS NULL) OR (scope = 'tenant'))
);

CREATE INDEX IF NOT EXISTS idx_tenant_backups_tenant ON public.tenant_backups(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_backups_scope ON public.tenant_backups(scope, created_at DESC);

CREATE TABLE IF NOT EXISTS public.backup_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  scope text NOT NULL CHECK (scope IN ('tenant', 'platform')),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE,
  cadence text NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily', 'weekly', 'monthly')),
  hour_utc integer NOT NULL DEFAULT 2 CHECK (hour_utc BETWEEN 0 AND 23),
  retention_count integer NOT NULL DEFAULT 14 CHECK (retention_count BETWEEN 1 AND 365),
  enabled boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT (now() + interval '1 day'),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'platform' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL))
);

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_schedules ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.platform_settings, public.tenant_backups, public.backup_schedules FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.platform_settings, public.tenant_backups, public.backup_schedules TO authenticated;
CREATE POLICY platform_settings_admin_read ON public.platform_settings FOR SELECT TO authenticated USING (public.has_platform_role('super_admin'));
CREATE POLICY tenant_backups_admin_read ON public.tenant_backups FOR SELECT TO authenticated USING (public.has_platform_role('super_admin'));
CREATE POLICY backup_schedules_admin_read ON public.backup_schedules FOR SELECT TO authenticated USING (public.has_platform_role('super_admin'));

-- Create strictly private bucket for backups (accessible only via service_role Super Admin APIs)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('platform-backups', 'platform-backups', false, 104857600, ARRAY['application/json', 'application/gzip'])
ON CONFLICT (id) DO NOTHING;

-- Seed default platform settings (zero invented prices, authoritative BizVoxa contacts)
INSERT INTO public.platform_settings (key, category, label, description, value_json, is_public)
VALUES
  ('brand_name', 'brand', 'Platform Brand Name', 'Primary product display name across public and console UIs.', '{"value": "BizVoxa"}'::jsonb, true),
  ('support_email', 'brand', 'Support Email', 'Authoritative support email shown in footer and transactional messages.', '{"value": "Support@BizVoxa.Top"}'::jsonb, true),
  ('support_phones', 'brand', 'Support Phone Numbers', 'Official Indian support contact numbers.', '{"value": ["+91 7542908913", "+91 7320085578"]}'::jsonb, true),
  ('postal_address', 'compliance', 'Registered Postal Address', 'Public business address disclosed on legal & contact pages.', '{"value": "Titwala, Kalyan, Mumbai, Maharashtra, India - 421605"}'::jsonb, true),
  ('default_locale', 'general', 'Default Locale', 'Default India-first formatting locale.', '{"value": "en-IN"}'::jsonb, true),
  ('default_timezone', 'general', 'Default Timezone', 'Default workspace timezone.', '{"value": "Asia/Kolkata"}'::jsonb, true),
  ('default_currency', 'billing', 'Default Currency', 'ISO 4217 billing currency.', '{"value": "INR"}'::jsonb, true),
  ('signups_enabled', 'security', 'Allow Self-Serve Signups', 'Enable or pause public account registration.', '{"value": true}'::jsonb, false),
  ('maintenance_mode', 'general', 'Maintenance Mode', 'Display maintenance notice for non-admin sessions.', '{"value": false}'::jsonb, true),
  ('default_backup_retention_days', 'backups', 'Default Backup Retention (Days)', 'Target retention window for automated backups.', '{"value": 30}'::jsonb, false),
  ('pass_through_disclosure', 'billing', 'Pass-Through Fee Disclosure', 'Always clarify Meta, AI, and payment gateway pass-through fees separately.', '{"value": "Meta WhatsApp messaging, AI token usage, and payment-gateway charges are billed separately by their respective providers."}'::jsonb, true)
ON CONFLICT (key) DO NOTHING;

-- Seed default 5 BizVoxa plans cleanly if table is empty (NULL prices = pending owner approval)
INSERT INTO public.plans (code, name, description, is_public, is_active, sort_order, monthly_price_minor, annual_price_minor, currency, is_custom_quote)
VALUES
  ('starter', 'Starter', 'For small businesses starting on official WhatsApp Cloud API.', true, true, 1, NULL, NULL, 'INR', false),
  ('growth', 'Growth', 'For growing teams needing shared inbox, campaigns, and automation.', true, true, 2, NULL, NULL, 'INR', false),
  ('business', 'Business', 'For high-volume operations with bookings, QR payments, and AI.', true, true, 3, NULL, NULL, 'INR', false),
  ('agency', 'Agency', 'For agencies managing isolated client workspaces.', true, true, 4, NULL, NULL, 'INR', false),
  ('enterprise', 'Enterprise', 'Custom SLAs, dedicated support, and volume controls.', true, true, 5, NULL, NULL, 'INR', true)
ON CONFLICT (code) DO NOTHING;
