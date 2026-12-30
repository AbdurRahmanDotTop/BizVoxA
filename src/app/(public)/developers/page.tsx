import type { Metadata } from 'next';
import { ProductPageTemplate, CodeBlock } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Developers & API',
  alternates: { canonical: '/developers' },
};

const WEBHOOK_VERIFY = `// Verify X-BizVoxa-Signature-256 on raw request bytes
const expected = crypto.createHmac('sha256', secret)
  .update(\`\${timestamp}.\${rawBody}\`).digest('hex');
crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));`;

export default function DevelopersPage() {
  return (
    <ProductPageTemplate
      title="Developers & API"
      breadcrumb="Developers"
      status="available"
      headline="Build on BizVoxa with scoped APIs, HMAC webhooks and MCP"
      summary="Automate contacts, conversations, messages, bookings, orders, payments, and webhooks through versioned REST endpoints and a read-only-by-default Model Context Protocol server."
      disclosure="API keys are hashed at rest, strictly tenant-scoped, and instantly revocable."
      capabilities={[
        { title: 'REST API v1', detail: 'Bearer scoped keys, Idempotency-Key support, and keyset pagination.' },
        { title: 'Signed Webhooks & DLQ', detail: 'Timestamped HMAC signatures, DNS-pinned SSRF protection, retries, and replay.' },
        { title: 'Bundled MCP Server', detail: 'Read-only default with explicit env opt-in for write and broadcast tools.' },
      ]}
    >
      <CodeBlock label="Webhook signature verification snippet" code={WEBHOOK_VERIFY} />
    </ProductPageTemplate>
  );
}
