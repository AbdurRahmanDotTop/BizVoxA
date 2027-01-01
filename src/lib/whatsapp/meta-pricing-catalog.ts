/**
 * Official Meta WhatsApp Business Platform Pricing Structure, Market Calling-Code
 * Map, Supported Currencies & Dynamic FAQ Generator.
 *
 * IMPORTANT: ZERO hardcoded changeable Meta per-message rupee/dollar rates!
 * Every published numeric rate in the FAQs and Pricing Explorer comes strictly
 * from verified `public.meta_pricing_rate_cards` rows synced from Meta's
 * official documentation (`developers.facebook.com`). If a rate has not yet
 * been verified, FAQs honestly state "Live rate pending verification".
 */

import type { FaqCms } from '@/lib/cms/pricing-cms';

export const META_OFFICIAL_PRICING_DOC_URL =
  'https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing';
export const META_PRICING_ANALYTICS_DOC_URL =
  'https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/pricing_analytics/';
export const META_OFFICIAL_FAQ_URL = 'https://whatsappbusiness.com/resources/faq/';
export const META_VOLUME_TIERS_DOC_URL =
  'https://developers.facebook.com/docs/whatsapp/pricing/volume-tiers';
export const META_AUTH_INTL_DOC_URL =
  'https://developers.facebook.com/docs/whatsapp/pricing/authentication-international-rates';
export const META_CALLING_DOC_URL =
  'https://developers.facebook.com/docs/whatsapp/cloud-api/calling';

/** All 16 billing currencies currently supported by Meta WhatsApp Business Platform. */
export const META_SUPPORTED_CURRENCIES = [
  'USD',
  'AED',
  'ARS',
  'AUD',
  'BRL',
  'CLP',
  'COP',
  'EUR',
  'GBP',
  'IDR',
  'INR',
  'MXN',
  'MYR',
  'PEN',
  'SAR',
  'SGD',
] as const;
export type MetaSupportedCurrency = (typeof META_SUPPORTED_CURRENCIES)[number];

export const META_CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  AED: 'AED ',
  ARS: 'ARS ',
  AUD: 'A$',
  BRL: 'R$',
  CLP: 'CLP ',
  COP: 'COP ',
  EUR: '€',
  GBP: '£',
  IDR: 'Rp',
  INR: '₹',
  MXN: 'MX$',
  MYR: 'RM',
  PEN: 'S/',
  SAR: 'SAR ',
  SGD: 'S$',
};

export const META_MESSAGE_CATEGORIES = [
  'marketing',
  'utility',
  'authentication',
  'authentication_international',
  'service',
  'meta_business_agent',
] as const;
export type MetaMessageCategory = (typeof META_MESSAGE_CATEGORIES)[number];

/** Country calling codes for Meta's named markets (regions list representative codes). */
export const META_MARKET_CALLING_CODES: Record<string, string[]> = {
  Argentina: ['+54'],
  Bangladesh: ['+880'],
  Brazil: ['+55'],
  Chile: ['+56'],
  Colombia: ['+57'],
  Egypt: ['+20'],
  France: ['+33'],
  Germany: ['+49'],
  India: ['+91'],
  Indonesia: ['+62'],
  Israel: ['+972'],
  Italy: ['+39'],
  Malaysia: ['+60'],
  Mexico: ['+52'],
  Netherlands: ['+31'],
  Nigeria: ['+234'],
  Pakistan: ['+92'],
  Peru: ['+51'],
  Poland: ['+48'],
  Russia: ['+7'],
  'Saudi Arabia': ['+966'],
  'South Africa': ['+27'],
  Spain: ['+34'],
  Turkey: ['+90'],
  Ukraine: ['+380'],
  'United Arab Emirates': ['+971'],
  'United Kingdom': ['+44'],
  'North America': ['+1'],
  'Rest of Africa': ['Multiple'],
  'Rest of Asia Pacific': ['Multiple'],
  'Rest of Central & Eastern Europe': ['Multiple'],
  'Rest of Latin America': ['Multiple'],
  'Rest of Middle East': ['Multiple'],
  'Rest of Western Europe': ['Multiple'],
  Other: ['Other'],
};

export function getCallingCodesForMarket(market: string): string[] {
  const exact = META_MARKET_CALLING_CODES[market];
  if (exact) return exact;
  const hit = Object.entries(META_MARKET_CALLING_CODES).find(
    ([k]) => k.toLowerCase() === market.trim().toLowerCase()
  );
  return hit ? hit[1] : [];
}

export interface MetaRateSummaryRow {
  currency_code: string;
  market: string;
  calling_codes: string[];
  category: MetaMessageCategory;
  rate_type: 'list_rate' | 'volume_tier';
  tier_from: number;
  tier_to: number | null;
  rate_decimal: number | null;
  rate_display: string;
  vs_list_rate: number | null;
  effective_date: string;
  source_url: string;
  verified_at: string | null;
  status: string;
}

export interface MetaPolicyMarkers {
  effectiveDatesDetected: string[];
  supportsPerMessagePricing: boolean;
  freeServiceMessageAllowance: number | null;
  freeEntryPointDays: number | null;
  hasMetaBusinessAgent: boolean;
  metaBusinessAgentRateDisplay: string | null;
  hasIndiaInrMigrationNotice: boolean;
  marketsCountOnPage: number | null;
  hasVolumeTiers: boolean;
  hasCallingRatesReference: boolean;
  hasPricingAnalyticsReference: boolean;
  supportedCurrenciesDetected: string[];
  jan2027SummaryNote: string | null;
}

export interface MetaFaqBuildSnapshot {
  effectiveDate: string | null;
  lastVerifiedAt: string | null;
  verificationStatus: string;
  currenciesCount: number;
  marketsCount: number;
  indiaInrRates?: Partial<Record<MetaMessageCategory, string>>;
  indiaUsdRates?: Partial<Record<MetaMessageCategory, string>>;
  policyMarkers?: Partial<MetaPolicyMarkers>;
}

export function formatMetaRateDisplay(rate: number | null, currencyCode: string, fallbackDisplay = ''): string {
  if (rate === null || !Number.isFinite(rate)) {
    return fallbackDisplay || 'n/a';
  }
  const symbol = META_CURRENCY_SYMBOLS[currencyCode] ?? `${currencyCode} `;
  const fixed = rate >= 1 ? rate.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : rate.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return `${symbol}${fixed}`;
}

export function formatHumanDateUtc(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return 'Pending verification';
  const d = new Date(isoOrDate.length === 10 ? `${isoOrDate}T00:00:00Z` : isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate;
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Generates the comprehensive 15-item WhatsApp Business API Pricing FAQ list
 * stored in `public.cms_entries` (`namespace = 'faq'`, `entry_key = 'meta-wa-*'`).
 * Pulls rates dynamically from verified Meta rate-card snapshots — zero invented figures.
 */
export function buildMetaWhatsAppPricingFaqs(snapshot: MetaFaqBuildSnapshot): FaqCms[] {
  const effectiveLabel = snapshot.effectiveDate
    ? formatHumanDateUtc(snapshot.effectiveDate)
    : 'pending official Meta rate-card verification';
  const verifiedLabel = snapshot.lastVerifiedAt
    ? formatHumanDateUtc(snapshot.lastVerifiedAt)
    : 'not yet verified';
  const inr = snapshot.indiaInrRates ?? {};
  const usd = snapshot.indiaUsdRates ?? {};
  const mbaRate =
    inr.meta_business_agent ||
    snapshot.policyMarkers?.metaBusinessAgentRateDisplay ||
    'token-based rate published in Meta’s official rate card';
  const freeServiceCount = snapshot.policyMarkers?.freeServiceMessageAllowance ?? 1000;
  const fepDays = snapshot.policyMarkers?.freeEntryPointDays ?? 7;

  const indiaExampleInr =
    inr.marketing && inr.utility && inr.authentication
      ? `Current verified Meta India (+91) list rates in INR (before applicable taxes): Marketing ${inr.marketing}, Utility ${inr.utility}, Authentication ${inr.authentication}${inr.authentication_international ? `, Authentication-International ${inr.authentication_international}` : ''}${inr.service ? `, Service (after the ${freeServiceCount.toLocaleString('en-IN')} free monthly messages) ${inr.service}` : ''}.`
      : 'Live verified India (+91) INR rates appear automatically in the WhatsApp Business API Pricing explorer above once the official Meta rate card sync completes.';

  const indiaExampleUsd =
    usd.marketing && usd.utility
      ? ` In USD, verified India (+91) list rates are Marketing ${usd.marketing}, Utility ${usd.utility}${usd.authentication ? `, Authentication ${usd.authentication}` : ''}${usd.service ? `, Service ${usd.service}` : ''}.`
      : '';

  const curCount = snapshot.currenciesCount > 0 ? snapshot.currenciesCount : META_SUPPORTED_CURRENCIES.length;
  const mktCount = snapshot.marketsCount > 0 ? snapshot.marketsCount : 47;
  const footerNote = `Source: Meta for Developers (effective ${effectiveLabel}; last verified ${verifiedLabel}).`;

  return [
    {
      id: 'meta-wa-pricing-model',
      question: 'How does Meta WhatsApp Business API pricing work, and when are messages charged?',
      answer: `Meta charges businesses on a per-delivered-message basis (replacing conversation-based pricing since July 1, 2025). You are charged only when an eligible outbound message is delivered to a WhatsApp user, based on the message category and the recipient’s country calling code. Incoming messages sent by customers to your business are not charged. ${indiaExampleInr}${indiaExampleUsd} ${footerNote}`,
      sortOrder: 10,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-message-categories',
      question: 'What are Marketing, Utility, Authentication, Service, and Meta Business Agent message categories?',
      answer: `Meta classifies outbound business messages into five billed categories (each delivered message carries at most one category charge): (1) Marketing — promotional offers, broadcasts, and product announcements; (2) Utility — transactional updates, order/booking confirmations, and payment reminders; (3) Authentication — one-time passcodes (OTPs) and verification templates; (4) Service — non-template replies sent during an open customer service window (subject to the monthly free allowance); and (5) Meta Business Agent — token-based pricing for Meta-powered AI responses introduced in 2026. ${footerNote}`,
      sortOrder: 11,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-country-pricing',
      question: 'Why do WhatsApp API charges differ by country?',
      answer: `Meta sets rate cards by the recipient phone number’s country calling code across ${mktCount} markets (named countries such as India +91, Brazil +55, UAE +971, UK +44, plus regional buckets like North America, Rest of Asia Pacific, and Other). Your own business country does not set the per-message rate — the recipient’s calling code does. Use the market selector above to inspect live verified rates per market. ${footerNote}`,
      sortOrder: 12,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-supported-currencies',
      question: 'Which billing currencies does Meta support for WhatsApp Business API?',
      answer: `Meta currently publishes rate cards in ${curCount} supported billing currencies: ${META_SUPPORTED_CURRENCIES.join(', ')}. Each currency has its own official Meta rate card (` +
        `list rates and volume tiers) synchronized directly from Meta’s documentation — BizVoxa never invents unofficial exchange conversions for Meta charges. ${footerNote}`,
      sortOrder: 13,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-free-allowances',
      question: `What are the ${freeServiceCount.toLocaleString('en-IN')} free monthly service messages and the Free Entry Point window?`,
      answer: `Meta provides two key free-message allowances: (1) ${freeServiceCount.toLocaleString('en-IN')} free Service messages per business phone number every calendar month (they reset monthly and do not roll over; charges start on message #${(freeServiceCount + 1).toLocaleString('en-IN')}); and (2) the Free Entry Point (FEP) window, triggered when a customer messages you via an eligible Click-to-WhatsApp Ad or Facebook Page CTA, lasting up to ${fepDays} days from your reply — during which Marketing, Utility, Authentication, and Service messages can be free. Meta Business Agent token-based messages remain chargeable during FEP. ${footerNote}`,
      sortOrder: 14,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-24h-window',
      question: 'What happens inside and after the 24-hour customer service window?',
      answer: `The 24-hour customer service window starts or refreshes whenever a customer sends you a message and controls whether you can send free-form (non-template) Service replies. It is NOT a blanket free-messaging period: since October 1, 2026, Utility templates sent inside the 24-hour window are chargeable again, and Service messages are chargeable after each phone number’s ${freeServiceCount.toLocaleString('en-IN')} monthly free allowance. Once 24 hours expire without a new customer reply, you must use a Meta-approved template (Marketing, Utility, or Authentication). ${footerNote}`,
      sortOrder: 15,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-auth-international',
      question: 'Are domestic and international Authentication (OTP) messages priced differently?',
      answer: `Yes, in Meta-designated markets (including India, Indonesia, Saudi Arabia, UAE, and Bangladesh), Authentication-International rates apply when an eligible business sends an OTP template to a recipient in a different country from the business’s registered location under Meta’s international OTP rules. Markets without a separate international rate display "n/a" in Meta’s official rate card and use standard Authentication pricing. ${footerNote}`,
      sortOrder: 16,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-volume-tiers',
      question: 'How do volume-based discounts work for Utility and Authentication messages?',
      answer: `Meta applies automatic monthly volume tiers to Utility, Authentication, and Authentication-International messages within each market/category pair across your business portfolio. As volume crosses Meta’s published thresholds, incremental messages move to lower tier rates. When a connected WABA crosses a tier, Meta sends a VOLUME_BASED_PRICING_TIER_UPDATE account_update webhook (handled by BizVoxa’s webhook endpoint). Marketing and Service list rates do not use these template volume tiers. ${footerNote}`,
      sortOrder: 17,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-bsp-charges',
      question: 'Do WhatsApp Business Solution Providers (BSPs) or BizVoxa charge additional Meta markups?',
      answer: `Meta confirms that direct WhatsApp Cloud API access has no additional platform-access fee beyond messaging charges. Third-party BSPs may charge software, support, or per-message markups. With BizVoxa, you connect your own official Meta WhatsApp Business Account directly — Meta messaging charges stay billed directly by Meta on your account and are strictly separated from your BizVoxa workspace subscription (no hidden pass-through markups). ${footerNote}`,
      sortOrder: 18,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-billing-cycles',
      question: 'How are Meta payments, invoices, and billing cycles handled?',
      answer: `Direct WhatsApp Business Platform customers pay Meta via eligible card billing, monthly-invoiced credit lines, or eligible prepaid local methods (such as prepaid UPI billing for qualifying Indian businesses). Businesses billed through a Solution Partner credit line receive invoices from that partner and may not see raw per-message cost fields in Meta’s pricing_analytics Graph API. Your BizVoxa workspace subscription invoice is issued separately from Meta’s messaging invoice. ${footerNote}`,
      sortOrder: 19,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-taxes',
      question: 'Are GST, VAT, and other taxes included in Meta WhatsApp rates or extra?',
      answer: `Meta’s published rate-card figures are base rates before applicable local taxes such as India GST, VAT, or sales tax. For eligible Indian prepaid UPI billing accounts, Meta checks GST-inclusive balance requirements and provides tax breakdowns on invoices. BizVoxa never hardcodes a single universal tax percentage across all countries — consult your CA and Meta invoice for the exact tax treatment applicable to your entity. ${footerNote}`,
      sortOrder: 20,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-business-agent',
      question: 'How are Meta Business Agent (AI-powered) messages charged?',
      answer: `Meta Business Agent messages (introduced in 2026 for Meta-powered AI responses) are billed on a token-consumption basis rather than fixed per-message rates — currently documented at ${mbaRate}. Meta Business Agent messages remain chargeable even during a Free Entry Point window. Note: BizVoxa’s BYOK AI Agents (using your own Gemini, OpenAI, or Anthropic API key) bill tokens directly to your chosen AI provider instead of Meta Business Agent. ${footerNote}`,
      sortOrder: 21,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-calling',
      question: 'Are WhatsApp Business voice calls charged separately?',
      answer: `Yes. WhatsApp Business Calling uses separate per-minute/tier pricing rules and strict Meta country, permission, and user-consent eligibility requirements rather than message category rates. In BizVoxa, WhatsApp Business Calling is currently capability-gated as Roadmap until Meta API access and country eligibility are confirmed for your WABA. ${footerNote}`,
      sortOrder: 22,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-update-cadence',
      question: 'How frequently does Meta update WhatsApp API pricing — and how does BizVoxa stay up to date?',
      answer: `Meta follows a quarterly pricing update calendar (January 1, April 1, July 1, and October 1), typically giving at least one month’s advance notice before rate-card updates take effect. BizVoxa uses a hybrid sync system: an automated scheduled job checks Meta’s official pricing documentation and downloads Meta’s official rate-card files every 24 hours, validates schemas before publishing, records historical versions, and flags unverified policy changes for Super Admin review. Verified sync status is always shown above. ${footerNote}`,
      sortOrder: 23,
      visible: true,
      showOnPricing: true,
    },
    {
      id: 'meta-wa-india-inr-migration',
      question: 'What happens if an eligible Indian business uses a non-INR Meta billing account?',
      answer: `Meta’s published India billing migration deadline was December 31, 2026. Eligible businesses whose Sold-To country is India must bill in INR starting January 1, 2027, because Meta stops delivering messages for non-INR Messaging accounts of eligible Indian customers. Additionally, Meta’s January 1, 2027 FX rate-card update keeps India (+91) INR rates unchanged while adjusting USD rates for India/Indonesia and raising INR rates for other international markets. Verify your WABA billing currency in Meta Business Manager. ${footerNote}`,
      sortOrder: 24,
      visible: true,
      showOnPricing: true,
    },
  ];
}
