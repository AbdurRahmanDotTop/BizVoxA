import type { Metadata } from 'next';
import { BIZVOXA_BUSINESS } from '@/lib/cms/catalog';
import { Breadcrumbs } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'About',
  description: 'About BizVoxa — India-first multi-tenant WhatsApp Business, CRM, AI, Booking & Payments platform.',
  alternates: { canonical: '/about' },
};

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'About' }]} />
      <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-4xl">
        About BizVoxa
      </h1>
      <div className="mt-6 space-y-5 rounded-xl border border-border bg-card p-6 text-sm leading-7 text-[#475467] sm:p-8">
        <p>
          BizVoxa is built to give growing businesses one honest, multi-tenant operating workspace connecting official Meta WhatsApp Business Platform messaging, CRM, visual automation, bring-your-own AI agents, appointment &amp; seat booking, and tenant-owned payment collection.
        </p>
        <p>
          We follow a strict transparency standard: no unofficial WhatsApp Web scraping, no fabricated partner badges or testimonials, no hidden third-party markups, and clear separation between your BizVoxa subscription and Meta, AI, or payment-gateway charges.
        </p>
        <div className="border-t border-border pt-4">
          <h2 className="font-bold text-[#101828]">Registered Contact Details</h2>
          <p className="mt-1">
            Email: <a href={`mailto:${BIZVOXA_BUSINESS.supportEmail}`} className="font-semibold text-[#008673] underline">{BIZVOXA_BUSINESS.supportEmail}</a>
          </p>
          <p>
            Phone / WhatsApp:{' '}
            <a href="tel:+917542908913" className="hover:underline">{BIZVOXA_BUSINESS.phones[0]}</a>,{' '}
            <a href="tel:+917320085578" className="hover:underline">{BIZVOXA_BUSINESS.phones[1]}</a>
          </p>
          <p>Address: {BIZVOXA_BUSINESS.address}</p>
        </div>
      </div>
    </div>
  );
}
