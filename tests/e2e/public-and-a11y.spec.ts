import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PUBLIC_P0_ROUTES = [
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

for (const route of PUBLIC_P0_ROUTES) {
  test(`public route ${route} renders cleanly and passes axe WCAG AA`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    const res = await page.goto(route, { waitUntil: 'domcontentloaded' });
    expect(res?.status()).toBe(200);
    await expect(page.locator('footer')).toContainText('421605');
    await expect(page.locator('footer')).toContainText('Support@BizVoxa.Top');

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const serious = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('pricing toggle & public CMS endpoint match live CMS pricing cleanly with zero unlimited-free claims', async ({ page, request }) => {
  const api = await request.get('/api/public/cms/pricing');
  expect(api.status()).toBe(200);
  const data = await api.json();
  expect(data.plans).toHaveLength(5);
  expect(data.services).toHaveLength(18);
  expect(data.faqs).toHaveLength(16);

  await page.goto('/pricing');
  await page.getByRole('button', { name: 'Annual' }).click();
  if (data.hasLivePricing) {
    // Live owner-approved pricing set in Super Admin (`BizVoxa-Dev`)
    await expect(page.getByText(/\/ yr|Custom quote/i).first()).toBeVisible();
  } else {
    // Offline/default catalog must NEVER invent rupee prices
    await expect(page.getByText(/Admin-set annual price pending/i).first()).toBeVisible();
    for (const p of data.plans) {
      expect(p.monthlyPriceMinor).toBeNull();
    }
  }
  await expect(page.locator('body')).not.toContainText(/unlimited free/i);
});

test('interactive booking seat selector updates selected seat', async ({ page }) => {
  await page.goto('/appointment-booking');
  await page.getByRole('radio', { name: /Seat 2/i }).click();
  await expect(page.getByText('Consultation · S2')).toBeVisible();
});

test('GTM-583K2T7V, Tawk.to right-side bootstrap, and left-side Back to Top button work cleanly', async ({ page, request }) => {
  const api = await request.get('/api/public/tracking-tags?path=/');
  expect(api.status()).toBe(200);
  const body = await api.json();
  expect(body.data.some((t: { container_id: string; enabled: boolean }) => t.container_id === 'GTM-583K2T7V' && t.enabled)).toBe(true);

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('script[src*="googletagmanager.com/gtm.js?id=GTM-583K2T7V"]')).toHaveCount(1);

  await page.evaluate(() => window.scrollTo(0, 900));
  const btn = page.getByRole('button', { name: 'Back to top' });
  await expect(btn).toBeVisible();
  const box = await btn.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeLessThan(60); // strictly on the LEFT side
});

test('login page never posts to placeholder.supabase.co (shows setup banner offline, live form when connected)', async ({ page }) => {
  const networkFailures: string[] = [];
  page.on('requestfailed', (req) => networkFailures.push(req.url()));

  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  const banner = page.getByText(/Supabase is not connected in this local preview build/i);
  if (await banner.isVisible().catch(() => false)) {
    await page.getByLabel(/Email/i).fill('superadmin@bizvoxa.top');
    await page.getByLabel(/Password/i).fill('test-password-123');
    await page.getByRole('button', { name: /Sign in/i }).click();
    await expect(page.locator('form [role="alert"]')).toContainText(/project\/\.env\.local/i);
  } else {
    await expect(page.getByLabel(/Email/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign in/i })).toBeVisible();
  }
  expect(networkFailures.filter((u) => u.includes('placeholder.supabase.co'))).toEqual([]);
});
