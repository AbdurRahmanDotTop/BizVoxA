import type { Metadata } from 'next';
import { LegalPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
  return (
    <LegalPageTemplate
      title="Privacy Policy"
      sections={[
        {
          heading: '1. Data We Process',
          body: 'BizVoxa processes account details, workspace settings, customer contact records, conversation histories, booking details, and redacted operational telemetry strictly to operate the service on behalf of each tenant.',
        },
        {
          heading: '2. Credentials & Encryption',
          body: 'Customer-supplied Meta WhatsApp tokens, AI provider keys, OAuth tokens, and payment gateway credentials are encrypted at rest with AES-256-GCM and key versioning. BizVoxa does not store card PAN, CVV, or UPI PIN values.',
        },
        {
          heading: '3. DPDP Act 2023 Consent & Rights',
          body: 'Users and data principals may withdraw consent, request access/export, correction, or erasure subject to statutory financial and audit retention obligations. Marketing WhatsApp opt-outs (e.g., STOP) take effect immediately within the tenant.',
        },
        {
          heading: '4. AI Processing & No Shared Training',
          body: 'AI features execute only with customer-selected providers using customer-supplied keys. Tenant conversations and knowledge bases are never used by BizVoxa to train shared AI models.',
        },
      ]}
    />
  );
}
