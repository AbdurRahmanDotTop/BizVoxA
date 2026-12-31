-- ============================================================================
-- Migration 091: Super Admin Editable Email Templates & Delivery Logs
-- ============================================================================
-- Enables Super Admins to customize, persist, toggle, reset, and test-send
-- BizVoxa's transactional email templates with strict HTML escaping on render,
-- idempotent delivery deduplication, and full delivery status visibility.
-- Strictly protected by RLS (platform super_admin only).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.email_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL UNIQUE,
  category text NOT NULL DEFAULT 'auth' CHECK (category IN ('auth', 'billing', 'subscription', 'admin')),
  label text NOT NULL,
  subject_template text NOT NULL,
  heading_template text NOT NULL,
  body_html_template text NOT NULL,
  text_template text,
  cta_label text,
  badge_text text,
  badge_tone text NOT NULL DEFAULT 'teal' CHECK (badge_tone IN ('teal', 'amber', 'red', 'blue')),
  secondary_note text,
  is_active boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.email_delivery_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL,
  recipient_email text NOT NULL,
  subject text NOT NULL,
  provider text NOT NULL DEFAULT 'brevo',
  status text NOT NULL CHECK (status IN ('sent', 'dry_run', 'failed')),
  message_id text,
  error_code text,
  idempotency_key text UNIQUE,
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_delivery_logs_created_at
  ON public.email_delivery_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_delivery_logs_event_recipient
  ON public.email_delivery_logs (event_key, recipient_email, created_at DESC);

ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_delivery_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS email_templates_super_admin_all ON public.email_templates;
CREATE POLICY email_templates_super_admin_all
  ON public.email_templates
  FOR ALL
  TO authenticated
  USING (public.has_platform_role('super_admin'))
  WITH CHECK (public.has_platform_role('super_admin'));

DROP POLICY IF EXISTS email_delivery_logs_super_admin_select ON public.email_delivery_logs;
CREATE POLICY email_delivery_logs_super_admin_select
  ON public.email_delivery_logs
  FOR SELECT
  TO authenticated
  USING (public.has_platform_role('super_admin'));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.email_templates TO authenticated;
GRANT SELECT ON TABLE public.email_delivery_logs TO authenticated;

COMMENT ON TABLE public.email_templates IS
  'Super Admin editable overrides for BizVoxa transactional lifecycle email templates.';
COMMENT ON TABLE public.email_delivery_logs IS
  'Audit & idempotency log of transactional email sends (sent, dry_run, failed). Zero credentials or reset links stored.';
