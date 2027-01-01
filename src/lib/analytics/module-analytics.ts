/**
 * Pure, Deterministic Analytics Engine for Bookings & Commerce Dashboards.
 * Reused identically by tenant-isolated `/api/v1/{bookings,commerce}/analytics`
 * and Super Admin cross-tenant analytics endpoints (zero duplicate math).
 */

export type AnalyticsRangeKey = '7d' | '30d' | '90d' | '1y' | 'all' | 'custom';
export type AnalyticsGranularity = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface ParsedAnalyticsRange {
  range: AnalyticsRangeKey;
  granularity: AnalyticsGranularity;
  fromMs: number | null;
  toMs: number | null;
  prevFromMs: number | null;
  prevToMs: number | null;
  label: string;
}

export interface AnalyticsInsight {
  tone: 'good' | 'warn' | 'opportunity' | 'info';
  title: string;
  detail: string;
}

export interface BreakdownSlice {
  key: string;
  label: string;
  count: number;
  revenueMinor: number;
}

export function parseAnalyticsRange(
  params: URLSearchParams,
  nowMs = Date.now()
): ParsedAnalyticsRange {
  const rawRange = (params.get('range') ?? '30d').toLowerCase();
  const range: AnalyticsRangeKey = (['7d', '30d', '90d', '1y', 'all', 'custom'] as const).includes(
    rawRange as AnalyticsRangeKey
  )
    ? (rawRange as AnalyticsRangeKey)
    : '30d';

  const rawGran = (params.get('granularity') ?? '').toLowerCase();
  const validGrans: AnalyticsGranularity[] = ['daily', 'weekly', 'monthly', 'yearly'];
  const defaultGran: AnalyticsGranularity =
    range === '7d' || range === '30d' ? 'daily' : range === '90d' ? 'weekly' : 'monthly';
  const granularity: AnalyticsGranularity = validGrans.includes(rawGran as AnalyticsGranularity)
    ? (rawGran as AnalyticsGranularity)
    : defaultGran;

  const DAY_MS = 86_400_000;
  let fromMs: number | null = null;
  let toMs: number | null = nowMs;
  let label = 'Last 30 days';

  if (range === '7d') {
    fromMs = nowMs - 7 * DAY_MS;
    label = 'Last 7 days';
  } else if (range === '30d') {
    fromMs = nowMs - 30 * DAY_MS;
    label = 'Last 30 days';
  } else if (range === '90d') {
    fromMs = nowMs - 90 * DAY_MS;
    label = 'Last 90 days';
  } else if (range === '1y') {
    fromMs = nowMs - 365 * DAY_MS;
    label = 'Last 12 months';
  } else if (range === 'all') {
    fromMs = null;
    toMs = null;
    label = 'All time';
  } else if (range === 'custom') {
    const f = params.get('from');
    const t = params.get('to');
    const fParsed = f ? Date.parse(`${f.slice(0, 10)}T00:00:00+05:30`) : NaN;
    const tParsed = t ? Date.parse(`${t.slice(0, 10)}T23:59:59.999+05:30`) : NaN;
    fromMs = Number.isFinite(fParsed) ? fParsed : nowMs - 30 * DAY_MS;
    toMs = Number.isFinite(tParsed) ? tParsed : nowMs;
    if (fromMs > toMs) {
      const swap = fromMs;
      fromMs = toMs - DAY_MS;
      toMs = swap;
    }
    label = `${f || 'Start'} to ${t || 'Today'}`;
  }

  let prevFromMs: number | null = null;
  let prevToMs: number | null = null;
  if (fromMs !== null && toMs !== null) {
    const span = Math.max(DAY_MS, toMs - fromMs);
    prevToMs = fromMs - 1;
    prevFromMs = prevToMs - span;
  }

  return { range, granularity, fromMs, toMs, prevFromMs, prevToMs, label };
}

function toIstParts(iso: string): { year: number; month: number; day: number; dateStr: string } {
  const ms = Date.parse(iso);
  const shifted = new Date((Number.isFinite(ms) ? ms : Date.now()) + 5.5 * 3600_000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dateStr };
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getAnalyticsBucket(
  iso: string,
  granularity: AnalyticsGranularity
): { key: string; label: string } {
  const { year, month, day, dateStr } = toIstParts(iso);
  if (granularity === 'yearly') {
    return { key: String(year), label: String(year) };
  }
  if (granularity === 'monthly') {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    return { key, label: `${MONTH_SHORT[month - 1]} ${String(year).slice(2)}` };
  }
  if (granularity === 'weekly') {
    const d = new Date(Date.UTC(year, month - 1, day));
    const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
    d.setUTCDate(d.getUTCDate() - dow);
    const wy = d.getUTCFullYear();
    const wm = d.getUTCMonth() + 1;
    const wd = d.getUTCDate();
    const key = `${wy}-${String(wm).padStart(2, '0')}-${String(wd).padStart(2, '0')}`;
    return { key, label: `W ${wd} ${MONTH_SHORT[wm - 1]}` };
  }
  return { key: dateStr, label: `${day} ${MONTH_SHORT[month - 1]}` };
}

export function pctDelta(current: number, previous: number): number | null {
  if (previous <= 0) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function humanizeLabel(raw: string | null | undefined): string {
  if (!raw) return 'Other';
  return raw
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function inWindow(ms: number, fromMs: number | null, toMs: number | null): boolean {
  if (fromMs !== null && ms < fromMs) return false;
  if (toMs !== null && ms > toMs) return false;
  return true;
}

// ============================================================
// BOOKINGS ANALYTICS
// ============================================================

export interface AnalyticsBookingInput {
  id: string;
  service_id: string | null;
  service_name: string;
  booking_kind: string;
  staff_id: string | null;
  staff_name: string | null;
  resource_id: string | null;
  resource_name: string | null;
  customer_name: string;
  customer_phone_e164: string;
  customer_email: string | null;
  starts_at: string;
  created_at: string;
  status: string;
  price_minor: number;
  currency: string;
  paid_minor?: number;
}

export interface BookingsAnalyticsResult {
  rangeLabel: string;
  granularity: AnalyticsGranularity;
  currency: string;
  kpis: {
    totalBookings: number;
    appointmentsCount: number;
    meetingsCount: number;
    confirmedCount: number;
    checkedInCount: number;
    completedCount: number;
    pendingCount: number;
    cancelledCount: number;
    completionRatePct: number;
    cancellationRatePct: number;
    grossBookedMinor: number;
    collectedRevenueMinor: number;
    pendingRevenueMinor: number;
    avgBookingValueMinor: number;
    uniqueCustomers: number;
    repeatCustomers: number;
    repeatRatePct: number;
    deltas: {
      bookingsPct: number | null;
      revenuePct: number | null;
      completedPct: number | null;
    };
  };
  series: Array<{
    bucket: string;
    label: string;
    bookings: number;
    completed: number;
    cancelled: number;
    revenueMinor: number;
    pendingMinor: number;
  }>;
  statusBreakdown: BreakdownSlice[];
  kindBreakdown: BreakdownSlice[];
  topServices: Array<{ id: string; name: string; kind: string; bookings: number; completed: number; revenueMinor: number }>;
  staffPerformance: Array<{ id: string; name: string; bookings: number; completed: number; cancelled: number; revenueMinor: number; completionRatePct: number }>;
  resourceUtilization: Array<{ id: string; name: string; bookings: number; revenueMinor: number }>;
  recentActivities: Array<{
    id: string;
    ref: string;
    customerName: string;
    phone: string;
    serviceName: string;
    kind: string;
    staffName: string;
    resourceName: string;
    startsAt: string;
    status: string;
    priceMinor: number;
    paidMinor: number;
    currency: string;
  }>;
  insights: AnalyticsInsight[];
}

export function computeBookingsAnalytics(params: {
  bookings: readonly AnalyticsBookingInput[];
  range: ParsedAnalyticsRange;
  defaultCurrency: string;
  statusFilter?: string;
  kindFilter?: string;
  staffFilter?: string;
  search?: string;
}): BookingsAnalyticsResult {
  const { bookings, range, defaultCurrency } = params;
  const statusF = (params.statusFilter ?? '').trim().toLowerCase();
  const kindF = (params.kindFilter ?? '').trim().toLowerCase();
  const staffF = (params.staffFilter ?? '').trim();
  const q = (params.search ?? '').trim().toLowerCase();

  const matchesFacet = (b: AnalyticsBookingInput) => {
    if (statusF && statusF !== 'all' && b.status.toLowerCase() !== statusF) return false;
    if (kindF && kindF !== 'all' && b.booking_kind.toLowerCase() !== kindF) return false;
    if (staffF && staffF !== 'all' && (b.staff_id ?? '') !== staffF) return false;
    if (q) {
      const hit = [b.customer_name, b.customer_phone_e164, b.customer_email, b.service_name, b.staff_name, b.resource_name, b.id]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
      if (!hit) return false;
    }
    return true;
  };

  const current: AnalyticsBookingInput[] = [];
  let prevBookings = 0;
  let prevRevenue = 0;
  let prevCompleted = 0;

  for (const b of bookings) {
    if (!matchesFacet(b)) continue;
    const ms = Date.parse(b.starts_at || b.created_at);
    if (!Number.isFinite(ms)) continue;
    if (inWindow(ms, range.fromMs, range.toMs)) {
      current.push(b);
    } else if (range.prevFromMs !== null && range.prevToMs !== null && inWindow(ms, range.prevFromMs, range.prevToMs)) {
      prevBookings += 1;
      if (b.status === 'completed') prevCompleted += 1;
      const isCancelled = b.status === 'cancelled';
      if (!isCancelled) {
        const paid = b.paid_minor !== undefined ? b.paid_minor : (['confirmed', 'checked_in', 'completed'].includes(b.status) ? b.price_minor : 0);
        prevRevenue += Number(paid);
      }
    }
  }

  let appointmentsCount = 0;
  let meetingsCount = 0;
  let confirmedCount = 0;
  let checkedInCount = 0;
  let completedCount = 0;
  let pendingCount = 0;
  let cancelledCount = 0;
  let grossBookedMinor = 0;
  let collectedRevenueMinor = 0;
  let pendingRevenueMinor = 0;

  const phoneCounts = new Map<string, number>();
  const seriesMap = new Map<string, { bucket: string; label: string; bookings: number; completed: number; cancelled: number; revenueMinor: number; pendingMinor: number }>();
  const statusMap = new Map<string, BreakdownSlice>();
  const kindMap = new Map<string, BreakdownSlice>();
  const svcMap = new Map<string, { id: string; name: string; kind: string; bookings: number; completed: number; revenueMinor: number }>();
  const staffMap = new Map<string, { id: string; name: string; bookings: number; completed: number; cancelled: number; revenueMinor: number }>();
  const resMap = new Map<string, { id: string; name: string; bookings: number; revenueMinor: number }>();

  const currency = current[0]?.currency || bookings[0]?.currency || defaultCurrency;

  for (const b of current) {
    const price = Number(b.price_minor || 0);
    const isCancelled = b.status === 'cancelled' || b.status === 'no_show' || b.status === 'expired';
    const isPending = b.status === 'hold' || b.status === 'pending_payment' || b.status === 'pending';
    const isCompleted = b.status === 'completed';
    const isConfirmed = b.status === 'confirmed';
    const isCheckedIn = b.status === 'checked_in';
    const paid = isCancelled
      ? 0
      : b.paid_minor !== undefined
        ? Number(b.paid_minor)
        : (isConfirmed || isCheckedIn || isCompleted ? price : 0);
    const pending = isCancelled ? 0 : Math.max(0, price - paid);

    if (b.booking_kind === 'meeting') meetingsCount += 1;
    else appointmentsCount += 1;

    if (isConfirmed) confirmedCount += 1;
    else if (isCheckedIn) checkedInCount += 1;
    else if (isCompleted) completedCount += 1;
    else if (isPending) pendingCount += 1;
    else if (isCancelled) cancelledCount += 1;

    if (!isCancelled) {
      grossBookedMinor += price;
      collectedRevenueMinor += paid;
      pendingRevenueMinor += pending;
    }

    const pKey = (b.customer_phone_e164 || b.customer_email || b.customer_name).toLowerCase();
    phoneCounts.set(pKey, (phoneCounts.get(pKey) ?? 0) + 1);

    const bk = getAnalyticsBucket(b.starts_at || b.created_at, range.granularity);
    const pt = seriesMap.get(bk.key) ?? { bucket: bk.key, label: bk.label, bookings: 0, completed: 0, cancelled: 0, revenueMinor: 0, pendingMinor: 0 };
    pt.bookings += 1;
    if (isCompleted) pt.completed += 1;
    if (isCancelled) pt.cancelled += 1;
    pt.revenueMinor += paid;
    pt.pendingMinor += pending;
    seriesMap.set(bk.key, pt);

    const stSlice = statusMap.get(b.status) ?? { key: b.status, label: humanizeLabel(b.status), count: 0, revenueMinor: 0 };
    stSlice.count += 1;
    stSlice.revenueMinor += paid;
    statusMap.set(b.status, stSlice);

    const kdSlice = kindMap.get(b.booking_kind) ?? { key: b.booking_kind, label: humanizeLabel(b.booking_kind), count: 0, revenueMinor: 0 };
    kdSlice.count += 1;
    kdSlice.revenueMinor += paid;
    kindMap.set(b.booking_kind, kdSlice);

    const sId = b.service_id ?? b.service_name;
    const svc = svcMap.get(sId) ?? { id: sId, name: b.service_name || 'Service', kind: b.booking_kind, bookings: 0, completed: 0, revenueMinor: 0 };
    svc.bookings += 1;
    if (isCompleted) svc.completed += 1;
    svc.revenueMinor += paid;
    svcMap.set(sId, svc);

    const stfId = b.staff_id ?? 'unassigned';
    const stfName = b.staff_name || 'Unassigned';
    const stf = staffMap.get(stfId) ?? { id: stfId, name: stfName, bookings: 0, completed: 0, cancelled: 0, revenueMinor: 0 };
    stf.bookings += 1;
    if (isCompleted) stf.completed += 1;
    if (isCancelled) stf.cancelled += 1;
    stf.revenueMinor += paid;
    staffMap.set(stfId, stf);

    if (b.resource_id || b.resource_name) {
      const rId = b.resource_id ?? b.resource_name!;
      const res = resMap.get(rId) ?? { id: rId, name: b.resource_name || 'Resource', bookings: 0, revenueMinor: 0 };
      res.bookings += 1;
      res.revenueMinor += paid;
      resMap.set(rId, res);
    }
  }

  const totalBookings = current.length;
  const nonCancelled = totalBookings - cancelledCount;
  const uniqueCustomers = phoneCounts.size;
  const repeatCustomers = Array.from(phoneCounts.values()).filter((c) => c >= 2).length;
  const completionRatePct = nonCancelled > 0 ? Math.round((completedCount / nonCancelled) * 1000) / 10 : 0;
  const cancellationRatePct = totalBookings > 0 ? Math.round((cancelledCount / totalBookings) * 1000) / 10 : 0;
  const repeatRatePct = uniqueCustomers > 0 ? Math.round((repeatCustomers / uniqueCustomers) * 1000) / 10 : 0;
  const avgBookingValueMinor = nonCancelled > 0 ? Math.round(grossBookedMinor / nonCancelled) : 0;

  const topServices = Array.from(svcMap.values()).sort((a, b) => b.revenueMinor - a.revenueMinor || b.bookings - a.bookings).slice(0, 8);
  const staffPerformance = Array.from(staffMap.values())
    .map((s) => ({
      ...s,
      completionRatePct: s.bookings > 0 ? Math.round((s.completed / s.bookings) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.revenueMinor - a.revenueMinor || b.bookings - a.bookings);
  const resourceUtilization = Array.from(resMap.values()).sort((a, b) => b.bookings - a.bookings).slice(0, 8);

  const insights: AnalyticsInsight[] = [];
  if (totalBookings === 0) {
    insights.push({ tone: 'info', title: 'No bookings in this period', detail: 'Share your booking URL, QR code, or WhatsApp BOOK keyword to start capturing appointments and meetings.' });
  } else {
    if (cancellationRatePct >= 20) {
      insights.push({ tone: 'warn', title: `High cancellation rate (${cancellationRatePct}%)`, detail: 'Enable advance deposits or automated WhatsApp reminders 24 hours before the slot to reduce drop-offs.' });
    } else if (completionRatePct >= 70) {
      insights.push({ tone: 'good', title: `Strong completion rate (${completionRatePct}%)`, detail: 'Most confirmed customers are showing up and completing their sessions.' });
    }
    if (pendingRevenueMinor > 0) {
      insights.push({ tone: 'opportunity', title: 'Uncollected booking balances pending', detail: `${pendingCount} pending/hold booking(s) still owe payment. Send payment links or verify offline UPI references to lock slots.` });
    }
    if (repeatRatePct >= 25) {
      insights.push({ tone: 'good', title: `Healthy repeat customer rate (${repeatRatePct}%)`, detail: `${repeatCustomers} of ${uniqueCustomers} customers booked more than once in this period.` });
    }
    if (topServices[0]) {
      insights.push({ tone: 'info', title: `Top performer: ${topServices[0].name}`, detail: `${topServices[0].bookings} booking(s) generated the highest revenue share. Feature it on WhatsApp broadcasts and QR flyers.` });
    }
  }

  return {
    rangeLabel: range.label,
    granularity: range.granularity,
    currency,
    kpis: {
      totalBookings,
      appointmentsCount,
      meetingsCount,
      confirmedCount,
      checkedInCount,
      completedCount,
      pendingCount,
      cancelledCount,
      completionRatePct,
      cancellationRatePct,
      grossBookedMinor,
      collectedRevenueMinor,
      pendingRevenueMinor,
      avgBookingValueMinor,
      uniqueCustomers,
      repeatCustomers,
      repeatRatePct,
      deltas: {
        bookingsPct: range.prevFromMs !== null ? pctDelta(totalBookings, prevBookings) : null,
        revenuePct: range.prevFromMs !== null ? pctDelta(collectedRevenueMinor, prevRevenue) : null,
        completedPct: range.prevFromMs !== null ? pctDelta(completedCount, prevCompleted) : null,
      },
    },
    series: Array.from(seriesMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
    statusBreakdown: Array.from(statusMap.values()).sort((a, b) => b.count - a.count),
    kindBreakdown: Array.from(kindMap.values()).sort((a, b) => b.count - a.count),
    topServices,
    staffPerformance,
    resourceUtilization,
    recentActivities: [...current]
      .sort((a, b) => Date.parse(b.starts_at || b.created_at) - Date.parse(a.starts_at || a.created_at))
      .slice(0, 50)
      .map((b) => ({
        id: b.id,
        ref: b.id.slice(0, 8).toUpperCase(),
        customerName: b.customer_name,
        phone: b.customer_phone_e164,
        serviceName: b.service_name,
        kind: b.booking_kind,
        staffName: b.staff_name || '—',
        resourceName: b.resource_name || '—',
        startsAt: b.starts_at,
        status: b.status,
        priceMinor: Number(b.price_minor || 0),
        paidMinor: b.paid_minor !== undefined ? Number(b.paid_minor) : (['confirmed', 'checked_in', 'completed'].includes(b.status) ? Number(b.price_minor || 0) : 0),
        currency: b.currency,
      })),
    insights,
  };
}

// ============================================================
// COMMERCE ANALYTICS
// ============================================================

export interface AnalyticsOrderInput {
  id: string;
  order_number: string | null;
  channel: string;
  customer_name: string | null;
  customer_phone_e164: string | null;
  customer_email: string | null;
  status: string;
  payment_status: string;
  fulfillment_status: string;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  shipping_minor: number;
  total_minor: number;
  amount_paid_minor: number;
  currency: string;
  created_at: string;
  order_items: Array<{ sku_snapshot: string; name_snapshot: string; quantity: number; line_total_minor: number }>;
}

export interface AnalyticsProductInput {
  id: string;
  name: string;
  item_type: string;
  category: string;
  is_active: boolean;
  product_variants: Array<{ sku: string; price_minor: number; track_inventory: boolean; stock_qty: number }>;
}

export interface CommerceAnalyticsResult {
  rangeLabel: string;
  granularity: AnalyticsGranularity;
  currency: string;
  kpis: {
    totalOrders: number;
    paidOrders: number;
    completedOrders: number;
    pendingOrders: number;
    cancelledOrders: number;
    grossSalesMinor: number;
    collectedRevenueMinor: number;
    pendingRevenueMinor: number;
    taxCollectedMinor: number;
    shippingCollectedMinor: number;
    discountTotalMinor: number;
    aovMinor: number;
    fulfillmentRatePct: number;
    cancellationRatePct: number;
    activeProducts: number;
    totalProducts: number;
    lowStockCount: number;
    outOfStockCount: number;
    uniqueCustomers: number;
    repeatCustomers: number;
    repeatRatePct: number;
    deltas: {
      ordersPct: number | null;
      revenuePct: number | null;
      completedPct: number | null;
    };
  };
  series: Array<{
    bucket: string;
    label: string;
    orders: number;
    paidOrders: number;
    cancelledOrders: number;
    revenueMinor: number;
    pendingMinor: number;
  }>;
  statusBreakdown: BreakdownSlice[];
  paymentBreakdown: BreakdownSlice[];
  channelBreakdown: BreakdownSlice[];
  typeBreakdown: BreakdownSlice[];
  topProducts: Array<{ sku: string; name: string; units: number; revenueMinor: number }>;
  lowStockItems: Array<{ productId: string; name: string; sku: string; stockQty: number; category: string }>;
  recentTransactions: Array<{
    id: string;
    ref: string;
    customerName: string;
    phone: string;
    channel: string;
    itemsSummary: string;
    paymentStatus: string;
    fulfillmentStatus: string;
    totalMinor: number;
    paidMinor: number;
    currency: string;
    createdAt: string;
  }>;
  insights: AnalyticsInsight[];
}

export function computeCommerceAnalytics(params: {
  orders: readonly AnalyticsOrderInput[];
  products: readonly AnalyticsProductInput[];
  range: ParsedAnalyticsRange;
  defaultCurrency: string;
  statusFilter?: string;
  paymentFilter?: string;
  channelFilter?: string;
  typeFilter?: string;
  search?: string;
}): CommerceAnalyticsResult {
  const { orders, products, range, defaultCurrency } = params;
  const statusF = (params.statusFilter ?? '').trim().toLowerCase();
  const payF = (params.paymentFilter ?? '').trim().toLowerCase();
  const chanF = (params.channelFilter ?? '').trim().toLowerCase();
  const typeF = (params.typeFilter ?? '').trim().toLowerCase();
  const q = (params.search ?? '').trim().toLowerCase();

  const skuTypeMap = new Map<string, string>();
  const lowStockItems: Array<{ productId: string; name: string; sku: string; stockQty: number; category: string }> = [];
  let activeProducts = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  const typeMap = new Map<string, BreakdownSlice>();

  for (const p of products) {
    if (p.is_active) activeProducts += 1;
    const tSlice = typeMap.get(p.item_type) ?? { key: p.item_type, label: humanizeLabel(p.item_type), count: 0, revenueMinor: 0 };
    tSlice.count += 1;
    typeMap.set(p.item_type, tSlice);
    for (const v of p.product_variants ?? []) {
      skuTypeMap.set(v.sku.toUpperCase(), p.item_type);
      if (v.track_inventory && p.is_active) {
        if (v.stock_qty <= 0) {
          outOfStockCount += 1;
          lowStockItems.push({ productId: p.id, name: p.name, sku: v.sku, stockQty: v.stock_qty, category: p.category || 'Uncategorized' });
        } else if (v.stock_qty <= 5) {
          lowStockCount += 1;
          lowStockItems.push({ productId: p.id, name: p.name, sku: v.sku, stockQty: v.stock_qty, category: p.category || 'Uncategorized' });
        }
      }
    }
  }

  const matchesFacet = (o: AnalyticsOrderInput) => {
    if (statusF && statusF !== 'all' && o.fulfillment_status.toLowerCase() !== statusF) return false;
    if (payF && payF !== 'all' && o.payment_status.toLowerCase() !== payF) return false;
    if (chanF && chanF !== 'all' && o.channel.toLowerCase() !== chanF) return false;
    if (typeF && typeF !== 'all') {
      const hasMatch = (o.order_items ?? []).some((it) => skuTypeMap.get(it.sku_snapshot.toUpperCase()) === typeF);
      if (!hasMatch) return false;
    }
    if (q) {
      const hit = [o.order_number, o.customer_name, o.customer_phone_e164, o.customer_email, o.channel, ...(o.order_items ?? []).map((i) => `${i.name_snapshot} ${i.sku_snapshot}`)]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
      if (!hit) return false;
    }
    return true;
  };

  const current: AnalyticsOrderInput[] = [];
  let prevOrders = 0;
  let prevRevenue = 0;
  let prevCompleted = 0;

  for (const o of orders) {
    if (!matchesFacet(o)) continue;
    const ms = Date.parse(o.created_at);
    if (!Number.isFinite(ms)) continue;
    if (inWindow(ms, range.fromMs, range.toMs)) {
      current.push(o);
    } else if (range.prevFromMs !== null && range.prevToMs !== null && inWindow(ms, range.prevFromMs, range.prevToMs)) {
      prevOrders += 1;
      if (o.fulfillment_status !== 'cancelled') prevRevenue += Number(o.amount_paid_minor || 0);
      if (o.fulfillment_status === 'delivered' || o.fulfillment_status === 'completed') prevCompleted += 1;
    }
  }

  let paidOrders = 0;
  let completedOrders = 0;
  let pendingOrders = 0;
  let cancelledOrders = 0;
  let grossSalesMinor = 0;
  let collectedRevenueMinor = 0;
  let pendingRevenueMinor = 0;
  let taxCollectedMinor = 0;
  let shippingCollectedMinor = 0;
  let discountTotalMinor = 0;

  const custCounts = new Map<string, number>();
  const seriesMap = new Map<string, { bucket: string; label: string; orders: number; paidOrders: number; cancelledOrders: number; revenueMinor: number; pendingMinor: number }>();
  const statusMap = new Map<string, BreakdownSlice>();
  const payMap = new Map<string, BreakdownSlice>();
  const chanMap = new Map<string, BreakdownSlice>();
  const prodMap = new Map<string, { sku: string; name: string; units: number; revenueMinor: number }>();

  const currency = current[0]?.currency || orders[0]?.currency || defaultCurrency;

  for (const o of current) {
    const total = Number(o.total_minor || 0);
    const paid = Number(o.amount_paid_minor || 0);
    const isCancelled = o.fulfillment_status === 'cancelled' || o.status === 'cancelled';
    const isDone = o.fulfillment_status === 'delivered' || o.fulfillment_status === 'completed';
    const isPaid = o.payment_status === 'paid';
    const pending = isCancelled ? 0 : Math.max(0, total - paid);

    if (isPaid) paidOrders += 1;
    if (isDone) completedOrders += 1;
    if (isCancelled) cancelledOrders += 1;
    else if (!isDone) pendingOrders += 1;

    if (!isCancelled) {
      grossSalesMinor += total;
      collectedRevenueMinor += paid;
      pendingRevenueMinor += pending;
      taxCollectedMinor += Number(o.tax_minor || 0);
      shippingCollectedMinor += Number(o.shipping_minor || 0);
      discountTotalMinor += Number(o.discount_minor || 0);
    }

    const cKey = (o.customer_phone_e164 || o.customer_email || o.customer_name || o.id).toLowerCase();
    custCounts.set(cKey, (custCounts.get(cKey) ?? 0) + 1);

    const bk = getAnalyticsBucket(o.created_at, range.granularity);
    const pt = seriesMap.get(bk.key) ?? { bucket: bk.key, label: bk.label, orders: 0, paidOrders: 0, cancelledOrders: 0, revenueMinor: 0, pendingMinor: 0 };
    pt.orders += 1;
    if (isPaid) pt.paidOrders += 1;
    if (isCancelled) pt.cancelledOrders += 1;
    pt.revenueMinor += isCancelled ? 0 : paid;
    pt.pendingMinor += pending;
    seriesMap.set(bk.key, pt);

    const stS = statusMap.get(o.fulfillment_status) ?? { key: o.fulfillment_status, label: humanizeLabel(o.fulfillment_status), count: 0, revenueMinor: 0 };
    stS.count += 1;
    stS.revenueMinor += isCancelled ? 0 : paid;
    statusMap.set(o.fulfillment_status, stS);

    const pS = payMap.get(o.payment_status) ?? { key: o.payment_status, label: humanizeLabel(o.payment_status), count: 0, revenueMinor: 0 };
    pS.count += 1;
    pS.revenueMinor += isCancelled ? 0 : paid;
    payMap.set(o.payment_status, pS);

    const chS = chanMap.get(o.channel) ?? { key: o.channel, label: humanizeLabel(o.channel), count: 0, revenueMinor: 0 };
    chS.count += 1;
    chS.revenueMinor += isCancelled ? 0 : paid;
    chanMap.set(o.channel, chS);

    for (const it of o.order_items ?? []) {
      const k = it.sku_snapshot.toUpperCase();
      const row = prodMap.get(k) ?? { sku: it.sku_snapshot, name: it.name_snapshot, units: 0, revenueMinor: 0 };
      if (!isCancelled) {
        row.units += Number(it.quantity || 0);
        row.revenueMinor += Number(it.line_total_minor || 0);
      }
      prodMap.set(k, row);
      const tKey = skuTypeMap.get(k);
      if (tKey && !isCancelled) {
        const tS = typeMap.get(tKey);
        if (tS) tS.revenueMinor += Number(it.line_total_minor || 0);
      }
    }
  }

  const totalOrders = current.length;
  const nonCancelled = totalOrders - cancelledOrders;
  const uniqueCustomers = custCounts.size;
  const repeatCustomers = Array.from(custCounts.values()).filter((c) => c >= 2).length;
  const aovMinor = nonCancelled > 0 ? Math.round(grossSalesMinor / nonCancelled) : 0;
  const fulfillmentRatePct = nonCancelled > 0 ? Math.round((completedOrders / nonCancelled) * 1000) / 10 : 0;
  const cancellationRatePct = totalOrders > 0 ? Math.round((cancelledOrders / totalOrders) * 1000) / 10 : 0;
  const repeatRatePct = uniqueCustomers > 0 ? Math.round((repeatCustomers / uniqueCustomers) * 1000) / 10 : 0;

  const topProducts = Array.from(prodMap.values()).sort((a, b) => b.revenueMinor - a.revenueMinor || b.units - a.units).slice(0, 8);
  const channelBreakdown = Array.from(chanMap.values()).sort((a, b) => b.revenueMinor - a.revenueMinor || b.count - a.count);

  const insights: AnalyticsInsight[] = [];
  if (totalOrders === 0) {
    insights.push({ tone: 'info', title: 'No orders in this period', detail: 'Share your storefront link, QR code, or WhatsApp SHOP keyword to drive direct customer orders.' });
  } else {
    if (pendingRevenueMinor > 0) {
      insights.push({ tone: 'opportunity', title: 'Unpaid / pending verification orders open', detail: 'Verify manual UPI references or send one-click payment links to convert pending orders into collected revenue.' });
    }
    if (cancellationRatePct >= 15) {
      insights.push({ tone: 'warn', title: `Elevated cancellation rate (${cancellationRatePct}%)`, detail: 'Consider requiring a partial advance deposit for physical delivery orders.' });
    }
    if (outOfStockCount > 0 || lowStockCount > 0) {
      insights.push({ tone: 'warn', title: `${outOfStockCount} out-of-stock & ${lowStockCount} low-stock SKU(s)`, detail: 'Restock fast-moving variants before promoting your storefront on WhatsApp campaigns.' });
    }
    if (channelBreakdown[0]) {
      insights.push({ tone: 'good', title: `Leading channel: ${channelBreakdown[0].label}`, detail: `${channelBreakdown[0].count} order(s) came through ${channelBreakdown[0].label} in this period.` });
    }
    if (repeatRatePct >= 20) {
      insights.push({ tone: 'good', title: `Strong repeat buyer loyalty (${repeatRatePct}%)`, detail: `${repeatCustomers} customer(s) placed multiple orders. Target them with VIP WhatsApp offers.` });
    }
  }

  return {
    rangeLabel: range.label,
    granularity: range.granularity,
    currency,
    kpis: {
      totalOrders,
      paidOrders,
      completedOrders,
      pendingOrders,
      cancelledOrders,
      grossSalesMinor,
      collectedRevenueMinor,
      pendingRevenueMinor,
      taxCollectedMinor,
      shippingCollectedMinor,
      discountTotalMinor,
      aovMinor,
      fulfillmentRatePct,
      cancellationRatePct,
      activeProducts,
      totalProducts: products.length,
      lowStockCount,
      outOfStockCount,
      uniqueCustomers,
      repeatCustomers,
      repeatRatePct,
      deltas: {
        ordersPct: range.prevFromMs !== null ? pctDelta(totalOrders, prevOrders) : null,
        revenuePct: range.prevFromMs !== null ? pctDelta(collectedRevenueMinor, prevRevenue) : null,
        completedPct: range.prevFromMs !== null ? pctDelta(completedOrders, prevCompleted) : null,
      },
    },
    series: Array.from(seriesMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
    statusBreakdown: Array.from(statusMap.values()).sort((a, b) => b.count - a.count),
    paymentBreakdown: Array.from(payMap.values()).sort((a, b) => b.count - a.count),
    channelBreakdown,
    typeBreakdown: Array.from(typeMap.values()).sort((a, b) => b.revenueMinor - a.revenueMinor || b.count - a.count),
    topProducts,
    lowStockItems: lowStockItems.sort((a, b) => a.stockQty - b.stockQty).slice(0, 12),
    recentTransactions: [...current]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 50)
      .map((o) => ({
        id: o.id,
        ref: o.order_number || o.id.slice(0, 8).toUpperCase(),
        customerName: o.customer_name || 'Guest',
        phone: o.customer_phone_e164 || '—',
        channel: o.channel,
        itemsSummary: (o.order_items ?? []).map((i) => `${i.name_snapshot} ×${i.quantity}`).join(', ') || '—',
        paymentStatus: o.payment_status,
        fulfillmentStatus: o.fulfillment_status,
        totalMinor: Number(o.total_minor || 0),
        paidMinor: Number(o.amount_paid_minor || 0),
        currency: o.currency,
        createdAt: o.created_at,
      })),
    insights,
  };
}
