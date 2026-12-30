-- ============================================================================
-- Migration 076: Multi-WABA WhatsApp Connections, Hidden Credentials,
-- Webhook Dedup Ledger, Opt-In Consent & Global Suppression List (PRD-P3)
-- ============================================================================
-- Lifts wacrm's 1:1 `UNIQUE(account_id)` lock via new normalized tables while
-- keeping legacy `whatsapp_config` intact during expand/contract transition.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.wa_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE SET NULL,
  waba_id text NOT NULL,
  phone_number_id text NOT NULL UNIQUE,
  display_phone_number text,
  verified_name text,
  onboarding_mode text NOT NULL DEFAULT 'manual_byo'
    CHECK (onboarding_mode IN ('manual_byo','embedded_signup')),
  is_coexistence boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','connected','token_expired','restricted','disconnected')),
  quality_rating text,
  messaging_tier text,
  webhook_subscribed_at timestamptz,
  last_health_check_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_connections_tenant ON public.wa_connections(tenant_id, status);

-- Encrypted credentials separated & column-hidden from ALL client roles (074 pattern)
CREATE TABLE IF NOT EXISTS public.wa_credentials (
  connection_id uuid PRIMARY KEY REFERENCES public.wa_connections(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  access_token_enc text NOT NULL,
  verify_token_enc text NOT NULL,
  verify_token_hash text NOT NULL, -- SHA-256 for indexed constant-time lookup
  app_secret_binding text,
  key_version integer NOT NULL DEFAULT 1,
  token_expires_at timestamptz,
  rotated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_credentials_verify_hash ON public.wa_credentials(verify_token_hash);

-- Append-only inbound webhook deduplication ledger
CREATE TABLE IF NOT EXISTS public.wa_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  connection_id uuid REFERENCES public.wa_connections(id) ON DELETE SET NULL,
  event_key text NOT NULL UNIQUE, -- wamid or deterministic payload hash
  event_type text NOT NULL,
  phone_number_id text,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','processed','quarantined','failed')),
  redacted_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_wa_webhook_events_tenant ON public.wa_webhook_events(tenant_id, received_at DESC);

-- Contact opt-in proof & tenant-global suppression list (STOP / unsubscribe)
CREATE TABLE IF NOT EXISTS public.contact_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  phone_e164 text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('marketing','utility','transactional','ai_processing','voice_recording')),
  source text NOT NULL, -- e.g. 'web_form', 'wa_keyword', 'csv_import', 'manual'
  evidence_note text,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_contact_consents_lookup ON public.contact_consents(tenant_id, phone_e164, purpose);

CREATE TABLE IF NOT EXISTS public.suppression_list (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  phone_e164 text NOT NULL,
  reason text NOT NULL DEFAULT 'user_opt_out',
  source_keyword text,
  suppressed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, phone_e164)
);

-- Extend existing tables additively (expand phase)
ALTER TABLE public.message_templates
  ADD COLUMN IF NOT EXISTS connection_id uuid REFERENCES public.wa_connections(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS carousel_cards jsonb;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS connection_id uuid REFERENCES public.wa_connections(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_coexistence_echo boolean NOT NULL DEFAULT false;

-- RLS & strict secret hiding
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['wa_connections','wa_credentials','wa_webhook_events','contact_consents','suppression_list'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
  END LOOP;
END $$;

-- Non-secret metadata readable by workspace members; wa_credentials NEVER readable by clients!
GRANT SELECT ON TABLE public.wa_connections, public.contact_consents, public.suppression_list TO authenticated;
CREATE POLICY wa_connections_member_read ON public.wa_connections FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY contact_consents_member_read ON public.contact_consents FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY suppression_list_member_read ON public.suppression_list FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));
-- Explicitly ZERO client grants/policies on wa_credentials & wa_webhook_events (server service-role only).
