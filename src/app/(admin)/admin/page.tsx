import Link from 'next/link';
import { ShieldCheck, Layers, Flag, ScrollText, Users } from 'lucide-react';
import { getPublicPricingPayload } from '@/lib/cms/catalog';
import { requirePlatformRole } from '@/lib/auth/platform';
import { TrackingTagsAdmin } from '@/components/bizvoxa/tracking-tags-admin';

export const dynamic = 'force-dynamic';

export default async function SuperAdminDashboardPage() {
  // Always verify platform role on the server — never rely on client UI hiding.
  let authorized = false;
  let errorMessage = '';
  try {
    await requirePlatformRole('super_admin');
    authorized = true;
  } catch (err) {
    errorMessage =
      err instanceof Error ? err.message : 'Platform operator access required.';
  }

  if (!authorized) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-20">
        <div className="rounded-xl border border-border bg-card p-8">
          <h1 className="text-xl font-bold text-foreground">
            Super Admin Access Restricted
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">{errorMessage}</p>
          <p className="mt-4 text-xs text-muted-foreground">
            Platform operator accounts require an explicit{' '}
            <code className="font-mono">platform_role_assignments</code> record
            and MFA. Zero tenant plaintext credentials are ever exposed here.
          </p>
          <Link
            href="/dashboard"
            className="mt-6 inline-flex rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
          >
            Return to workspace
          </Link>
        </div>
      </main>
    );
  }

  const cms = getPublicPricingPayload();

  return (
    <main className="mx-auto max-w-7xl px-6 py-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold tracking-wider text-[#006B5C] uppercase">
            BizVoxa Platform Control Plane
          </p>
          <h1 className="mt-1 text-3xl font-extrabold tracking-tight text-foreground">
            Super Admin Console
          </h1>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-semibold text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-[#006B5C]" />
          Zero plaintext tenant secrets
        </span>
      </div>

      <section className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Public Plans (CMS)', value: String(cms.plans.length), icon: Layers },
          { label: 'Service Families', value: String(cms.services.length), icon: Flag },
          { label: 'Pricing Approval', value: 'Pending Owner', icon: ScrollText },
          { label: 'Support Sessions', value: 'Time-boxed RO', icon: Users },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-card p-5">
            <card.icon className="h-4 w-4 text-[#006B5C]" />
            <p className="mt-3 text-xs font-medium text-muted-foreground">{card.label}</p>
            <p className="mt-1 text-lg font-bold text-foreground">{card.value}</p>
          </div>
        ))}
      </section>

      <section className="mt-8 rounded-xl border border-border bg-card p-6">
        <h2 className="text-lg font-bold text-foreground">Plan & Pricing Catalog (CMS)</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          All subscription rates remain placeholders until approved by the owner. Pass-through Meta, AI, and payment-gateway fees are always disclosed separately.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                <th className="py-2 pr-4">Plan</th>
                <th className="py-2 pr-4">Monthly</th>
                <th className="py-2 pr-4">Annual</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {cms.plans.map((p) => (
                <tr key={p.code} className="border-b border-border/60">
                  <td className="py-3 pr-4 font-semibold text-foreground">{p.name}</td>
                  <td className="py-3 pr-4 font-mono text-xs text-muted-foreground">
                    {p.monthlyLabel}
                  </td>
                  <td className="py-3 pr-4 font-mono text-xs text-muted-foreground">
                    {p.annualLabel}
                  </td>
                  <td className="py-3 text-xs text-muted-foreground">
                    {p.isCustomQuote ? 'Custom contract' : 'Placeholder'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <TrackingTagsAdmin />
    </main>
  );
}
