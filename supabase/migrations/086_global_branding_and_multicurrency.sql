-- ============================================================================
-- Migration 086: Global Branding, Multi-Currency Catalog & Per-Currency Plan
-- Pricing (Single Source of Truth — Strictly Additive, Zero Data Loss)
-- ============================================================================
-- Preserves all historical subscription, payment, invoice, order, and booking
-- records completely untouched. Changing display currency NEVER mutates or
-- auto-converts historical financial amounts.
-- ============================================================================

-- 1. Centralized Currencies Catalog
CREATE TABLE IF NOT EXISTS public.currencies (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  symbol text NOT NULL CHECK (char_length(symbol) BETWEEN 1 AND 8),
  decimal_digits smallint NOT NULL DEFAULT 2 CHECK (decimal_digits BETWEEN 0 AND 4),
  format_locale text NOT NULL DEFAULT 'en-IN' CHECK (char_length(format_locale) BETWEEN 2 AND 16),
  is_active boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  -- Optional reference rate ONLY for controlled display estimation (NEVER auto-converts real payments!)
  exchange_rate_to_base numeric(18, 6) CHECK (exchange_rate_to_base IS NULL OR exchange_rate_to_base > 0),
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Enforce at most ONE default platform currency atomically at the DB level
CREATE UNIQUE INDEX IF NOT EXISTS idx_currencies_single_default
  ON public.currencies (is_default)
  WHERE is_default = true;

-- 2. Explicit Per-Currency Pricing for Platform Plans
CREATE TABLE IF NOT EXISTS public.plan_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES public.plans(id) ON DELETE CASCADE,
  currency_code text NOT NULL REFERENCES public.currencies(code) ON DELETE RESTRICT,
  monthly_price_minor bigint CHECK (monthly_price_minor IS NULL OR monthly_price_minor >= 0),
  annual_price_minor bigint CHECK (annual_price_minor IS NULL OR annual_price_minor >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, currency_code)
);

CREATE INDEX IF NOT EXISTS idx_plan_prices_plan ON public.plan_prices(plan_id);
CREATE INDEX IF NOT EXISTS idx_plan_prices_currency ON public.plan_prices(currency_code);

-- 3. Strict RLS & Grants (active currencies + plan_prices are public-readable; writes are super_admin via service_role APIs)
ALTER TABLE public.currencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_prices ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.currencies, public.plan_prices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.currencies, public.plan_prices TO anon, authenticated;

CREATE POLICY currencies_public_read_active ON public.currencies
  FOR SELECT TO anon, authenticated
  USING (is_active = true OR public.has_platform_role('super_admin'));

CREATE POLICY plan_prices_public_read_active ON public.plan_prices
  FOR SELECT TO anon, authenticated
  USING (is_active = true OR public.has_platform_role('super_admin'));

-- 4. Seed Common International Currencies (INR default for India-first BizVoxa; all editable by Super Admin)
INSERT INTO public.currencies (code, name, symbol, decimal_digits, format_locale, is_active, is_default, sort_order)
VALUES
  ('INR', 'Indian Rupee', '₹', 2, 'en-IN', true, true, 1),
  ('USD', 'US Dollar', '$', 2, 'en-US', true, false, 2),
  ('EUR', 'Euro', '€', 2, 'de-DE', true, false, 3),
  ('GBP', 'British Pound', '£', 2, 'en-GB', true, false, 4),
  ('AED', 'UAE Dirham', 'د.إ', 2, 'en-AE', true, false, 5),
  ('SGD', 'Singapore Dollar', 'S$', 2, 'en-SG', true, false, 6),
  ('AUD', 'Australian Dollar', 'A$', 2, 'en-AU', true, false, 7),
  ('CAD', 'Canadian Dollar', 'C$', 2, 'en-CA', true, false, 8),
  ('SAR', 'Saudi Riyal', '﷼', 2, 'en-SA', true, false, 9),
  ('JPY', 'Japanese Yen', '¥', 0, 'ja-JP', true, false, 10),
  ('CNY', 'Chinese Yuan', '¥', 2, 'zh-CN', false, false, 11),
  ('BRL', 'Brazilian Real', 'R$', 2, 'pt-BR', false, false, 12),
  ('ZAR', 'South African Rand', 'R', 2, 'en-ZA', false, false, 13),
  ('NGN', 'Nigerian Naira', '₦', 2, 'en-NG', false, false, 14),
  ('MXN', 'Mexican Peso', '$', 2, 'es-MX', false, false, 15)
ON CONFLICT (code) DO NOTHING;

-- 5. Backfill existing plans safely into plan_prices (preserves NULL placeholders — zero invented rates!)
INSERT INTO public.plan_prices (plan_id, currency_code, monthly_price_minor, annual_price_minor, is_active)
SELECT p.id, c.code, p.monthly_price_minor, p.annual_price_minor, true
FROM public.plans p
JOIN public.currencies c ON c.code = p.currency
ON CONFLICT (plan_id, currency_code) DO NOTHING;

-- 6. Seed Central Brand Identity & Global Pricing Rules in existing `platform_settings` (zero duplicate tables!)
INSERT INTO public.platform_settings (key, category, label, description, value_json, is_public)
VALUES
  (
    'brand.identity',
    'brand',
    'Global Brand Identity & Logos',
    'Single source of truth for platform icon, full wordmark logo, name, and tagline across all pages.',
    jsonb_build_object(
      'brandName', 'BizVoxa',
      'iconUrl', '/brand/bizvoxa-icon.svg',
      'fullLogoUrl', '/brand/bizvoxa-logo.svg',
      'tagline', 'One platform to market, manage, automate, book and get paid.'
    ),
    true
  ),
  (
    'pricing.rules',
    'billing',
    'Global Multi-Currency Pricing Rules',
    'Controls user currency selection, explicit per-currency pricing enforcement, and fee disclosure text.',
    jsonb_build_object(
      'allowUserCurrencySwitch', true,
      'showCurrencyCode', false,
      'conversionMode', 'explicit_only',
      'taxDisplayNote', 'Pass-through Meta messaging, AI provider usage, and payment-gateway fees are billed separately.'
    ),
    true
  )
ON CONFLICT (key) DO NOTHING;
