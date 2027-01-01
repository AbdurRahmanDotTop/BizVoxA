'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  Clock,
  FileWarning,
  Home,
  LayoutDashboard,
  LifeBuoy,
  LogIn,
  RefreshCw,
  SearchX,
  ServerCrash,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { BizVoxaLogo } from '@/components/bizvoxa/bizvoxa-logo';
import {
  resolveErrorSpec,
  type ErrorActionKind,
  type ErrorTone,
} from '@/lib/errors/catalog';

function renderCodeIcon(code: number) {
  const cls = 'h-6 w-6';
  switch (code) {
    case 404:
      return <SearchX className={cls} aria-hidden="true" />;
    case 401:
    case 403:
    case 419:
      return <ShieldAlert className={cls} aria-hidden="true" />;
    case 408:
    case 504:
    case 429:
      return <Clock className={cls} aria-hidden="true" />;
    case 400:
    case 422:
      return <FileWarning className={cls} aria-hidden="true" />;
    case 503:
      return <Wrench className={cls} aria-hidden="true" />;
    case 502:
    case 500:
    default:
      return <ServerCrash className={cls} aria-hidden="true" />;
  }
}

function toneClasses(tone: ErrorTone): { badge: string; iconBox: string; codeText: string } {
  switch (tone) {
    case 'auth':
      return {
        badge: 'border-[#4F7DFF]/30 bg-[#EEF3FF] text-[#1D4ED8] dark:border-[#4F7DFF]/40 dark:bg-[#172554]/40 dark:text-[#BFDBFE]',
        iconBox: 'bg-[#EEF3FF] text-[#4F7DFF] dark:bg-[#172554]/50 dark:text-[#93C5FD]',
        codeText: 'from-[#006B5C] to-[#4F7DFF]',
      };
    case 'warn':
      return {
        badge: 'border-amber-500/35 bg-amber-500/12 text-amber-900 dark:border-amber-400/35 dark:text-amber-200',
        iconBox: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
        codeText: 'from-[#006B5C] to-[#D97706]',
      };
    case 'danger':
      return {
        badge: 'border-[#BA1A1A]/30 bg-[#FFEDE9] text-[#5D1807] dark:border-[#BA1A1A]/45 dark:bg-[#5D1807]/30 dark:text-[#FFDAD3]',
        iconBox: 'bg-[#FFEDE9] text-[#BA1A1A] dark:bg-[#5D1807]/40 dark:text-[#FCA5A5]',
        codeText: 'from-[#101828] to-[#BA1A1A] dark:from-[#F5F8FC] dark:to-[#FCA5A5]',
      };
    case 'maintenance':
      return {
        badge: 'border-[#009F88]/35 bg-[#E6F4EE] text-[#00473D] dark:border-[#00BFA6]/35 dark:bg-[#009F88]/20 dark:text-[#A7F3D0]',
        iconBox: 'bg-[#E6F4EE] text-[#006B5C] dark:bg-[#009F88]/25 dark:text-[#5EEAD4]',
        codeText: 'from-[#00BFA6] to-[#4F7DFF]',
      };
    case 'info':
    default:
      return {
        badge: 'border-[#006B5C]/30 bg-[#E6F4EE] text-[#00473D] dark:border-[#00BFA6]/35 dark:bg-[#009F88]/20 dark:text-[#A7F3D0]',
        iconBox: 'bg-[#E6F4EE] text-[#006B5C] dark:bg-[#009F88]/25 dark:text-[#5EEAD4]',
        codeText: 'from-[#009F88] to-[#4F7DFF]',
      };
  }
}

export interface BrandedErrorViewProps {
  code?: number | string;
  customTitle?: string;
  customDescription?: string;
  errorRef?: string | null;
  onRetry?: () => void;
  /** Compact variant used inside `(dashboard)/error.tsx` so it sits cleanly inside the app shell. */
  compact?: boolean;
  /** When true (e.g. `global-error.tsx`), avoids `GlobalConfigProvider` & `useRouter`. */
  standalone?: boolean;
}

/**
 * Single Reusable BizVoxa Branded Error Screen (Zero Duplication).
 * Uses BizVoxa tokens (`#101828`, `#006B5C`, `#00BFA6`, `#4F7DFF`, `#F7F9FC` / `#0B1220`),
 * Manrope + Geist Mono typography, official SVG logo, accessible WCAG AA contrast,
 * context-aware navigation buttons, and full mobile/tablet/desktop responsiveness.
 */
export function BrandedErrorView({
  code = 404,
  customTitle,
  customDescription,
  errorRef,
  onRetry,
  compact = false,
  standalone = false,
}: BrandedErrorViewProps) {
  const spec = resolveErrorSpec(code);
  const tones = toneClasses(spec.tone);

  const primaryActions = compact
    ? (['dashboard', 'retry', 'back'] as ErrorActionKind[])
    : [spec.primaryAction, spec.secondaryAction, spec.tertiaryAction].filter(
        (k): k is ErrorActionKind => Boolean(k)
      );

  const uniqueActions: ErrorActionKind[] = [];
  for (const act of primaryActions) {
    if (act === 'retry' && !onRetry && !standalone) {
      if (!uniqueActions.includes('home')) uniqueActions.push('home');
      continue;
    }
    if (!uniqueActions.includes(act)) uniqueActions.push(act);
  }
  if (uniqueActions.length === 0) uniqueActions.push('home');

  return (
    <div
      className={
        compact
          ? 'flex min-h-[70vh] w-full items-center justify-center p-4 sm:p-6'
          : 'flex min-h-screen w-full flex-col justify-between bg-[#F7F9FC] text-[#182230] dark:bg-[#0B1220] dark:text-[#F5F8FC]'
      }
    >
      {!compact && (
        <header className="w-full border-b border-[#E4E9F0] bg-white/95 px-4 py-3.5 backdrop-blur dark:border-[#263449] dark:bg-[#121D2D]/95 sm:px-8">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
            <Link href="/" className="inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]">
              {standalone ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/brand/bizvoxa-logo.svg" alt="BizVoxa" className="h-8 w-auto object-contain" />
              ) : (
                <BizVoxaLogo variant="full" className="h-8 w-auto" />
              )}
            </Link>
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Link
                href="/contact"
                className="rounded-lg border border-[#E4E9F0] px-3 py-1.5 text-[#475467] transition hover:border-[#006B5C] hover:text-[#006B5C] dark:border-[#263449] dark:text-[#A7B2C2] dark:hover:text-[#00BFA6]"
              >
                Support
              </Link>
              <Link
                href="/dashboard"
                className="hidden rounded-lg bg-[#006B5C] px-3.5 py-1.5 text-white transition hover:bg-[#00584B] sm:inline-flex"
              >
                Dashboard
              </Link>
            </div>
          </div>
        </header>
      )}

      <main className="mx-auto flex w-full max-w-2xl flex-1 items-center justify-center px-4 py-10 sm:px-6 sm:py-16">
        <div className="relative w-full overflow-hidden rounded-2xl border border-[#E4E9F0] bg-white shadow-sm dark:border-[#263449] dark:bg-[#121D2D]">
          {/* Signature BizVoxa Teal -> Blue accent top bar */}
          <div
            className="h-1.5 w-full"
            style={{ background: 'linear-gradient(135deg, #00BFA6 0%, #4F7DFF 100%)' }}
            aria-hidden="true"
          />

          <div className="p-6 text-center sm:p-10">
            <div className="mx-auto inline-flex justify-center">
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wider sm:text-xs ${tones.badge}`}>
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Error {spec.code} · {spec.shortLabel}</span>
              </span>
            </div>

            {/* Oversized Geist Mono HTTP Code + Icon */}
            <div className="mt-6 flex items-center justify-center gap-4">
              <div className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl ${tones.iconBox}`}>
                {renderCodeIcon(spec.code)}
              </div>
              <span
                className={`bg-gradient-to-br bg-clip-text font-mono text-6xl font-bold leading-none tracking-tight text-transparent sm:text-7xl ${tones.codeText}`}
                aria-hidden="true"
              >
                {spec.code}
              </span>
            </div>

            <h1 className="mt-5 text-2xl font-extrabold tracking-tight text-[#101828] dark:text-[#F5F8FC] sm:text-3xl">
              {customTitle || spec.title}
            </h1>

            <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-[#475467] dark:text-[#A7B2C2] sm:text-base">
              {customDescription || spec.description}
            </p>

            {/* Helpful Next-Step Guidance Box */}
            <div className="mx-auto mt-5 max-w-lg rounded-xl border border-[#E4E9F0] bg-[#F7F9FC] px-4 py-3 text-left text-xs leading-relaxed text-[#475467] dark:border-[#263449] dark:bg-[#0B1220] dark:text-[#A7B2C2]">
              <strong className="font-semibold text-[#101828] dark:text-[#F5F8FC]">What you can do: </strong>
              {spec.hint}
            </div>

            {errorRef && (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-[#E4E9F0] bg-[#F7F9FC] px-2.5 py-1 font-mono text-[11px] text-[#475467] dark:border-[#263449] dark:bg-[#0B1220] dark:text-[#A7B2C2]">
                Reference ID: <strong className="text-[#101828] dark:text-[#F5F8FC]">{errorRef}</strong>
              </p>
            )}

            {/* Action Buttons */}
            <div className="mt-7 flex flex-col items-stretch justify-center gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
              {uniqueActions.map((kind, idx) => (
                <ErrorActionButton
                  key={kind}
                  kind={kind}
                  isPrimary={idx === 0}
                  onRetry={onRetry}
                  standalone={standalone}
                />
              ))}
            </div>

            {/* Quick Helpful Links */}
            <div className="mt-7 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-[#E4E9F0] pt-5 text-xs font-medium text-[#667085] dark:border-[#263449] dark:text-[#A7B2C2]">
              <Link href="/" className="hover:text-[#006B5C] dark:hover:text-[#00BFA6]">Home</Link>
              <Link href="/pricing" className="hover:text-[#006B5C] dark:hover:text-[#00BFA6]">Pricing</Link>
              <Link href="/platform" className="hover:text-[#006B5C] dark:hover:text-[#00BFA6]">Platform</Link>
              <Link href="/faq" className="hover:text-[#006B5C] dark:hover:text-[#00BFA6]">FAQ</Link>
              <Link href="/contact" className="hover:text-[#006B5C] dark:hover:text-[#00BFA6]">Contact Support</Link>
            </div>
          </div>
        </div>
      </main>

      {!compact && (
        <footer className="w-full border-t border-[#E4E9F0] bg-white px-4 py-4 text-center text-xs text-[#667085] dark:border-[#263449] dark:bg-[#121D2D] dark:text-[#A7B2C2] sm:px-8">
          <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-2 sm:flex-row">
            <p>© {new Date().getFullYear()} BizVoxa · Complete Business Solution Platform</p>
            <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
              <a href="mailto:Support@BizVoxa.Top" className="font-medium text-[#006B5C] hover:underline dark:text-[#00BFA6]">
                Support@BizVoxa.Top
              </a>
              <span aria-hidden="true">·</span>
              <a href="tel:+917542908913" className="hover:underline">+91 7542908913</a>
              <span aria-hidden="true">·</span>
              <a href="tel:+917320085578" className="hover:underline">+91 7320085578</a>
            </p>
          </div>
        </footer>
      )}
    </div>
  );
}

function ErrorActionButton({
  kind,
  isPrimary,
  onRetry,
  standalone,
}: {
  kind: ErrorActionKind;
  isPrimary: boolean;
  onRetry?: () => void;
  standalone?: boolean;
}) {
  const baseCls = isPrimary
    ? 'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#00584B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]'
    : 'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#E4E9F0] bg-white px-5 py-2.5 text-sm font-semibold text-[#182230] transition hover:border-[#006B5C] hover:bg-[#F7F9FC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C] dark:border-[#263449] dark:bg-[#0B1220] dark:text-[#F5F8FC] dark:hover:border-[#00BFA6]';

  if (kind === 'back') {
    return <BackButton className={baseCls} standalone={standalone} />;
  }

  if (kind === 'retry') {
    return (
      <button
        type="button"
        onClick={() => {
          if (onRetry) onRetry();
          else if (typeof window !== 'undefined') window.location.reload();
        }}
        className={baseCls}
      >
        <RefreshCw className="h-4 w-4" aria-hidden="true" />
        Try Again
      </button>
    );
  }

  if (kind === 'home') {
    return (
      <Link href="/" className={baseCls}>
        <Home className="h-4 w-4" aria-hidden="true" />
        Go to Homepage
      </Link>
    );
  }

  if (kind === 'dashboard') {
    return (
      <Link href="/dashboard" className={baseCls}>
        <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
        Visit Dashboard
      </Link>
    );
  }

  if (kind === 'login') {
    return (
      <Link href="/login" className={baseCls}>
        <LogIn className="h-4 w-4" aria-hidden="true" />
        Sign In
      </Link>
    );
  }

  if (kind === 'pricing') {
    return (
      <Link href="/pricing" className={baseCls}>
        View Pricing
      </Link>
    );
  }

  return (
    <Link href="/contact" className={baseCls}>
      <LifeBuoy className="h-4 w-4" aria-hidden="true" />
      Contact Support
    </Link>
  );
}

function BackButton({ className, standalone }: { className: string; standalone?: boolean }) {
  if (standalone) {
    return (
      <button
        type="button"
        onClick={() => {
          if (typeof window !== 'undefined' && window.history.length > 1) window.history.back();
          else if (typeof window !== 'undefined') window.location.href = '/';
        }}
        className={className}
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Go Back
      </button>
    );
  }
  return <RouterBackButton className={className} />;
}

function RouterBackButton({ className }: { className: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        if (typeof window !== 'undefined' && window.history.length > 1) router.back();
        else router.push('/');
      }}
      className={className}
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      Go Back
    </button>
  );
}
