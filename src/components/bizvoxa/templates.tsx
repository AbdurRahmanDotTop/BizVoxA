import Link from 'next/link';
import { AlertTriangle, ChevronRight, Check } from 'lucide-react';
import { BIZVOXA_BUSINESS, type ReleaseStatus } from '@/lib/cms/catalog';
import { StatusBadge } from './status-badge';

export function Breadcrumbs({
  items,
}: {
  items: readonly { label: string; href?: string }[];
}) {
  return (
    <nav aria-label="Breadcrumb" className="mb-6 flex flex-wrap items-center gap-1.5 text-xs text-[#667085]">
      <Link href="/" className="hover:text-[#008673]">Home</Link>
      {items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-1.5">
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          {item.href ? (
            <Link href={item.href} className="hover:text-[#008673]">{item.label}</Link>
          ) : (
            <span className="font-semibold text-[#101828]" aria-current="page">{item.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

export function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <figure className="overflow-hidden rounded-xl border border-[#263449] bg-[#0B1220]">
      {label && (
        <figcaption className="border-b border-[#263449] px-4 py-2 font-mono text-[11px] text-[#A7B2C2]">
          {label}
        </figcaption>
      )}
      <pre
        tabIndex={0}
        aria-label={label ?? 'Code sample'}
        className="overflow-x-auto p-4 font-mono text-xs leading-6 text-[#F5F8FC] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#00BFA6]"
      >
        <code>{code}</code>
      </pre>
    </figure>
  );
}

export function ProductPageTemplate({
  title,
  breadcrumb,
  status,
  headline,
  summary,
  capabilities,
  disclosure,
  children,
}: {
  title: string;
  breadcrumb: string;
  status: ReleaseStatus;
  headline: string;
  summary: string;
  capabilities: readonly { title: string; detail: string }[];
  disclosure: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Platform', href: '/platform' }, { label: breadcrumb }]} />
      <div className="max-w-3xl">
        <StatusBadge status={status} />
        <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-[#101828] sm:text-4xl lg:text-5xl">
          {headline}
        </h1>
        <p className="mt-4 text-base leading-7 text-[#475467] sm:text-lg">{summary}</p>
        <p className="mt-3 text-xs font-medium text-[#667085]">{disclosure}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/signup"
            className="rounded-lg bg-[#008673] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#006F60]"
          >
            Get Started
          </Link>
          <Link
            href="/book-demo"
            className="rounded-lg border border-border bg-card px-5 py-2.5 text-sm font-semibold text-[#101828] hover:bg-muted"
          >
            Book a Demo
          </Link>
        </div>
      </div>

      <section className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label={title}>
        {capabilities.map((cap) => (
          <div key={cap.title} className="rounded-xl border border-border bg-card p-5">
            <div className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#E6F4EE] text-[#008673]">
              <Check className="h-4 w-4" aria-hidden="true" />
            </div>
            <h2 className="mt-3 text-base font-bold text-[#101828]">{cap.title}</h2>
            <p className="mt-1.5 text-sm leading-6 text-[#475467]">{cap.detail}</p>
          </div>
        ))}
      </section>

      {children && <div className="mt-12">{children}</div>}
    </div>
  );
}

export function LegalPageTemplate({
  title,
  lastUpdated = '30 December 2026',
  sections,
}: {
  title: string;
  lastUpdated?: string;
  sections: readonly { heading: string; body: string }[];
}) {
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: title }]} />
      <div
        role="note"
        className="mb-8 flex items-start gap-3 rounded-xl border border-[#9A4430]/30 bg-[#FFEDE9] p-4 text-sm text-[#5D1807]"
      >
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <p>
          <strong>Draft Legal Layout</strong> — Requires qualified Indian legal/CA review before public launch. Not legal advice.
        </p>
      </div>
      <h1 className="text-3xl font-extrabold tracking-tight text-[#101828]">{title}</h1>
      <p className="mt-2 text-xs text-[#667085]">Last updated: {lastUpdated}</p>
      <div className="mt-8 space-y-6 rounded-xl border border-border bg-card p-6 sm:p-8">
        {sections.map((s) => (
          <section key={s.heading}>
            <h2 className="text-lg font-bold text-[#101828]">{s.heading}</h2>
            <p className="mt-2 text-sm leading-6 text-[#475467]">{s.body}</p>
          </section>
        ))}
        <section className="border-t border-border pt-5 text-sm text-[#475467]">
          <h2 className="font-bold text-[#101828]">Grievance & Contact Details</h2>
          <p className="mt-1">
            Email: <a href={`mailto:${BIZVOXA_BUSINESS.supportEmail}`} className="font-semibold text-[#008673] underline">{BIZVOXA_BUSINESS.supportEmail}</a> · Phone: <a href="tel:+917542908913" className="hover:underline">{BIZVOXA_BUSINESS.phones[0]}</a>, <a href="tel:+917320085578" className="hover:underline">{BIZVOXA_BUSINESS.phones[1]}</a>
          </p>
          <p className="mt-1">Address: {BIZVOXA_BUSINESS.address}</p>
        </section>
      </div>
    </div>
  );
}
