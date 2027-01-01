import type { Metadata } from 'next';
import { PublicShopClient } from '@/components/bizvoxa/public-shop-client';

export const metadata: Metadata = {
  title: 'Online Catalogue & Orders — BizVoxa',
  robots: { index: true, follow: true },
};

export default async function PublicShopPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <PublicShopClient slug={slug} />;
}
