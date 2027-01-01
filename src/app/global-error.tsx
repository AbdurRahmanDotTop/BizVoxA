'use client';

import { useEffect } from 'react';
import { Manrope, Geist_Mono } from 'next/font/google';
import './globals.css';
import { BrandedErrorView } from '@/components/bizvoxa/branded-error-view';
import { parseStatusFromError } from '@/lib/errors/catalog';

const manrope = Manrope({
  variable: '--font-manrope',
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  display: 'swap',
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  display: 'swap',
});

export default function GlobalError({
  error,
  retry,
  reset,
}: {
  error: unknown;
  retry?: () => void;
  reset?: () => void;
}) {
  useEffect(() => {
    console.error('[BizVoxa global error boundary]', error);
  }, [error]);

  const code = parseStatusFromError(error);
  const digest =
    error && typeof error === 'object' && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  return (
    <html lang="en" className={`${manrope.variable} ${geistMono.variable} h-full antialiased`}>
      <head>
        <title>{`${code} — Something went wrong — BizVoxa`}</title>
        <meta name="robots" content="noindex, nofollow" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body className="min-h-full bg-[#F7F9FC] font-sans text-[#182230]">
        <BrandedErrorView
          code={code}
          errorRef={digest}
          standalone
          onRetry={() => {
            if (typeof retry === 'function') retry();
            else if (typeof reset === 'function') reset();
            else window.location.reload();
          }}
        />
      </body>
    </html>
  );
}
