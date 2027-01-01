'use client';

import type { ReactNode } from 'react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Info,
  Lightbulb,
} from 'lucide-react';
import type {
  AnalyticsGranularity,
  AnalyticsInsight,
  AnalyticsRangeKey,
  BreakdownSlice,
} from '@/lib/analytics/module-analytics';

export const CHART_COLORS = [
  '#006B5C', // BizVoxa accessible Teal
  '#4F7DFF', // BizVoxa Blue
  '#00BFA6', // Bright Teal
  '#101828', // Ink
  '#D97706', // Amber
  '#BA1A1A', // Red
  '#6366F1', // Indigo
  '#667085', // Slate
];

export function KpiCard({
  label,
  value,
  sub,
  deltaPct,
  icon,
  tone = 'default',
}: {
  label: string;
  value: string;
  sub?: string;
  deltaPct?: number | null;
  icon?: ReactNode;
  tone?: 'default' | 'teal' | 'amber' | 'red' | 'blue';
}) {
  const accentCls =
    tone === 'teal'
      ? 'border-[#006B5C]/30 bg-[#E6F4EE]/35 dark:bg-[#006B5C]/10'
      : tone === 'amber'
        ? 'border-amber-500/35 bg-amber-500/10'
        : tone === 'red'
          ? 'border-[#BA1A1A]/30 bg-[#FFEDE9]/50 dark:bg-[#5D1807]/20'
          : tone === 'blue'
            ? 'border-[#4F7DFF]/30 bg-[#EEF3FF]/50 dark:bg-[#172554]/20'
            : 'border-border bg-card';

  return (
    <div className={`min-w-0 rounded-xl border p-4 ${accentCls}`}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
        {icon && <span className="shrink-0 text-[#006B5C] dark:text-[#00BFA6]">{icon}</span>}
      </div>
      <p className="mt-1.5 truncate font-mono text-xl font-extrabold text-foreground sm:text-2xl">{value}</p>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        {deltaPct !== null && deltaPct !== undefined && (
          <span
            className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
              deltaPct >= 0
                ? 'bg-[#E6F4EE] text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#B2F5EA]'
                : 'bg-[#FFEDE9] text-[#5D1807] dark:bg-[#5D1807]/40 dark:text-[#FFDAD3]'
            }`}
          >
            {deltaPct >= 0 ? <ArrowUpRight className="h-3 w-3" aria-hidden="true" /> : <ArrowDownRight className="h-3 w-3" aria-hidden="true" />}
            {deltaPct >= 0 ? '+' : ''}
            {deltaPct}%
          </span>
        )}
        {sub && <span className="truncate">{sub}</span>}
      </div>
    </div>
  );
}

export function AnalyticsFilterBar({
  range,
  onRangeChange,
  granularity,
  onGranularityChange,
  customFrom,
  customTo,
  onCustomFromChange,
  onCustomToChange,
  extraFilters,
  onExport,
  exporting,
}: {
  range: AnalyticsRangeKey;
  onRangeChange: (r: AnalyticsRangeKey) => void;
  granularity: AnalyticsGranularity;
  onGranularityChange: (g: AnalyticsGranularity) => void;
  customFrom: string;
  customTo: string;
  onCustomFromChange: (v: string) => void;
  onCustomToChange: (v: string) => void;
  extraFilters?: ReactNode;
  onExport: (format: 'csv' | 'xlsx' | 'pdf') => void;
  exporting?: boolean;
}) {
  const ranges: Array<{ key: AnalyticsRangeKey; label: string }> = [
    { key: '7d', label: '7D' },
    { key: '30d', label: '30D' },
    { key: '90d', label: '90D' },
    { key: '1y', label: '1Y' },
    { key: 'all', label: 'All' },
    { key: 'custom', label: 'Custom' },
  ];
  const grans: Array<{ key: AnalyticsGranularity; label: string }> = [
    { key: 'daily', label: 'Daily' },
    { key: 'weekly', label: 'Weekly' },
    { key: 'monthly', label: 'Monthly' },
    { key: 'yearly', label: 'Yearly' },
  ];

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {ranges.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => onRangeChange(r.key)}
              className={`min-h-[32px] rounded-lg px-2.5 text-xs font-semibold transition ${
                range === r.key
                  ? 'bg-[#006B5C] text-white'
                  : 'border border-border bg-background text-foreground hover:bg-muted'
              }`}
            >
              {r.label}
            </button>
          ))}
          <span className="mx-1 hidden h-5 w-px bg-border sm:inline-block" aria-hidden="true" />
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Chart granularity">
            {grans.map((g) => (
              <button
                key={g.key}
                type="button"
                onClick={() => onGranularityChange(g.key)}
                className={`min-h-[30px] rounded-md px-2 text-[11px] font-semibold ${
                  granularity === g.key
                    ? 'bg-[#101828] text-white dark:bg-[#00BFA6] dark:text-[#0B1220]'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              disabled={exporting}
              onClick={() => onExport(fmt)}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
              {fmt === 'xlsx' ? 'Excel' : fmt.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {(range === 'custom' || extraFilters) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
          {range === 'custom' && (
            <>
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                From
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => onCustomFromChange(e.target.value)}
                  className="rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                To
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => onCustomToChange(e.target.value)}
                  className="rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
              </label>
            </>
          )}
          {extraFilters}
        </div>
      )}
    </div>
  );
}

export function TrendComposedChart({
  title,
  subtitle,
  data,
  countKey,
  countLabel,
  currency,
  formatMinor,
}: {
  title: string;
  subtitle?: string;
  data: Array<Record<string, unknown>>;
  countKey: string;
  countLabel: string;
  currency: string;
  formatMinor: (minor: number, currency?: string) => string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card p-4">
      <div className="mb-3">
        <h3 className="text-sm font-bold text-foreground">{title}</h3>
        {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      {data.length === 0 ? (
        <div className="flex h-64 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
          No activity recorded in this date range.
        </div>
      ) : (
        <div className="h-72 w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} stroke="#667085" />
              <YAxis
                yAxisId="left"
                tick={{ fontSize: 11 }}
                stroke="#006B5C"
                tickFormatter={(v: number) => `${Math.round(v / 100)}`}
              />
              <YAxis yAxisId="right" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} stroke="#4F7DFF" />
              <Tooltip
                formatter={(value: unknown, name: unknown) => {
                  const n = Number(value ?? 0);
                  const lbl = String(name ?? '');
                  if (lbl.toLowerCase().includes('revenue') || lbl.toLowerCase().includes('pending')) {
                    return [formatMinor(n, currency), lbl];
                  }
                  return [n, lbl];
                }}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Area
                yAxisId="left"
                type="monotone"
                dataKey="revenueMinor"
                name="Collected Revenue"
                stroke="#006B5C"
                fill="rgba(0, 191, 166, 0.22)"
                strokeWidth={2}
              />
              <Area
                yAxisId="left"
                type="monotone"
                dataKey="pendingMinor"
                name="Pending Revenue"
                stroke="#D97706"
                fill="rgba(217, 119, 6, 0.14)"
                strokeWidth={1.5}
              />
              <Bar yAxisId="right" dataKey={countKey} name={countLabel} fill="#4F7DFF" radius={[4, 4, 0, 0]} maxBarSize={28} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function BreakdownDonutChart({
  title,
  data,
  emptyText = 'No breakdown data yet.',
}: {
  title: string;
  data: readonly BreakdownSlice[];
  emptyText?: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card p-4">
      <h3 className="mb-2 text-sm font-bold text-foreground">{title}</h3>
      {data.length === 0 ? (
        <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
          {emptyText}
        </div>
      ) : (
        <div className="h-60 w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={[...data]} dataKey="count" nameKey="label" cx="50%" cy="50%" innerRadius={48} outerRadius={78} paddingAngle={2}>
                {data.map((entry, idx) => (
                  <Cell key={entry.key} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 11 }} />
            </PieChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function RankBarChart({
  title,
  subtitle,
  data,
  labelKey,
  valueKey,
  valueLabel,
  isCurrency = false,
  currency = 'INR',
  formatMinor,
  color = '#006B5C',
}: {
  title: string;
  subtitle?: string;
  data: readonly Record<string, unknown>[];
  labelKey: string;
  valueKey: string;
  valueLabel: string;
  isCurrency?: boolean;
  currency?: string;
  formatMinor?: (minor: number, currency?: string) => string;
  color?: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card p-4">
      <div className="mb-3">
        <h3 className="text-sm font-bold text-foreground">{title}</h3>
        {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      {data.length === 0 ? (
        <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
          No records yet.
        </div>
      ) : (
        <div className="h-60 w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={[...data]} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
              <XAxis
                type="number"
                tick={{ fontSize: 10 }}
                stroke="#667085"
                tickFormatter={(v: number) => (isCurrency ? `${Math.round(v / 100)}` : String(v))}
              />
              <YAxis dataKey={labelKey} type="category" width={110} tick={{ fontSize: 11 }} stroke="#667085" />
              <Tooltip
                formatter={(val: unknown) => {
                  const n = Number(val ?? 0);
                  return [isCurrency && formatMinor ? formatMinor(n, currency) : n, valueLabel];
                }}
              />
              <Bar dataKey={valueKey} name={valueLabel} fill={color} radius={[0, 4, 4, 0]} maxBarSize={22} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function InsightsPanel({ insights }: { insights: readonly AnalyticsInsight[] }) {
  if (insights.length === 0) return null;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {insights.map((ins, i) => {
        const cls =
          ins.tone === 'good'
            ? 'border-[#006B5C]/30 bg-[#E6F4EE]/55 text-[#00382E] dark:bg-[#006B5C]/15 dark:text-[#B2F5EA]'
            : ins.tone === 'warn'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-950 dark:text-amber-200'
              : ins.tone === 'opportunity'
                ? 'border-[#4F7DFF]/35 bg-[#EEF3FF]/70 text-[#101828] dark:bg-[#172554]/30 dark:text-[#DBEAFE]'
                : 'border-border bg-muted/40 text-foreground';
        const Icon =
          ins.tone === 'good'
            ? CheckCircle2
            : ins.tone === 'warn'
              ? AlertTriangle
              : ins.tone === 'opportunity'
                ? Lightbulb
                : Info;
        return (
          <div key={`${ins.title}-${i}`} className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs ${cls}`}>
            <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-bold">{ins.title}</p>
              <p className="mt-0.5 opacity-90">{ins.detail}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
