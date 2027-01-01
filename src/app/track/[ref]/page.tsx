import type { Metadata } from 'next';
import { PublicTrackClient } from '@/components/bizvoxa/public-track-client';

export const metadata: Metadata = {
  title: 'Track Order or Booking — BizVoxa',
  robots: { index: false, follow: false },
};

export default async function PublicTrackPage({
  params,
}: {
  params: Promise<{ ref: string }>;
}) {
  const { ref } = await params;
  return <PublicTrackClient refCode={ref} />;
}
