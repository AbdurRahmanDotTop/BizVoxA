-- ============================================================================
-- Migration 096: Grant SELECT on non-secret gateway diagnostic columns
-- ============================================================================
-- Migrations 081 and 085 configured column-level SELECT grants on
-- payment_provider_connections and platform_payment_provider_connections to
-- keep encrypted credential columns (key_id_enc, key_secret_enc,
-- webhook_secret_enc, key_version) inaccessible to the authenticated role.
--
-- Migration 088 later added non-secret metadata columns `health_status` and
-- `diagnostics_json` without extending those column-level SELECT grants.
-- Because GET /api/v1/payments/connections reads through RLS as `authenticated`,
-- every workspace load failed with Postgres 42501 and showed 0/9 gateways even
-- after tenants connected active providers (e.g. UPI / QR).
--
-- Strictly additive & least-privilege: encrypted columns remain revoked.
-- ============================================================================

GRANT SELECT (health_status, diagnostics_json)
  ON public.payment_provider_connections
  TO authenticated;

GRANT SELECT (health_status, diagnostics_json)
  ON public.platform_payment_provider_connections
  TO authenticated;
