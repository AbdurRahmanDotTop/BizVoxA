-- ============================================================================
-- Migration 081: Tenant-Owned Payment Gateways, Links, Dynamic QR, Offline
-- Verification, Reconciliation, Refunds & GST-Ready Invoices (PRD-P8)
-- ============================================================================
-- Zero card PAN/CVV/UPI PIN storage. Zero pooling of tenant funds.
-- All money in integer minor units (bigint paise/cents) + ISO currency.
-- ============================================================================

DO $$ BEGIN
  CREATE TYPE public.payment_status_enum AS ENUM (
    'created','pending','authorized','paid','partially_paid','failed','expired',
    'cancelled','refund_pending','partially_refunded','refunded','disputed',
    'offline_awaiting_verification','offline_verified'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.payment_provider_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('razorpay','cashfree','payu')),
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','live')),
  key_id_enc text NOT NULL,
  key_secret_enc text NOT NULL,
  webhook_secret_enc text NOT NULL,
  key_version integer NOT NULL DEFAULT 1,
  display_label text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);

CREATE TABLE IF NOT EXISTS public.payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES public.payment_provider_connections(id) ON DELETE SET NULL,
  purpose_type text NOT NULL CHECK (purpose_type IN ('booking','order','invoice','manual')),
  purpose_id uuid,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  amount_paid_minor bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  status public.payment_status_enum NOT NULL DEFAULT 'created',
  idempotency_key text NOT NULL UNIQUE,
  public_token_hash text UNIQUE,
  provider_reference_id text,
  expires_at timestamptz,
  late_payment_review boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_intents_tenant ON public.payment_intents(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.payment_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.payment_intents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider_link_id text NOT NULL,
  short_url text NOT NULL,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payment_qr_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.payment_intents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider_qr_id text NOT NULL,
  image_storage_key text,
  fallback_url text NOT NULL,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.payment_intents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider_payment_id text,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  kind text NOT NULL CHECK (kind IN ('capture','offline','refund','chargeback')),
  verified_server_side boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('razorpay','cashfree','payu')),
  event_id text NOT NULL,
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  signature_valid boolean NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  redacted_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

CREATE TABLE IF NOT EXISTS public.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.payment_intents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason text NOT NULL,
  provider_refund_id text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processed','failed')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.offline_payment_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.payment_intents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('cash','bank_transfer','upi_direct','pos_card','custom')),
  claimed_amount_minor bigint NOT NULL CHECK (claimed_amount_minor > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  reference_note text,
  evidence_storage_key text,
  status text NOT NULL DEFAULT 'offline_awaiting_verification'
    CHECK (status IN ('offline_awaiting_verification','offline_verified','rejected')),
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  second_approver_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.reconciliation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.payment_intents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  outcome text NOT NULL CHECK (outcome IN ('matched','amount_mismatch','currency_mismatch','status_drift')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.booking_payments (
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  intent_id uuid NOT NULL REFERENCES public.payment_intents(id) ON DELETE CASCADE,
  PRIMARY KEY (booking_id, intent_id)
);

-- GST-ready configurable tenant tax profile & immutable sequential invoices
CREATE TABLE IF NOT EXISTS public.tenant_tax_profiles (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  legal_name text NOT NULL,
  gstin text,
  state_code text,
  invoice_prefix text NOT NULL DEFAULT 'BVX',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.invoice_sequences (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  financial_year text NOT NULL, -- e.g. '2026-27'
  last_number bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, financial_year)
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  intent_id uuid REFERENCES public.payment_intents(id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  financial_year text NOT NULL,
  is_gst_invoice boolean NOT NULL DEFAULT false,
  customer_name text NOT NULL,
  customer_gstin text,
  place_of_supply_state text,
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  cgst_minor bigint NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor bigint NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor bigint NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  pdf_storage_key text,
  issued_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS public.invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  description text NOT NULL,
  hsn_sac_code text,
  quantity integer NOT NULL CHECK (quantity >= 1),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0)
);

CREATE TABLE IF NOT EXISTS public.credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES public.invoices(id),
  refund_id uuid REFERENCES public.refunds(id) ON DELETE SET NULL,
  credit_note_number text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  issued_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, credit_note_number)
);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'payment_provider_connections','payment_intents','payment_links','payment_qr_codes',
    'payment_transactions','payment_webhook_events','refunds','offline_payment_records',
    'reconciliation_events','booking_payments','tenant_tax_profiles','invoice_sequences',
    'invoices','invoice_lines','credit_notes'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
  END LOOP;
END $$;

-- Strictly hide ALL gateway secrets from client roles!
GRANT SELECT (id, tenant_id, provider, environment, display_label, is_active, created_at, updated_at)
  ON TABLE public.payment_provider_connections TO authenticated;
CREATE POLICY pay_conn_read_meta ON public.payment_provider_connections FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

GRANT SELECT ON TABLE public.payment_intents, public.payment_links, public.payment_qr_codes,
  public.payment_transactions, public.refunds, public.offline_payment_records,
  public.invoices, public.credit_notes, public.tenant_tax_profiles TO authenticated;
CREATE POLICY pay_intents_read ON public.payment_intents FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY pay_links_read ON public.payment_links FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY pay_qr_read ON public.payment_qr_codes FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY pay_tx_read ON public.payment_transactions FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY refunds_read ON public.refunds FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY offline_pay_read ON public.offline_payment_records FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY invoices_read ON public.invoices FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY credit_notes_read ON public.credit_notes FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY tax_profile_read ON public.tenant_tax_profiles FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
