import type { Metadata } from 'next';
import { ActivationGateClient } from '@/components/bizvoxa/activation-gate-client';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Activate Workspace',
  robots: { index: false, follow: false },
};

export default function ActivateWorkspacePage() {
  return <ActivationGateClient />;
}
