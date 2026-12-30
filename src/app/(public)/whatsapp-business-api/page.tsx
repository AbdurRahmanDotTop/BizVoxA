import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'WhatsApp Business API',
  description: 'Connect your official Meta WhatsApp Cloud API WABAs with encrypted tokens and multi-number routing.',
  alternates: { canonical: '/whatsapp-business-api' },
};

export default function WhatsAppApiPage() {
  return (
    <ProductPageTemplate
      title="WhatsApp Business API"
      breadcrumb="WhatsApp Business API"
      status="available"
      headline="Official Meta WhatsApp Cloud API, owned by your business"
      summary="Connect one or more customer-owned WABAs within your plan quota. BizVoxa encrypts tokens with AES-256-GCM key rotation, validates HMAC webhooks on raw bytes, and monitors number quality and tiers."
      disclosure="Meta messaging charges are billed directly to your WhatsApp Business Account by Meta. No unofficial WhatsApp Web automation."
      capabilities={[
        { title: 'Multi-WABA Routing', detail: 'Route inbound messages strictly by phone_number_id to the single owning workspace.' },
        { title: 'AES-256-GCM Encrypted Secrets', detail: 'Replace-only token management with column-level DB hiding and key-version rotation.' },
        { title: 'Raw-body HMAC Verification', detail: 'Timing-safe signature verification supporting multi-app secrets.' },
        { title: 'Templates & Media Handles', detail: 'Submit, sync, and manage approved text, media, interactive, and carousel templates.' },
        { title: 'Embedded Signup (Gated)', detail: 'Available once Meta Business Verification and required App Review permissions complete.' },
        { title: 'Coexistence (Eligibility-gated)', detail: 'Capability-gated per Meta country and app-version rules with echo suppression.' },
      ]}
    />
  );
}
