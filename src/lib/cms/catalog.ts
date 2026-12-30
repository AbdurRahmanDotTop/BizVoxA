/**
 * BizVoxa Authoritative Business Identity, CMS Pricing Placeholders,
 * Release-Status Badges, Service Families & FAQs (PRD-01/02/03).
 *
 * Single source of truth for public marketing & CMS fallback data when DB
 * `cms_entries` / `plans` are not yet seeded. NEVER hardcode invented ₹ prices,
 * Meta partner badges, fake testimonials, or unqualified "Unlimited" claims.
 */

import { z } from 'zod';
import {
  PASS_THROUGH_DISCLOSURES,
  formatAdminPricePlaceholder,
  type PlanCode,
} from '@/lib/billing/entitlements';

export const BIZVOXA_BUSINESS = {
  brand: 'BizVoxa',
  tagline: 'One platform to market, manage, automate, book and get paid.',
  supportEmail: 'Support@BizVoxa.Top',
  phones: ['+91 7542908913', '+91 7320085578'] as const,
  address: 'Titwala, Kalyan, Mumbai, Maharashtra, India - 421605',
} as const;

export const ReleaseStatusSchema = z.enum([
  'available',
  'beta',
  'roadmap',
  'eligibility_gated',
]);
export type ReleaseStatus = z.infer<typeof ReleaseStatusSchema>;

export const CmsPlanSchema = z.object({
  code: z.enum(['starter', 'growth', 'business', 'agency', 'enterprise']),
  name: z.string(),
  description: z.string(),
  monthlyPriceMinor: z.number().int().nonnegative().nullable(),
  annualPriceMinor: z.number().int().nonnegative().nullable(),
  currency: z.string().length(3),
  isCustomQuote: z.boolean(),
  highlighted: z.boolean().default(false),
  priceNote: z.string(),
  quotas: z.array(z.string()),
});
export type CmsPlan = z.infer<typeof CmsPlanSchema>;

export const DEFAULT_CMS_PLANS: readonly CmsPlan[] = [
  {
    code: 'starter',
    name: 'Starter',
    description: 'For solo operators and small teams starting on official WhatsApp Cloud API.',
    monthlyPriceMinor: null,
    annualPriceMinor: null,
    currency: 'INR',
    isCustomQuote: false,
    highlighted: false,
    priceNote: 'Included platform features only; third-party usage billed separately.',
    quotas: [
      '1 WhatsApp Business connection (quota configurable)',
      'Shared team inbox & contacts CRM',
      'Approved templates & basic quick replies',
      'Guided onboarding & core reports',
    ],
  },
  {
    code: 'growth',
    name: 'Growth',
    description: 'For growing businesses running campaigns, shared inbox, CRM and workflows.',
    monthlyPriceMinor: null,
    annualPriceMinor: null,
    currency: 'INR',
    isCustomQuote: false,
    highlighted: true,
    priceNote: 'Admin-set plan pricing pending owner approval.',
    quotas: [
      'Multiple team seats & routing rules',
      'Scheduled broadcasts & audience segments',
      'Visual chatbot & drip campaigns',
      'Pipelines, deals, tasks & exports',
    ],
  },
  {
    code: 'business',
    name: 'Business',
    description: 'For high-volume operations needing AI agents, booking, payments and APIs.',
    monthlyPriceMinor: null,
    annualPriceMinor: null,
    currency: 'INR',
    isCustomQuote: false,
    highlighted: false,
    priceNote: 'High-volume quotas configured per plan in Super Admin.',
    quotas: [
      'High-volume visual workflows & AI knowledge base',
      'BYOK AI agents (Gemini, OpenAI, Anthropic, compatible)',
      'Native booking, seats/resources & WhatsApp Flows',
      'Connected gateway links, dynamic QR & GST-ready invoices',
    ],
  },
  {
    code: 'agency',
    name: 'Agency',
    description: 'For agencies managing multiple client workspaces under one control plane.',
    monthlyPriceMinor: null,
    annualPriceMinor: null,
    currency: 'INR',
    isCustomQuote: false,
    highlighted: false,
    priceNote: 'Client-account quotas & optional white-label add-on.',
    quotas: [
      'Multiple isolated client workspaces',
      'Role-scoped agency staff switching',
      'Cross-client health & usage rollups',
      'Optional white-label branding (entitlement-gated)',
    ],
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    description: 'Custom limits, contracts, onboarding and dedicated support options.',
    monthlyPriceMinor: null,
    annualPriceMinor: null,
    currency: 'INR',
    isCustomQuote: true,
    highlighted: false,
    priceNote: 'Tailored SLA & rollout scoped by contract.',
    quotas: [
      'Custom workspace, number & API rate limits',
      'Dedicated onboarding & migration assistance',
      'Custom data-retention & security review options',
      'Direct contract billing & priority support tier',
    ],
  },
];

export interface BizVoxaAddon {
  id: string;
  name: string;
  description: string;
  priceLabel: string;
}

export const DEFAULT_BIZVOXA_ADDONS: readonly BizVoxaAddon[] = [
  {
    id: 'extra-wa-number',
    name: 'Extra WhatsApp connection',
    description: 'Add additional official WABA phone numbers to your workspace.',
    priceLabel: 'Add-on · Admin-set price pending',
  },
  {
    id: 'extra-seats',
    name: 'Additional team seats',
    description: 'Add agents, sales, front desk, finance, or developer seats.',
    priceLabel: 'Add-on · Admin-set price pending',
  },
  {
    id: 'extra-locations',
    name: 'Additional locations & resources',
    description: 'Expand booking branches, rooms, numbered seats, and staff calendars.',
    priceLabel: 'Add-on · Admin-set price pending',
  },
  {
    id: 'white-label',
    name: 'Agency white-label pack',
    description: 'Custom domain and client-portal branding for agency workspaces.',
    priceLabel: 'Add-on · Contact sales',
  },
];

export interface ServiceFamily {
  id: string;
  title: string;
  summary: string;
  href: string;
  status: ReleaseStatus;
  pricingLabel: string;
  category: 'messaging' | 'crm_ai' | 'booking_payments' | 'commerce_platform';
}

export const SERVICE_FAMILIES: readonly ServiceFamily[] = [
  {
    id: 'whatsapp-api',
    title: 'WhatsApp Business API',
    summary: 'Connect your own official Meta Cloud API WABA with encrypted tokens and multi-number routing.',
    href: '/whatsapp-business-api',
    status: 'available',
    pricingLabel: 'Included in plans · Meta fees separate',
    category: 'messaging',
  },
  {
    id: 'whatsapp-marketing',
    title: 'Marketing & Broadcasts',
    summary: 'Approved template campaigns, audience segments, pacing, click tracking and delivery reports.',
    href: '/whatsapp-marketing',
    status: 'available',
    pricingLabel: 'Included in plans · Meta fees separate',
    category: 'messaging',
  },
  {
    id: 'shared-inbox',
    title: 'Shared Team Inbox',
    summary: 'Multi-agent replies, soft reply-locks, round-robin routing, internal notes and CRM context.',
    href: '/shared-inbox-crm',
    status: 'available',
    pricingLabel: 'Included in plans',
    category: 'crm_ai',
  },
  {
    id: 'crm-pipelines',
    title: 'Contacts, CRM & Pipelines',
    summary: 'E.164 deduplication, custom fields, segments, leads, Kanban deals, tasks and follow-ups.',
    href: '/shared-inbox-crm#crm',
    status: 'available',
    pricingLabel: 'Included in plans',
    category: 'crm_ai',
  },
  {
    id: 'automation-chatbots',
    title: 'Chatbot & Visual Automation',
    summary: 'Versioned React Flow workflow builder with triggers, conditions, waits, simulator and logs.',
    href: '/automation-chatbots',
    status: 'available',
    pricingLabel: 'Included in plans',
    category: 'crm_ai',
  },
  {
    id: 'ai-agents',
    title: 'AI Agents & Knowledge Base',
    summary: 'BYOK Gemini, OpenAI, Anthropic or compatible keys with tenant-scoped hybrid RAG and handover.',
    href: '/ai-agents',
    status: 'available',
    pricingLabel: 'Included in plans · AI usage separate',
    category: 'crm_ai',
  },
  {
    id: 'drip-campaigns',
    title: 'Drip Campaigns & Journeys',
    summary: 'Timezone-safe follow-ups with quiet hours, frequency caps, opt-out and goal exit rules.',
    href: '/whatsapp-marketing#drip',
    status: 'beta',
    pricingLabel: 'Growth+ plans',
    category: 'messaging',
  },
  {
    id: 'whatsapp-flows',
    title: 'WhatsApp Forms & Flows',
    summary: 'Encrypted dynamic Meta Flows for intake, leads and booking with interactive/web fallback.',
    href: '/appointment-booking#flows',
    status: 'beta',
    pricingLabel: 'Business+ plans',
    category: 'booking_payments',
  },
  {
    id: 'appointment-booking',
    title: 'Appointment, Seat & Resource Booking',
    summary: 'Services, staff, rooms, numbered seats, atomic holds, double-booking guard and public pages.',
    href: '/appointment-booking',
    status: 'beta',
    pricingLabel: 'Business+ plans',
    category: 'booking_payments',
  },
  {
    id: 'payments-qr',
    title: 'Payment Links & Dynamic QR',
    summary: 'Tenant-owned Razorpay, Cashfree & PayU adapters delivering links and expiring QR in WhatsApp.',
    href: '/payments-qr',
    status: 'beta',
    pricingLabel: 'Business+ plans · Gateway fees separate',
    category: 'booking_payments',
  },
  {
    id: 'offline-payments',
    title: 'Offline Payment Verification',
    summary: 'Track cash, bank transfer and direct UPI claims with authorized human approval and audit logs.',
    href: '/payments-qr#offline',
    status: 'beta',
    pricingLabel: 'Included with Payments',
    category: 'booking_payments',
  },
  {
    id: 'catalog-orders',
    title: 'Catalogue, Cart & Orders',
    summary: 'SKUs, variants, atomic stock holds, server-verified totals and order lifecycle updates.',
    href: '/platform#commerce',
    status: 'roadmap',
    pricingLabel: 'Planned module · Contact sales',
    category: 'commerce_platform',
  },
  {
    id: 'website-chat-ctwa',
    title: 'Website Widget & CTWA Links/QR',
    summary: 'Lightweight chat launcher, Click-to-WhatsApp referral tracking and shareable QR links.',
    href: '/integrations#widget',
    status: 'beta',
    pricingLabel: 'Included in plans',
    category: 'messaging',
  },
  {
    id: 'api-integrations',
    title: 'REST API, Webhooks & MCP',
    summary: 'Scoped API keys, HMAC webhooks, OpenAPI 3.1, Google Calendar/Meet and read-only-default MCP.',
    href: '/integrations',
    status: 'available',
    pricingLabel: 'Included by plan tier',
    category: 'commerce_platform',
  },
  {
    id: 'analytics-reports',
    title: 'Analytics & Reporting',
    summary: 'Inbox SLA, Meta delivery funnels, pipeline, booking utilization and payment reconciliation.',
    href: '/platform#analytics',
    status: 'available',
    pricingLabel: 'Included in plans',
    category: 'commerce_platform',
  },
  {
    id: 'agency-rbac',
    title: 'Multi-Location, Agency & RBAC',
    summary: 'Granular 9-role workspace permissions, multi-workspace switching and agency client accounts.',
    href: '/platform#teams',
    status: 'beta',
    pricingLabel: 'Agency / Enterprise plans',
    category: 'commerce_platform',
  },
  {
    id: 'multichannel-ai',
    title: 'Multi-Channel AI Adapters',
    summary: 'WhatsApp first; Instagram, Messenger, Telegram and email inbound phased via adapter contracts.',
    href: '/integrations#channels',
    status: 'roadmap',
    pricingLabel: 'Roadmap · Contact sales',
    category: 'commerce_platform',
  },
  {
    id: 'voice-calling',
    title: 'Voice Transcription & Calling',
    summary: 'Voice-note transcription (BYOK, Beta) and capability-gated WhatsApp Business Calling (Roadmap).',
    href: '/ai-agents#voice',
    status: 'eligibility_gated',
    pricingLabel: 'Eligibility-gated · AI usage separate',
    category: 'crm_ai',
  },
];

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export const PUBLIC_FAQS: readonly FaqItem[] = [
  {
    id: 'official-api',
    question: 'Does BizVoxa use the official WhatsApp Business Platform API?',
    answer:
      'Yes. BizVoxa integrates exclusively with the official Meta WhatsApp Business Platform / Cloud API. Unofficial WhatsApp Web automation or scraping is not supported.',
  },
  {
    id: 'meta-charges',
    question: 'Are Meta WhatsApp messaging fees included in the BizVoxa subscription?',
    answer:
      'No. Meta messaging fees are billed directly to your own WhatsApp Business Account according to Meta’s current rate card and are always disclosed separately from your BizVoxa plan.',
  },
  {
    id: 'byok-ai',
    question: 'How do AI provider keys and usage billing work?',
    answer:
      'You connect your own Gemini, OpenAI, Anthropic, or compatible API key. Keys are AES-256-GCM encrypted at rest, never shown back in the browser, and model usage is billed directly by your chosen provider.',
  },
  {
    id: 'payment-settlement',
    question: 'Does BizVoxa hold customer payments?',
    answer:
      'No. Online payments are created through your own connected merchant account (e.g., Razorpay, Cashfree, or PayU) and settle directly to your business under your gateway agreement.',
  },
  {
    id: 'qr-same-phone',
    question: 'What if a customer opens the payment QR code on the same phone?',
    answer:
      'Every dynamic QR WhatsApp message also includes a clickable Pay Now link fallback so customers viewing WhatsApp on a single device can complete payment immediately.',
  },
  {
    id: 'offline-verification',
    question: 'Will a payment screenshot automatically mark an order or booking as paid?',
    answer:
      'Never. Online payments require a verified gateway webhook signature plus server-side status and amount confirmation. Offline claims stay Awaiting Verification until authorized staff approves them.',
  },
  {
    id: 'double-booking',
    question: 'How does BizVoxa prevent double-booking seats, rooms, or staff?',
    answer:
      'Availability checks are advisory. Creating a temporary hold uses atomic PostgreSQL range exclusion constraints and capacity-safe transactions so two customers cannot reserve the same exclusive seat.',
  },
  {
    id: 'whatsapp-coexistence',
    question: 'Can I keep using the WhatsApp Business App alongside BizVoxa?',
    answer:
      'WhatsApp Business App Coexistence is strictly capability-gated by Meta country, app-version, and account eligibility rules. We check eligibility first and never promise it for every number.',
  },
  {
    id: 'calling-status',
    question: 'Is WhatsApp Business Calling included today?',
    answer:
      'WhatsApp Business Calling is capability-gated and listed as Roadmap until Meta API access, country eligibility, permissions, and consent requirements are verified for your account.',
  },
  {
    id: 'pricing-pending',
    question: 'Why do plan cards show admin-set placeholders right now?',
    answer:
      'Final subscription prices are awaiting owner approval and are managed through the Super Admin CMS. We never publish invented rupee amounts or deceptive discount timers.',
  },
  {
    id: 'multi-number',
    question: 'Can one workspace connect multiple WhatsApp numbers?',
    answer:
      'Yes, within your plan’s connection quota or optional extra-number add-on. Each inbound webhook routes unambiguously by phone_number_id to the owning workspace.',
  },
  {
    id: 'agency-accounts',
    question: 'Does BizVoxa support agencies with multiple client workspaces?',
    answer:
      'Yes. Our multi-tenant architecture supports isolated workspaces per client, role-scoped agency switching, and optional white-label settings gated by the Agency plan.',
  },
  {
    id: 'data-security',
    question: 'How is tenant data isolated and encrypted?',
    answer:
      'Every tenant-owned record uses PostgreSQL Row Level Security, server-side permission checks, composite same-tenant foreign keys, private object storage paths, and AES-256-GCM encrypted credentials with key rotation.',
  },
  {
    id: 'free-tier-honesty',
    question: 'Is BizVoxa free forever or unlimited?',
    answer:
      'No. Open-source components have their own licenses, and cloud free tiers carry strict quotas and lack production SLAs/backups. BizVoxa plans carry explicit quotas and third-party usage stays separate.',
  },
  {
    id: 'dpdp-gst',
    question: 'Does BizVoxa support India GST invoices and DPDP consent tracking?',
    answer:
      'BizVoxa provides configurable GST-ready invoice fields (GSTIN, HSN/SAC, CGST/SGST/IGST) and timestamped DPDP consent/opt-out workflows. Final tax settings and legal policies require your CA and legal counsel review.',
  },
  {
    id: 'support-contact',
    question: 'How can I reach BizVoxa support?',
    answer:
      'Email Support@BizVoxa.Top or call/WhatsApp +91 7542908913 / +91 7320085578. Office: Titwala, Kalyan, Mumbai, Maharashtra, India - 421605.',
  },
];

export const COMPARISON_ROWS: readonly {
  group: string;
  label: string;
  values: Record<PlanCode, string>;
}[] = [
  {
    group: 'Messaging & CRM',
    label: 'WhatsApp Cloud API connections',
    values: { starter: '1', growth: 'Multi (plan quota)', business: 'High quota', agency: 'Per client', enterprise: 'Custom' },
  },
  {
    group: 'Messaging & CRM',
    label: 'Shared team inbox & routing',
    values: { starter: 'Included', growth: 'Round-robin', business: 'Smart routing', agency: 'Multi-client', enterprise: 'Custom' },
  },
  {
    group: 'Messaging & CRM',
    label: 'Broadcasts, segments & drip',
    values: { starter: 'Basic', growth: 'Included', business: 'High volume', agency: 'Per client', enterprise: 'Custom' },
  },
  {
    group: 'Automation & AI',
    label: 'Visual workflow builder & runs',
    values: { starter: 'Starter quota', growth: 'Expanded quota', business: 'High volume', agency: 'Per client', enterprise: 'Custom' },
  },
  {
    group: 'Automation & AI',
    label: 'BYOK AI agents & RAG knowledge base',
    values: { starter: 'Add-on', growth: 'Included', business: 'High volume', agency: 'Per client', enterprise: 'Custom' },
  },
  {
    group: 'Booking & Payments',
    label: 'Booking, seats/resources & WA Flows',
    values: { starter: '—', growth: 'Add-on', business: 'Included', agency: 'Per client', enterprise: 'Custom' },
  },
  {
    group: 'Booking & Payments',
    label: 'Gateway links, dynamic QR & offline verify',
    values: { starter: '—', growth: 'Add-on', business: 'Included', agency: 'Per client', enterprise: 'Custom' },
  },
  {
    group: 'Platform & Support',
    label: 'REST API, HMAC webhooks & MCP',
    values: { starter: 'Basic', growth: 'Included', business: 'Higher limits', agency: 'Full', enterprise: 'Custom' },
  },
  {
    group: 'Platform & Support',
    label: 'Agency client workspaces',
    values: { starter: '—', growth: '—', business: '—', agency: 'Included', enterprise: 'Custom' },
  },
  {
    group: 'Platform & Support',
    label: 'Support response tier',
    values: { starter: 'Email', growth: 'Email + chat', business: 'Priority', agency: 'Priority + onboarding', enterprise: 'Contract SLA' },
  },
];

export function getPublicPricingPayload() {
  return {
    business: BIZVOXA_BUSINESS,
    pricingStatus: 'pending_owner_approval' as const,
    plans: DEFAULT_CMS_PLANS.map((plan) => ({
      ...plan,
      monthlyLabel: formatAdminPricePlaceholder(
        plan.monthlyPriceMinor,
        plan.currency,
        'month',
        plan.isCustomQuote
      ),
      annualLabel: formatAdminPricePlaceholder(
        plan.annualPriceMinor,
        plan.currency,
        'year',
        plan.isCustomQuote
      ),
    })),
    addons: DEFAULT_BIZVOXA_ADDONS,
    passThroughDisclosures: PASS_THROUGH_DISCLOSURES,
    services: SERVICE_FAMILIES,
    comparisonRows: COMPARISON_ROWS,
    faqs: PUBLIC_FAQS,
    announcement: {
      enabled: false,
      text: 'Preview release — module availability labels reflect current build progress.',
    },
  };
}
