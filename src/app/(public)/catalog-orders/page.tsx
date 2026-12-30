import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Product Catalogue & Orders',
  alternates: { canonical: '/catalog-orders' },
};

export default function CatalogOrdersPage() {
  return (
    <ProductPageTemplate
      title="Product Catalogue & Orders"
      breadcrumb="Catalogue & Orders"
      status="roadmap"
      headline="From product discovery to verified payment and order updates"
      summary="Showcase SKUs and variants, reserve tracked inventory atomically, recompute order totals strictly on the server, and send approved WhatsApp status notifications."
      disclosure="Planned module; basic schema, stock reservation, and price-change protection APIs are scaffolded."
      capabilities={[
        { title: 'SKU & Variant Management', detail: 'Tenant-unique SKUs with integer-minor-unit pricing and stock checks.' },
        { title: 'Server Price Revalidation', detail: 'Flags stale or spoofed cart prices for re-confirmation before charging.' },
        { title: 'Meta Commerce Sync', detail: 'Asynchronous catalogue sync queued via outbox_jobs.' },
      ]}
    />
  );
}
