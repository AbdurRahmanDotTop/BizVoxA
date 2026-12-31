-- ============================================================================
-- Migration 085: Master PRD v2 — Dual Independent Pricing & Payment Systems
-- (Platform vs Tenant) + All 7 Payment Gateway Options
-- ============================================================================
-- Gateways: razorpay | cashfree | payu | stripe | paypal | bank_transfer | cash
-- Strictly additive. Zero destructive drops. Zero pooled tenant funds.
-- ============================================================================

-- 1. Broaden tenant-level `payment_provider_connections` to all 7 gateways
--    and support optional public instructions / config JSON (never secrets!)
ALTER TABLE public.payment_provider_connections
  DROP CONSTRAINT IF EXISTS payment_provider_connections_provider_check;

ALTER TABLE public.payment_provider_connections
  ADD CONSTRAINT payment_provider_connections_provider_check
  CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'bank_transfer', 'cash'));

ALTER TABLE public.payment_provider_connections
  ADD COLUMN IF NOT EXISTS public_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS webhook_url_hint text,
  ADD COLUMN IF NOT EXISTS last_tested_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

ALTER TABLE public.payment_webhook_events
  DROP CONSTRAINT IF EXISTS payment_webhook_events_provider_check;

ALTER TABLE public.payment_webhook_events
  ADD CONSTRAINT payment_webhook_events_provider_check
  CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'bank_transfer', 'cash'));

-- 2. Broaden offline payment methods cleanly
ALTER TABLE public.offline_payment_records
  DROP CONSTRAINT IF EXISTS offline_payment_records_method_check;

ALTER TABLE public.offline_payment_records
  ADD CONSTRAINT offline_payment_records_method_check
  CHECK (method IN ('cash', 'bank_transfer', 'upi_direct', 'pos_card', 'cheque', 'custom'));

-- 3. Tenant-level customer pricing plans (strictly separate from platform `plans`!)
CREATE TABLE IF NOT EXISTS public.tenant_customer_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (code ~ '^[a-z0-9_-]{2,40}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  description text NOT NULL DEFAULT '',
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  billing_interval text NOT NULL DEFAULT 'one_time'
    CHECK (billing_interval IN ('one_time', 'monthly', 'quarterly', 'annual')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS idx_tenant_customer_plans_tenant ON public.tenant_customer_plans(tenant_id, is_active);

-- 4. INDEPENDENT PLATFORM / SUPER ADMIN PAYMENT SYSTEM
--    (Collects BizVoxa subscriptions, add-ons, setup fees & platform commissions.
--     STRICTLY separate from tenant `payment_provider_connections` & `payment_intents`!)
CREATE TABLE IF NOT EXISTS public.platform_payment_provider_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'bank_transfer', 'cash')),
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'live')),
  display_label text NOT NULL,
  key_id_enc text NOT NULL DEFAULT '',
  key_secret_enc text NOT NULL DEFAULT '',
  webhook_secret_enc text NOT NULL DEFAULT '',
  key_version integer NOT NULL DEFAULT 1,
  public_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  webhook_url_hint text,
  is_active boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  last_tested_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  platform_invoice_id uuid REFERENCES public.platform_invoices(id) ON DELETE SET NULL,
  connection_id uuid REFERENCES public.platform_payment_provider_connections(id) ON DELETE SET NULL,
  provider text NOT NULL CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'bank_transfer', 'cash')),
  purpose text NOT NULL DEFAULT 'subscription'
    CHECK (purpose IN ('subscription', 'addon', 'setup_fee', 'commission', 'custom')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  amount_paid_minor bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  status public.payment_status_enum NOT NULL DEFAULT 'created',
  idempotency_key text NOT NULL UNIQUE,
  provider_reference_id text,
  offline_reference_note text,
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_platform_payment_intents_tenant ON public.platform_payment_intents(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'bank_transfer', 'cash')),
  event_id text NOT NULL,
  connection_id uuid REFERENCES public.platform_payment_provider_connections(id) ON DELETE SET NULL,
  signature_valid boolean NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  redacted_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

CREATE TABLE IF NOT EXISTS public.platform_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.platform_payment_intents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  reason text NOT NULL,
  provider_refund_id text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_fee_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_-]{2,60}$'),
  name text NOT NULL,
  revenue_stream text NOT NULL CHECK (revenue_stream IN ('subscription', 'addon', 'setup_fee', 'commission', 'overage')),
  plan_code text,
  fee_type text NOT NULL CHECK (fee_type IN ('fixed_minor', 'percent_bps')),
  fee_value bigint NOT NULL DEFAULT 0 CHECK (fee_value >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  is_active boolean NOT NULL DEFAULT true,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Strict RLS & Secret Protection
ALTER TABLE public.tenant_customer_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_payment_provider_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_payment_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_fee_rules ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.tenant_customer_plans,
  public.platform_payment_provider_connections,
  public.platform_payment_intents,
  public.platform_webhook_events,
  public.platform_refunds,
  public.platform_fee_rules
FROM PUBLIC, anon, authenticated;

-- Tenant members can read only their own customer plans
GRANT SELECT ON TABLE public.tenant_customer_plans TO authenticated;
CREATE POLICY tenant_customer_plans_read ON public.tenant_customer_plans
  FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

-- Platform billing tables strictly restricted to platform billing/super_admin
-- (NEVER expose key_id_enc / key_secret_enc / webhook_secret_enc!)
GRANT SELECT (id, provider, environment, display_label, public_config, webhook_url_hint, is_active, is_default, last_tested_at, last_error, created_at, updated_at)
  ON TABLE public.platform_payment_provider_connections TO authenticated;
CREATE POLICY platform_pay_conn_admin_read ON public.platform_payment_provider_connections
  FOR SELECT TO authenticated
  USING (public.has_platform_role('super_admin'));

GRANT SELECT ON TABLE public.platform_payment_intents, public.platform_refunds, public.platform_fee_rules TO authenticated;
CREATE POLICY platform_pay_intents_read ON public.platform_payment_intents
  FOR SELECT TO authenticated
  USING (public.has_platform_role('billing_operator') OR public.is_tenant_member_active(tenant_id));
CREATE POLICY platform_refunds_read ON public.platform_refunds
  FOR SELECT TO authenticated
  USING (public.has_platform_role('billing_operator') OR public.is_tenant_member_active(tenant_id));
CREATE POLICY platform_fee_rules_read ON public.platform_fee_rules
  FOR SELECT TO authenticated
  USING (public.has_platform_role('billing_operator'));

-- Seed placeholder fee rule structure (zero invented rupee/commission numbers — value 0 until owner sets!)
INSERT INTO public.platform_fee_rules (code, name, revenue_stream, fee_type, fee_value, currency, is_active, notes)
VALUES
  ('default-platform-commission', 'Default Platform Commission (Optional)', 'commission', 'percent_bps', 0, 'INR', false, '0 bps placeholder — BizVoxa does not pool tenant customer funds by default.'),
  ('default-onboarding-setup', 'Guided Onboarding / Setup Fee', 'setup_fee', 'fixed_minor', 0, 'INR', false, 'Owner-managed placeholder — set only if approved.'),
  ('default-extra-seat-addon', 'Additional Team Seat Add-on', 'addon', 'fixed_minor', 0, 'INR', false, 'Owner-managed placeholder — set before publishing.')
ON CONFLICT (code) DO NOTHING;

-- Expose payment_provider_connections safe columns newly added (never secrets!)
GRANT SELECT (public_config, webhook_url_hint, last_tested_at, last_error)
  ON TABLE public.payment_provider_connections TO authenticated;
