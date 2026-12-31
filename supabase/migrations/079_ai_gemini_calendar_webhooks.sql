-- ============================================================================
-- Migration 079: Native Gemini AI Provider Support, Calendar/Meeting OAuth,
-- Queued Outbound Webhook Delivery Logs, Widget & CTWA Links (PRD-P6)
-- ============================================================================

-- Broaden ai_configs provider check cleanly to include native Google Gemini
DO $$
DECLARE c_name text;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.ai_configs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%openai_compatible%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.ai_configs DROP CONSTRAINT %I', c_name);
  END IF;
END $$;

ALTER TABLE public.ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_provider_check;

ALTER TABLE public.ai_configs
  ADD CONSTRAINT ai_configs_provider_check
  CHECK (provider IN ('openai','anthropic','gemini','openai_compatible'));

CREATE TABLE IF NOT EXISTS public.ai_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('openai','anthropic','gemini','openai_compatible')),
  model_id text NOT NULL,
  display_name text NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{"chat":true}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (provider, model_id)
);

CREATE TABLE IF NOT EXISTS public.meeting_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google_calendar','microsoft_graph','zoom','teams')),
  external_account_email text,
  access_token_enc text NOT NULL,
  refresh_token_enc text,
  key_version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','needs_reauth','disconnected')),
  token_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.meeting_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  external_event_id text,
  join_url text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  webhook_endpoint_id uuid NOT NULL REFERENCES public.webhook_endpoints(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  event_type text NOT NULL,
  attempt_no integer NOT NULL DEFAULT 1,
  http_status integer,
  duration_ms integer,
  status text NOT NULL CHECK (status IN ('delivered','retrying','dead_letter')),
  error_redacted text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_tenant ON public.webhook_deliveries(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.widget_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  public_slug text NOT NULL UNIQUE,
  allowed_origins text[] NOT NULL DEFAULT '{}',
  accent_hex text NOT NULL DEFAULT '#008673',
  greeting_text text NOT NULL DEFAULT 'Hi! How can we help?',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ctwa_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES public.wa_connections(id) ON DELETE SET NULL,
  code text NOT NULL UNIQUE,
  prefilled_text text NOT NULL,
  click_count bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'ai_models','meeting_integrations','meeting_links','webhook_deliveries','widget_configs','ctwa_links'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
  END LOOP;
END $$;

-- Hide OAuth token columns on meeting_integrations (074 pattern!)
GRANT SELECT (id, tenant_id, provider, external_account_email, status, token_expires_at, created_at, updated_at)
  ON TABLE public.meeting_integrations TO authenticated;
CREATE POLICY meeting_integrations_member_read ON public.meeting_integrations FOR SELECT TO authenticated
  USING (public.is_tenant_member_active(tenant_id));

GRANT SELECT ON TABLE public.ai_models, public.meeting_links, public.webhook_deliveries, public.widget_configs, public.ctwa_links TO authenticated;
CREATE POLICY ai_models_read ON public.ai_models FOR SELECT TO authenticated USING (is_active = true);
CREATE POLICY meeting_links_read ON public.meeting_links FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY webhook_deliveries_read ON public.webhook_deliveries FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY widget_configs_read ON public.widget_configs FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
CREATE POLICY ctwa_links_read ON public.ctwa_links FOR SELECT TO authenticated USING (public.is_tenant_member_active(tenant_id));
