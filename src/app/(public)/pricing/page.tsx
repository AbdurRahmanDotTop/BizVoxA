import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getLivePublicPricingPayload } from '@/lib/cms/live-pricing';
import { CURRENCY_COOKIE_NAME } from '@/lib/currency/global';
import { PricingSection } from '@/components/bizvoxa/pricing-section';
import { FaqAccordion } from '@/components/bizvoxa/faq-accordion';
import { Breadcrumbs } from '@/components/bizvoxa/templates';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Pricing',
  description:
    'Starter, Growth, Business, Agency and Enterprise workspace plans with transparent multi-currency rates and separate third-party pass-through disclosures.',
  alternates: { canonical: '/pricing' },
};

export default async function PricingPage() {
  const cookieStore = await cookies();
  const cms = await getLivePublicPricingPayload(cookieStore.get(CURRENCY_COOKIE_NAME)?.value);
  const pricingFaqs = cms.faqs.filter((f) =>
    ['meta-charges', 'byok-ai', 'payment-settlement', 'pricing-pending', 'free-tier-honesty'].includes(f.id)
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Pricing' }]} />
      <div className="mb-10 max-w-3xl">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-5xl">
          Transparent workspace plans with separate pass-through fees
        </h1>
        <p className="mt-4 text-base leading-7 text-[#475467]">
          Compare all five tiers below. Rates are managed live from the BizVoxa Super Admin Console; third-party Meta, AI, and payment-gateway charges are billed separately.
        </p>
      </div>
      <PricingSection
        plans={cms.plans}
        addons={cms.addons}
        passThroughDisclosures={cms.passThroughDisclosures}
        comparisonRows={cms.comparisonRows}
        showFullComparison
        hasLivePricing={cms.hasLivePricing}
      />
      <section className="mx-auto mt-16 max-w-4xl">
        <h2 className="text-2xl font-bold text-[#101828]">Pricing FAQ</h2>
        <div className="mt-5">
          <FaqAccordion items={pricingFaqs} />
        </div>
      </section>
    </div>
  );
}
