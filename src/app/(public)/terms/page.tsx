import type { Metadata } from 'next';
import { LegalPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Terms of Service',
  alternates: { canonical: '/terms' },
};

export default function TermsPage() {
  return (
    <LegalPageTemplate
      title="Terms of Service"
      sections={[
        {
          heading: '1. Platform Role & Third-Party Accounts',
          body: 'BizVoxa provides multi-tenant SaaS software. Customers maintain their own agreements and pay pass-through usage charges directly to Meta (WhatsApp messaging), AI model providers, and payment gateways.',
        },
        {
          heading: '2. Subscriptions & Quotas',
          body: 'Plans and usage quotas are published via the BizVoxa CMS upon owner approval. Free tiers of underlying infrastructure do not carry SLA guarantees. Past-due accounts enter a configurable grace period before outbound suspension.',
        },
        {
          heading: '3. Customer Payment Settlement',
          body: 'Online customer payments settle directly to each business’s own connected merchant account. BizVoxa does not act as a payment aggregator, wallet, or escrow service.',
        },
      ]}
    />
  );
}
