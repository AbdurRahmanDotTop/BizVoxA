'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { AlertTriangle, Building2, Check, Copy, QrCode, Wallet } from 'lucide-react';
import { buildValidatedUpiQrPayload } from '@/lib/payments/payable-summary';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface PaymentMethodDetailsProps {
  provider: PaymentProvider;
  publicConfig: Record<string, unknown>;
  qrSignedUrl?: string | null;
  totalMinor: number | null;
  currency: string;
  formattedAmount: string;
  referenceNote: string;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      aria-label={`Copy ${label}`}
      className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[11px] font-semibold text-foreground hover:bg-muted"
    >
      {copied ? <Check className="h-3 w-3 text-[#006B5C]" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/**
 * Reusable Payment Method Instruction Panel:
 * - `upi_qr`: Generates a REAL dynamic QR code encoding the EXACT payable amount,
 *   currency, VPA, payee, and plan/order reference! Updates automatically whenever
 *   plan, cycle, currency, or amount changes.
 * - `bank_transfer`: Displays ALL configured bank account details dynamically from
 *   Super Admin `public_config` (holder name, bank name, account number, IFSC,
 *   branch, optional UPI ID, and instructions).
 * - `cash`: Displays branch/desk label & instructions.
 */
export function PaymentMethodDetails({
  provider,
  publicConfig,
  qrSignedUrl,
  totalMinor,
  currency,
  formattedAmount,
  referenceNote,
}: PaymentMethodDetailsProps) {
  const vpa = typeof publicConfig.vpa === 'string' ? publicConfig.vpa.trim() : '';
  const payeeName = typeof publicConfig.payeeName === 'string' && publicConfig.payeeName.trim() ? publicConfig.payeeName.trim() : 'BizVoxa';
  const instructions = typeof publicConfig.instructions === 'string' ? publicConfig.instructions.trim() : '';

  const upiValidation =
    provider === 'upi_qr' && totalMinor !== null
      ? buildValidatedUpiQrPayload({ vpa, payeeName, totalMinor, currency, note: referenceNote })
      : null;

  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrGenError, setQrGenError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function renderQr() {
      if (provider !== 'upi_qr' || !upiValidation?.ok || !upiValidation.deepLink) {
        if (!cancelled) {
          setQrDataUrl(null);
          setQrGenError(null);
        }
        return;
      }
      try {
        const dataUrl = await QRCode.toDataURL(upiValidation.deepLink, {
          width: 240,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: { dark: '#101828', light: '#FFFFFF' },
        });
        if (!cancelled) {
          setQrDataUrl(dataUrl);
          setQrGenError(null);
        }
      } catch {
        if (!cancelled) {
          setQrDataUrl(null);
          setQrGenError('Unable to generate QR code image for this payment payload.');
        }
      }
    }
    void renderQr();
    return () => {
      cancelled = true;
    };
  }, [provider, upiValidation?.deepLink, upiValidation?.ok]);

  if (provider === 'upi_qr') {
    return (
      <div className="@container min-w-0 rounded-xl border border-[#006B5C]/30 bg-[#E6F4EE]/45 p-3.5 sm:p-4">
        <div className="grid min-w-0 items-start gap-4 @lg:grid-cols-[minmax(0,1fr)_208px]">
          <div className="min-w-0 space-y-2.5">
            <p className="flex items-start gap-1.5 text-sm font-bold leading-snug text-[#00382E]">
              <QrCode className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />
              <span>Scan &amp; Pay Exact Amount via UPI / VPA</span>
            </p>

            <div className="rounded-lg border border-[#006B5C]/25 bg-card px-3 py-2 text-xs break-words">
              <span className="text-muted-foreground">Exact Payable Amount: </span>
              <strong className="font-mono text-sm text-[#101828] dark:text-foreground">{formattedAmount}</strong>
            </div>

            {vpa ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                <span className="shrink-0 text-muted-foreground">UPI ID / VPA:</span>
                <code className="max-w-full break-all rounded bg-card px-2 py-0.5 font-mono font-bold text-foreground">{vpa}</code>
                <CopyButton value={vpa} label="UPI ID" />
              </div>
            ) : (
              <p className="flex items-center gap-1.5 text-xs font-semibold text-[#5D1807]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Admin has not configured a UPI ID / VPA yet.</span>
              </p>
            )}

            <p className="break-words text-xs text-muted-foreground">
              Payee Name: <strong className="text-foreground">{payeeName}</strong>
            </p>

            {instructions && (
              <p className="break-words rounded-lg bg-card/80 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                {instructions}
              </p>
            )}

            {upiValidation?.ok && upiValidation.deepLink ? (
              <a
                href={upiValidation.deepLink}
                className="mt-1 inline-flex w-full items-center justify-center rounded-lg bg-[#006B5C] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#00584B] sm:w-auto"
              >
                Open UPI App ({formattedAmount})
              </a>
            ) : (
              upiValidation?.error && (
                <p role="alert" className="flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-950 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="break-words">{upiValidation.error}</span>
                </p>
              )
            )}
            {qrGenError && <p role="alert" className="text-xs text-[#BA1A1A]">{qrGenError}</p>}
          </div>

          <div className="mx-auto flex w-full max-w-[220px] min-w-0 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-white p-3 @lg:mx-0">
            {qrDataUrl ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qrDataUrl}
                  alt={`Dynamic UPI QR code for exact amount ${formattedAmount} to ${payeeName}`}
                  className="aspect-square w-full max-w-[180px] rounded object-contain"
                />
                <span className="text-center font-mono text-[11px] font-bold text-[#00473D]">
                  Encoded: {formattedAmount}
                </span>
              </>
            ) : qrSignedUrl ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qrSignedUrl}
                  alt="BizVoxa static UPI QR code"
                  className="aspect-square w-full max-w-[180px] rounded object-contain"
                />
                <span className="text-center text-[10px] text-[#667085]">Static fallback QR — verify exact amount</span>
              </>
            ) : (
              <div className="flex aspect-square w-full max-w-[180px] flex-col items-center justify-center p-2 text-center text-xs text-[#667085]">
                <QrCode className="mb-1.5 h-8 w-8 opacity-40" aria-hidden="true" />
                Dynamic QR awaits valid INR amount &amp; VPA
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (provider === 'bank_transfer') {
    const accountHolder = typeof publicConfig.accountHolder === 'string' ? publicConfig.accountHolder.trim() : '';
    const bankName = typeof publicConfig.bankName === 'string' ? publicConfig.bankName.trim() : '';
    const accountNumber = typeof publicConfig.accountNumber === 'string' ? publicConfig.accountNumber.trim() : '';
    const accountMasked = typeof publicConfig.accountMasked === 'string' ? publicConfig.accountMasked.trim() : '';
    const ifscCode = typeof publicConfig.ifscCode === 'string' ? publicConfig.ifscCode.trim() : (typeof publicConfig.ifscOrSwift === 'string' ? publicConfig.ifscOrSwift.trim() : '');
    const branchName = typeof publicConfig.branchName === 'string' ? publicConfig.branchName.trim() : '';
    const bankUpiId = typeof publicConfig.upiId === 'string' ? publicConfig.upiId.trim() : '';

    const hasCoreDetails = Boolean(accountHolder || bankName || accountNumber || ifscCode || branchName);

    return (
      <div className="space-y-3 rounded-xl border border-[#006B5C]/30 bg-[#E6F4EE]/35 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-bold text-[#00382E]">
            <Building2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            Direct Bank Transfer Details (NEFT / RTGS / IMPS)
          </p>
          <span className="rounded-full bg-card px-2.5 py-0.5 font-mono text-xs font-bold text-foreground">
            Amount: {formattedAmount}
          </span>
        </div>

        {!hasCoreDetails && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-950 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-bold">Full bank account details have not been configured yet.</p>
              <p className="mt-0.5">
                {accountMasked ? `Masked reference on file: ${accountMasked}. ` : ''}
                Super Admin must add Account Holder Name, Bank Name, Account Number, IFSC Code, and Branch Name under Platform Gateways → Direct Bank Transfer.
              </p>
            </div>
          </div>
        )}

        {hasCoreDetails && (
          <dl className="grid gap-2 sm:grid-cols-2">
            {[
              { label: 'Account Holder Name', value: accountHolder, copy: true },
              { label: 'Bank Name', value: bankName, copy: false },
              { label: 'Account Number', value: accountNumber || accountMasked, copy: Boolean(accountNumber) },
              { label: 'IFSC / SWIFT Code', value: ifscCode, copy: Boolean(ifscCode) },
              { label: 'Branch Name', value: branchName, copy: false },
              { label: 'UPI ID (Optional)', value: bankUpiId, copy: Boolean(bankUpiId) },
            ]
              .filter((row) => Boolean(row.value))
              .map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <dt className="text-[11px] text-muted-foreground">{row.label}</dt>
                    <dd className="break-all font-mono font-bold text-foreground">{row.value}</dd>
                  </div>
                  {row.copy && <CopyButton value={row.value} label={row.label} />}
                </div>
              ))}
          </dl>
        )}

        {instructions && (
          <p className="rounded-lg border border-border bg-card/90 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <strong className="text-foreground">Instructions: </strong>
            {instructions}
          </p>
        )}
      </div>
    );
  }

  if (provider === 'cash') {
    const branchLabel = typeof publicConfig.branchLabel === 'string' ? publicConfig.branchLabel.trim() : 'Main Office / Branch';
    return (
      <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-4 text-xs">
        <p className="flex items-center gap-1.5 text-sm font-bold text-foreground">
          <Wallet className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          Cash Payment Instructions ({formattedAmount})
        </p>
        <p className="text-muted-foreground">Location: <strong className="text-foreground">{branchLabel}</strong></p>
        {instructions && <p className="text-muted-foreground">{instructions}</p>}
      </div>
    );
  }

  return null;
}
