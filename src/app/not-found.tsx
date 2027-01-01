import type { Metadata } from 'next';
import { BrandedErrorView } from '@/components/bizvoxa/branded-error-view';

export const metadata: Metadata = {
  title: '404 — Page Not Found',
  description: 'The BizVoxa page you requested could not be found.',
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return <BrandedErrorView code={404} />;
}
