import { Suspense } from 'react';
import { CommerceConsole } from '@/components/bizvoxa/commerce-console';

export default function CommerceDashboardPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading catalogue &amp; orders...</div>}>
      <CommerceConsole />
    </Suspense>
  );
}
