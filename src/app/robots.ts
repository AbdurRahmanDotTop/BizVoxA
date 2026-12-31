import type { MetadataRoute } from 'next';
import { resolveSiteOrigin } from '@/lib/config/site-url';

export default function robots(): MetadataRoute.Robots {
  const base = resolveSiteOrigin();
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/dashboard',
          '/inbox',
          '/contacts',
          '/pipelines',
          '/broadcasts',
          '/automations',
          '/flows',
          '/agents',
          '/notifications',
          '/settings',
          '/admin',
          '/api/',
          '/join/',
          '/login',
          '/signup',
          '/forgot-password',
          '/reset-password',
        ],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  };
}
