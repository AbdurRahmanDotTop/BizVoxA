import type { Metadata } from 'next';
import { Breadcrumbs } from '@/components/bizvoxa/templates';
import { BookDemoForm } from '@/components/bizvoxa/public-forms';

export const metadata: Metadata = {
  title: 'Book a Demo',
  description: 'Schedule a walkthrough of BizVoxa WhatsApp CRM, AI automation, seat booking, and payment links/QR.',
  alternates: { canonical: '/book-demo' },
};

export default function BookDemoPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Book a Demo' }]} />
      <h1 className="text-3xl font-extrabold tracking-tight text-[#101828] sm:text-4xl">
        Book a BizVoxa demo
      </h1>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-[#475467]">
        Choose a preferred date, time slot, and timezone below. Once the live booking engine is attached to production, this page switches directly to real-time slot holds.
      </p>
      <div className="mt-8">
        <BookDemoForm />
      </div>
    </div>
  );
}
