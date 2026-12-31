import type { MetadataRoute } from 'next';
import { resolveSiteOrigin } from '@/lib/config/site-url';

const PUBLIC_ROUTES = [
  '/',
  '/pricing',
  '/platform',
  '/whatsapp-business-api',
  '/whatsapp-marketing',
  '/whatsapp-flows',
  '/catalog-orders',
  '/drip-campaigns',
  '/shared-inbox-crm',
  '/automation-chatbots',
  '/ai-agents',
  '/appointment-booking',
  '/payments-qr',
  '/integrations',
  '/developers',
  '/security',
  '/voice-calling',
  '/faq',
  '/solutions',
  '/about',
  '/contact',
  '/book-demo',
  '/privacy',
  '/terms',
  '/acceptable-use',
  '/refund-cancellation',
];

export default function sitemap(): MetadataRoute.Sitemap {
  const base = resolveSiteOrigin();
  return PUBLIC_ROUTES.map((route) => ({
    url: `${base}${route}`,
    changeFrequency: route === '/' || route === '/pricing' ? 'weekly' : 'monthly',
    priority: route === '/' ? 1 : route === '/pricing' ? 0.9 : 0.7,
  }));
}
