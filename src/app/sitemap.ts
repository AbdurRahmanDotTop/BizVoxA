import type { MetadataRoute } from 'next';

const BASE = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://bizvoxa.top';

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
  return PUBLIC_ROUTES.map((route) => ({
    url: `${BASE}${route}`,
    changeFrequency: route === '/' || route === '/pricing' ? 'weekly' : 'monthly',
    priority: route === '/' ? 1 : route === '/pricing' ? 0.9 : 0.7,
  }));
}
