'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileDown,
  Loader2,
  RefreshCw,
} from 'lucide-react';

interface ResultPayload {
  scope: 'platform' | 'tenant';
  intentId: string;
  reference: string;
  provider?: string;
  amountMinor: number;
  currency: string;
  status: string;
  isActivation?: boolean;
  retryPath: string;
  receiptPath: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export function PaymentResultClient({ token }: { token: string }) {
  const [data, setData] = useState<ResultPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetch(`/api/public/payments/result/${encodeURIComponent(token)}`, { cache: 'no-store' });
      const body = (await res.json().catch(() => ({}))) as ResultPayload & { error?: string };
      if (!res.ok) {
        setError(body.error ?? 'Could not verify payment status.');
        return;
      }
      setData(body);
      setError(null);
    } catch {
      setError('Network error while checking payment status. Please retry.');
    } finally {
      setChecking(false);
    }
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      await check();
      if (cancelled) return;
    }
    void init();
    return () => { cancelled = true; };
  }, [check]);

  const isPaid = data?.status === 'paid' || data?.status === 'offline_verified';
  const isFailed = data?.status === 'failed' || data?.status === 'cancelled' || data?.status === 'expired';
  const amountLabel = data ? `${data.currency} ${(data.amountMinor / 100).toFixed(2)}` : '';

  return (
    <div className="rounded-2xl border border-border bg-card p-8 text-center shadow-sm">
      {checking && !data ? (
        <Loader2 className="mx-auto h-10 w-10 animate-spin text-[#006B5C]" aria-hidden="true" />
      ) : isPaid ? (
        <CheckCircle2 className="mx-auto h-10 w-10 text-[#006B5C]" aria-hidden="true" />
      ) : isFailed ? (
        <AlertTriangle className="mx-auto h-10 w-10 text-[#BA1A1A]" aria-hidden="true" />
      ) : (
        <Clock className="mx-auto h-10 w-10 text-amber-600" aria-hidden="true" />
      )}

      <h1 className="mt-4 text-2xl font-extrabold text-[#101828] dark:text-foreground">
        {checking && !data
          ? 'Verifying payment with gateway...'
          : isPaid
            ? 'Payment Verified!'
            : isFailed
              ? `Payment ${data?.status ?? 'Incomplete'}`
              : 'Payment Processing'}
      </h1>

      {error ? (
        <p role="alert" className="mt-3 rounded-lg bg-[#FFEDE9] p-3 text-sm text-[#5D1807]">
          {error}
        </p>
      ) : (
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {isPaid
            ? `Your ${amountLabel} payment (Ref: ${data?.reference}) was verified server-side.`
            : isFailed
              ? data?.errorMessage ?? 'The transaction was not completed. No charges were applied to unlock features.'
              : `Reference ${data?.reference ?? token.slice(0, 12)}. Payments are confirmed strictly via verified gateway signature and server-side status check — never from browser redirects alone.`}
        </p>
      )}

      {data && (
        <dl className="mx-auto mt-6 grid max-w-sm grid-cols-2 gap-2 rounded-xl border border-border bg-background p-4 text-left text-xs">
          <dt className="text-muted-foreground">Reference</dt>
          <dd className="text-right font-mono font-bold">{data.reference}</dd>
          <dt className="text-muted-foreground">Amount</dt>
          <dd className="text-right font-mono font-bold">{amountLabel}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd className="text-right font-mono font-bold uppercase">{data.status}</dd>
          {data.provider && (
            <>
              <dt className="text-muted-foreground">Gateway</dt>
              <dd className="text-right font-mono">{data.provider}</dd>
            </>
          )}
        </dl>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          disabled={checking}
          onClick={() => void check()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
          {checking ? 'Checking...' : 'Check Status'}
        </button>

        {data?.receiptPath && (
          <a
            href={data.receiptPath}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold text-[#006B5C] hover:bg-muted"
          >
            <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
            Download Receipt
          </a>
        )}

        {isPaid ? (
          <Link
            href={data?.isActivation ? '/dashboard' : (data?.retryPath ?? '/dashboard')}
            className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B]"
          >
            Continue to BizVoxa →
          </Link>
        ) : (
          <Link
            href={data?.retryPath ?? '/onboarding/activate'}
            className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B]"
          >
            {isFailed ? 'Retry Payment' : 'Return to Billing'}
          </Link>
        )}
      </div>
    </div>
  );
}
