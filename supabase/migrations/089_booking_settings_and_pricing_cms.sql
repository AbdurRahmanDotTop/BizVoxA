-- ============================================================================
-- Migration 089: Booking Kinds (Meeting vs Appointment), Per-Tenant Booking
-- Page Customization & Dynamic Pricing Page CMS Seeds (Strictly Additive)
-- ============================================================================

-- 1. Distinguish Appointments vs Meetings cleanly on `booking_services`
ALTER TABLE public.booking_services
  ADD COLUMN IF NOT EXISTS booking_kind text NOT NULL DEFAULT 'appointment'
  CHECK (booking_kind IN ('appointment', 'meeting'));

-- 2. Tenant-isolated Booking Link, QR & WhatsApp Customization Settings
ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS booking_config jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 3. Remember requested kind (meeting vs appointment) inside WhatsApp chat flow
ALTER TABLE public.wa_booking_sessions
  ADD COLUMN IF NOT EXISTS requested_kind text
  CHECK (requested_kind IS NULL OR requested_kind IN ('appointment', 'meeting'));

-- 4. Seed Dynamic Pricing Page CMS entries (idempotent — ON CONFLICT DO NOTHING)
INSERT INTO public.cms_entries (namespace, entry_key, locale, payload, is_published)
VALUES
  (
    'pricing',
    'page_content',
    'en',
    '{
      "heroTitle": "Transparent workspace plans with separate pass-through fees",
      "heroSubtitle": "Compare all five tiers below. Rates are managed live from the BizVoxa Super Admin Console; third-party Meta, AI, and payment-gateway charges are billed separately.",
      "bannerLiveText": "Live owner-managed {currency} pricing — pass-through fees billed separately.",
      "bannerPendingText": "CMS-managed placeholders ({currency}) — final rates awaiting owner approval.",
      "passThroughTitle": "Third-party pass-through costs (billed separately)",
      "passThroughSubtitle": "These fees are paid directly to each provider under your own account and are not hidden inside BizVoxa subscriptions.",
      "addonsTitle": "Optional BizVoxa add-ons",
      "addonsSubtitle": "Optional capacity packs offered by BizVoxa on top of your base workspace plan.",
      "faqSectionTitle": "Pricing FAQ",
      "showComparisonTable": true
    }'::jsonb,
    true
  ),
  (
    'pricing',
    'plan_card.starter',
    'en',
    '{
      "badge": "",
      "highlighted": false,
      "ctaText": "Get Started",
      "ctaHref": "",
      "priceNote": "",
      "features": [
        {"id": "st-1", "label": "1 WhatsApp Business connection (quota configurable)", "description": "", "enabled": true, "visible": true, "sortOrder": 1, "linkedFeatureKey": "whatsapp_cloud_api"},
        {"id": "st-2", "label": "Shared team inbox & contacts CRM", "description": "", "enabled": true, "visible": true, "sortOrder": 2, "linkedFeatureKey": "shared_inbox"},
        {"id": "st-3", "label": "Approved templates & basic quick replies", "description": "", "enabled": true, "visible": true, "sortOrder": 3, "linkedFeatureKey": "contacts_crm"},
        {"id": "st-4", "label": "Guided onboarding & core reports", "description": "", "enabled": true, "visible": true, "sortOrder": 4, "linkedFeatureKey": "whatsapp_booking"}
      ]
    }'::jsonb,
    true
  ),
  (
    'pricing',
    'plan_card.growth',
    'en',
    '{
      "badge": "Popular tier",
      "highlighted": true,
      "ctaText": "Get Started",
      "ctaHref": "",
      "priceNote": "",
      "features": [
        {"id": "gr-1", "label": "Multiple team seats & routing rules", "description": "", "enabled": true, "visible": true, "sortOrder": 1, "linkedFeatureKey": "shared_inbox"},
        {"id": "gr-2", "label": "Scheduled broadcasts & audience segments", "description": "", "enabled": true, "visible": true, "sortOrder": 2, "linkedFeatureKey": "marketing_broadcasts"},
        {"id": "gr-3", "label": "Visual chatbot & drip campaigns", "description": "", "enabled": true, "visible": true, "sortOrder": 3, "linkedFeatureKey": "chatbot_automation"},
        {"id": "gr-4", "label": "Pipelines, deals, tasks & exports", "description": "", "enabled": true, "visible": true, "sortOrder": 4, "linkedFeatureKey": "contacts_crm"}
      ]
    }'::jsonb,
    true
  ),
  (
    'pricing',
    'plan_card.business',
    'en',
    '{
      "badge": "",
      "highlighted": false,
      "ctaText": "Get Started",
      "ctaHref": "",
      "priceNote": "",
      "features": [
        {"id": "bu-1", "label": "High-volume visual workflows & AI knowledge base", "description": "", "enabled": true, "visible": true, "sortOrder": 1, "linkedFeatureKey": "chatbot_automation"},
        {"id": "bu-2", "label": "BYOK AI agents (Gemini, OpenAI, Anthropic, compatible)", "description": "", "enabled": true, "visible": true, "sortOrder": 2, "linkedFeatureKey": "ai_agents_rag"},
        {"id": "bu-3", "label": "Native booking, seats/resources & WhatsApp Flows", "description": "", "enabled": true, "visible": true, "sortOrder": 3, "linkedFeatureKey": "whatsapp_booking"},
        {"id": "bu-4", "label": "Connected gateway links, dynamic QR & GST-ready invoices", "description": "", "enabled": true, "visible": true, "sortOrder": 4, "linkedFeatureKey": "payment_links_qr"}
      ]
    }'::jsonb,
    true
  ),
  (
    'pricing',
    'plan_card.agency',
    'en',
    '{
      "badge": "",
      "highlighted": false,
      "ctaText": "Get Started",
      "ctaHref": "",
      "priceNote": "",
      "features": [
        {"id": "ag-1", "label": "Multiple isolated client workspaces", "description": "", "enabled": true, "visible": true, "sortOrder": 1, "linkedFeatureKey": "agency_workspaces"},
        {"id": "ag-2", "label": "Role-scoped agency staff switching", "description": "", "enabled": true, "visible": true, "sortOrder": 2, "linkedFeatureKey": "agency_workspaces"},
        {"id": "ag-3", "label": "Cross-client health & usage rollups", "description": "", "enabled": true, "visible": true, "sortOrder": 3, "linkedFeatureKey": "agency_workspaces"},
        {"id": "ag-4", "label": "Optional white-label branding (entitlement-gated)", "description": "", "enabled": true, "visible": true, "sortOrder": 4, "linkedFeatureKey": "custom_branding"}
      ]
    }'::jsonb,
    true
  ),
  (
    'pricing',
    'plan_card.enterprise',
    'en',
    '{
      "badge": "",
      "highlighted": false,
      "ctaText": "Talk to Sales",
      "ctaHref": "/contact",
      "priceNote": "",
      "features": [
        {"id": "en-1", "label": "Custom workspace, number & API rate limits", "description": "", "enabled": true, "visible": true, "sortOrder": 1, "linkedFeatureKey": "public_api_webhooks"},
        {"id": "en-2", "label": "Dedicated onboarding & migration assistance", "description": "", "enabled": true, "visible": true, "sortOrder": 2, "linkedFeatureKey": ""},
        {"id": "en-3", "label": "Custom data-retention & security review options", "description": "", "enabled": true, "visible": true, "sortOrder": 3, "linkedFeatureKey": ""},
        {"id": "en-4", "label": "Direct contract billing & priority support tier", "description": "", "enabled": true, "visible": true, "sortOrder": 4, "linkedFeatureKey": ""}
      ]
    }'::jsonb,
    true
  ),
  (
    'pricing',
    'pass_through.meta-whatsapp',
    'en',
    '{"id": "meta-whatsapp", "label": "Meta WhatsApp messaging fees", "detail": "Charged directly by Meta to your own WhatsApp Business Account according to Meta’s rate card.", "sortOrder": 1, "visible": true}'::jsonb,
    true
  ),
  (
    'pricing',
    'pass_through.ai-provider',
    'en',
    '{"id": "ai-provider", "label": "AI model usage (BYOK)", "detail": "Billed directly by your chosen AI provider (Gemini, OpenAI, Anthropic, or compatible endpoint) using your API key.", "sortOrder": 2, "visible": true}'::jsonb,
    true
  ),
  (
    'pricing',
    'pass_through.payment-gateway',
    'en',
    '{"id": "payment-gateway", "label": "Payment gateway processing fees", "detail": "Charged directly by your connected gateway (e.g., Razorpay, Cashfree, or PayU) under your merchant agreement.", "sortOrder": 3, "visible": true}'::jsonb,
    true
  ),
  (
    'pricing',
    'pass_through.optional-third-party',
    'en',
    '{"id": "optional-third-party", "label": "Domains & optional third-party tools", "detail": "Custom domains, SMS/email provider overages, or paid external SaaS accounts remain billed by each provider.", "sortOrder": 4, "visible": true}'::jsonb,
    true
  ),
  (
    'addon',
    'extra-wa-number',
    'en',
    '{"id": "extra-wa-number", "name": "Extra WhatsApp connection", "description": "Add additional official WABA phone numbers to your workspace.", "priceLabel": "Add-on · Admin-set price pending", "sortOrder": 1, "visible": true}'::jsonb,
    true
  ),
  (
    'addon',
    'extra-seats',
    'en',
    '{"id": "extra-seats", "name": "Additional team seats", "description": "Add agents, sales, front desk, finance, or developer seats.", "priceLabel": "Add-on · Admin-set price pending", "sortOrder": 2, "visible": true}'::jsonb,
    true
  ),
  (
    'addon',
    'extra-locations',
    'en',
    '{"id": "extra-locations", "name": "Additional locations & resources", "description": "Expand booking branches, rooms, numbered seats, and staff calendars.", "priceLabel": "Add-on · Admin-set price pending", "sortOrder": 3, "visible": true}'::jsonb,
    true
  ),
  (
    'addon',
    'white-label',
    'en',
    '{"id": "white-label", "name": "Agency white-label pack", "description": "Custom domain and client-portal branding for agency workspaces.", "priceLabel": "Add-on · Contact sales", "sortOrder": 4, "visible": true}'::jsonb,
    true
  ),
  (
    'faq',
    'meta-charges',
    'en',
    '{"id": "meta-charges", "question": "Are Meta WhatsApp conversation/message charges included in BizVoxa plans?", "answer": "No. Meta messaging fees are billed directly to your own WhatsApp Business Account according to Meta’s current rate card and are always disclosed separately from your BizVoxa plan.", "sortOrder": 1, "visible": true, "showOnPricing": true}'::jsonb,
    true
  ),
  (
    'faq',
    'byok-ai',
    'en',
    '{"id": "byok-ai", "question": "How do AI provider keys and usage billing work?", "answer": "You connect your own Gemini, OpenAI, Anthropic, or compatible API key. Keys are AES-256-GCM encrypted at rest, never shown back in the browser, and model usage is billed directly by your chosen provider.", "sortOrder": 2, "visible": true, "showOnPricing": true}'::jsonb,
    true
  ),
  (
    'faq',
    'payment-settlement',
    'en',
    '{"id": "payment-settlement", "question": "Does BizVoxa hold customer payments?", "answer": "No. Online payments are created through your own connected merchant account (e.g., Razorpay, Cashfree, or PayU) and settle directly to your business under your gateway agreement.", "sortOrder": 3, "visible": true, "showOnPricing": true}'::jsonb,
    true
  ),
  (
    'faq',
    'pricing-pending',
    'en',
    '{"id": "pricing-pending", "question": "Why do plan cards show admin-set placeholders right now?", "answer": "Final subscription prices are awaiting owner approval and are managed through the Super Admin CMS. We never publish invented rupee amounts or deceptive discount timers.", "sortOrder": 4, "visible": true, "showOnPricing": true}'::jsonb,
    true
  ),
  (
    'faq',
    'free-tier-honesty',
    'en',
    '{"id": "free-tier-honesty", "question": "Is BizVoxa free forever or unlimited?", "answer": "No. Open-source components have their own licenses, and cloud free tiers carry strict quotas and lack production SLAs/backups. BizVoxa plans carry explicit quotas and third-party usage stays separate.", "sortOrder": 5, "visible": true, "showOnPricing": true}'::jsonb,
    true
  )
ON CONFLICT (namespace, entry_key, locale) DO NOTHING;
