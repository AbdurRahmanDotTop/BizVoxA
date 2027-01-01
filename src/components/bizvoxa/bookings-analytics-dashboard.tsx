'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CalendarCheck,
  CheckCircle2,
  Clock,
  IndianRupee,
  Loader2,
  Repeat,
  Search,
  Users,
  XCircle,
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
  type BookingsAnalyticsResult,
} from '@/lib/analytics/module-analytics';

interface StaffOption {
  id: string;
  display_name: string;
}

export function BookingsAnalyticsDashboard({ apiBase = '/api/v1/bookings/analytics' }: { apiBase?: string }) {
  const { formatMinor } = useGlobalConfig();
  const [range, setRange] = useState<AnalyticsRangeKey>('30d');
  const [granularity, setGranularity] = useState<AnalyticsGranularity>('daily');
  const [customFrom, setCustomFrom] = useState(() => new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [statusFilter, setStatusFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [staffFilter, setStaffFilter] = useState('all');
  const [search, setSearch] = useState('');

  const [data, setData] = useState<(BookingsAnalyticsResult & { staffOptions?: StaffOption[] }) | null>(null);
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
      if (kindFilter !== 'all') qs.set('kind', kindFilter);
      if (staffFilter !== 'all') qs.set('staffId', staffFilter);
      if (search.trim()) qs.set('search', search.trim());
      if (extra) {
        for (const [k, v] of Object.entries(extra)) qs.set(k, v);
      }
      return qs.toString();
    },
    [range, granularity, customFrom, customTo, statusFilter, kindFilter, staffFilter, search]
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setErr(null);
      try {
        const res = await fetch(`${apiBase}?${buildQs()}`, { cache: 'no-store' });
        const body = (await res.json().catch(() => ({}))) as BookingsAnalyticsResult & { staffOptions?: StaffOption[]; error?: string };
        if (!res.ok) throw new Error(body.error ?? 'Could not load bookings analytics.');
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
      a.download = `bookings-report-${new Date().toISOString().slice(0, 10)}.${format}`;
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
            <select aria-label="Filter booking kind" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs">
              <option value="all">All Types</option>
              <option value="appointment">Appointments</option>
              <option value="meeting">Meetings</option>
            </select>
            <select aria-label="Filter booking status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs">
              <option value="all">All Statuses</option>
              <option value="confirmed">Confirmed</option>
              <option value="checked_in">Checked In</option>
              <option value="completed">Completed</option>
              <option value="pending_payment">Pending Payment</option>
              <option value="hold">Hold</option>
              <option value="cancelled">Cancelled</option>
            </select>
            {data?.staffOptions && data.staffOptions.length > 0 && (
              <select aria-label="Filter by staff member" value={staffFilter} onChange={(e) => setStaffFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs">
                <option value="all">All Staff</option>
                {data.staffOptions.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}
              </select>
            )}
            <div className="relative min-w-[160px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer, phone, service..." className="w-full rounded-lg border border-border bg-background py-1 pl-8 pr-2.5 text-xs" />
            </div>
          </>
        }
      />

      {err && <div role="alert" className="rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800">{err}</div>}

      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-14 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#006B5C]" /> Loading bookings analytics...
        </div>
      ) : data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Total Bookings"
              value={String(data.kpis.totalBookings)}
              sub={`${data.kpis.appointmentsCount} appt · ${data.kpis.meetingsCount} mtg`}
              deltaPct={data.kpis.deltas.bookingsPct}
              icon={<CalendarCheck className="h-4 w-4" />}
            />
            <KpiCard
              label="Collected Revenue"
              value={formatMinor(data.kpis.collectedRevenueMinor, data.currency)}
              sub={`Avg ${formatMinor(data.kpis.avgBookingValueMinor, data.currency)}`}
              deltaPct={data.kpis.deltas.revenuePct}
              tone="teal"
              icon={<IndianRupee className="h-4 w-4" />}
            />
            <KpiCard
              label="Pending Payments"
              value={formatMinor(data.kpis.pendingRevenueMinor, data.currency)}
              sub={`${data.kpis.pendingCount} pending/hold`}
              tone="amber"
              icon={<Clock className="h-4 w-4" />}
            />
            <KpiCard
              label="Completion Rate"
              value={`${data.kpis.completionRatePct}%`}
              sub={`${data.kpis.completedCount} done · ${data.kpis.cancelledCount} cancelled`}
              deltaPct={data.kpis.deltas.completedPct}
              tone={data.kpis.cancellationRatePct >= 20 ? 'red' : 'blue'}
              icon={<CheckCircle2 className="h-4 w-4" />}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <KpiCard label="Unique Customers" value={String(data.kpis.uniqueCustomers)} sub="Distinct phones / emails" icon={<Users className="h-4 w-4" />} />
            <KpiCard label="Repeat Customer Rate" value={`${data.kpis.repeatRatePct}%`} sub={`${data.kpis.repeatCustomers} returning customer(s)`} tone="teal" icon={<Repeat className="h-4 w-4" />} />
            <KpiCard label="Cancellation Rate" value={`${data.kpis.cancellationRatePct}%`} sub={`${data.kpis.cancelledCount} cancelled / no-show`} tone={data.kpis.cancellationRatePct >= 20 ? 'red' : 'default'} icon={<XCircle className="h-4 w-4" />} />
          </div>

          <InsightsPanel insights={data.insights} />

          <TrendComposedChart
            title={`Booking & Revenue Trend (${data.rangeLabel})`}
            subtitle={`Grouped ${data.granularity} in IST (Asia/Kolkata)`}
            data={data.series as unknown as Array<Record<string, unknown>>}
            countKey="bookings"
            countLabel="Bookings"
            currency={data.currency}
            formatMinor={formatMinor}
          />

          <div className="grid gap-4 lg:grid-cols-2">
            <BreakdownDonutChart title="Status Breakdown" data={data.statusBreakdown} />
            <BreakdownDonutChart title="Appointments vs Meetings" data={data.kindBreakdown} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <RankBarChart
              title="Top Services by Revenue"
              data={data.topServices as unknown as Array<Record<string, unknown>>}
              labelKey="name"
              valueKey="revenueMinor"
              valueLabel="Collected Revenue"
              isCurrency
              currency={data.currency}
              formatMinor={formatMinor}
            />
            <RankBarChart
              title="Staff Performance (Revenue)"
              subtitle="Completed & collected bookings by assigned staff"
              data={data.staffPerformance as unknown as Array<Record<string, unknown>>}
              labelKey="name"
              valueKey="revenueMinor"
              valueLabel="Revenue"
              isCurrency
              currency={data.currency}
              formatMinor={formatMinor}
              color="#4F7DFF"
            />
          </div>

          {/* Staff Table + Recent Bookings Report */}
          {data.staffPerformance.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <div className="border-b border-border px-4 py-3">
                <h3 className="text-sm font-bold text-foreground">Staff Utilization Summary</h3>
              </div>
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5">Staff Member</th>
                    <th className="px-3 py-2.5 text-right">Bookings</th>
                    <th className="px-3 py-2.5 text-right">Completed</th>
                    <th className="px-3 py-2.5 text-right">Cancelled</th>
                    <th className="px-3 py-2.5 text-right">Completion %</th>
                    <th className="px-4 py-2.5 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.staffPerformance.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-2.5 font-semibold">{s.name}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{s.bookings}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#006B5C]">{s.completed}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-red-700">{s.cancelled}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{s.completionRatePct}%</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">{formatMinor(s.revenueMinor, data.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <div className="border-b border-border px-4 py-3">
              <h3 className="text-sm font-bold text-foreground">Booking Transactions &amp; Activity Report ({data.recentActivities.length})</h3>
            </div>
            <table className="min-w-full divide-y divide-border text-xs">
              <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5">Ref</th>
                  <th className="px-3 py-2.5">Customer</th>
                  <th className="px-3 py-2.5">Service</th>
                  <th className="px-3 py-2.5">Staff / Seat</th>
                  <th className="px-3 py-2.5">Date &amp; Time (IST)</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Amount / Paid</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.recentActivities.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2.5 font-mono font-bold">{r.ref}</td>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold">{r.customerName}</p>
                      <p className="font-mono text-[10px] text-muted-foreground">{r.phone}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p>{r.serviceName}</p>
                      <p className="text-[10px] capitalize text-muted-foreground">{r.kind}</p>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">{r.staffName} · {r.resourceName}</td>
                    <td className="px-3 py-2.5 font-mono">{new Date(r.startsAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}</td>
                    <td className="px-3 py-2.5 capitalize">{humanizeLabel(r.status)}</td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      <p className="font-semibold">{formatMinor(r.priceMinor, r.currency)}</p>
                      <p className="text-[10px] text-[#006B5C]">Paid {formatMinor(r.paidMinor, r.currency)}</p>
                    </td>
                  </tr>
                ))}
                {data.recentActivities.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No bookings found for the selected filters.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
