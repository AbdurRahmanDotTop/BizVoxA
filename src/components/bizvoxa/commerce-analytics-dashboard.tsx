'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  IndianRupee,
  Loader2,
  Package,
  Repeat,
  Search,
  ShoppingBag,
  TrendingUp,
} from 'lucide-react';
import {
  AnalyticsFilterBar,
  BreakdownDonutChart,
  InsightsPanel,
  KpiCard,
  RankBarChart,
  TrendComposedChart,
} from '@/components/bizvoxa/analytics-charts';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import {
  humanizeLabel,
  type AnalyticsGranularity,
  type AnalyticsRangeKey,
  type CommerceAnalyticsResult,
} from '@/lib/analytics/module-analytics';

export function CommerceAnalyticsDashboard({ apiBase = '/api/v1/commerce/analytics' }: { apiBase?: string }) {
  const { formatMinor } = useGlobalConfig();
  const [range, setRange] = useState<AnalyticsRangeKey>('30d');
  const [granularity, setGranularity] = useState<AnalyticsGranularity>('daily');
  const [customFrom, setCustomFrom] = useState(() => new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [statusFilter, setStatusFilter] = useState('all');
  const [paymentFilter, setPaymentFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');

  const [data, setData] = useState<CommerceAnalyticsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const buildQs = useCallback(
    (extra?: Record<string, string>) => {
      const qs = new URLSearchParams({ range, granularity });
      if (range === 'custom') {
        qs.set('from', customFrom);
        qs.set('to', customTo);
      }
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (paymentFilter !== 'all') qs.set('paymentStatus', paymentFilter);
      if (channelFilter !== 'all') qs.set('channel', channelFilter);
      if (typeFilter !== 'all') qs.set('itemType', typeFilter);
      if (search.trim()) qs.set('search', search.trim());
      if (extra) {
        for (const [k, v] of Object.entries(extra)) qs.set(k, v);
      }
      return qs.toString();
    },
    [range, granularity, customFrom, customTo, statusFilter, paymentFilter, channelFilter, typeFilter, search]
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setErr(null);
      try {
        const res = await fetch(`${apiBase}?${buildQs()}`, { cache: 'no-store' });
        const body = (await res.json().catch(() => ({}))) as CommerceAnalyticsResult & { error?: string };
        if (!res.ok) throw new Error(body.error ?? 'Could not load commerce analytics.');
        if (!cancelled) setData(body);
      } catch (e) {
        if (!cancelled) setErr(e instanceof Error ? e.message : 'Failed to load analytics.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    const timer = setTimeout(() => void load(), search ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [apiBase, buildQs, search]);

  async function handleExport(format: 'csv' | 'xlsx' | 'pdf') {
    setExporting(true);
    try {
      const res = await fetch(`${apiBase}?${buildQs({ export: format })}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `commerce-report-${new Date().toISOString().slice(0, 10)}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setErr('Could not download report. Please try again.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-5">
      <AnalyticsFilterBar
        range={range}
        onRangeChange={(r) => {
          setRange(r);
          if (r === '7d' || r === '30d') setGranularity('daily');
          else if (r === '90d') setGranularity('weekly');
          else if (r === '1y' || r === 'all') setGranularity('monthly');
        }}
        granularity={granularity}
        onGranularityChange={setGranularity}
        customFrom={customFrom}
        customTo={customTo}
        onCustomFromChange={setCustomFrom}
        onCustomToChange={setCustomTo}
        onExport={(f) => void handleExport(f)}
        exporting={exporting}
        extraFilters={
          <>
            <select aria-label="Filter order channel" value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs">
              <option value="all">All Channels</option>
              <option value="store_url">Store URL</option>
              <option value="qr_code">QR Code</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="dashboard">Manual / Dashboard</option>
            </select>
            <select aria-label="Filter payment status" value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs">
              <option value="all">All Payment Statuses</option>
              <option value="paid">Paid</option>
              <option value="partial">Partial</option>
              <option value="pending_verification">Pending Verification</option>
              <option value="unpaid">Unpaid</option>
              <option value="refunded">Refunded</option>
            </select>
            <select aria-label="Filter fulfilment status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs">
              <option value="all">All Fulfilment</option>
              <option value="new">New</option>
              <option value="confirmed">Confirmed</option>
              <option value="packed">Packed</option>
              <option value="shipped">Shipped</option>
              <option value="delivered">Delivered</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <select aria-label="Filter item type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs">
              <option value="all">All Item Types</option>
              <option value="physical">Physical</option>
              <option value="digital">Digital</option>
              <option value="service">Service</option>
            </select>
            <div className="relative min-w-[160px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search order ref, buyer, SKU..." className="w-full rounded-lg border border-border bg-background py-1 pl-8 pr-2.5 text-xs" />
            </div>
          </>
        }
      />

      {err && <div role="alert" className="rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800">{err}</div>}

      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-14 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#006B5C]" /> Loading commerce analytics...
        </div>
      ) : data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Total Orders"
              value={String(data.kpis.totalOrders)}
              sub={`${data.kpis.paidOrders} paid · ${data.kpis.cancelledOrders} cancelled`}
              deltaPct={data.kpis.deltas.ordersPct}
              icon={<ShoppingBag className="h-4 w-4" />}
            />
            <KpiCard
              label="Collected Revenue"
              value={formatMinor(data.kpis.collectedRevenueMinor, data.currency)}
              sub={`Gross ${formatMinor(data.kpis.grossSalesMinor, data.currency)}`}
              deltaPct={data.kpis.deltas.revenuePct}
              tone="teal"
              icon={<IndianRupee className="h-4 w-4" />}
            />
            <KpiCard
              label="Pending Balance"
              value={formatMinor(data.kpis.pendingRevenueMinor, data.currency)}
              sub={`${data.kpis.pendingOrders} open order(s)`}
              tone="amber"
              icon={<Clock className="h-4 w-4" />}
            />
            <KpiCard
              label="Avg Order Value"
              value={formatMinor(data.kpis.aovMinor, data.currency)}
              sub={`Fulfilment ${data.kpis.fulfillmentRatePct}%`}
              deltaPct={data.kpis.deltas.completedPct}
              tone="blue"
              icon={<TrendingUp className="h-4 w-4" />}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <KpiCard label="Active Catalogue" value={`${data.kpis.activeProducts}/${data.kpis.totalProducts}`} sub="Published products & services" icon={<Package className="h-4 w-4" />} />
            <KpiCard label="Stock Alerts" value={String(data.kpis.lowStockCount + data.kpis.outOfStockCount)} sub={`${data.kpis.outOfStockCount} out · ${data.kpis.lowStockCount} low`} tone={data.kpis.outOfStockCount > 0 ? 'red' : data.kpis.lowStockCount > 0 ? 'amber' : 'default'} icon={<AlertTriangle className="h-4 w-4" />} />
            <KpiCard label="Tax & Shipping" value={formatMinor(data.kpis.taxCollectedMinor + data.kpis.shippingCollectedMinor, data.currency)} sub={`Tax ${formatMinor(data.kpis.taxCollectedMinor, data.currency)} · Ship ${formatMinor(data.kpis.shippingCollectedMinor, data.currency)}`} />
            <KpiCard label="Repeat Buyers" value={`${data.kpis.repeatRatePct}%`} sub={`${data.kpis.repeatCustomers}/${data.kpis.uniqueCustomers} returning`} tone="teal" icon={<Repeat className="h-4 w-4" />} />
          </div>

          <InsightsPanel insights={data.insights} />

          <TrendComposedChart
            title={`Orders & Revenue Trend (${data.rangeLabel})`}
            subtitle={`Grouped ${data.granularity} in IST (Asia/Kolkata)`}
            data={data.series as unknown as Array<Record<string, unknown>>}
            countKey="orders"
            countLabel="Orders"
            currency={data.currency}
            formatMinor={formatMinor}
          />

          <div className="grid gap-4 lg:grid-cols-3">
            <BreakdownDonutChart title="Fulfilment Status" data={data.statusBreakdown} />
            <BreakdownDonutChart title="Payment Status" data={data.paymentBreakdown} />
            <BreakdownDonutChart title="Sales Channels" data={data.channelBreakdown} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <RankBarChart
              title="Top Selling Products & Services"
              subtitle="By line-item revenue (excluding cancelled)"
              data={data.topProducts as unknown as Array<Record<string, unknown>>}
              labelKey="name"
              valueKey="revenueMinor"
              valueLabel="Revenue"
              isCurrency
              currency={data.currency}
              formatMinor={formatMinor}
            />
            <RankBarChart
              title="Catalogue Mix by Revenue"
              data={data.typeBreakdown as unknown as Array<Record<string, unknown>>}
              labelKey="label"
              valueKey="revenueMinor"
              valueLabel="Revenue"
              isCurrency
              currency={data.currency}
              formatMinor={formatMinor}
              color="#4F7DFF"
            />
          </div>

          {data.lowStockItems.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-amber-500/40 bg-card">
              <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-3">
                <h3 className="text-sm font-bold text-amber-950 dark:text-amber-200">Low &amp; Out-of-Stock SKU Alerts ({data.lowStockItems.length})</h3>
              </div>
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2">Product</th>
                    <th className="px-3 py-2">SKU</th>
                    <th className="px-3 py-2">Category</th>
                    <th className="px-4 py-2 text-right">Stock Qty</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.lowStockItems.map((l) => (
                    <tr key={l.sku}>
                      <td className="px-4 py-2 font-semibold">{l.name}</td>
                      <td className="px-3 py-2 font-mono">{l.sku}</td>
                      <td className="px-3 py-2 text-muted-foreground">{l.category}</td>
                      <td className={`px-4 py-2 text-right font-mono font-bold ${l.stockQty <= 0 ? 'text-red-700' : 'text-amber-700'}`}>{l.stockQty}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <div className="border-b border-border px-4 py-3">
              <h3 className="text-sm font-bold text-foreground">Order Transaction History Report ({data.recentTransactions.length})</h3>
            </div>
            <table className="min-w-full divide-y divide-border text-xs">
              <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5">Order Ref</th>
                  <th className="px-3 py-2.5">Customer</th>
                  <th className="px-3 py-2.5">Channel</th>
                  <th className="px-3 py-2.5">Items</th>
                  <th className="px-3 py-2.5">Payment</th>
                  <th className="px-3 py-2.5">Fulfilment</th>
                  <th className="px-4 py-2.5 text-right">Total / Paid</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.recentTransactions.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2.5 font-mono font-bold">{r.ref}</td>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold">{r.customerName}</p>
                      <p className="font-mono text-[10px] text-muted-foreground">{r.phone}</p>
                    </td>
                    <td className="px-3 py-2.5">{humanizeLabel(r.channel)}</td>
                    <td className="px-3 py-2.5 max-w-[220px] truncate">{r.itemsSummary}</td>
                    <td className="px-3 py-2.5">{humanizeLabel(r.paymentStatus)}</td>
                    <td className="px-3 py-2.5">{humanizeLabel(r.fulfillmentStatus)}</td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      <p className="font-semibold">{formatMinor(r.totalMinor, r.currency)}</p>
                      <p className="text-[10px] text-[#006B5C]">Paid {formatMinor(r.paidMinor, r.currency)}</p>
                    </td>
                  </tr>
                ))}
                {data.recentTransactions.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No orders found for the selected filters.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
