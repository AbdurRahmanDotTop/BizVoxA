'use client';

import { useCallback, useEffect, useState } from 'react';
import { Building2, RefreshCw, ShieldCheck } from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';

interface ClientTenantRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  created_at: string;
}

export function AgencyConsole() {
  const [clients, setClients] = useState<ClientTenantRow[]>([]);
  const [agencyEnabled, setAgencyEnabled] = useState<boolean | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadClients = useCallback(async () => {
    setFeedback(null);
    try {
      const res = await fetch('/api/v1/agency/clients');
      if (!res.ok) {
        setFeedback('Live agency workspace links are awaiting migration 082 on your connected Supabase project.');
        return;
      }
      const body = (await res.json()) as { data?: ClientTenantRow[]; isAgencyEnabled?: boolean };
      setClients(body.data ?? []);
      setAgencyEnabled(Boolean(body.isAgencyEnabled));
    } catch {
      setFeedback('Unable to reach agency API endpoint.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/v1/agency/clients');
        if (cancelled) return;
        if (!res.ok) {
          setFeedback('Live agency workspace links are awaiting migration 082 on your connected Supabase project.');
          return;
        }
        const body = (await res.json()) as { data?: ClientTenantRow[]; isAgencyEnabled?: boolean };
        if (cancelled) return;
        setClients(body.data ?? []);
        setAgencyEnabled(Boolean(body.isAgencyEnabled));
      } catch {
        if (!cancelled) setFeedback('Unable to reach agency API endpoint.');
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleProvision(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/agency/clients', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, slug }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not provision client workspace.');
      return;
    }
    setName('');
    setSlug('');
    setFeedback('Client workspace provisioned and isolated via agency_client_links.');
    await loadClients();
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Agency &amp; Client Workspaces</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Provision isolated client workspaces, switch safely with role-scoped memberships, and enable white-label branding when entitled.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadClients()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {feedback && (
        <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm text-foreground">
          {feedback}
        </div>
      )}

      {agencyEnabled === false && (
        <div className="flex items-start gap-2 rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />
          <span>
            Agency multi-client provisioning requires <code className="font-mono">is_agency = true</code> on your tenant plan entitlement.
          </span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Provision Client Workspace</h2>
          </div>
          <form onSubmit={(e) => void handleProvision(e)} className="mt-4 space-y-3">
            <label className="block text-xs font-medium text-foreground">
              Client workspace name
              <input
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Acme Dental Clinic"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="block text-xs font-medium text-foreground">
              Unique slug
              <input
                required
                pattern="^[a-z0-9][a-z0-9\-]{1,62}[a-z0-9]$"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                placeholder="e.g. acme-dental"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground"
              />
            </label>
            <button
              type="submit"
              className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
            >
              Create client workspace
            </button>
          </form>
        </section>

        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="text-base font-semibold text-foreground">Linked Clients ({clients.length})</h2>
          <ul className="mt-4 divide-y divide-border text-sm">
            {clients.length === 0 ? (
              <li className="py-3 text-muted-foreground">No client workspaces provisioned yet.</li>
            ) : (
              clients.map((c) => (
                <li key={c.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-foreground">{c.name}</p>
                    <p className="font-mono text-xs text-muted-foreground">{c.slug}</p>
                  </div>
                  <span className="font-mono text-xs text-foreground">{c.status}</span>
                </li>
              ))
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}
