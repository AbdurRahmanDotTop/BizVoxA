'use client';

import { useCallback, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, X, XCircle } from 'lucide-react';

export type AdminFeedbackTone = 'loading' | 'ok' | 'err' | 'warn';

export interface AdminFeedback {
  tone: AdminFeedbackTone;
  text: string;
}

export function AdminFeedbackBanner({
  feedback,
  onDismiss,
}: {
  feedback: AdminFeedback | null;
  onDismiss?: () => void;
}) {
  if (!feedback) return null;

  const isErr = feedback.tone === 'err';
  const isOk = feedback.tone === 'ok';
  const isWarn = feedback.tone === 'warn';

  const cls = isOk
    ? 'border-[#006B5C]/40 bg-[#E6F4EE] text-[#00382E] dark:border-[#009F88]/40 dark:bg-[#009F88]/15 dark:text-[#B2F5EA]'
    : isErr
      ? 'border-[#BA1A1A]/40 bg-[#FFEDE9] text-[#5D1807] dark:border-[#BA1A1A]/50 dark:bg-[#5D1807]/30 dark:text-[#FFDAD3]'
      : isWarn
        ? 'border-amber-500/40 bg-amber-500/15 text-amber-950 dark:text-amber-200'
        : 'border-[#4F7DFF]/35 bg-[#EEF3FF] text-[#101828] dark:border-[#4F7DFF]/40 dark:bg-[#172554]/40 dark:text-[#DBEAFE]';

  const Icon = isOk
    ? CheckCircle2
    : isErr
      ? XCircle
      : isWarn
        ? AlertTriangle
        : Loader2;

  return (
    <div
      role={isErr ? 'alert' : 'status'}
      aria-live={isErr ? 'assertive' : 'polite'}
      className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm font-medium ${cls}`}
    >
      <div className="flex items-center gap-2">
        <Icon
          className={`h-4 w-4 shrink-0 ${feedback.tone === 'loading' ? 'animate-spin text-[#006B5C] dark:text-[#00BFA6]' : ''}`}
          aria-hidden="true"
        />
        <span>{feedback.text}</span>
      </div>
      {onDismiss && feedback.tone !== 'loading' && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="rounded p-0.5 opacity-70 hover:opacity-100"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function ConfirmActionBar({
  title,
  description,
  confirmLabel = 'Confirm Delete',
  busy = false,
  tone = 'danger',
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  description: string;
  confirmLabel?: string;
  busy?: boolean;
  tone?: 'danger' | 'warn';
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const boxCls =
    tone === 'danger'
      ? 'border-[#BA1A1A]/40 bg-[#FFEDE9] text-[#5D1807] dark:bg-[#5D1807]/25 dark:text-[#FFDAD3]'
      : 'border-amber-500/40 bg-amber-500/10 text-amber-950 dark:text-amber-200';
  const btnCls =
    tone === 'danger'
      ? 'bg-[#BA1A1A] text-white hover:bg-[#9B1515]'
      : 'bg-[#006B5C] text-white hover:bg-[#00584B]';

  return (
    <div role="alertdialog" aria-modal="true" className={`space-y-3 rounded-xl border p-4 ${boxCls}`}>
      <div>
        <h4 className="text-sm font-bold">{title}</h4>
        <p className="mt-1 text-xs opacity-90">{description}</p>
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          aria-busy={busy}
          onClick={onConfirm}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-60 ${btnCls}`}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {busy ? 'Processing...' : confirmLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * Shared mutation wrapper for Super Admin Console panels.
 * Guarantees: immediate loading banner, duplicate-click prevention,
 * real error extraction, clear success message, and cleanup in finally.
 */
export function useAdminAction() {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<AdminFeedback | null>(null);
  const inFlightRef = useRef<Set<string>>(new Set());

  const isBusy = busyKey !== null;

  const clearFeedback = useCallback(() => {
    setFeedback(null);
  }, []);

  const runAction = useCallback(
    async <T,>(
      key: string,
      loadingText: string,
      fn: () => Promise<T>,
      successText?: string | ((result: T) => string)
    ): Promise<T | null> => {
      if (inFlightRef.current.has(key)) return null;
      inFlightRef.current.add(key);
      setBusyKey(key);
      setFeedback({ tone: 'loading', text: loadingText });
      try {
        const result = await fn();
        if (successText !== undefined) {
          const msg = typeof successText === 'function' ? successText(result) : successText;
          if (msg) setFeedback({ tone: 'ok', text: msg });
        }
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Request failed. Please try again.';
        setFeedback({ tone: 'err', text: msg });
        return null;
      } finally {
        inFlightRef.current.delete(key);
        setBusyKey((prev) => (prev === key ? null : prev));
      }
    },
    []
  );

  return { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction };
}

export async function readApiJson<T extends { error?: string }>(res: Response, fallbackError: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T;
  if (!res.ok) {
    throw new Error(body.error ?? `${fallbackError} (HTTP ${res.status})`);
  }
  return body;
}
