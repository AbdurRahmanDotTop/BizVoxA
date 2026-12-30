import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'WhatsApp Forms & Flows',
  alternates: { canonical: '/whatsapp-flows' },
};

export default function WhatsAppFlowsPage() {
  return (
    <ProductPageTemplate
      title="WhatsApp Forms & Flows"
      breadcrumb="WhatsApp Flows"
      status="beta"
      headline="Native in-WhatsApp forms and dynamic booking Flows"
      summary="Collect leads, service choices, dates, time slots, and seats inside WhatsApp using encrypted RSA-OAEP + AES-128-GCM Meta WhatsApp Flows with automatic mobile web fallback."
      disclosure="Always validates nfm_reply payloads and recomputes pricing/availability server-side."
      capabilities={[
        { title: 'Encrypted Data Exchange', detail: 'Handles ping, INIT, and dynamic screen transitions via /api/whatsapp/flows/data-exchange.' },
        { title: 'Opaque Tenant-Bound Tokens', detail: 'HMAC-signed flow_token prevents cross-tenant replay or tampering.' },
        { title: 'Interactive & Web Fallback', detail: 'Gracefully drops back to interactive lists or /book/[slug] on unsupported devices.' },
      ]}
    />
  );
}
