'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, Menu, X } from 'lucide-react';
import { BizVoxaLogo } from './bizvoxa-logo';
import { useGlobalConfig } from './global-config-provider';
import { CurrencySelector } from './currency-selector';

const PLATFORM_LINKS = [
  { href: '/platform', title: 'Platform Overview', desc: 'All 18 business capabilities in one workspace' },
  { href: '/whatsapp-business-api', title: 'WhatsApp Business API', desc: 'Official Cloud API & multi-WABA connections' },
  { href: '/whatsapp-marketing', title: 'Marketing & Broadcasts', desc: 'Templates, segments, drip & delivery reports' },
  { href: '/shared-inbox-crm', title: 'Shared Inbox & CRM', desc: 'Multi-agent chat, routing, contacts & pipelines' },
  { href: '/automation-chatbots', title: 'Chatbot & Automation', desc: 'No-code React Flow builder & safe runtime' },
  { href: '/ai-agents', title: 'AI Agents & RAG', desc: 'BYOK Gemini, OpenAI, Anthropic & knowledge base' },
  { href: '/appointment-booking', title: 'Booking & Seats', desc: 'Calendars, time slots, seats & WhatsApp Flows' },
  { href: '/payments-qr', title: 'Payments & Dynamic QR', desc: 'Razorpay, Cashfree, PayU links, QR & offline' },
];

const SOLUTIONS_LINKS = [
  { href: '/platform#industries', title: 'Education & Coaching', desc: 'Demo bookings, batch seats & fee links' },
  { href: '/platform#industries', title: 'Salons & Studios', desc: 'Staff schedules, rooms & reminders' },
  { href: '/platform#industries', title: 'Consultants & Agencies', desc: 'Client workspaces & paid bookings' },
  { href: '/platform#industries', title: 'E-commerce & Retail', desc: 'Catalogue updates, orders & support' },
  { href: '/platform#industries', title: 'Clinics (Eligibility-gated)', desc: 'Appointments with privacy-first workflows' },
  { href: '/platform#industries', title: 'Real Estate & Hospitality', desc: 'Lead qualification & site-visit bookings' },
];

export function SiteHeader() {
  const pathname = usePathname();
  const { pricingRules } = useGlobalConfig();
  const [openMenu, setOpenMenu] = useState<'platform' | 'solutions' | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpenMenu(null);
        setMobileOpen(false);
      }
    }
    function onClickOutside(e: MouseEvent) {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, []);

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-card/95 backdrop-blur-sm">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-[#008673] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to main content
      </a>

      <div
        ref={navRef}
        className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8"
      >
        <Link
          href="/"
          className="inline-flex shrink-0 items-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#008673]"
          aria-label="BizVoxa home"
        >
          <BizVoxaLogo />
        </Link>

        {/* Desktop Nav */}
        <nav className="hidden items-center gap-1 lg:flex" aria-label="Primary">
          <div className="relative">
            <button
              type="button"
              aria-expanded={openMenu === 'platform'}
              onClick={() => setOpenMenu((m) => (m === 'platform' ? null : 'platform'))}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm font-semibold text-[#101828] hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
            >
              Platform
              <ChevronDown className={`h-4 w-4 transition-transform ${openMenu === 'platform' ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {openMenu === 'platform' && (
              <div className="absolute top-full left-0 mt-2 grid w-[560px] grid-cols-2 gap-1 rounded-xl border border-border bg-card p-3 shadow-lg">
                {PLATFORM_LINKS.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setOpenMenu(null)}
                    className="rounded-lg p-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
                  >
                    <p className="text-sm font-semibold text-[#101828]">{item.title}</p>
                    <p className="mt-0.5 text-xs text-[#475467]">{item.desc}</p>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              aria-expanded={openMenu === 'solutions'}
              onClick={() => setOpenMenu((m) => (m === 'solutions' ? null : 'solutions'))}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm font-semibold text-[#101828] hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
            >
              Solutions
              <ChevronDown className={`h-4 w-4 transition-transform ${openMenu === 'solutions' ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {openMenu === 'solutions' && (
              <div className="absolute top-full left-0 mt-2 grid w-[440px] grid-cols-2 gap-1 rounded-xl border border-border bg-card p-3 shadow-lg">
                {SOLUTIONS_LINKS.map((item) => (
                  <Link
                    key={item.title}
                    href={item.href}
                    onClick={() => setOpenMenu(null)}
                    className="rounded-lg p-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
                  >
                    <p className="text-sm font-semibold text-[#101828]">{item.title}</p>
                    <p className="mt-0.5 text-xs text-[#475467]">{item.desc}</p>
                  </Link>
                ))}
              </div>
            )}
          </div>

          {[
            { href: '/pricing', label: 'Pricing' },
            { href: '/integrations', label: 'Integrations' },
            { href: '/about', label: 'About' },
            { href: '/contact', label: 'Contact' },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={pathname === item.href ? 'page' : undefined}
              className={`rounded-lg px-3 py-2 text-sm font-semibold transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673] ${
                pathname === item.href ? 'text-[#008673]' : 'text-[#101828]'
              }`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        {/* Desktop CTAs */}
        <div className="hidden items-center gap-2 lg:flex">
          {pricingRules.allowUserCurrencySwitch && (
            <CurrencySelector compact ariaLabel="Global display currency" />
          )}
          <Link
            href="/login"
            className="rounded-lg px-3 py-2 text-sm font-semibold text-[#101828] hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
          >
            Login
          </Link>
          <Link
            href="/book-demo"
            className="rounded-lg border border-border bg-card px-3.5 py-2 text-sm font-semibold text-[#101828] hover:bg-muted focus-visible:outline-2 focus-visible:outline-[#008673]"
          >
            Book a Demo
          </Link>
          <Link
            href="/signup"
            className="rounded-lg bg-[#008673] px-4 py-2 text-sm font-semibold text-white hover:bg-[#006F60] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#008673]"
          >
            Get Started
          </Link>
        </div>

        {/* Mobile menu trigger */}
        <button
          type="button"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] lg:hidden"
          aria-expanded={mobileOpen}
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          onClick={() => setMobileOpen((v) => !v)}
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="max-h-[80vh] overflow-y-auto border-t border-border bg-card px-4 py-4 lg:hidden">
          <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Platform</p>
          <div className="mt-2 grid gap-1">
            {PLATFORM_LINKS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className="rounded-lg px-3 py-2 text-sm font-medium text-[#101828] hover:bg-muted"
              >
                {item.title}
              </Link>
            ))}
          </div>
          <p className="mt-4 text-xs font-semibold tracking-wider text-muted-foreground uppercase">Company</p>
          <div className="mt-2 grid grid-cols-2 gap-1">
            {[
              { href: '/pricing', label: 'Pricing' },
              { href: '/integrations', label: 'Integrations' },
              { href: '/about', label: 'About' },
              { href: '/contact', label: 'Contact' },
              { href: '/privacy', label: 'Privacy' },
              { href: '/terms', label: 'Terms' },
            ].map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className="rounded-lg px-3 py-2 text-sm font-medium text-[#101828] hover:bg-muted"
              >
                {item.label}
              </Link>
            ))}
          </div>
          <div className="mt-5 grid gap-2 border-t border-border pt-4">
            <Link
              href="/signup"
              onClick={() => setMobileOpen(false)}
              className="rounded-lg bg-[#008673] px-4 py-2.5 text-center text-sm font-semibold text-white"
            >
              Get Started
            </Link>
            <div className="grid grid-cols-2 gap-2">
              <Link
                href="/book-demo"
                onClick={() => setMobileOpen(false)}
                className="rounded-lg border border-border px-3 py-2 text-center text-sm font-semibold text-[#101828]"
              >
                Book a Demo
              </Link>
              <Link
                href="/login"
                onClick={() => setMobileOpen(false)}
                className="rounded-lg border border-border px-3 py-2 text-center text-sm font-semibold text-[#101828]"
              >
                Login
              </Link>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
