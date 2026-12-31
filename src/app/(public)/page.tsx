import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, Layers, ShieldCheck, Zap } from 'lucide-react';
import { BIZVOXA_BUSINESS } from '@/lib/cms/catalog';
import { getLivePublicPricingPayload } from '@/lib/cms/live-pricing';
import { CURRENCY_COOKIE_NAME } from '@/lib/currency/global';
import { StatusBadge } from '@/components/bizvoxa/status-badge';
import { BookingQrPreview } from '@/components/bizvoxa/booking-qr-preview';
import { PricingSection } from '@/components/bizvoxa/pricing-section';
import { FaqAccordion } from '@/components/bizvoxa/faq-accordion';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'BizVoxa — Turn every WhatsApp conversation into a managed business journey',
  description:
    'Official WhatsApp Business API, marketing broadcasts, shared team inbox, CRM, visual automation, BYOK AI agents, seat/resource booking, and payment links/QR.',
  alternates: { canonical: '/' },
};

export default async function HomePage() {
  const cookieStore = await cookies();
  const cms = await getLivePublicPricingPayload(cookieStore.get(CURRENCY_COOKIE_NAME)?.value);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: BIZVOXA_BUSINESS.brand,
    email: BIZVOXA_BUSINESS.supportEmail,
    telephone: BIZVOXA_BUSINESS.phones[0],
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Titwala, Kalyan',
      addressLocality: 'Mumbai',
      addressRegion: 'Maharashtra',
      postalCode: '421605',
      addressCountry: 'IN',
    },
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* Hero */}
      <section className="mx-auto max-w-7xl px-4 pt-14 pb-16 sm:px-6 lg:px-8 lg:pt-20">
        <div className="grid items-center gap-12 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <span className="inline-flex items-center gap-2 rounded-full border border-[#008673]/25 bg-[#E6F4EE] px-3 py-1 text-xs font-semibold text-[#005144]">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Official Meta WhatsApp Business Platform API
            </span>
            <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-[#101828] sm:text-5xl sm:leading-[1.12]">
              One platform to market, manage, automate,{' '}
              <span className="bizvoxa-gradient-text">book and get paid</span>.
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-[#475467] sm:text-lg">
              Turn every customer conversation into a managed journey — from official WhatsApp broadcasts and shared team inbox to AI agents, seat-level bookings, and tenant-owned payment links &amp; dynamic QR codes.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link
                href="/signup"
                className="inline-flex items-center gap-2 rounded-lg bg-[#006B5C] px-5 py-3 text-sm font-semibold text-white hover:bg-[#00584B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
              >
                Get Started
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link
                href="/book-demo"
                className="inline-flex items-center rounded-lg border border-border bg-card px-5 py-3 text-sm font-semibold text-[#101828] hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
              >
                Book a Demo
              </Link>
            </div>
            <p className="mt-4 text-xs text-[#667085]">
              Customer-owned WABA, AI API keys, and payment merchant accounts. Meta messaging, AI usage, and gateway fees are billed separately by each provider.
            </p>
          </div>

          <div className="lg:col-span-6">
            <BookingQrPreview />
          </div>
        </div>
      </section>

      {/* Truthful Platform Principles Band */}
      <section className="border-y border-border bg-card py-8">
        <div className="mx-auto grid max-w-7xl gap-6 px-4 sm:grid-cols-3 sm:px-6 lg:px-8">
          {[
            { icon: ShieldCheck, title: 'Tenant-isolated by design', desc: 'PostgreSQL RLS, composite same-tenant foreign keys, and encrypted BYOK secrets.' },
            { icon: Layers, title: 'Your accounts, your control', desc: 'Bring your own WABA, payment merchant account, and Gemini/OpenAI/Anthropic key.' },
            { icon: Zap, title: 'No hidden pass-through markups', desc: 'Subscription plans stay clearly separated from Meta, AI, and gateway charges.' },
          ].map((item) => (
            <div key={item.title} className="flex items-start gap-3">
              <item.icon className="mt-0.5 h-5 w-5 shrink-0 text-[#008673]" aria-hidden="true" />
              <div>
                <p className="text-sm font-bold text-[#101828]">{item.title}</p>
                <p className="mt-0.5 text-xs leading-5 text-[#475467]">{item.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Mandatory All 18 Service Families Overview */}
      <section id="services" className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-bold tracking-wider text-[#006B5C] uppercase">
            Complete Business Solution Platform
          </p>
          <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-[#101828] sm:text-4xl">
            All 18 service families in one workspace
          </h2>
          <p className="mt-3 text-sm leading-6 text-[#475467] sm:text-base">
            Every badge reflects real build status driven from our CMS — never fabricated partner claims or promised unavailable features.
          </p>
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {cms.services.map((svc) => (
            <Link
              key={svc.id}
              href={svc.href}
              className="group flex flex-col rounded-xl border border-border bg-card p-5 transition hover:border-[#008673]/50 focus-visible:outline-2 focus-visible:outline-[#008673]"
            >
              <div className="flex items-center justify-between gap-2">
                <StatusBadge status={svc.status} />
                <span className="text-[11px] font-medium text-[#667085]">{svc.pricingLabel}</span>
              </div>
              <h3 className="mt-3 text-base font-bold text-[#101828] group-hover:text-[#008673]">
                {svc.title}
              </h3>
              <p className="mt-1.5 flex-1 text-sm leading-6 text-[#475467]">{svc.summary}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Honest Operational Focus (No fake testimonials) */}
      <section className="border-y border-border bg-card py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <h2 className="text-2xl font-extrabold tracking-tight text-[#101828] sm:text-3xl">
            Built for teams that run real operations on WhatsApp
          </h2>
          <p className="mt-2 max-w-2xl text-sm text-[#475467]">
            Case studies and customer quotes will appear here only with verified customer permission.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { name: 'Education & Coaching', desc: 'Capture CTWA leads, book demo seats, and send fee links & reminders.' },
              { name: 'Salons & Studios', desc: 'Staff-linked time slots, rooms, deposits, and no-show reduction.' },
              { name: 'Consultants & Agencies', desc: 'Isolated client workspaces, calendar sync, and verified advance payments.' },
              { name: 'Clinics (Eligibility-gated)', desc: 'Consent-first appointment workflows with strict privacy controls.' },
            ].map((ind) => (
              <div key={ind.name} className="rounded-xl border border-border bg-[#F7F9FC] p-5">
                <CheckCircle2 className="h-4 w-4 text-[#008673]" aria-hidden="true" />
                <h3 className="mt-2.5 text-sm font-bold text-[#101828]">{ind.name}</h3>
                <p className="mt-1 text-xs leading-5 text-[#475467]">{ind.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Mandatory Pricing Section */}
      <section id="pricing" className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="mb-10 max-w-2xl">
          <p className="text-xs font-bold tracking-wider text-[#006B5C] uppercase">
            Transparent Pricing Structure
          </p>
          <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-[#101828] sm:text-4xl">
            Clear plans with separate third-party fees
          </h2>
        </div>
        <PricingSection
          plans={cms.plans}
          addons={cms.addons}
          passThroughDisclosures={cms.passThroughDisclosures}
          comparisonRows={cms.comparisonRows}
          showFullComparison
          hasLivePricing={cms.hasLivePricing}
        />
      </section>

      {/* All 16 FAQs */}
      <section id="faq" className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
        <h2 className="text-center text-2xl font-extrabold tracking-tight text-[#101828] sm:text-3xl">
          Frequently asked questions
        </h2>
        <div className="mt-8">
          <FaqAccordion items={cms.faqs} />
        </div>
      </section>

      {/* Final CTA */}
      <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8">
        <div className="rounded-2xl bg-[#0B1220] px-6 py-12 text-center text-[#F5F8FC] sm:px-12">
          <h2 className="text-2xl font-extrabold tracking-tight sm:text-4xl">
            Ready to connect your WhatsApp workflow?
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-[#A7B2C2] sm:text-base">
            Create your isolated workspace or schedule a walkthrough of bookings, dynamic QR payments, CRM, and automation.
          </p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Link href="/signup" className="rounded-lg bg-[#00BFA6] px-6 py-3 text-sm font-bold text-[#00201A] hover:opacity-95">
              Get Started
            </Link>
            <Link href="/book-demo" className="rounded-lg border border-[#263449] bg-[#121D2D] px-6 py-3 text-sm font-semibold text-[#F5F8FC] hover:bg-[#18263A]">
              Book a Demo
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
