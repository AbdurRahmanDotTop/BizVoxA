import { Suspense } from 'react';
import { PaymentsConsole } from '@/components/bizvoxa/payments-console';

export default function PaymentsDashboardPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading payments...</div>}>
      <PaymentsConsole />
    </Suspense>
  );
}
