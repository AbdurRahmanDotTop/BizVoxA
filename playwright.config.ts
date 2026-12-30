import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
    trace: 'on-first-retry',
  },
  projects: [
    { name: 'desktop-chrome', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'] } },
  ],
  webServer: process.env.E2E_SKIP_SERVER
    ? undefined
    : {
        command: 'node .next/standalone/server.js',
        url: 'http://127.0.0.1:3000/',
        timeout: 60_000,
        reuseExistingServer: !process.env.CI,
        env: {
          PORT: '3000',
          HOSTNAME: '127.0.0.1',
          NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'https://placeholder.supabase.co',
          NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? 'placeholder-anon-key',
          SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'placeholder-service-role-key',
          ENCRYPTION_KEY: process.env.ENCRYPTION_KEY ?? '0'.repeat(64),
          META_APP_SECRET: process.env.META_APP_SECRET ?? 'placeholder-meta-app-secret',
          NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:3000',
        },
      },
});
