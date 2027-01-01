'use client';

import { useEffect } from 'react';
import { BrandedErrorView } from '@/components/bizvoxa/branded-error-view';
import { parseStatusFromError } from '@/lib/errors/catalog';

export default function RootError({
  error,
  retry,
  reset,
}: {
  error: unknown;
  retry?: () => void;
  reset?: () => void;
}) {
  useEffect(() => {
    console.error('[BizVoxa root error boundary]', error);
  }, [error]);

  const code = parseStatusFromError(error);
  const digest =
    error && typeof error === 'object' && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  return (
    <BrandedErrorView
      code={code}
      errorRef={digest}
      onRetry={() => {
        if (typeof retry === 'function') retry();
        else if (typeof reset === 'function') reset();
        else window.location.reload();
      }}
    />
  );
}
