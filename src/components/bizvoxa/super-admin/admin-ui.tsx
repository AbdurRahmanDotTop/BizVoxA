'use client';

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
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

const MODAL_SIZE_CLS = {
  sm: 'sm:max-w-md',
  md: 'sm:max-w-lg',
  lg: 'sm:max-w-2xl',
  xl: 'sm:max-w-4xl',
} as const;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const subscribeNoop = () => () => {};

function AdminModalSurface({
  onClose,
  title,
  subtitle,
  icon,
  size = 'lg',
  role = 'dialog',
  tone = 'default',
  busy = false,
  isDirty = false,
  footer,
  children,
}: {
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  size?: keyof typeof MODAL_SIZE_CLS;
  role?: 'dialog' | 'alertdialog';
  tone?: 'default' | 'danger' | 'warn';
  busy?: boolean;
  isDirty?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const subtitleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const requestClose = useCallback(() => {
    if (busy) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [busy, isDirty, onClose]);

  const requestCloseRef = useRef(requestClose);
  useEffect(() => {
    requestCloseRef.current = requestClose;
  }, [requestClose]);

  useEffect(() => {
    const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Focus the modal panel or first autofocus field inside it.
    const panel = panelRef.current;
    if (panel) {
      const autoEl = panel.querySelector<HTMLElement>('[data-autofocus="true"]');
      (autoEl ?? panel).focus({ preventScroll: true });
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        requestCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null || el === document.activeElement
        );
        if (focusables.length === 0) {
          e.preventDefault();
          panelRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (!panelRef.current.contains(active) || active === first || active === panelRef.current) {
            e.preventDefault();
            last.focus();
          }
        } else if (!panelRef.current.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = prevOverflow;
      if (prevActive && document.body.contains(prevActive)) {
        prevActive.focus({ preventScroll: true });
      }
    };
  }, []);

  const headerCls =
    tone === 'danger'
      ? 'border-[#BA1A1A]/30 bg-[#FFEDE9]/70 text-[#5D1807] dark:bg-[#5D1807]/25 dark:text-[#FFDAD3]'
      : tone === 'warn'
        ? 'border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-200'
        : 'border-border bg-card text-foreground';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-hidden bg-[#0B1220]/65 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
        className={`relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card text-foreground shadow-2xl outline-none sm:max-h-[88dvh] sm:rounded-2xl ${MODAL_SIZE_CLS[size]}`}
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border sm:hidden" aria-hidden="true" />

        <div className={`flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3.5 sm:px-6 sm:py-4 ${headerCls}`}>
          <div className="min-w-0 flex-1">
            <h3 id={titleId} className="flex items-center gap-2 text-base font-bold leading-snug sm:text-lg">
              {icon && <span className="shrink-0">{icon}</span>}
              <span className="truncate">{title}</span>
            </h3>
            {subtitle && (
              <p id={subtitleId} className="mt-0.5 break-words text-xs opacity-80 sm:text-sm">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={requestClose}
            aria-label="Close modal"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-transparent hover:border-border hover:bg-background/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C] disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {confirmDiscard && (
          <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-xs font-medium text-amber-950 sm:px-6 dark:text-amber-200"
          >
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              You have unsaved changes. Discard them?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="min-h-[34px] rounded-md border border-border bg-card px-3 py-1 text-xs font-semibold text-foreground hover:bg-muted"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[34px] rounded-md bg-[#BA1A1A] px-3 py-1 text-xs font-semibold text-white hover:bg-[#9B1515]"
              >
                Discard changes
              </button>
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
          {children}
        </div>

        {footer && (
          <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-border bg-card px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-center sm:justify-end sm:gap-2.5 sm:px-6 sm:py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Reusable responsive popup modal for Super Admin Console CRUD actions.
 * - Desktop/laptop: centered modal (`max-w-md`..`max-w-4xl`).
 * - Mobile (`<640px`): adaptive bottom-sheet with safe-area padding & scrollable body.
 * - Built-in Escape handler, focus trap, focus restoration, body scroll lock,
 *   busy close protection, and inline unsaved-changes discard confirmation.
 */
export function AdminModal(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  size?: keyof typeof MODAL_SIZE_CLS;
  role?: 'dialog' | 'alertdialog';
  tone?: 'default' | 'danger' | 'warn';
  busy?: boolean;
  isDirty?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const isClient = useSyncExternalStore(subscribeNoop, () => true, () => false);
  if (!props.open || !isClient) return null;
  const { open: _open, ...rest } = props;
  void _open;
  return createPortal(<AdminModalSurface {...rest} />, document.body);
}
