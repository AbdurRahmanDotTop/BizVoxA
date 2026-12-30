import { Building2, Palette, ShieldCheck } from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';

export default function AgencyDashboardPage() {
  return (
    <div className="space-y-6 p-6">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold text-foreground">Agency &amp; Client Workspaces</h1>
          <StatusBadge status="beta" />
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Provision isolated client workspaces, switch safely with role-scoped memberships, and enable white-label branding when entitled.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {[
          { label: 'Client Workspaces', desc: 'Strictly isolated via tenant_id + RLS + agency_client_links', icon: Building2 },
          { label: 'Role-Scoped Access', desc: 'Agency staff only see assigned client tenants', icon: ShieldCheck },
          { label: 'White-label Branding', desc: 'Entitlement-gated custom domain & brand settings', icon: Palette },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-card p-5">
            <card.icon className="h-4 w-4 text-[#008673]" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-foreground">{card.label}</p>
            <p className="mt-1 text-xs text-muted-foreground">{card.desc}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
