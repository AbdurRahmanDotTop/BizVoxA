import Image from 'next/image';

/**
 * Approved BizVoxa Brand Logo & Icon (renders untouched SVGs copied from `logo/`).
 * Never replace with fabricated inline SVG marks.
 */
export function BizVoxaLogo({
  variant = 'full',
  className = '',
}: {
  variant?: 'full' | 'icon';
  className?: string;
}) {
  if (variant === 'icon') {
    return (
      <Image
        src="/brand/bizvoxa-icon.svg"
        alt="BizVoxa"
        width={32}
        height={32}
        priority
        className={className || 'h-8 w-8'}
      />
    );
  }
  return (
    <Image
      src="/brand/bizvoxa-logo.svg"
      alt="BizVoxa"
      width={140}
      height={34}
      priority
      className={className || 'h-8 w-auto'}
    />
  );
}
