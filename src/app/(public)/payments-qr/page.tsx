import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Payments, Dynamic QR & Offline Verification',
  description: 'Connect your own Razorpay, Cashfree, or PayU merchant account to send links and expiring dynamic QR codes on WhatsApp.',
  alternates: { canonical: '/payments-qr' },
};

export default function PaymentsQrPage() {
  return (
    <ProductPageTemplate
      title="Payments, Links & Dynamic QR"
      breadcrumb="Payments & QR"
      status="beta"
      headline="Collect payments directly into your merchant account via links and QR"
      summary="Generate gateway payment links and transaction-specific dynamic QR images delivered straight inside WhatsApp — always paired with a clickable link fallback for single-device users and verified server-side via signed webhooks."
      disclosure="BizVoxa does not hold or pool customer funds. Gateway fees apply under your merchant agreement. Offline screenshots never auto-approve."
      capabilities={[
        { title: 'Tenant-Owned Gateways', detail: 'Razorpay and Cashfree adapters first; PayU validated behind the same adapter contract.' },
        { title: 'Dynamic QR + Link Fallback', detail: 'Send expiring transaction QR images alongside Pay Now links for same-phone checkout.' },
        { title: 'Verified Webhook Pipeline', detail: 'Raw-body signature verification plus server-side status, amount, and currency confirmation.' },
        { title: 'Offline Payment Ledger', detail: 'Cash, bank transfer, and direct UPI claims wait for authorized human approval with audit logs.' },
        { title: 'Deposits & Refunds', detail: 'Track full, partial, or deposit balances with audited gateway refunds and reconciliation.' },
        { title: 'GST-Ready Invoices', detail: 'Immutable sequential FY PDFs with configurable GSTIN, HSN/SAC, CGST/SGST/IGST, and credit notes.' },
      ]}
    />
  );
}
