'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './admin-ui';
import { StatusPill } from './types';

interface PendingAlert {
  id: string;
  severity: 'warn' | 'error';
  code: string;
  message: string;
  detectedAt: string;
  resolved?: boolean;
}

interface SyncRunRow {
  id: string;
  trigger_source: 'manual' | 'scheduled' | 'api_cron';
  status: string;
  started_at: string;
  completed_at: string | null;
  next_scheduled_at: string | null;
  effective_date_detected: string | null;
  currencies_synced: number;
  markets_synced: number;
  records_inserted: number;
  records_updated: number;
  pending_alerts_json?: PendingAlert[];
  error_message: string | null;
}

interface RatePreviewRow {
  currency_code: string;
  market: string;
  calling_codes: string[];
  category: string;
  rate_type: 'list_rate' | 'volume_tier';
  tier_from: number;
  tier_to: number | null;
  rate_display: string;
  vs_list_rate: number | null;
}

interface AdminMetaPricingResponse {
  error?: string;
  sourceUrl: string;
  verificationStatus: string;
  currentStatus: string;
  lastSuccessAt: string | null;
  lastCheckedAt: string | null;
  nextScheduledAt: string | null;
  latestEffectiveDate: string | null;
  activeVersionTag: string | null;
  totalActiveRecords: number;
  currenciesSynced: number;
  marketsSynced: number;
  lastRecordsUpdated: number;
  pendingAlerts: PendingAlert[];
  selectedCurrency: string;
  supportedCurrencies: string[];
  rates: RatePreviewRow[];
  history: SyncRunRow[];
}

function fmtIst(iso: string | null | undefined): string {
  if (!iso) return 'Not yet run';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  })} IST`;
}

function fmtEffective(isoDate: string | null | undefined): string {
  if (!isoDate) return 'Pending verification';
  const d = new Date(isoDate.length === 10 ? `${isoDate}T00:00:00Z` : isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Super Admin WhatsApp (Meta) Pricing & Data Management panel embedded
 * inside `/admin?tab=plans`. Triggers the exact same `syncMetaWhatsAppPricing()`
 * engine as the 24-hour Cloudflare Cron Trigger.
 */
export function MetaWhatsAppPricingPanel() {
  const [data, setData] = useState<AdminMetaPricingResponse | null>(null);
  const [currency, setCurrency] = useState('INR');
  const [search, setSearch] = useState('');
  const [showTiers, setShowTiers] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const fetchStatus = useCallback(async (cur: string, q: string) => {
    const res = await fetch(
      `/api/admin/meta-pricing?currency=${encodeURIComponent(cur)}&search=${encodeURIComponent(q)}`,
      { cache: 'no-store' }
    );
    const body = await readApiJson<AdminMetaPricingResponse>(res, 'Could not load Meta pricing sync status');
    setData(body);
    return body;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch(`/api/admin/meta-pricing?currency=INR`, { cache: 'no-store' });
        const body = await readApiJson<AdminMetaPricingResponse>(res, 'Could not load Meta pricing sync status');
        if (!cancelled) setData(body);
      } catch (err) {
        if (!cancelled) {
          setFeedback({
            tone: 'err',
            text: err instanceof Error ? err.message : 'Failed to load Meta WhatsApp pricing status.',
          });
        }
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [setFeedback]);

  async function handleCurrencyChange(nextCur: string) {
    setCurrency(nextCur);
    await runAction('filter', `Loading ${nextCur} verified Meta rates...`, async () => {
      await fetchStatus(nextCur, search);
    });
  }

  async function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    await runAction('search', 'Filtering verified markets...', async () => {
      await fetchStatus(currency, search);
    });
  }

  async function triggerSync(force = false) {
    await runAction(
      'meta-sync',
      'Synchronizing official Meta WhatsApp rate cards & policy markers...',
      async () => {
        const res = await fetch('/api/admin/meta-pricing/sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ force }),
        });
        const body = await readApiJson<{ ok?: boolean; data?: { message?: string; status?: string }; error?: string }>(
          res,
          'Meta pricing sync failed — previous verified data retained'
        );
        await fetchStatus(currency, search);
        return body.data?.message || 'Meta WhatsApp pricing synchronized.';
      },
      (msg) => String(msg)
    );
  }

  async function resolveAlert(runId: string, alertId: string) {
    await runAction(
      `alert:${alertId}`,
      'Marking alert reviewed...',
      async () => {
        const res = await fetch('/api/admin/meta-pricing/alerts', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ runId, alertId }),
        });
        await readApiJson(res, 'Could not mark alert reviewed');
        await fetchStatus(currency, search);
      },
      'Pending verification alert marked as reviewed.'
    );
  }

  // Group preview rows per market
  const listRates = (data?.rates ?? []).filter((r) => r.rate_type === 'list_rate');
  const marketMap = new Map<string, { callingCodes: string[]; cats: Record<string, string> }>();
  for (const r of listRates) {
    const entry = marketMap.get(r.market) ?? { callingCodes: r.calling_codes, cats: {} };
    entry.cats[r.category] = r.rate_display;
    marketMap.set(r.market, entry);
  }
  const marketsList = Array.from(marketMap.entries()).sort(([a], [b]) => {
    if (a === 'India') return -1;
    if (b === 'India') return 1;
    return a.localeCompare(b);
  });
  const tierRows = (data?.rates ?? []).filter((r) => r.rate_type === 'volume_tier');
  const latestRunWithAlerts = data?.history.find((h) => (h.pending_alerts_json ?? []).some((a) => !a.resolved));

  return (
    <section className="space-y-5 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-bold text-[#101828]">
            <ShieldCheck className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            WhatsApp (Meta) Pricing &amp; Data Management
          </h3>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-[#475467]">
            Syncs official Meta rate cards (16 currencies, list rates &amp; volume tiers) and dynamic FAQs on{' '}
            <code className="font-mono text-[11px]">/pricing</code>. Auto-runs every 24 hours via Cloudflare Cron Trigger
            (03:00 UTC / 08:30 AM IST). Verified data is never overwritten on failure.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={data?.sourceUrl || 'https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing'}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium text-[#101828] hover:bg-muted"
          >
            Meta Source
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void runAction('refresh', 'Refreshing sync status...', () => fetchStatus(currency, search), 'Sync status refreshed.')}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void triggerSync(false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C] disabled:opacity-60"
          >
            {busyKey === 'meta-sync' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {busyKey === 'meta-sync' ? 'Syncing with Meta...' : 'Update WhatsApp (Meta) Data'}
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {initialLoading && !data ? (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-background p-4 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#006B5C]" aria-hidden="true" />
          Loading Meta pricing sync telemetry...
        </div>
      ) : null}

      {/* Status KPIs */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-lg border border-border bg-background p-3">
          <p className="text-[11px] font-medium text-[#667085]">Sync Status</p>
          <div className="mt-1.5">
            <StatusPill
              status={
                data?.currentStatus === 'completed' || data?.currentStatus === 'unchanged'
                  ? 'active'
                  : data?.currentStatus === 'pending_verification'
                    ? 'pending'
                    : data?.currentStatus === 'failed'
                      ? 'failed'
                      : 'draft'
              }
            />
          </div>
          <p className="mt-1 text-[11px] text-[#475467]">{data?.verificationStatus?.replaceAll('_', ' ') ?? '—'}</p>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <p className="text-[11px] font-medium text-[#667085]">Last Successful Sync</p>
          <p className="mt-1 font-mono text-xs font-semibold text-[#101828]">{fmtIst(data?.lastSuccessAt)}</p>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <p className="flex items-center gap-1 text-[11px] font-medium text-[#667085]">
            <Clock className="h-3 w-3" aria-hidden="true" /> Next Scheduled (24h)
          </p>
          <p className="mt-1 font-mono text-xs font-semibold text-[#101828]">
            {data?.nextScheduledAt ? fmtIst(data.nextScheduledAt) : 'Daily · 08:30 AM IST'}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <p className="text-[11px] font-medium text-[#667085]">Meta Effective Date</p>
          <p className="mt-1 font-mono text-xs font-semibold text-[#101828]">
            {fmtEffective(data?.latestEffectiveDate)}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <p className="text-[11px] font-medium text-[#667085]">Verified Rate Records</p>
          <p className="mt-1 font-mono text-xs font-semibold text-[#101828]">
            {(data?.totalActiveRecords ?? 0).toLocaleString('en-IN')} rows
          </p>
          <p className="mt-0.5 text-[11px] text-[#475467]">
            {data?.currenciesSynced ?? 0} currencies · {data?.marketsSynced ?? 0} markets
          </p>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <p className="text-[11px] font-medium text-[#667085]">Pending Alerts</p>
          <p
            className={`mt-1 flex items-center gap-1 font-mono text-xs font-semibold ${
              (data?.pendingAlerts.length ?? 0) > 0 ? 'text-[#9A4430]' : 'text-[#006B5C]'
            }`}
          >
            {(data?.pendingAlerts.length ?? 0) > 0 ? (
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {data?.pendingAlerts.length ?? 0} alert(s)
          </p>
          <p className="mt-0.5 text-[11px] text-[#475467]">Last Δ: {data?.lastRecordsUpdated ?? 0} updated</p>
        </div>
      </div>

      {/* Pending Verification Alerts */}
      {data && data.pendingAlerts.length > 0 && latestRunWithAlerts && (
        <div className="rounded-lg border border-[#9A4430]/30 bg-[#FFEDE9] p-4">
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-[#5D1807]">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            Pending Verification Alerts (Admin Review Required)
          </h4>
          <ul className="mt-2 space-y-2">
            {data.pendingAlerts.map((alert) => (
              <li
                key={alert.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#9A4430]/20 bg-white px-3 py-2 text-xs text-[#182230]"
              >
                <div>
                  <span className="font-mono text-[10px] font-semibold uppercase text-[#9A4430]">{alert.code}</span>
                  <p>{alert.message}</p>
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void resolveAlert(latestRunWithAlerts.id, alert.id)}
                  className="rounded border border-border bg-background px-2.5 py-1 text-[11px] font-semibold hover:bg-muted disabled:opacity-60"
                >
                  {busyKey === `alert:${alert.id}` ? 'Saving...' : 'Mark Reviewed'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Rate Card Preview */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-[#101828]">
            Verified Meta Rate Card Preview ({marketsList.length} markets)
          </h4>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Preview Meta billing currency"
              value={currency}
              onChange={(e) => void handleCurrencyChange(e.target.value)}
              className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
            >
              {(data?.supportedCurrencies ?? ['INR', 'USD']).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <form onSubmit={(e) => void handleSearchSubmit(e)} className="flex items-center gap-1.5">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search market / +91"
                className="w-40 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
              />
              <button
                type="submit"
                disabled={isBusy}
                className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
              >
                Filter
              </button>
            </form>
            <button
              type="button"
              onClick={() => setShowTiers((v) => !v)}
              className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
            >
              {showTiers ? 'Show List Rates' : `Volume Tiers (${tierRows.length})`}
            </button>
          </div>
        </div>

        <div className="max-h-72 overflow-auto rounded-lg border border-border" tabIndex={0} aria-label="Meta rate card preview table">
          {!showTiers ? (
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="sticky top-0 border-b border-border bg-muted/80 uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Market</th>
                  <th className="px-3 py-2">Marketing</th>
                  <th className="px-3 py-2">Utility</th>
                  <th className="px-3 py-2">Auth</th>
                  <th className="px-3 py-2">Auth-Intl</th>
                  <th className="px-3 py-2">Service</th>
                  <th className="px-3 py-2">Meta AI Agent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 bg-card">
                {marketsList.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-4 text-center text-muted-foreground">
                      No verified rates yet. Click &ldquo;Update WhatsApp (Meta) Data&rdquo; to sync directly from Meta.
                    </td>
                  </tr>
                ) : (
                  marketsList.slice(0, 60).map(([market, info]) => (
                    <tr key={market}>
                      <td className="px-3 py-2 font-medium text-[#101828]">
                        {market}{' '}
                        {info.callingCodes.length > 0 && (
                          <span className="font-mono text-[10px] text-[#667085]">
                            ({info.callingCodes.join(', ')})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">{info.cats.marketing ?? '—'}</td>
                      <td className="px-3 py-2 font-mono">{info.cats.utility ?? '—'}</td>
                      <td className="px-3 py-2 font-mono">{info.cats.authentication ?? '—'}</td>
                      <td className="px-3 py-2 font-mono">{info.cats.authentication_international ?? 'n/a'}</td>
                      <td className="px-3 py-2 font-mono">{info.cats.service ?? '—'}</td>
                      <td className="px-3 py-2 font-mono text-[11px]">{info.cats.meta_business_agent ?? '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="sticky top-0 border-b border-border bg-muted/80 uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Market</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Monthly Messages</th>
                  <th className="px-3 py-2">Tier Rate</th>
                  <th className="px-3 py-2">vs. List</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 bg-card">
                {tierRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                      No volume tier rows synced for {currency}.
                    </td>
                  </tr>
                ) : (
                  tierRows.slice(0, 80).map((r, i) => (
                    <tr key={`${r.market}-${r.category}-${r.tier_from}-${i}`}>
                      <td className="px-3 py-2 font-medium">{r.market}</td>
                      <td className="px-3 py-2">{r.category.replaceAll('_', ' ')}</td>
                      <td className="px-3 py-2 font-mono">
                        {r.tier_from.toLocaleString('en-IN')} – {r.tier_to ? r.tier_to.toLocaleString('en-IN') : '∞'}
                      </td>
                      <td className="px-3 py-2 font-mono">{r.rate_display}</td>
                      <td className="px-3 py-2 font-mono">
                        {r.vs_list_rate !== null ? `${(r.vs_list_rate * 100).toFixed(1)}%` : '0%'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Previous Synchronization History */}
      <div className="space-y-2">
        <h4 className="text-sm font-bold text-[#101828]">Synchronization History (Recent 20)</h4>
        <div className="overflow-x-auto rounded-lg border border-border" tabIndex={0} aria-label="Meta sync history table">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Started (IST)</th>
                <th className="px-3 py-2">Trigger</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Effective Date</th>
                <th className="px-3 py-2">Updated</th>
                <th className="px-3 py-2">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {(data?.history ?? []).length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-3 text-muted-foreground">
                    No sync runs recorded yet.
                  </td>
                </tr>
              ) : (
                data!.history.map((run) => (
                  <tr key={run.id}>
                    <td className="px-3 py-2 font-mono">{fmtIst(run.started_at)}</td>
                    <td className="px-3 py-2 capitalize">{run.trigger_source.replaceAll('_', ' ')}</td>
                    <td className="px-3 py-2">
                      <StatusPill
                        status={
                          run.status === 'completed' || run.status === 'unchanged'
                            ? 'active'
                            : run.status === 'pending_verification'
                              ? 'pending'
                              : run.status === 'running'
                                ? 'trialing'
                                : 'failed'
                        }
                      />
                    </td>
                    <td className="px-3 py-2 font-mono">{fmtEffective(run.effective_date_detected)}</td>
                    <td className="px-3 py-2 font-mono">
                      +{run.records_inserted} / Δ{run.records_updated}
                    </td>
                    <td className="px-3 py-2 text-[#475467]">
                      {run.error_message
                        ? run.error_message.slice(0, 90)
                        : `${run.currencies_synced} cur · ${run.markets_synced} mkts`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
