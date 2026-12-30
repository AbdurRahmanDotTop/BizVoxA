import type { Metadata } from 'next';
import Link from 'next/link';
import { Breadcrumbs } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Solutions by Industry',
  alternates: { canonical: '/solutions' },
};

const INDUSTRIES = [
  { slug: 'education', name: 'Education & Coaching', desc: 'Lead intake, demo seat holds, batch reminders, and fee payment links.' },
  { slug: 'salons', name: 'Salons & Studios', desc: 'Staff-linked calendars, rooms, deposits, and no-show reminders.' },
  { slug: 'consultants', name: 'Consultants', desc: 'Paid 1:1 bookings, Google Meet links, and follow-up drips.' },
  { slug: 'agencies', name: 'Agencies', desc: 'Multi-client isolated workspaces with role-scoped switching.' },
  { slug: 'ecommerce', name: 'E-commerce & Retail', desc: 'Product updates, order notifications, and post-purchase support.' },
  { slug: 'clinics', name: 'Clinics (Eligibility-gated)', desc: 'Privacy-first appointment flows with consent controls.' },
  { slug: 'real-estate', name: 'Real Estate', desc: 'Lead qualification, site-visit bookings, and agent routing.' },
  { slug: 'hospitality', name: 'Hospitality', desc: 'Table/room bookings, deposits, and guest messaging.' },
  { slug: 'automotive', name: 'Automotive', desc: 'Service slot scheduling, reminders, and invoice collection.' },
  { slug: 'smb', name: 'Local SMBs', desc: 'Shared inbox, quick replies, bookings, and dynamic QR payments.' },
];

export default function SolutionsPage() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Solutions' }]} />
      <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-4xl">
        Solutions by industry
      </h1>
      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {INDUSTRIES.map((i) => (
          <div key={i.slug} className="rounded-xl border border-border bg-card p-5">
            <h2 className="text-base font-bold text-[#101828]">{i.name}</h2>
            <p className="mt-1.5 text-sm leading-6 text-[#475467]">{i.desc}</p>
            <Link href="/book-demo" className="mt-3 inline-block text-xs font-semibold text-[#006B5C] hover:underline">
              Request walkthrough →
            </Link>
          </div>
        ))}
      </div>
    </div>
  );
}
