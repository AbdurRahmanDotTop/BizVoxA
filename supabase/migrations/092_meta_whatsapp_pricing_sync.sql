-- ============================================================================
-- Migration 092: Dynamic Meta WhatsApp Business Platform Pricing Sync
-- ============================================================================
-- Stores verified official Meta rate cards (all 16 currencies × 47 markets,
-- list rates + Utility/Authentication volume tiers), historical versions,
-- and sync job history with a DB-enforced single-running concurrency lock.
-- Published dynamic WhatsApp FAQs reuse existing `public.cms_entries`
-- (`namespace = 'faq'`, `entry_key LIKE 'meta-wa-%'`) — ZERO duplicate tables.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.meta_pricing_rate_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_tag text NOT NULL CHECK (char_length(version_tag) BETWEEN 4 AND 64),
  effective_date date NOT NULL,
  currency_code text NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  market text NOT NULL CHECK (char_length(market) BETWEEN 2 AND 120),
  calling_codes text[] NOT NULL DEFAULT '{}',
  category text NOT NULL CHECK (
    category IN (
      'marketing',
      'utility',
      'authentication',
      'authentication_international',
      'service',
      'meta_business_agent'
    )
  ),
  rate_type text NOT NULL DEFAULT 'list_rate' CHECK (rate_type IN ('list_rate', 'volume_tier')),
  tier_from bigint NOT NULL DEFAULT 0 CHECK (tier_from >= 0),
  tier_to bigint,
  rate_decimal numeric(18, 6) CHECK (rate_decimal IS NULL OR rate_decimal >= 0),
  rate_display text NOT NULL DEFAULT '',
  vs_list_rate numeric(10, 6),
  source_url text NOT NULL,
  source_doc_url text NOT NULL DEFAULT 'https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing',
  sha256_hash text NOT NULL DEFAULT '',
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'scheduled', 'superseded', 'pending_verification', 'stale')
  ),
  is_current boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meta_pricing_rate_cards_unique UNIQUE (
    version_tag,
    currency_code,
    market,
    category,
    rate_type,
    tier_from
  )
);

CREATE INDEX IF NOT EXISTS idx_meta_pricing_lookup
  ON public.meta_pricing_rate_cards (currency_code, market, is_current, status);
CREATE INDEX IF NOT EXISTS idx_meta_pricing_effective
  ON public.meta_pricing_rate_cards (effective_date DESC, currency_code);
CREATE INDEX IF NOT EXISTS idx_meta_pricing_version
  ON public.meta_pricing_rate_cards (version_tag, status);

CREATE TABLE IF NOT EXISTS public.meta_pricing_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_source text NOT NULL CHECK (trigger_source IN ('manual', 'scheduled', 'api_cron')),
  status text NOT NULL CHECK (
    status IN ('running', 'completed', 'unchanged', 'pending_verification', 'failed')
  ),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  next_scheduled_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  effective_date_detected date,
  version_tag text,
  source_url text NOT NULL DEFAULT 'https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing',
  doc_fingerprint text,
  rate_cards_detected integer NOT NULL DEFAULT 0 CHECK (rate_cards_detected >= 0),
  currencies_synced integer NOT NULL DEFAULT 0 CHECK (currencies_synced >= 0),
  markets_synced integer NOT NULL DEFAULT 0 CHECK (markets_synced >= 0),
  records_inserted integer NOT NULL DEFAULT 0 CHECK (records_inserted >= 0),
  records_updated integer NOT NULL DEFAULT 0 CHECK (records_updated >= 0),
  changes_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  policy_markers_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  pending_alerts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_message text,
  triggered_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- DB-enforced lock: prevents simultaneous or duplicate sync jobs!
CREATE UNIQUE INDEX IF NOT EXISTS idx_meta_pricing_sync_single_running
  ON public.meta_pricing_sync_runs ((status))
  WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_meta_pricing_sync_runs_started
  ON public.meta_pricing_sync_runs (started_at DESC);

ALTER TABLE public.meta_pricing_rate_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_pricing_sync_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.meta_pricing_rate_cards, public.meta_pricing_sync_runs FROM PUBLIC, anon, authenticated;

-- Public pricing page may read verified active/scheduled Meta rate cards only.
GRANT SELECT ON TABLE public.meta_pricing_rate_cards TO anon, authenticated;
CREATE POLICY meta_pricing_rate_cards_public_read
  ON public.meta_pricing_rate_cards
  FOR SELECT
  TO anon, authenticated
  USING (status IN ('active', 'scheduled') AND is_current = true);

-- Super Admin may inspect sync history; all writes go through server service_role.
GRANT SELECT ON TABLE public.meta_pricing_sync_runs TO authenticated;
CREATE POLICY meta_pricing_sync_runs_admin_read
  ON public.meta_pricing_sync_runs
  FOR SELECT
  TO authenticated
  USING (public.has_platform_role('super_admin'));

-- Seed metadata slot inside existing `platform_settings` (no invented rates).
INSERT INTO public.platform_settings (key, category, label, description, value_json, is_public)
VALUES (
  'meta_whatsapp_pricing_meta',
  'billing',
  'Meta WhatsApp Pricing Sync Metadata',
  'Verified sync status, effective date, and official Meta documentation source attribution.',
  '{
    "sourceUrl": "https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing",
    "pricingAnalyticsUrl": "https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/pricing_analytics/",
    "officialFaqUrl": "https://whatsappbusiness.com/resources/faq/",
    "lastVerifiedAt": null,
    "lastCheckedAt": null,
    "latestEffectiveDate": null,
    "activeVersionTag": null,
    "verificationStatus": "awaiting_first_sync",
    "syncCadenceHours": 24,
    "nextScheduledAt": null,
    "pendingAlertsCount": 0
  }'::jsonb,
  true
)
ON CONFLICT (key) DO NOTHING;
