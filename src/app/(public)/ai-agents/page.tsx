import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'AI Agents & Knowledge Base',
  description: 'Bring-your-own Gemini, OpenAI, Anthropic, or compatible API key with tenant-scoped hybrid RAG and human handoff.',
  alternates: { canonical: '/ai-agents' },
};

export default function AiAgentsPage() {
  return (
    <ProductPageTemplate
      title="AI Agents & Knowledge Base"
      breadcrumb="AI Agents"
      status="available"
      headline="Grounded BYOK AI agents with strict safety caps"
      summary="Connect your own Gemini, OpenAI, Anthropic, or OpenAI-compatible API key. Answer from your tenant-isolated knowledge base using hybrid Postgres full-text and pgvector semantic search with instant human handoff."
      disclosure="AI model inference and voice transcription charges are billed directly by your chosen provider. Tenant data is never used to train shared models."
      capabilities={[
        { title: 'Multi-Provider BYOK', detail: 'Encrypted per-tenant keys for Gemini, OpenAI, Anthropic, and SSRF-guarded compatible endpoints.' },
        { title: 'Tenant-Scoped Hybrid RAG', detail: 'FAQ, text, PDF, DOCX, CSV, and URL sources strictly isolated per tenant with citations.' },
        { title: 'Control Modes', detail: 'Suggest-only drafts, send-after-approval, or confidence-gated auto-reply.' },
        { title: 'Safe Domain Tool Calls', detail: 'Propose bookings or lookups via validated APIs — never direct SQL or payment overrides.' },
        { title: 'Budget & Reply Caps', detail: 'Per-conversation reply caps, monthly token alerts, and automatic fallback to human inbox.' },
        { title: 'Voice Transcription & Calling', detail: 'Consent-gated voice-note STT (Beta). WhatsApp Business Calling remains Roadmap / eligibility-gated.' },
      ]}
    />
  );
}
