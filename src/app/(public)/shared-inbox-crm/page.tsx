import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Shared Team Inbox & CRM',
  description: 'Multi-agent inbox with soft reply-locks, smart routing, E.164 contacts, pipelines, deals, and tasks.',
  alternates: { canonical: '/shared-inbox-crm' },
};

export default function SharedInboxCrmPage() {
  return (
    <ProductPageTemplate
      title="Shared Team Inbox & CRM"
      breadcrumb="Shared Inbox & CRM"
      status="available"
      headline="One shared inbox tied directly to your CRM, deals and tasks"
      summary="Coordinate multiple agents across connected WhatsApp numbers with live presence, soft reply-locks, round-robin routing, private internal notes, and instant context on contacts, bookings, orders, and payments."
      disclosure="Strict tenant-level Row Level Security and role-gated CSV exports with formula-injection protection."
      capabilities={[
        { title: 'Smart Routing & Teams', detail: 'Round-robin, least-open-conversations, manual assignment, and workload balancing.' },
        { title: 'Collision Soft-Locks', detail: 'See when a teammate is replying without silently discarding legitimate responses.' },
        { title: 'Human Handover', detail: 'Pause AI and automations with reason logging, then resume when ready.' },
        { title: 'Contacts & E.164 Dedup', detail: 'India-first (+91) and international normalization, dynamic segments, and audited merges.' },
        { title: 'Pipelines, Deals & Tasks', detail: 'Kanban stages, integer-minor-unit deal values, linked bookings, and follow-up reminders.' },
        { title: 'Internal Notes & Quick Replies', detail: 'Keep team collaboration private inside every thread alongside reusable snippets.' },
      ]}
    />
  );
}
