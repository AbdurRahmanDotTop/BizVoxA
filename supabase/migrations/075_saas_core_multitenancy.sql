-- ============================================================================
-- Migration 075: BizVoxa SaaS Core — Multi-Tenancy, Granular RBAC, Audit,
-- DPDP Consent, Plans/Entitlements/Metering, Feature Flags & CMS
-- ============================================================================
-- Forward-only expand migration. Preserves all existing wacrm tables (001-074)
-- and bridges `accounts` -> `tenants` + default `workspaces` cleanly.
-- ZERO invented rupee prices: plan amounts are NULL until owner approves.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- ---------------------------------------------------------------------------
-- 1. Platform Roles & Tenant Roles
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE public.platform_role_enum AS ENUM (
    'super_admin',
    'platform_support',
    'billing_operator',
    'security_audit'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.tenant_role_enum AS ENUM (
    'owner',
    'admin',
    'manager',
    'agent',
    'sales',
    'booking_desk',
    'finance',
    'analyst_viewer',
    'developer'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.tenant_status_enum AS ENUM (
    'active',
    'trialing',
    'past_due',
    'suspended',
    'cancelled',
    'archived'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.subscription_status_enum AS ENUM (
    'trialing',
    'active',
    'past_due',
    'suspended',
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- 2. Tenants, Workspaces, Agencies & Memberships (lifts 1:1 owner lock)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_account_id uuid UNIQUE REFERENCES public.accounts(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  status public.tenant_status_enum NOT NULL DEFAULT 'active',
  is_agency boolean NOT NULL DEFAULT false,
  parent_agency_tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  demo_mode boolean NOT NULL DEFAULT false,
  suspended_reason text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON public.tenants(status);
CREATE INDEX IF NOT EXISTS idx_tenants_agency ON public.tenants(parent_agency_tenant_id) WHERE parent_agency_tenant_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$'),
  is_default boolean NOT NULL DEFAULT false,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  locale text NOT NULL DEFAULT 'en-IN',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug),
  UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_workspaces_tenant ON public.workspaces(tenant_id);

CREATE TABLE IF NOT EXISTS public.tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  business_email text,
  business_phone_e164 text,
  country_code text NOT NULL DEFAULT 'IN' CHECK (country_code ~ '^[A-Z]{2}$'),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  locale text NOT NULL DEFAULT 'en-IN',
  data_retention_days integer NOT NULL DEFAULT 365 CHECK (data_retention_days BETWEEN 30 AND 3650),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  workspace_id uuid,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.tenant_role_enum NOT NULL DEFAULT 'agent',
  is_active boolean NOT NULL DEFAULT true,
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES public.workspaces(id, tenant_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_membership_scope
  ON public.tenant_memberships (tenant_id, user_id, COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS idx_tenant_memberships_user ON public.tenant_memberships(user_id) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_tenant_memberships_tenant ON public.tenant_memberships(tenant_id) WHERE is_active = true;

-- ---------------------------------------------------------------------------
-- 3. Granular Permissions Registry & Platform Roles
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.permissions (
  code text PRIMARY KEY,
  category text NOT NULL,
  description text NOT NULL
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role public.tenant_role_enum NOT NULL,
  permission_code text NOT NULL REFERENCES public.permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role, permission_code)
);

CREATE TABLE IF NOT EXISTS public.platform_role_assignments (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.platform_role_enum NOT NULL,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE IF NOT EXISTS public.support_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  read_only boolean NOT NULL DEFAULT true,
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  CHECK (expires_at > started_at AND expires_at <= started_at + interval '60 minutes')
);
CREATE INDEX IF NOT EXISTS idx_support_sessions_tenant ON public.support_sessions(tenant_id, started_at DESC);

-- ---------------------------------------------------------------------------
-- 4. Immutable Audit Logs & DPDP Consent Records
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_platform_role public.platform_role_enum,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  request_id text,
  ip_hash text,
  user_agent text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON public.audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created ON public.audit_logs(action, created_at DESC);

CREATE TABLE IF NOT EXISTS public.consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  subject_email text,
  subject_phone_e164 text,
  purpose text NOT NULL,
  policy_version text NOT NULL,
  source text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  granted_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_consent_tenant ON public.consent_records(tenant_id, purpose);

-- ---------------------------------------------------------------------------
-- 5. Plans, Subscriptions, Atomic Metering, Feature Flags & CMS
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_-]{2,40}$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  is_public boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  -- NULL = admin/owner pricing pending; NEVER publish invented rupee amounts.
  monthly_price_minor bigint CHECK (monthly_price_minor IS NULL OR monthly_price_minor >= 0),
  quarterly_price_minor bigint CHECK (quarterly_price_minor IS NULL OR quarterly_price_minor >= 0),
  annual_price_minor bigint CHECK (annual_price_minor IS NULL OR annual_price_minor >= 0),
  setup_fee_minor bigint CHECK (setup_fee_minor IS NULL OR setup_fee_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  is_custom_quote boolean NOT NULL DEFAULT false,
  trial_enabled boolean NOT NULL DEFAULT false,
  trial_days integer NOT NULL DEFAULT 0 CHECK (trial_days BETWEEN 0 AND 90),
  grace_period_days integer NOT NULL DEFAULT 7 CHECK (grace_period_days BETWEEN 0 AND 60),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.plan_features (
  plan_id uuid NOT NULL REFERENCES public.plans(id) ON DELETE CASCADE,
  feature_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  limit_value bigint CHECK (limit_value IS NULL OR limit_value >= 0),
  display_label text,
  PRIMARY KEY (plan_id, feature_key)
);

CREATE TABLE IF NOT EXISTS public.coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  percent_off integer CHECK (percent_off IS NULL OR percent_off BETWEEN 1 AND 100),
  amount_off_minor bigint CHECK (amount_off_minor IS NULL OR amount_off_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  max_redemptions integer,
  redemption_count integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES public.plans(id),
  status public.subscription_status_enum NOT NULL DEFAULT 'active',
  billing_interval text NOT NULL DEFAULT 'monthly' CHECK (billing_interval IN ('monthly','quarterly','annual','custom')),
  current_period_start timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz,
  grace_ends_at timestamptz,
  manual_activation boolean NOT NULL DEFAULT true,
  coupon_id uuid REFERENCES public.coupons(id) ON DELETE SET NULL,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant ON public.subscriptions(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.subscription_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  unit_price_minor bigint CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE TABLE IF NOT EXISTS public.usage_counters (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  period text NOT NULL, -- e.g. '2026-12' or 'lifetime'
  metric_key text NOT NULL,
  used_value bigint NOT NULL DEFAULT 0 CHECK (used_value >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, period, metric_key)
);

CREATE TABLE IF NOT EXISTS public.usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  metric_key text NOT NULL,
  delta bigint NOT NULL,
  source_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_usage_events_tenant ON public.usage_events(tenant_id, metric_key, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.feature_flags (
  key text PRIMARY KEY,
  description text NOT NULL DEFAULT '',
  default_enabled boolean NOT NULL DEFAULT false,
  environments text[] NOT NULL DEFAULT ARRAY['development','staging','production'],
  plan_codes text[] NOT NULL DEFAULT '{}',
  tenant_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cms_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  namespace text NOT NULL, -- 'pricing' | 'service_status' | 'faq' | 'announcement' | 'addon'
  entry_key text NOT NULL,
  locale text NOT NULL DEFAULT 'en',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_published boolean NOT NULL DEFAULT false,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (namespace, entry_key, locale)
);
CREATE INDEX IF NOT EXISTS idx_cms_published ON public.cms_entries(namespace, is_published) WHERE is_published = true;

-- ---------------------------------------------------------------------------
-- 6. Notification Prefs, Onboarding Checklist & Public Inquiries (PRD-P2)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  category text NOT NULL,
  in_app_enabled boolean NOT NULL DEFAULT true,
  email_enabled boolean NOT NULL DEFAULT true,
  quiet_hours_start text,
  quiet_hours_end text,
  PRIMARY KEY (user_id, tenant_id, category)
);

CREATE TABLE IF NOT EXISTS public.onboarding_steps (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  step_key text NOT NULL,
  status text NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started','pending','connected','failed','action_required')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, step_key)
);

CREATE TABLE IF NOT EXISTS public.public_inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('contact','book_demo')),
  name text NOT NULL,
  email text NOT NULL,
  phone_e164 text,
  company text,
  message text,
  preferred_slot_note text,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  consent_version text NOT NULL,
  consented_at timestamptz NOT NULL,
  ip_hash text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','scheduled','closed','spam')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_public_inquiries_status ON public.public_inquiries(status, created_at DESC);

-- ---------------------------------------------------------------------------
-- 7. Security Helper Functions (pinned search_path)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_platform_role(target_role public.platform_role_enum)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_role_assignments pra
    WHERE pra.user_id = (SELECT auth.uid())
      AND (pra.role = target_role OR pra.role = 'super_admin')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_tenant_member_active(target_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_memberships tm
    WHERE tm.tenant_id = target_tenant_id
      AND tm.user_id = (SELECT auth.uid())
      AND tm.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.increment_usage_counter_atomic(
  p_tenant_id uuid,
  p_period text,
  p_metric_key text,
  p_delta bigint,
  p_cap bigint DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_new bigint;
BEGIN
  IF p_delta < 0 THEN
    RAISE EXCEPTION 'delta must be non-negative';
  END IF;

  INSERT INTO public.usage_counters (tenant_id, period, metric_key, used_value)
  VALUES (p_tenant_id, p_period, p_metric_key, 0)
  ON CONFLICT (tenant_id, period, metric_key) DO NOTHING;

  UPDATE public.usage_counters
  SET used_value = used_value + p_delta,
      updated_at = now()
  WHERE tenant_id = p_tenant_id
    AND period = p_period
    AND metric_key = p_metric_key
    AND (p_cap IS NULL OR used_value + p_delta <= p_cap)
  RETURNING used_value INTO v_new;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'QUOTA_EXCEEDED:%', p_metric_key USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.usage_events (tenant_id, metric_key, delta)
  VALUES (p_tenant_id, p_metric_key, p_delta);

  RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_usage_counter_atomic(uuid, text, text, bigint, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_platform_role(public.platform_role_enum) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_platform_role(public.platform_role_enum) TO authenticated;
REVOKE ALL ON FUNCTION public.is_tenant_member_active(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_tenant_member_active(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 8. Row Level Security & Least-Privilege Grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tenants','workspaces','tenant_settings','tenant_memberships','permissions',
    'role_permissions','platform_role_assignments','support_sessions','audit_logs',
    'consent_records','plans','plan_features','coupons','subscriptions',
    'subscription_items','usage_counters','usage_events','feature_flags',
    'cms_entries','notification_preferences','onboarding_steps','public_inquiries'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
  END LOOP;
END $$;

-- Read-only catalog tables for authenticated users (published public content via server routes)
GRANT SELECT ON TABLE public.plans, public.plan_features, public.permissions, public.role_permissions TO authenticated;
CREATE POLICY plans_read_public ON public.plans FOR SELECT TO authenticated USING (is_public = true AND is_active = true);
CREATE POLICY plan_features_read ON public.plan_features FOR SELECT TO authenticated USING (true);
CREATE POLICY permissions_read ON public.permissions FOR SELECT TO authenticated USING (true);
CREATE POLICY role_permissions_read ON public.role_permissions FOR SELECT TO authenticated USING (true);

-- Tenant-scoped SELECT policies
GRANT SELECT ON TABLE public.tenants, public.workspaces, public.tenant_settings, public.tenant_memberships,
  public.subscriptions, public.usage_counters, public.onboarding_steps TO authenticated;
CREATE POLICY tenants_member_read ON public.tenants FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(id) OR public.has_platform_role('platform_support') OR public.has_platform_role('billing_operator'));
CREATE POLICY workspaces_member_read ON public.workspaces FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY tenant_settings_member_read ON public.tenant_settings FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY memberships_member_read ON public.tenant_memberships FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_tenant_member_active(tenant_id));
CREATE POLICY subscriptions_member_read ON public.subscriptions FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id) OR public.has_platform_role('billing_operator'));
CREATE POLICY usage_counters_member_read ON public.usage_counters FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY onboarding_member_read ON public.onboarding_steps FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

-- Audit logs: append-only (no UPDATE/DELETE grants to ANY client role)
GRANT SELECT ON TABLE public.audit_logs TO authenticated;
CREATE POLICY audit_logs_read_scoped ON public.audit_logs FOR SELECT TO authenticated
  USING (
    public.has_platform_role('security_audit')
    OR (tenant_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.tenant_id = audit_logs.tenant_id
        AND tm.user_id = (SELECT auth.uid())
        AND tm.is_active = true
        AND tm.role IN ('owner','admin')
    ))
  );

-- Notification preferences: own user only
GRANT SELECT, INSERT, UPDATE ON TABLE public.notification_preferences TO authenticated;
CREATE POLICY notif_prefs_own ON public.notification_preferences FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()) AND public.is_tenant_member_active(tenant_id))
  WITH CHECK (user_id = (SELECT auth.uid()) AND public.is_tenant_member_active(tenant_id));

-- Platform-only tables (service role or explicit platform role)
GRANT SELECT ON TABLE public.platform_role_assignments, public.support_sessions, public.cms_entries, public.public_inquiries TO authenticated;
CREATE POLICY platform_roles_self_read ON public.platform_role_assignments FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.has_platform_role('super_admin'));
CREATE POLICY support_sessions_platform_read ON public.support_sessions FOR SELECT TO authenticated
  USING (public.has_platform_role('security_audit') OR public.has_platform_role('platform_support'));
CREATE POLICY cms_published_read ON public.cms_entries FOR SELECT TO authenticated
  USING (is_published = true OR public.has_platform_role('super_admin'));
CREATE POLICY public_inquiries_platform_read ON public.public_inquiries FOR SELECT TO authenticated
  USING (public.has_platform_role('platform_support'));

-- ---------------------------------------------------------------------------
-- 9. Seed Plan Structure (NO invented rupee prices — NULL placeholders!)
-- ---------------------------------------------------------------------------
INSERT INTO public.plans (code, name, description, is_public, sort_order, is_custom_quote, currency)
VALUES
  ('starter', 'Starter', 'For solo operators and small teams getting started on official WhatsApp Cloud API.', true, 1, false, 'INR'),
  ('growth', 'Growth', 'For growing businesses running campaigns, shared inbox, CRM and workflows.', true, 2, false, 'INR'),
  ('business', 'Business', 'For high-volume teams needing AI agents, booking, payments and API integrations.', true, 3, false, 'INR'),
  ('agency', 'Agency', 'For agencies managing multiple client workspaces under one control plane.', true, 4, false, 'INR'),
  ('enterprise', 'Enterprise', 'Custom limits, contracts, onboarding and dedicated support options.', true, 5, true, 'INR')
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 10. Safe Backfill: Existing WACRM accounts -> tenants + default workspace
-- ---------------------------------------------------------------------------
INSERT INTO public.tenants (legacy_account_id, name, slug, status)
SELECT
  a.id,
  a.name,
  't-' || left(replace(a.id::text, '-', ''), 12),
  'active'::public.tenant_status_enum
FROM public.accounts a
WHERE NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.legacy_account_id = a.id);

INSERT INTO public.workspaces (tenant_id, name, slug, is_default, currency)
SELECT
  t.id,
  'Main Workspace',
  'main',
  true,
  COALESCE(a.default_currency, 'INR')
FROM public.tenants t
JOIN public.accounts a ON a.id = t.legacy_account_id
WHERE NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.tenant_id = t.id AND w.is_default = true);

INSERT INTO public.tenant_memberships (tenant_id, workspace_id, user_id, role, is_active)
SELECT
  t.id,
  w.id,
  p.user_id,
  CASE p.account_role::text
    WHEN 'owner' THEN 'owner'::public.tenant_role_enum
    WHEN 'admin' THEN 'admin'::public.tenant_role_enum
    WHEN 'agent' THEN 'agent'::public.tenant_role_enum
    ELSE 'analyst_viewer'::public.tenant_role_enum
  END,
  true
FROM public.profiles p
JOIN public.tenants t ON t.legacy_account_id = p.account_id
JOIN public.workspaces w ON w.tenant_id = t.id AND w.is_default = true
ON CONFLICT DO NOTHING;
