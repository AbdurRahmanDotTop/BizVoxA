import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Drip Campaigns & Journeys',
  alternates: { canonical: '/drip-campaigns' },
};

export default function DripCampaignsPage() {
  return (
    <ProductPageTemplate
      title="Drip Campaigns"
      breadcrumb="Drip Campaigns"
      status="beta"
      headline="Timezone-safe follow-up sequences that respect customer boundaries"
      summary="Automate multi-step nurturing with quiet hours, daily frequency caps, approved templates outside the 24-hour window, and automatic exits on reply, human handover, or opt-out."
      disclosure="Meta template messaging charges apply separately."
      capabilities={[
        { title: 'Overnight Quiet Hours', detail: 'Defers sends cleanly in tenant local timezone (e.g., Asia/Kolkata).' },
        { title: 'Instant Opt-Out Exits', detail: 'STOP / unsubscribe immediately terminates active enrollments.' },
        { title: 'Frequency Caps', detail: 'Prevents over-messaging with per-contact daily send ceilings.' },
      ]}
    />
  );
}
