import type { Metadata } from 'next';
import { ProductPageTemplate, CodeBlock } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Integrations, REST API & MCP',
  description: 'Versioned REST API v1, HMAC webhooks with queue retries, Google Calendar/Meet, widget, CTWA links, and MCP server.',
  alternates: { canonical: '/integrations' },
};

const SAMPLE_SNIPPET = `curl -X POST https://app.example/api/v1/messages \\
  -H "Authorization: Bearer bvx_live_your_scoped_key" \\
  -H "Idempotency-Key: msg-001" \\
  -H "Content-Type: application/json" \\
  -d '{"conversation_id":"<uuid>","text":"Booking confirmed."}'`;

export default function IntegrationsPage() {
  return (
    <ProductPageTemplate
      title="Integrations & Developer Platform"
      breadcrumb="Integrations & API"
      status="available"
      headline="Connect BizVoxa to calendars, websites, CRMs and AI assistants"
      summary="Extend your workspace with a scoped REST API, HMAC-signed outbound webhooks with retries and DLQ, Google Calendar & Meet sync, website chat widget, Click-to-WhatsApp QR links, and a read-only-by-default MCP server."
      disclosure="API keys are stored hashed only with explicit scopes and instant revocation. Never commit API keys to Git."
      capabilities={[
        { title: 'Public REST API (/api/v1)', detail: 'Scoped revocable keys, keyset pagination, Idempotency-Key, and OpenAPI 3.1 contract.' },
        { title: 'HMAC Outbound Webhooks', detail: 'Timestamped signatures, SSRF-safe delivery, exponential backoff, DLQ, and replay logs.' },
        { title: 'Google Calendar & Meet', detail: 'OAuth2 PKCE sync for busy periods, event creation, and meeting links.' },
        { title: 'Widget & CTWA QR/Links', detail: 'Embeddable chat launcher and Click-to-WhatsApp referral tracking.' },
        { title: 'Bundled MCP Server', detail: 'Read-only by default with explicit opt-in flags for write/broadcast tools.' },
        { title: 'Roadmap Connectors', detail: 'Shopify, WooCommerce, Google Sheets, Microsoft Graph, Zoom, and Teams phased via adapters.' },
      ]}
    >
      <CodeBlock label="Illustrative REST API v1 request" code={SAMPLE_SNIPPET} />
    </ProductPageTemplate>
  );
}
