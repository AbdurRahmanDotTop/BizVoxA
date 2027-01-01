'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  Building2,
  Coins,
  CreditCard,
  DatabaseBackup,
  Flag,
  Landmark,
  LayoutDashboard,
  LifeBuoy,
  Mail,
  Menu,
  Plug,
  QrCode,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Tag,
  Users,
  X,
} from 'lucide-react';
import { BizVoxaLogo } from '@/components/bizvoxa/bizvoxa-logo';
import { TrackingTagsAdmin } from '@/components/bizvoxa/tracking-tags-admin';
import { CompaniesPanel } from './companies-panel';
import { UsersPanel } from './users-panel';
import { FlagsCmsPanel, PlansPanel, SettingsPanel } from './plans-flags-settings-panels';
import { PlatformGatewaysPanel } from './platform-gateways-panel';
import { BrandingCurrenciesPanel } from './branding-currencies-panel';
import { EntitlementsPanel } from './entitlements-panel';
import { EmailTemplatesPanel } from './email-templates-panel';
import { AuditLogsPanel, IntegrationsPanel, SupportInquiriesPanel } from './ops-integrations-audit-panels';
import { ContactFormsAdminPanel } from './contact-forms-admin-panel';
import { CommerceAdminPanel } from './commerce-admin-panel';
import { BackupsPanel } from './backups-panel';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './admin-ui';
import { formatBytes, formatDateTime } from './types';

type TabKey =
  | 'overview'
  | 'companies'
  | 'users'
  | 'plans'
  | 'platform-gateways'
  | 'branding-currencies'
  | 'entitlements'
  | 'flags'
  | 'settings'
  | 'integrations'
  | 'commerce'
  | 'contact-forms'
  | 'support'
  | 'backups'
  | 'emails'
  | 'tracking'
  | 'audit';

interface OverviewData {
  counts: {
    tenantsTotal: number;
    tenantsActive: number;
    tenantsSuspended: number;
    usersTotal: number;
    plansTotal: number;
    subscriptionsActive: number;
    featureFlagsTotal: number;
    trackingTagsTotal: number;
    trackingTagsEnabled: number;
    inquiriesOpen: number;
    backupsTotal: number;
    backupsSizeBytes: number;
    schedulesActive: number;
    supportSessionsOpen: number;
  };
  recentAudit: Array<{ id: string; action: string; target_type: string; created_at: string }>;
}

const NAV_ITEMS: ReadonlyArray<{ key: TabKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'companies', label: 'Companies / Tenants', icon: Building2 },
  { key: 'users', label: 'Users & Roles', icon: Users },
  { key: 'plans', label: 'Plans & Billing', icon: CreditCard },
  { key: 'platform-gateways', label: 'Platform Gateways & Revenue', icon: Landmark },
  { key: 'branding-currencies', label: 'Branding & Currencies', icon: Coins },
  { key: 'entitlements', label: 'Features & Entitlements', icon: ShieldCheck },
  { key: 'flags', label: 'Modules, Flags & CMS', icon: Flag },
  { key: 'settings', label: 'Platform Settings', icon: Settings },
  { key: 'integrations', label: 'Integrations', icon: Plug },
  { key: 'commerce', label: 'Commerce & Bookings', icon: ShoppingBag },
  { key: 'contact-forms', label: 'Contact Forms & CRM', icon: QrCode },
  { key: 'support', label: 'Support & Inquiries', icon: LifeBuoy },
  { key: 'backups', label: 'Backups & Recovery', icon: DatabaseBackup },
  { key: 'emails', label: 'Email Templates', icon: Mail },
  { key: 'tracking', label: 'GTM & Tawk.to', icon: Tag },
  { key: 'audit', label: 'Audit Logs', icon: ScrollText },
];

const VALID_TABS = new Set<string>(NAV_ITEMS.map((i) => i.key));

export function SuperAdminControlCenter({ operatorEmail }: { operatorEmail?: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get('tab') ?? 'overview';
  const tab: TabKey = VALID_TABS.has(rawTab) ? (rawTab as TabKey) : 'overview';

  const setTab = useCallback(
    (next: TabKey) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set('tab', next);
      router.replace(`/admin?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const fetchOverview = useCallback(async () => {
    const res = await fetch('/api/admin/overview', { cache: 'no-store' });
    const data = await readApiJson<OverviewData & { error?: string }>(res, 'Could not load overview metrics');
    setOverview(data);
  }, []);

  const loadOverview = useCallback(async () => {
    await runAction('overview:refresh', 'Refreshing platform overview...', fetchOverview, 'Overview metrics updated.');
  }, [fetchOverview, runAction]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/overview', { cache: 'no-store' });
        const data = await readApiJson<OverviewData & { error?: string }>(res, 'Could not load overview metrics');
        if (!cancelled) setOverview(data);
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load overview.' });
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {drawerOpen && (
        <button
          type="button"
          aria-label="Close admin menu"
          onClick={() => setDrawerOpen(false)}
          className="fixed inset-0 z-30 bg-[#101828]/50 backdrop-blur-xs lg:hidden"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-border bg-card transition-transform lg:static lg:translate-x-0 ${
          drawerOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        aria-label="Super Admin navigation"
      >
        <div className="flex h-16 items-center justify-between border-b border-border px-4">
          <Link href="/admin?tab=overview" className="flex items-center gap-2.5">
            <BizVoxaLogo variant="icon" className="h-8 w-8" />
            <div>
              <p className="text-sm font-extrabold tracking-tight text-[#101828] dark:text-foreground">BizVoxa</p>
              <p className="text-[10px] font-semibold tracking-wider text-[#006B5C] uppercase">Control Center</p>
            </div>
          </Link>
          <button type="button" onClick={() => setDrawerOpen(false)} aria-label="Close menu" className="rounded p-1 lg:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4">
          <ul className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const active = tab === item.key;
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      setTab(item.key);
                      setDrawerOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors ${
                      active
                        ? 'bg-[#E6F4EE] text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#00BFA6]'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="border-t border-border p-4 pb-20 text-xs lg:pb-20">
          <p className="truncate font-mono text-muted-foreground" title={operatorEmail}>{operatorEmail ?? 'super_admin'}</p>
          <Link href="/dashboard" className="mt-2 inline-flex font-semibold text-[#006B5C] hover:underline">
            ← Switch to Workspace
          </Link>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-border bg-card px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open admin menu"
              className="rounded-md border border-border p-2 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <h1 className="text-base font-extrabold tracking-tight sm:text-lg">
                Super Admin Console
              </h1>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 text-xs font-semibold text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Zero plaintext tenant secrets
          </span>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-8">
          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">Centralized Super Admin overview — click any card to manage its module.</p>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void loadOverview()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'overview:refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {busyKey === 'overview:refresh' ? 'Refreshing...' : 'Refresh Overview'}
                </button>
              </div>
              <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  { label: 'Companies / Tenants', value: `${overview?.counts.tenantsTotal ?? '—'}`, sub: `${overview?.counts.tenantsActive ?? 0} active · ${overview?.counts.tenantsSuspended ?? 0} suspended`, icon: Building2, go: 'companies' as TabKey },
                  { label: 'Platform Users', value: `${overview?.counts.usersTotal ?? '—'}`, sub: `${overview?.counts.subscriptionsActive ?? 0} active subs`, icon: Users, go: 'users' as TabKey },
                  { label: 'Backups Stored', value: `${overview?.counts.backupsTotal ?? '—'}`, sub: `${formatBytes(overview?.counts.backupsSizeBytes)} · ${overview?.counts.schedulesActive ?? 0} schedules`, icon: DatabaseBackup, go: 'backups' as TabKey },
                  { label: 'Tracking Tags', value: `${overview?.counts.trackingTagsEnabled ?? 0}/${overview?.counts.trackingTagsTotal ?? 0}`, sub: 'GTM / GA4 / Tawk.to live', icon: Tag, go: 'tracking' as TabKey },
                ].map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => setTab(c.go)}
                    className="rounded-xl border border-border bg-card p-5 text-left transition hover:border-[#009F88]/60"
                  >
                    <c.icon className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
                    <p className="mt-3 text-xs font-medium text-muted-foreground">{c.label}</p>
                    <p className="mt-1 text-2xl font-extrabold text-foreground">{c.value}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{c.sub}</p>
                  </button>
                ))}
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-border bg-card p-5">
                  <h2 className="text-sm font-bold">Quick Platform Actions</h2>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => setTab('companies')} className="rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">Manage Companies</button>
                    <button type="button" onClick={() => setTab('users')} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">Create / Manage Users</button>
                    <button type="button" onClick={() => setTab('platform-gateways')} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">Platform Gateways &amp; Approvals</button>
                    <button type="button" onClick={() => setTab('branding-currencies')} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">Branding &amp; Currencies</button>
                    <button type="button" onClick={() => setTab('backups')} className="rounded-lg bg-[#101828] px-3 py-1.5 text-xs font-semibold text-white">Company &amp; Platform Backups</button>
                    <button type="button" onClick={() => setTab('tracking')} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">GTM &amp; Tawk.to CRUD</button>
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card p-5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold">Recent Audit Activity</h2>
                    <button type="button" onClick={() => setTab('audit')} className="text-xs font-semibold text-[#006B5C] hover:underline">View all</button>
                  </div>
                  <ul className="mt-3 divide-y divide-border text-xs">
                    {(overview?.recentAudit ?? []).slice(0, 5).map((a) => (
                      <li key={a.id} className="flex items-center justify-between py-1.5">
                        <span className="font-mono font-medium">{a.action}</span>
                        <span className="text-muted-foreground">{formatDateTime(a.created_at)}</span>
                      </li>
                    ))}
                    {(overview?.recentAudit ?? []).length === 0 && (
                      <li className="py-2 text-muted-foreground">No audit events yet.</li>
                    )}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {tab === 'companies' && <CompaniesPanel onBackupCreated={() => void loadOverview()} />}
          {tab === 'users' && <UsersPanel />}
          {tab === 'plans' && <PlansPanel />}
          {tab === 'platform-gateways' && <PlatformGatewaysPanel />}
          {tab === 'branding-currencies' && <BrandingCurrenciesPanel />}
          {tab === 'entitlements' && <EntitlementsPanel />}
          {tab === 'flags' && <FlagsCmsPanel />}
          {tab === 'settings' && <SettingsPanel />}
          {tab === 'integrations' && <IntegrationsPanel />}
          {tab === 'commerce' && <CommerceAdminPanel />}
          {tab === 'contact-forms' && <ContactFormsAdminPanel />}
          {tab === 'support' && <SupportInquiriesPanel />}
          {tab === 'backups' && <BackupsPanel />}
          {tab === 'emails' && <EmailTemplatesPanel />}
          {tab === 'tracking' && <div className="-mt-8"><TrackingTagsAdmin /></div>}
          {tab === 'audit' && <AuditLogsPanel />}
        </main>
      </div>
    </div>
  );
}
