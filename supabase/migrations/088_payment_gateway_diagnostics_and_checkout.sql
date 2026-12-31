-- ============================================================================
-- Migration 088: Payment Gateway Diagnostics, Health Status & Real Checkout
-- Metadata (Strictly Additive, Backward-Compatible)
-- ============================================================================

ALTER TABLE public.platform_payment_provider_connections
  ADD COLUMN IF NOT EXISTS health_status text NOT NULL DEFAULT 'configured'
    CHECK (health_status IN ('configured', 'configuration_invalid', 'connected', 'disconnected', 'operational', 'error')),
  ADD COLUMN IF NOT EXISTS diagnostics_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.payment_provider_connections
  ADD COLUMN IF NOT EXISTS health_status text NOT NULL DEFAULT 'configured'
    CHECK (health_status IN ('configured', 'configuration_invalid', 'connected', 'disconnected', 'operational', 'error')),
  ADD COLUMN IF NOT EXISTS diagnostics_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.platform_payment_intents
  ADD COLUMN IF NOT EXISTS checkout_url text,
  ADD COLUMN IF NOT EXISTS checkout_mode text
    CHECK (checkout_mode IS NULL OR checkout_mode IN ('redirect', 'razorpay_modal', 'payu_form', 'manual')),
  ADD COLUMN IF NOT EXISTS gateway_payload_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_error_code text,
  ADD COLUMN IF NOT EXISTS last_error_message text,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS public_token_hash text;

CREATE INDEX IF NOT EXISTS idx_platform_payment_intents_pub_token
  ON public.platform_payment_intents(public_token_hash)
  WHERE public_token_hash IS NOT NULL;

ALTER TABLE public.payment_intents
  ADD COLUMN IF NOT EXISTS checkout_url text,
  ADD COLUMN IF NOT EXISTS checkout_mode text
    CHECK (checkout_mode IS NULL OR checkout_mode IN ('redirect', 'razorpay_modal', 'payu_form', 'manual')),
  ADD COLUMN IF NOT EXISTS gateway_payload_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_error_code text,
  ADD COLUMN IF NOT EXISTS last_error_message text;

-- Also allow 'expired' or 'cancelled' diagnostic webhook records cleanly
CREATE INDEX IF NOT EXISTS idx_platform_payment_intents_provider_ref
  ON public.platform_payment_intents(provider_reference_id)
  WHERE provider_reference_id IS NOT NULL;
