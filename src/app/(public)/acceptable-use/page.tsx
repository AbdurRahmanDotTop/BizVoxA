import type { Metadata } from 'next';
import { LegalPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Acceptable Use & WhatsApp Messaging Policy',
  alternates: { canonical: '/acceptable-use' },
};

export default function AcceptableUsePage() {
  return (
    <LegalPageTemplate
      title="Acceptable Use & WhatsApp Messaging Policy"
      sections={[
        {
          heading: '1. Official APIs Only',
          body: 'You must use only official Meta WhatsApp Business Platform / Cloud API connections. Unofficial WhatsApp Web sessions, reverse-engineered clients, or scraping automation are strictly prohibited.',
        },
        {
          heading: '2. Consent, Opt-Out & Templates',
          body: 'Outbound marketing and business-initiated messages require valid recipient opt-in evidence and Meta-approved templates outside the 24-hour customer-service window. Suppression and STOP requests must be honored immediately.',
        },
        {
          heading: '3. Prohibited Activity',
          body: 'Deceptive claims, spam blasts, SSRF/exploitation attempts, unauthorized cross-tenant access probes, or fraudulent payment confirmation claims may result in immediate workspace suspension.',
        },
      ]}
    />
  );
}
