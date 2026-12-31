-- ============================================================================
-- Migration 087: PayGlocal, Manual UPI/QR/VPA, Mandatory Email+Payment
-- Account Activation Gate, Plan Entitlements & Overrides, and 7-Step WhatsApp
-- Chat-Based Booking Engine (Strictly Additive, Backward-Compatible)
-- ============================================================================

-- 1. Broaden all payment provider checks to 9 providers (+ payglocal, upi_qr)
ALTER TABLE public.payment_provider_connections
  DROP CONSTRAINT IF EXISTS payment_provider_connections_provider_check;
ALTER TABLE public.payment_provider_connections
  ADD CONSTRAINT payment_provider_connections_provider_check
  CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'payglocal', 'upi_qr', 'bank_transfer', 'cash'));

ALTER TABLE public.platform_payment_provider_connections
  DROP CONSTRAINT IF EXISTS platform_payment_provider_connections_provider_check;
ALTER TABLE public.platform_payment_provider_connections
  ADD CONSTRAINT platform_payment_provider_connections_provider_check
  CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'payglocal', 'upi_qr', 'bank_transfer', 'cash'));

ALTER TABLE public.payment_webhook_events
  DROP CONSTRAINT IF EXISTS payment_webhook_events_provider_check;
ALTER TABLE public.payment_webhook_events
  ADD CONSTRAINT payment_webhook_events_provider_check
  CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'payglocal', 'upi_qr', 'bank_transfer', 'cash'));

ALTER TABLE public.platform_webhook_events
  DROP CONSTRAINT IF EXISTS platform_webhook_events_provider_check;
ALTER TABLE public.platform_webhook_events
  ADD CONSTRAINT platform_webhook_events_provider_check
  CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'payglocal', 'upi_qr', 'bank_transfer', 'cash'));

ALTER TABLE public.platform_payment_intents
  DROP CONSTRAINT IF EXISTS platform_payment_intents_provider_check;
ALTER TABLE public.platform_payment_intents
  ADD CONSTRAINT platform_payment_intents_provider_check
  CHECK (provider IN ('razorpay', 'cashfree', 'payu', 'stripe', 'paypal', 'payglocal', 'upi_qr', 'bank_transfer', 'cash'));

ALTER TABLE public.offline_payment_records
  DROP CONSTRAINT IF EXISTS offline_payment_records_method_check;
ALTER TABLE public.offline_payment_records
  ADD CONSTRAINT offline_payment_records_method_check
  CHECK (method IN ('cash', 'bank_transfer', 'upi_direct', 'upi_qr', 'pos_card', 'cheque', 'custom'));

-- Add proof & rejection columns to platform_payment_intents for manual tenant activation review
ALTER TABLE public.platform_payment_intents
  ADD COLUMN IF NOT EXISTS payment_proof_path text,
  ADD COLUMN IF NOT EXISTS rejection_reason text,
  ADD COLUMN IF NOT EXISTS is_activation_payment boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES public.plans(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS billing_interval text DEFAULT 'monthly'
    CHECK (billing_interval IN ('monthly', 'quarterly', 'annual', 'custom'));

-- 2. Independent Email Verification, Payment Verification & Activation Gate on `tenants`
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS payment_verification_status text NOT NULL DEFAULT 'not_started'
    CHECK (payment_verification_status IN ('not_started', 'pending_gateway', 'pending_manual_review', 'verified', 'rejected')),
  ADD COLUMN IF NOT EXISTS account_activation_status text NOT NULL DEFAULT 'pending_email'
    CHECK (account_activation_status IN ('pending_email', 'pending_payment', 'pending_review', 'active', 'rejected', 'suspended', 'inactive')),
  ADD COLUMN IF NOT EXISTS activation_rejection_reason text,
  ADD COLUMN IF NOT EXISTS activated_at timestamptz,
  ADD COLUMN IF NOT EXISTS selected_plan_id uuid REFERENCES public.plans(id) ON DELETE SET NULL;

-- Backfill ALL existing active/trialing tenants so ZERO existing accounts break!
UPDATE public.tenants
SET
  email_verified = true,
  email_verified_at = COALESCE(email_verified_at, created_at),
  payment_verification_status = 'verified',
  account_activation_status = 'active',
  activated_at = COALESCE(activated_at, created_at)
WHERE status IN ('active', 'trialing')
  AND account_activation_status = 'pending_email';

UPDATE public.tenants
SET account_activation_status = 'suspended'
WHERE status = 'suspended';

-- 3. Tenant-Specific Feature & Usage Limit Overrides (reuses existing `plan_features` & `feature_flags`)
CREATE TABLE IF NOT EXISTS public.tenant_entitlement_overrides (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  feature_key text NOT NULL,
  enabled boolean,
  limit_value bigint CHECK (limit_value IS NULL OR limit_value >= 0),
  notes text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, feature_key)
);

ALTER TABLE public.tenant_entitlement_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tenant_entitlement_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.tenant_entitlement_overrides TO authenticated;
CREATE POLICY tenant_ent_overrides_read ON public.tenant_entitlement_overrides
  FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id) OR public.has_platform_role('super_admin'));

-- 4. Seed Complete Feature & Service Catalog + Sensible Default Plan Allocations (100% admin-editable!)
INSERT INTO public.feature_flags (key, description, default_enabled, environments)
VALUES
  ('whatsapp_cloud_api', 'Official Meta WhatsApp Business Cloud API connections & messaging', true, ARRAY['development','staging','production']),
  ('shared_inbox', 'Multi-agent shared team inbox with assignment & labels', true, ARRAY['development','staging','production']),
  ('contacts_crm', 'Contacts, segments, custom fields, deals & pipelines CRM', true, ARRAY['development','staging','production']),
  ('marketing_broadcasts', 'Approved template bulk broadcasts & delivery reports', true, ARRAY['development','staging','production']),
  ('drip_campaigns', 'Scheduled drip sequences & quiet-hour pacing', true, ARRAY['development','staging','production']),
  ('chatbot_automation', 'Visual no-code chatbot & trigger-action automation flows', true, ARRAY['development','staging','production']),
  ('ai_agents_rag', 'BYOK AI agents (Gemini, OpenAI, Anthropic) & RAG knowledge base', false, ARRAY['development','staging','production']),
  ('whatsapp_booking', 'WhatsApp chat-based 7-step appointment, slot & seat booking', true, ARRAY['development','staging','production']),
  ('whatsapp_flows', 'Meta encrypted WhatsApp Flows (native forms)', false, ARRAY['development','staging','production']),
  ('commerce_catalog', 'Product catalogue, variants, cart & order management', false, ARRAY['development','staging','production']),
  ('payment_links_qr', 'Payment links, PayGlocal/Razorpay/Cashfree/PayU/Stripe/PayPal & UPI/QR', true, ARRAY['development','staging','production']),
  ('gst_invoices', 'Sequential GST-ready invoicing & tax split profiles', true, ARRAY['development','staging','production']),
  ('public_api_webhooks', 'Versioned REST API (/api/v1), scoped keys & outbound webhooks', false, ARRAY['development','staging','production']),
  ('agency_workspaces', 'Multi-client agency hierarchy & isolated client switching', false, ARRAY['development','staging','production']),
  ('voice_calling', 'Capability-gated WhatsApp Business Calling', false, ARRAY['development','staging','production']),
  ('custom_branding', 'Optional white-label branding add-on', false, ARRAY['development','staging','production'])
ON CONFLICT (key) DO NOTHING;

-- Sensible default allocations for Starter / Growth / Business / Agency / Enterprise
INSERT INTO public.plan_features (plan_id, feature_key, enabled, limit_value, display_label)
SELECT p.id, f.key,
  CASE
    WHEN p.code = 'enterprise' THEN true
    WHEN p.code = 'agency' THEN (f.key <> 'voice_calling')
    WHEN p.code = 'business' THEN (f.key NOT IN ('agency_workspaces', 'voice_calling', 'custom_branding'))
    WHEN p.code = 'growth' THEN (f.key IN ('whatsapp_cloud_api','shared_inbox','contacts_crm','marketing_broadcasts','drip_campaigns','chatbot_automation','whatsapp_booking','payment_links_qr','gst_invoices'))
    ELSE (f.key IN ('whatsapp_cloud_api','shared_inbox','contacts_crm','whatsapp_booking','payment_links_qr'))
  END,
  CASE
    WHEN f.key = 'whatsapp_cloud_api' THEN CASE p.code WHEN 'starter' THEN 1 WHEN 'growth' THEN 2 WHEN 'business' THEN 5 WHEN 'agency' THEN 25 ELSE NULL END
    WHEN f.key = 'shared_inbox' THEN CASE p.code WHEN 'starter' THEN 3 WHEN 'growth' THEN 10 WHEN 'business' THEN 25 WHEN 'agency' THEN 100 ELSE NULL END
    WHEN f.key = 'contacts_crm' THEN CASE p.code WHEN 'starter' THEN 2000 WHEN 'growth' THEN 15000 WHEN 'business' THEN 100000 WHEN 'agency' THEN 500000 ELSE NULL END
    WHEN f.key = 'whatsapp_booking' THEN CASE p.code WHEN 'starter' THEN 100 WHEN 'growth' THEN 1000 WHEN 'business' THEN 10000 ELSE NULL END
    WHEN f.key = 'marketing_broadcasts' THEN CASE p.code WHEN 'starter' THEN 0 WHEN 'growth' THEN 5000 WHEN 'business' THEN 50000 ELSE NULL END
    ELSE NULL
  END,
  f.description
FROM public.plans p
CROSS JOIN public.feature_flags f
ON CONFLICT (plan_id, feature_key) DO NOTHING;

-- 5. WhatsApp Chat-Based 7-Step Meeting & Appointment Booking Sessions
CREATE TABLE IF NOT EXISTS public.wa_booking_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  customer_phone_e164 text NOT NULL,
  step text NOT NULL CHECK (step IN ('name','phone','service','date','slot','seat','confirm','completed','cancelled')),
  collected_name text,
  collected_phone_e164 text,
  selected_service_id uuid REFERENCES public.booking_services(id) ON DELETE SET NULL,
  selected_date text,
  selected_starts_at timestamptz,
  selected_ends_at timestamptz,
  selected_resource_id uuid REFERENCES public.resources(id) ON DELETE SET NULL,
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_booking_sessions_lookup
  ON public.wa_booking_sessions(tenant_id, customer_phone_e164, updated_at DESC);

ALTER TABLE public.wa_booking_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wa_booking_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.wa_booking_sessions TO authenticated;
CREATE POLICY wa_booking_sessions_read ON public.wa_booking_sessions
  FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

-- 6. Private Storage Bucket for Payment QR Codes & Manual Payment Proofs (PNG/JPEG/WebP only — zero SVG XSS!)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'payment-media',
  'payment-media',
  false,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

-- Allow authenticated tenant members to read only within their own folder?
-- Actually keep private and serve strictly via authorized `/api/payments/media` signed URLs!
