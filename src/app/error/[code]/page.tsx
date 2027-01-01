import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BrandedErrorView } from '@/components/bizvoxa/branded-error-view';
import { ERROR_CATALOG, SUPPORTED_ERROR_CODES, type SupportedErrorCode } from '@/lib/errors/catalog';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ code: string }>;
}): Promise<Metadata> {
  const { code } = await params;
  const num = Number.parseInt(code, 10);
  const spec =
    Number.isInteger(num) && (SUPPORTED_ERROR_CODES as readonly number[]).includes(num)
      ? ERROR_CATALOG[num as SupportedErrorCode]
      : ERROR_CATALOG[404];
  return {
    title: `${spec.code} — ${spec.shortLabel}`,
    description: spec.description,
    robots: { index: false, follow: false },
  };
}

export default async function BrandedStatusErrorPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  const num = Number.parseInt(code, 10);
  if (!Number.isInteger(num) || !(SUPPORTED_ERROR_CODES as readonly number[]).includes(num)) {
    notFound();
  }
  return <BrandedErrorView code={num} />;
}
