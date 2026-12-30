import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'WhatsApp Marketing & Broadcasts',
  description: 'Queue-backed broadcasts, audience segments, approved templates, drip journeys, and transparent delivery reports.',
  alternates: { canonical: '/whatsapp-marketing' },
};

export default function WhatsAppMarketingPage() {
  return (
    <ProductPageTemplate
      title="WhatsApp Marketing & Broadcasts"
      breadcrumb="Marketing & Broadcasts"
      status="available"
      headline="Reliable campaigns with opt-in hygiene and queue pacing"
      summary="Launch scheduled template broadcasts to opted-in segments with variable mapping, rate pacing, pause/cancel controls, and honest Meta delivery funnels separating accepted, delivered, read, and failed events."
      disclosure="Approved templates required outside the 24-hour customer-service window. Meta fees billed separately."
      capabilities={[
        { title: 'Opt-in & STOP Suppression', detail: 'Every recipient is checked against consent evidence and global suppression immediately before send.' },
        { title: 'Transactional Outbox & Queues', detail: 'Idempotent background dispatch prevents duplicate sends and keeps live inbox replies fast.' },
        { title: 'Pause, Resume & Cancel', detail: 'Halt unsent recipients cleanly with immediate campaign kill-switch support.' },
        { title: 'Templates & Carousels', detail: 'Preview variables, fallback values, media headers, and CTA buttons before launch.' },
        { title: 'Drip Campaigns (Beta)', detail: 'Timezone-safe nurture sequences with quiet hours, frequency caps, and goal exits.' },
        { title: 'Transparent Attribution', detail: 'Optional redirect click tracking disclosed in privacy policy — no hidden cloaking.' },
      ]}
    />
  );
}
