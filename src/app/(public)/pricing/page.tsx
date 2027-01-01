import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getLivePublicPricingPayload } from '@/lib/cms/live-pricing';
import { CURRENCY_COOKIE_NAME } from '@/lib/currency/global';
import { PricingSection } from '@/components/bizvoxa/pricing-section';
import { WhatsAppPricingExplorer } from '@/components/bizvoxa/whatsapp-pricing-explorer';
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

  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Pricing' }]} />
      <div className="mb-10 max-w-3xl">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-5xl">
          {cms.pageContent.heroTitle}
        </h1>
        <p className="mt-4 text-base leading-7 text-[#475467]">
          {cms.pageContent.heroSubtitle}
        </p>
      </div>
      <PricingSection
        plans={cms.plans}
        addons={cms.addons}
        passThroughDisclosures={cms.passThroughDisclosures}
        comparisonRows={cms.comparisonRows}
        pageContent={cms.pageContent}
        showFullComparison
        hasLivePricing={cms.hasLivePricing}
      />
      <WhatsAppPricingExplorer initialData={cms.metaWhatsAppPricing} />
      {cms.metaWhatsAppFaqs.length > 0 && (
        <section className="mx-auto mt-16 max-w-4xl" id="whatsapp-api-faq">
          <h2 className="text-2xl font-bold text-[#101828]">
            WhatsApp Business API Pricing &amp; Billing FAQ
          </h2>
          <p className="mt-2 text-sm text-[#475467]">
            Comprehensive answers on Meta’s per-message rates, categories, free allowances, volume tiers,
            billing currencies, taxes, BSP markups, and India INR billing rules.
          </p>
          <div className="mt-5">
            <FaqAccordion items={cms.metaWhatsAppFaqs} />
          </div>
        </section>
      )}
      {cms.pricingFaqs.length > 0 && (
        <section className="mx-auto mt-14 max-w-4xl">
          <h2 className="text-2xl font-bold text-[#101828]">{cms.pageContent.faqSectionTitle}</h2>
          <div className="mt-5">
            <FaqAccordion items={cms.pricingFaqs} />
          </div>
        </section>
      )}
    </div>
  );
}
