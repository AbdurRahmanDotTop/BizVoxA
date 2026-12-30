import type { Metadata } from 'next';
import { Mail, MapPin, Phone } from 'lucide-react';
import { BIZVOXA_BUSINESS } from '@/lib/cms/catalog';
import { Breadcrumbs } from '@/components/bizvoxa/templates';
import { ContactForm } from '@/components/bizvoxa/public-forms';

export const metadata: Metadata = {
  title: 'Contact',
  description: 'Contact BizVoxa support and sales.',
  alternates: { canonical: '/contact' },
};

export default function ContactPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Contact' }]} />
      <div className="grid gap-10 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-4xl">
            Contact BizVoxa
          </h1>
          <p className="mt-3 text-sm leading-6 text-[#475467]">
            Questions about official WhatsApp Cloud API onboarding, plan quotas, bookings, or tenant-owned payment gateways? Reach out directly.
          </p>
          <address className="mt-8 space-y-4 text-sm not-italic text-[#182230]">
            <p className="flex items-center gap-3">
              <Mail className="h-5 w-5 text-[#008673]" aria-hidden="true" />
              <a href={`mailto:${BIZVOXA_BUSINESS.supportEmail}`} className="font-semibold hover:text-[#008673] hover:underline">
                {BIZVOXA_BUSINESS.supportEmail}
              </a>
            </p>
            <p className="flex items-center gap-3">
              <Phone className="h-5 w-5 text-[#008673]" aria-hidden="true" />
              <span>
                <a href="tel:+917542908913" className="hover:underline">{BIZVOXA_BUSINESS.phones[0]}</a>
                {' · '}
                <a href="tel:+917320085578" className="hover:underline">{BIZVOXA_BUSINESS.phones[1]}</a>
              </span>
            </p>
            <p className="flex items-start gap-3">
              <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-[#008673]" aria-hidden="true" />
              <span>{BIZVOXA_BUSINESS.address}</span>
            </p>
          </address>
        </div>
        <div className="lg:col-span-7">
          <ContactForm />
        </div>
      </div>
    </div>
  );
}
