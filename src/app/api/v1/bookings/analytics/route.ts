import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { formatMinorAmount, getGlobalCurrencyConfig } from '@/lib/currency/global';
import {
  computeBookingsAnalytics,
  parseAnalyticsRange,
  type AnalyticsBookingInput,
} from '@/lib/analytics/module-analytics';
import { buildTablePdfReport, buildUtf8CsvBytes, buildXlsxWorkbook } from '@/lib/export/formats';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);

    const sp = request.nextUrl.searchParams;
    const range = parseAnalyticsRange(sp);
    const exportFmt = (sp.get('export') ?? '').toLowerCase();
    const statusFilter = sp.get('status') ?? '';
    const kindFilter = sp.get('kind') ?? '';
    const staffFilter = sp.get('staffId') ?? '';
    const search = sp.get('search') ?? '';

    const admin = createServiceClient();
    const [tenantRes, bkRes, bpRes, stfRes, curCfg] = await Promise.all([
      admin.from('tenants').select('name').eq('id', ctx.tenantId).maybeSingle(),
      admin
        .from('bookings')
        .select('id, service_id, resource_id, staff_id, customer_name, customer_phone_e164, customer_email, starts_at, created_at, status, price_minor, currency, booking_services(name, booking_kind), staff_members(display_name), resources(name)')
        .eq('tenant_id', ctx.tenantId)
        .order('starts_at', { ascending: false })
        .limit(5000),
      admin
        .from('booking_payments')
        .select('booking_id, intent_id, bookings!inner(tenant_id), payment_intents(status, amount_paid_minor)')
        .eq('bookings.tenant_id', ctx.tenantId),
      admin
        .from('staff_members')
        .select('id, display_name, is_active')
        .eq('tenant_id', ctx.tenantId)
        .order('display_name'),
      getGlobalCurrencyConfig(),
    ]);

    if (bkRes.error) {
      return NextResponse.json({ error: 'Could not load bookings analytics.' }, { status: 500 });
    }

    // Build verified paid map per booking from booking_payments -> payment_intents
    const paidByBooking = new Map<string, number>();
    for (const bp of (bpRes.data ?? []) as Array<{
      booking_id: string;
      payment_intents?: { status?: string; amount_paid_minor?: number } | Array<{ status?: string; amount_paid_minor?: number }> | null;
    }>) {
      const pi = Array.isArray(bp.payment_intents) ? bp.payment_intents[0] : bp.payment_intents;
      if (pi && ['paid', 'succeeded', 'captured', 'offline_verified', 'partial'].includes(pi.status ?? '')) {
        paidByBooking.set(bp.booking_id, (paidByBooking.get(bp.booking_id) ?? 0) + Number(pi.amount_paid_minor ?? 0));
      }
    }

    const inputs: AnalyticsBookingInput[] = (bkRes.data ?? []).map((row) => {
      const svc = (row as { booking_services?: { name?: string; booking_kind?: string } | null }).booking_services;
      const stf = (row as { staff_members?: { display_name?: string } | null }).staff_members;
      const res = (row as { resources?: { name?: string } | null }).resources;
      const mappedPaid = paidByBooking.get(row.id);
      return {
        id: row.id,
        service_id: row.service_id,
        service_name: svc?.name ?? 'Service',
        booking_kind: svc?.booking_kind ?? 'appointment',
        staff_id: row.staff_id,
        staff_name: stf?.display_name ?? null,
        resource_id: row.resource_id,
        resource_name: res?.name ?? null,
        customer_name: row.customer_name,
        customer_phone_e164: row.customer_phone_e164,
        customer_email: row.customer_email,
        starts_at: row.starts_at,
        created_at: row.created_at,
        status: String(row.status),
        price_minor: Number(row.price_minor ?? 0),
        currency: row.currency || curCfg.defaultCurrency || 'INR',
        paid_minor: mappedPaid !== undefined ? mappedPaid : undefined,
      };
    });

    const analytics = computeBookingsAnalytics({
      bookings: inputs,
      range,
      defaultCurrency: curCfg.defaultCurrency || 'INR',
      statusFilter,
      kindFilter,
      staffFilter,
      search,
    });

    if (exportFmt === 'csv' || exportFmt === 'xlsx' || exportFmt === 'pdf') {
      const companyName = tenantRes.data?.name ?? 'BizVoxa Workspace';
      const dateTag = new Date().toISOString().slice(0, 10);
      const headers = ['Ref', 'Customer', 'Phone', 'Service', 'Type', 'Staff', 'Seat/Room', 'Date & Time (IST)', 'Status', 'Price', 'Paid', 'Currency'];
      const rows = analytics.recentActivities.map((r) => [
        r.ref,
        r.customerName,
        r.phone,
        r.serviceName,
        r.kind,
        r.staffName,
        r.resourceName,
        new Date(r.startsAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
        r.status,
        (r.priceMinor / 100).toFixed(2),
        (r.paidMinor / 100).toFixed(2),
        r.currency,
      ]);

      await admin.from('audit_logs').insert({
        tenant_id: ctx.tenantId,
        actor_user_id: ctx.userId,
        action: 'bookings.report_exported',
        target_type: 'bookings_analytics',
        target_id: ctx.tenantId,
        metadata: { format: exportFmt, range: range.range, row_count: rows.length },
      });

      if (exportFmt === 'csv') {
        const bytes = buildUtf8CsvBytes(headers, rows);
        return new NextResponse(Buffer.from(bytes), {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="bookings-report-${dateTag}.csv"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          },
        });
      }

      if (exportFmt === 'xlsx') {
        const bytes = buildXlsxWorkbook([
          {
            name: 'KPI Summary',
            headers: ['Metric', 'Value'],
            rows: [
              ['Period', analytics.rangeLabel],
              ['Total Bookings', analytics.kpis.totalBookings],
              ['Appointments', analytics.kpis.appointmentsCount],
              ['Meetings', analytics.kpis.meetingsCount],
              ['Completed', analytics.kpis.completedCount],
              ['Cancelled', analytics.kpis.cancelledCount],
              ['Collected Revenue', formatMinorAmount(analytics.kpis.collectedRevenueMinor, analytics.currency, curCfg.currencies)],
              ['Pending Revenue', formatMinorAmount(analytics.kpis.pendingRevenueMinor, analytics.currency, curCfg.currencies)],
              ['Completion Rate %', analytics.kpis.completionRatePct],
              ['Cancellation Rate %', analytics.kpis.cancellationRatePct],
              ['Repeat Customer Rate %', analytics.kpis.repeatRatePct],
            ],
          },
          { name: 'Bookings Report', headers, rows },
          {
            name: 'Staff Performance',
            headers: ['Staff', 'Bookings', 'Completed', 'Cancelled', 'Completion %', 'Revenue'],
            rows: analytics.staffPerformance.map((s) => [s.name, s.bookings, s.completed, s.cancelled, s.completionRatePct, (s.revenueMinor / 100).toFixed(2)]),
          },
        ]);
        return new NextResponse(Buffer.from(bytes), {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': `attachment; filename="bookings-report-${dateTag}.xlsx"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          },
        });
      }

      const pdfBytes = await buildTablePdfReport({
        title: 'BizVoxa Bookings & Appointments Report',
        companyName,
        rowCountLabel: `${rows.length} booking(s) | ${analytics.rangeLabel}`,
        summaryLine: `Total: ${analytics.kpis.totalBookings} | Completed: ${analytics.kpis.completedCount} (${analytics.kpis.completionRatePct}%) | Collected: ${formatMinorAmount(analytics.kpis.collectedRevenueMinor, analytics.currency, curCfg.currencies)} | Pending: ${formatMinorAmount(analytics.kpis.pendingRevenueMinor, analytics.currency, curCfg.currencies)}`,
        generatedAtLabel: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        headers,
        rows,
        emptyText: 'No bookings match the selected date range and filters.',
      });
      return new NextResponse(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="bookings-report-${dateTag}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    return NextResponse.json({
      ...analytics,
      staffOptions: stfRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
