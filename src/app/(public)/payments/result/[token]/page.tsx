import { Breadcrumbs } from '@/components/bizvoxa/templates';
import { PaymentResultClient } from '@/components/bizvoxa/payment-result-client';

export default async function PaymentResultPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return (
    <div className="mx-auto max-w-xl px-4 py-16 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Payment status' }]} />
      <PaymentResultClient token={token} />
    </div>
  );
}
