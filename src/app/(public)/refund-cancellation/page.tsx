import type { Metadata } from 'next';
import { LegalPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Refund & Cancellation Policy',
  alternates: { canonical: '/refund-cancellation' },
};

export default function RefundCancellationPage() {
  return (
    <LegalPageTemplate
      title="Refund & Cancellation Policy"
      sections={[
        {
          heading: '1. Platform Subscriptions',
          body: 'Businesses may cancel BizVoxa subscriptions according to their billing cycle terms. Final refund eligibility periods and pro-rata rules are subject to counsel-approved commercial terms before launch.',
        },
        {
          heading: '2. Third-Party Usage Fees',
          body: 'Meta WhatsApp messaging fees, AI provider inference bills, and payment-gateway transaction fees are charged directly by those providers and are governed exclusively by their refund policies.',
        },
        {
          heading: '3. End-Customer Bookings & Orders',
          body: 'Refunds for appointments, seats, or product orders collected through a tenant’s payment gateway are processed by that business through its connected merchant account and policies.',
        },
      ]}
    />
  );
}
