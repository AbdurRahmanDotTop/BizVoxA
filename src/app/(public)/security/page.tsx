import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Security & Privacy',
  alternates: { canonical: '/security' },
};

export default function SecurityPage() {
  return (
    <ProductPageTemplate
      title="Security & Privacy"
      breadcrumb="Security"
      status="available"
      headline="Multi-tenant isolation and encrypted credentials by default"
      summary="BizVoxa enforces PostgreSQL Row Level Security, composite same-tenant foreign keys, column-level secret hiding, AES-256-GCM key rotation, timing-safe HMAC webhook verification, and PII-redacted logging."
      disclosure="No unverified SOC2/ISO certification badges are claimed. Security audits and DPDP legal review are gated prior to GA."
      capabilities={[
        { title: 'Database RLS & Key Isolation', detail: 'Every tenant table isolates rows; credential columns are revoked from client roles.' },
        { title: 'AES-256-GCM Envelope Keys', detail: 'Key-versioned encryption with zero-downtime secrets:reencrypt rotation script.' },
        { title: 'Zero Unverified Auto-Pay', detail: 'Signed webhooks + server-side status/amount match for online payments; human verify for offline.' },
      ]}
    />
  );
}
