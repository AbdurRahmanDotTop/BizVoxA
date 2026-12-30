import type { Metadata } from 'next';
import { getPublicPricingPayload } from '@/lib/cms/catalog';
import { FaqAccordion } from '@/components/bizvoxa/faq-accordion';
import { Breadcrumbs } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'FAQ',
  alternates: { canonical: '/faq' },
};

export default function FaqPage() {
  const cms = getPublicPricingPayload();
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'FAQ' }]} />
      <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-4xl">
        Frequently asked questions
      </h1>
      <div className="mt-8">
        <FaqAccordion items={cms.faqs} />
      </div>
    </div>
  );
}
