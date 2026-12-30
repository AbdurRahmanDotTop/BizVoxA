import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';

export const metadata: Metadata = {
  title: 'Voice Transcription & Calling',
  alternates: { canonical: '/voice-calling' },
};

export default function VoiceCallingPage() {
  return (
    <ProductPageTemplate
      title="Voice Transcription & Calling"
      breadcrumb="Voice & Calling"
      status="eligibility_gated"
      headline="Voice notes today; WhatsApp Business Calling gated on eligibility"
      summary="Record and exchange Opus voice notes in the shared inbox, transcribe audio with your own consent-gated AI provider key (Beta), and prepare for WhatsApp Business Calling only once Meta API access and country eligibility are verified."
      disclosure="External transcription/voice AI usage is billed separately by your chosen provider. Calling is not promised universally."
      capabilities={[
        { title: 'Opus Voice Notes', detail: 'Built-in browser recording and private tenant-scoped R2/Storage playback.' },
        { title: 'Consent-Gated STT (Beta)', detail: 'Editable AI-generated transcripts with duration and cost caps.' },
        { title: 'Business Calling (Roadmap)', detail: 'Fails closed unless feature flag, Meta permission, country eligibility, and user consent all pass.' },
      ]}
    />
  );
}
