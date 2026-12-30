import Link from 'next/link';
import { Mail, MapPin, Phone } from 'lucide-react';
import { BIZVOXA_BUSINESS } from '@/lib/cms/catalog';
import { BizVoxaLogo } from './bizvoxa-logo';

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-card">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 md:grid-cols-2 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <Link href="/" className="inline-flex items-center" aria-label="BizVoxa home">
              <BizVoxaLogo />
            </Link>
            <p className="mt-4 max-w-sm text-sm leading-6 text-[#475467]">
              {BIZVOXA_BUSINESS.tagline} Official Meta WhatsApp Business Platform / Cloud API only.
            </p>
            <address className="mt-5 space-y-2 text-sm not-italic text-[#475467]">
              <p className="flex items-center gap-2">
                <Mail className="h-4 w-4 shrink-0 text-[#008673]" aria-hidden="true" />
                <a
                  href={`mailto:${BIZVOXA_BUSINESS.supportEmail}`}
                  className="hover:text-[#008673] hover:underline"
                >
                  {BIZVOXA_BUSINESS.supportEmail}
                </a>
              </p>
              <p className="flex flex-wrap items-center gap-2">
                <Phone className="h-4 w-4 shrink-0 text-[#008673]" aria-hidden="true" />
                <a href="tel:+917542908913" className="hover:text-[#008673] hover:underline">
                  {BIZVOXA_BUSINESS.phones[0]}
                </a>
                <span aria-hidden="true">·</span>
                <a href="tel:+917320085578" className="hover:text-[#008673] hover:underline">
                  {BIZVOXA_BUSINESS.phones[1]}
                </a>
              </p>
              <p className="flex items-start gap-2">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#008673]" aria-hidden="true" />
                <span>{BIZVOXA_BUSINESS.address}</span>
              </p>
            </address>
          </div>

          <div>
            <h2 className="text-xs font-bold tracking-wider text-[#101828] uppercase">Platform</h2>
            <ul className="mt-3 space-y-2 text-sm text-[#475467]">
              <li><Link href="/platform" className="hover:text-[#008673]">Overview</Link></li>
              <li><Link href="/whatsapp-business-api" className="hover:text-[#008673]">WhatsApp API</Link></li>
              <li><Link href="/whatsapp-marketing" className="hover:text-[#008673]">Marketing & Broadcast</Link></li>
              <li><Link href="/shared-inbox-crm" className="hover:text-[#008673]">Shared Inbox & CRM</Link></li>
              <li><Link href="/automation-chatbots" className="hover:text-[#008673]">Automation & Chatbots</Link></li>
              <li><Link href="/ai-agents" className="hover:text-[#008673]">AI Agents</Link></li>
            </ul>
          </div>

          <div>
            <h2 className="text-xs font-bold tracking-wider text-[#101828] uppercase">Commerce & Ops</h2>
            <ul className="mt-3 space-y-2 text-sm text-[#475467]">
              <li><Link href="/appointment-booking" className="hover:text-[#008673]">Booking & Seats</Link></li>
              <li><Link href="/payments-qr" className="hover:text-[#008673]">Payments & QR</Link></li>
              <li><Link href="/integrations" className="hover:text-[#008673]">Integrations & API</Link></li>
              <li><Link href="/pricing" className="hover:text-[#008673]">Pricing</Link></li>
              <li><Link href="/book-demo" className="hover:text-[#008673]">Book a Demo</Link></li>
            </ul>
          </div>

          <div>
            <h2 className="text-xs font-bold tracking-wider text-[#101828] uppercase">Company & Legal</h2>
            <ul className="mt-3 space-y-2 text-sm text-[#475467]">
              <li><Link href="/about" className="hover:text-[#008673]">About</Link></li>
              <li><Link href="/contact" className="hover:text-[#008673]">Contact</Link></li>
              <li><Link href="/privacy" className="hover:text-[#008673]">Privacy Policy</Link></li>
              <li><Link href="/terms" className="hover:text-[#008673]">Terms of Service</Link></li>
              <li><Link href="/acceptable-use" className="hover:text-[#008673]">Acceptable Use</Link></li>
              <li><Link href="/refund-cancellation" className="hover:text-[#008673]">Refund & Cancellation</Link></li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col gap-3 border-t border-border pt-6 text-xs text-[#667085] sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} BizVoxa. All rights reserved.</p>
          <p>
            Meta messaging charges, AI provider usage, and payment-gateway fees are billed separately by each provider.
          </p>
        </div>
      </div>
    </footer>
  );
}
