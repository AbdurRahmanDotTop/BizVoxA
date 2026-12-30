import type { Metadata } from 'next';
import Link from 'next/link';
import { getPublicPricingPayload } from '@/lib/cms/catalog';
import { StatusBadge } from '@/components/bizvoxa/status-badge';
import { Breadcrumbs } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Platform Overview',
  description: 'Explore all 18 BizVoxa service families, industries, analytics, and multi-tenant architecture.',
  alternates: { canonical: '/platform' },
};

export default function PlatformPage() {
  const cms = getPublicPricingPayload();
  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Platform' }]} />
      <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-5xl">
        Complete business operations built around WhatsApp
      </h1>
      <p className="mt-4 max-w-2xl text-base leading-7 text-[#475467]">
        Market, manage, automate, book, sell, collect payments, connect external tools, and measure every conversion inside one isolated workspace.
      </p>
      <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {cms.services.map((s) => (
          <Link key={s.id} href={s.href} className="rounded-xl border border-border bg-card p-5 hover:border-[#008673]/50">
            <StatusBadge status={s.status} />
            <h2 className="mt-3 text-base font-bold text-[#101828]">{s.title}</h2>
            <p className="mt-1.5 text-sm leading-6 text-[#475467]">{s.summary}</p>
            <p className="mt-3 text-xs font-medium text-[#667085]">{s.pricingLabel}</p>
          </Link>
        ))}
      </div>
      <section id="industries" className="mt-16 rounded-2xl border border-border bg-card p-8">
        <h2 className="text-2xl font-bold text-[#101828]">Industries & Solutions</h2>
        <p className="mt-2 text-sm text-[#475467]">
          Education & Coaching · Salons & Studios · Consultants · Agencies · E-commerce & Retail · Real Estate · Automotive · Hospitality · SMBs · Clinics (eligibility & privacy gated).
        </p>
      </section>
    </div>
  );
}
