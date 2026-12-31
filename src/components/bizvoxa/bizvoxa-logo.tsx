'use client';

import Image from 'next/image';
import { useGlobalConfig } from './global-config-provider';

/**
 * Centralized Official Platform Logo Component (Single Source of Truth).
 * Reads `iconUrl`, `fullLogoUrl`, and `brandName` from `GlobalConfigProvider`
 * (backed by Super Admin `platform_settings['brand.identity']`).
 *
 * Supports both official formats:
 * - `variant="icon"` — Icon only (auth cards, sidebars, compact headers)
 * - `variant="full"` — Icon + platform name wordmark (public header, footer, splash)
 */
export function BizVoxaLogo({
  variant = 'full',
  className = '',
}: {
  variant?: 'full' | 'icon';
  className?: string;
}) {
  const { brand } = useGlobalConfig();
  const src = variant === 'icon' ? brand.iconUrl : brand.fullLogoUrl;
  const isRemote = src.startsWith('https://');

  if (variant === 'icon') {
    if (isRemote) {
      // eslint-disable-next-line @next/next/no-img-element -- supports dynamic Super Admin HTTPS logo URL without rebuild
      return <img src={src} alt={brand.brandName} className={`${className || 'h-8 w-8'} object-contain`} />;
    }
    return (
      <Image
        src={src}
        alt={brand.brandName}
        width={32}
        height={32}
        priority
        className={`${className || 'h-8 w-8'} object-contain`}
      />
    );
  }

  if (isRemote) {
    // eslint-disable-next-line @next/next/no-img-element -- supports dynamic Super Admin HTTPS logo URL without rebuild
    return <img src={src} alt={brand.brandName} className={`${className || 'h-8 w-auto'} object-contain`} />;
  }
  return (
    <Image
      src={src}
      alt={brand.brandName}
      width={140}
      height={34}
      priority
      className={`${className || 'h-8 w-auto'} object-contain`}
    />
  );
}
