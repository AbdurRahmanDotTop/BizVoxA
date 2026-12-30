'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import Script from 'next/script';
import {
  buildGtmInitSnippet,
  buildTawkBootstrapSnippet,
  extractTawkConfig,
  shouldLoadTagOnPath,
  type TrackingTagRecord,
} from '@/lib/tracking/tags';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export function TrackingManager({
  initialTags,
}: {
  initialTags: TrackingTagRecord[];
}) {
  const pathname = usePathname() || '/';
  const [tags, setTags] = useState<TrackingTagRecord[]>(initialTags);

  // Refresh active tags from the server so Super Admin CRUD updates take effect
  // immediately without requiring a rebuild of statically prerendered SEO pages.
  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const res = await fetch(`/api/public/tracking-tags?path=${encodeURIComponent(pathname)}`, {
          cache: 'no-store',
        });
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { data?: TrackingTagRecord[] };
        if (!cancelled && Array.isArray(body.data)) {
          setTags(body.data);
        }
      } catch {
        // Keep initialTags silently on transient network error
      }
    }
    void refresh();
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  const activeTags = useMemo(
    () => tags.filter((tag) => tag.enabled && shouldLoadTagOnPath(tag.scope, pathname)),
    [tags, pathname]
  );

  const gtmTags = useMemo(() => activeTags.filter((t) => t.provider === 'gtm'), [activeTags]);
  const ga4Tags = useMemo(() => activeTags.filter((t) => t.provider === 'ga4'), [activeTags]);
  const tawkDirectTags = useMemo(() => activeTags.filter((t) => t.provider === 'tawk_to'), [activeTags]);
  const pixelTags = useMemo(() => activeTags.filter((t) => t.provider === 'meta_pixel'), [activeTags]);
  const tawkConfig = useMemo(() => extractTawkConfig(activeTags), [activeTags]);

  // Push non-PII SPA navigation events into dataLayer for GTM triggers.
  useEffect(() => {
    if (gtmTags.length === 0 && ga4Tags.length === 0) return;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({
      event: 'bizvoxa_page_view',
      page_path: pathname,
    });
  }, [pathname, gtmTags.length, ga4Tags.length]);

  if (activeTags.length === 0) return null;

  return (
    <>
      {tawkConfig.enabled && (
        <Script
          id="bizvoxa-tawk-theme-config"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{ __html: buildTawkBootstrapSnippet(tawkConfig) }}
        />
      )}

      {(gtmTags.length > 0 || ga4Tags.length > 0) && (
        <Script
          id="bizvoxa-datalayer-init"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{ __html: buildGtmInitSnippet() }}
        />
      )}

      {gtmTags.map((tag) => (
        <Script
          key={`gtm-src-${tag.id}`}
          id={`gtm-src-${tag.container_id}`}
          src={`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tag.container_id)}`}
          strategy={tag.load_strategy}
          async
        />
      ))}

      {gtmTags.map((tag) => (
        <noscript key={`gtm-ns-${tag.id}`}>
          <iframe
            src={`https://www.googletagmanager.com/ns.html?id=${encodeURIComponent(tag.container_id)}`}
            height="0"
            width="0"
            style={{ display: 'none', visibility: 'hidden' }}
            title={`Google Tag Manager ${tag.container_id}`}
          />
        </noscript>
      ))}

      {ga4Tags.map((tag) => (
        <Script
          key={`ga4-src-${tag.id}`}
          id={`ga4-src-${tag.container_id}`}
          src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(tag.container_id)}`}
          strategy={tag.load_strategy}
          async
        />
      ))}

      {ga4Tags.length > 0 && (
        <Script
          id="bizvoxa-ga4-config"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: ga4Tags
              .map((tag) => `gtag('config', ${JSON.stringify(tag.container_id)});`)
              .join('\n'),
          }}
        />
      )}

      {tawkDirectTags.map((tag) => (
        <Script
          key={`tawk-src-${tag.id}`}
          id={`tawk-src-${tag.container_id.replace(/[^a-zA-Z0-9_-]/g, '-')}`}
          src={`https://embed.tawk.to/${tag.container_id}`}
          strategy={tag.load_strategy}
          crossOrigin="anonymous"
          async
        />
      ))}

      {pixelTags.map((tag) => (
        <Script
          key={`pixel-${tag.id}`}
          id={`pixel-${tag.container_id}`}
          strategy={tag.load_strategy}
          dangerouslySetInnerHTML={{
            __html: `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init', ${JSON.stringify(tag.container_id)});fbq('track','PageView');`,
          }}
        />
      ))}
    </>
  );
}
