import { ShieldCheck } from 'lucide-react';
import { Breadcrumbs } from '@/components/bizvoxa/templates';

export default async function PaymentResultPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return (
    <div className="mx-auto max-w-xl px-4 py-16 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Payment status' }]} />
      <div className="rounded-xl border border-border bg-card p-8 text-center">
        <ShieldCheck className="mx-auto h-10 w-10 text-[#006B5C]" aria-hidden="true" />
        <h1 className="mt-4 text-2xl font-extrabold text-[#101828]">
          Checking verified payment status
        </h1>
        <p className="mt-2 text-sm leading-6 text-[#475467]">
          Reference <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{token.slice(0, 12)}</code>.
          Online payments are confirmed strictly after a verified gateway webhook signature and server-side status check — never from a browser redirect alone.
        </p>
      </div>
    </div>
  );
}
