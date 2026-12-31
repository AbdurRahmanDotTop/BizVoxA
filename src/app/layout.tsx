import type { Metadata, Viewport } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { Geist_Mono, Manrope } from 'next/font/google';
import Script from 'next/script';
import './globals.css';
import { ThemeProvider } from '@/hooks/use-theme';
import { ThemedToaster } from '@/components/themed-toaster';
import { cookies } from 'next/headers';
import { TrackingManager } from '@/components/bizvoxa/tracking-manager';
import { BackToTop } from '@/components/bizvoxa/back-to-top';
import { GlobalConfigProvider } from '@/components/bizvoxa/global-config-provider';
import { getActiveTrackingTags } from '@/lib/tracking/tags';
import { getGlobalBrandConfig } from '@/lib/branding/config';
import { CURRENCY_COOKIE_NAME, getGlobalCurrencyConfig } from '@/lib/currency/global';
import {
  DEFAULT_MODE,
  DEFAULT_THEME,
  MODE_STORAGE_KEY,
  MODES,
  STORAGE_KEY,
  THEME_IDS,
} from '@/lib/themes';

const manrope = Manrope({
  variable: '--font-manrope',
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  display: 'swap',
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  display: 'swap',
});

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://bizvoxa.top';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Metadata');
  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: 'BizVoxa — WhatsApp Business Platform, CRM, AI, Booking & Payments',
      template: '%s — BizVoxa',
    },
    description:
      t('description') ||
      'One multi-tenant platform to market, manage, automate, book appointments/seats and collect payments via official WhatsApp Business API.',
    icons: {
      icon: [{ url: '/brand/bizvoxa-icon.svg', type: 'image/svg+xml' }],
    },
    formatDetection: {
      email: false,
      address: false,
      telephone: false,
    },
  };
}

export const viewport: Viewport = {
  themeColor: '#F7F9FC',
  colorScheme: 'light dark',
};

const THEME_BOOT_SCRIPT = `
(function(){
  var d = document.documentElement;
  try {
    var THEME_KEY = ${JSON.stringify(STORAGE_KEY)};
    var THEME_DEFAULT = ${JSON.stringify(DEFAULT_THEME)};
    var THEMES = ${JSON.stringify(THEME_IDS)};
    var savedTheme = localStorage.getItem(THEME_KEY);
    d.dataset.theme = THEMES.indexOf(savedTheme) !== -1 ? savedTheme : THEME_DEFAULT;

    var MODE_KEY = ${JSON.stringify(MODE_STORAGE_KEY)};
    var MODE_DEFAULT = ${JSON.stringify(DEFAULT_MODE)};
    var MODES = ${JSON.stringify(MODES)};
    var savedMode = localStorage.getItem(MODE_KEY);
    d.dataset.mode = MODES.indexOf(savedMode) !== -1 ? savedMode : MODE_DEFAULT;
  } catch (_e) {
    d.dataset.theme = ${JSON.stringify(DEFAULT_THEME)};
    d.dataset.mode = ${JSON.stringify(DEFAULT_MODE)};
  }
})();
`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  const messages = await getMessages();
  const cookieStore = await cookies();
  const savedCurrency = cookieStore.get(CURRENCY_COOKIE_NAME)?.value;
  const [{ tags: initialTrackingTags }, brandConfig, currencyConfig] = await Promise.all([
    getActiveTrackingTags(),
    getGlobalBrandConfig(),
    getGlobalCurrencyConfig(),
  ]);

  return (
    <html
      lang={locale}
      data-theme={DEFAULT_THEME}
      data-mode={DEFAULT_MODE}
      className={`${manrope.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <Script
          id="theme-boot"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }}
        />
      </head>
      <body className="min-h-full bg-background font-sans text-foreground">
        <NextIntlClientProvider messages={messages} locale={locale}>
          <ThemeProvider>
            <GlobalConfigProvider
              initialBrand={brandConfig}
              initialCurrencies={currencyConfig.activeCurrencies}
              initialDefaultCurrency={currencyConfig.defaultCurrency}
              initialSelectedCurrency={savedCurrency}
              initialPricingRules={currencyConfig.pricingRules}
            >
              <TrackingManager initialTags={initialTrackingTags} />
              {children}
              <BackToTop />
              <ThemedToaster />
            </GlobalConfigProvider>
          </ThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
