import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Chatbot Builder & Visual Automation',
  description: 'Versioned React Flow workflow builder with safe declarative logic, durable waits, simulator, and redacted step traces.',
  alternates: { canonical: '/automation-chatbots' },
};

export default function AutomationChatbotsPage() {
  return (
    <ProductPageTemplate
      title="Chatbot & Visual Automation"
      breadcrumb="Automation & Chatbots"
      status="available"
      headline="Deterministic visual workflows without arbitrary code risks"
      summary="Design branching chatbots and backend automations on a React Flow canvas with draft vs immutable published versions, loop protection, durable wait steps, dry-run simulation, and secret-redacted execution logs."
      disclosure="Zero arbitrary server-side JS eval nodes. External HTTP/webhook nodes enforce DNS-pinned SSRF protection."
      capabilities={[
        { title: '12 Trigger & Action Families', detail: 'Inbound message, keyword, tags, CRM, inbox, AI, booking, payment, commerce, HTTP, and utility nodes.' },
        { title: 'Draft vs Published Versions', detail: 'In-flight runs remain pinned to the version they started on so edits never corrupt active journeys.' },
        { title: 'Loop & Cycle Guards', detail: 'Static graph validation plus runtime step limits and bot-echo suppression.' },
        { title: 'Durable Wait Steps', detail: 'Persisted resume_at timestamps drained reliably via worker/cron — never fragile timers.' },
        { title: 'Dry-Run Simulator', detail: 'Test flows against sample messages with zero live WhatsApp sends.' },
        { title: 'Redacted Step Traces', detail: 'Inspect node input/output summaries and timing with tokens automatically masked.' },
      ]}
    />
  );
}
