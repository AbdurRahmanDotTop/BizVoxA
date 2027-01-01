import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { formatMinorAmount, getGlobalCurrencyConfig } from '@/lib/currency/global';
import {
  computeCommerceAnalytics,
  parseAnalyticsRange,
  type AnalyticsOrderInput,
  type AnalyticsProductInput,
} from '@/lib/analytics/module-analytics';
import { buildTablePdfReport, buildUtf8CsvBytes, buildXlsxWorkbook } from '@/lib/export/formats';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);

    const sp = request.nextUrl.searchParams;
    const range = parseAnalyticsRange(sp);
    const exportFmt = (sp.get('export') ?? '').toLowerCase();
    const statusFilter = sp.get('status') ?? '';
    const paymentFilter = sp.get('paymentStatus') ?? '';
    const channelFilter = sp.get('channel') ?? '';
    const typeFilter = sp.get('itemType') ?? '';
    const search = sp.get('search') ?? '';

    const admin = createServiceClient();
    const [tenantRes, ordRes, prodRes, curCfg] = await Promise.all([
      admin.from('tenants').select('name').eq('id', ctx.tenantId).maybeSingle(),
      admin
        .from('orders')
        .select('id, order_number, channel, customer_name, customer_phone_e164, customer_email, status, payment_status, fulfillment_status, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, amount_paid_minor, currency, created_at, order_items(sku_snapshot, name_snapshot, quantity, line_total_minor)')
        .eq('tenant_id', ctx.tenantId)
        .order('created_at', { ascending: false })
        .limit(5000),
      admin
        .from('products')
        .select('id, name, item_type, category, is_active, product_variants(sku, price_minor, track_inventory, stock_qty)')
        .eq('tenant_id', ctx.tenantId),
      getGlobalCurrencyConfig(),
    ]);

    if (ordRes.error) {
      return NextResponse.json({ error: 'Could not load commerce analytics.' }, { status: 500 });
    }

    const orders = (ordRes.data ?? []) as unknown as AnalyticsOrderInput[];
    const products = (prodRes.data ?? []) as unknown as AnalyticsProductInput[];

    const analytics = computeCommerceAnalytics({
      orders,
      products,
      range,
      defaultCurrency: curCfg.defaultCurrency || 'INR',
      statusFilter,
      paymentFilter,
      channelFilter,
      typeFilter,
      search,
    });

    if (exportFmt === 'csv' || exportFmt === 'xlsx' || exportFmt === 'pdf') {
      const companyName = tenantRes.data?.name ?? 'BizVoxa Workspace';
      const dateTag = new Date().toISOString().slice(0, 10);
      const headers = ['Order Ref', 'Customer', 'Phone', 'Channel', 'Items', 'Payment', 'Fulfilment', 'Total', 'Paid', 'Currency', 'Created (IST)'];
      const rows = analytics.recentTransactions.map((r) => [
        r.ref,
        r.customerName,
        r.phone,
        r.channel,
        r.itemsSummary,
        r.paymentStatus,
        r.fulfillmentStatus,
        (r.totalMinor / 100).toFixed(2),
        (r.paidMinor / 100).toFixed(2),
        r.currency,
        new Date(r.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
      ]);

      await admin.from('audit_logs').insert({
        tenant_id: ctx.tenantId,
        actor_user_id: ctx.userId,
        action: 'commerce.report_exported',
        target_type: 'commerce_analytics',
        target_id: ctx.tenantId,
        metadata: { format: exportFmt, range: range.range, row_count: rows.length },
      });

      if (exportFmt === 'csv') {
        const bytes = buildUtf8CsvBytes(headers, rows);
        return new NextResponse(Buffer.from(bytes), {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="commerce-report-${dateTag}.csv"`,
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
              ['Total Orders', analytics.kpis.totalOrders],
              ['Paid Orders', analytics.kpis.paidOrders],
              ['Completed Orders', analytics.kpis.completedOrders],
              ['Cancelled Orders', analytics.kpis.cancelledOrders],
              ['Gross Sales', formatMinorAmount(analytics.kpis.grossSalesMinor, analytics.currency, curCfg.currencies)],
              ['Collected Revenue', formatMinorAmount(analytics.kpis.collectedRevenueMinor, analytics.currency, curCfg.currencies)],
              ['Pending Balance', formatMinorAmount(analytics.kpis.pendingRevenueMinor, analytics.currency, curCfg.currencies)],
              ['Tax Collected', formatMinorAmount(analytics.kpis.taxCollectedMinor, analytics.currency, curCfg.currencies)],
              ['Shipping Collected', formatMinorAmount(analytics.kpis.shippingCollectedMinor, analytics.currency, curCfg.currencies)],
              ['Average Order Value', formatMinorAmount(analytics.kpis.aovMinor, analytics.currency, curCfg.currencies)],
              ['Low Stock SKUs', analytics.kpis.lowStockCount],
              ['Out of Stock SKUs', analytics.kpis.outOfStockCount],
            ],
          },
          { name: 'Orders Report', headers, rows },
          {
            name: 'Top Products',
            headers: ['SKU', 'Item Name', 'Units Sold', 'Revenue'],
            rows: analytics.topProducts.map((p) => [p.sku, p.name, p.units, (p.revenueMinor / 100).toFixed(2)]),
          },
          {
            name: 'Low Stock Alerts',
            headers: ['Product', 'SKU', 'Category', 'Stock Qty'],
            rows: analytics.lowStockItems.map((l) => [l.name, l.sku, l.category, l.stockQty]),
          },
        ]);
        return new NextResponse(Buffer.from(bytes), {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': `attachment; filename="commerce-report-${dateTag}.xlsx"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          },
        });
      }

      const pdfBytes = await buildTablePdfReport({
        title: 'BizVoxa Commerce & Orders Report',
        companyName,
        rowCountLabel: `${rows.length} order(s) | ${analytics.rangeLabel}`,
        summaryLine: `Orders: ${analytics.kpis.totalOrders} | Paid: ${analytics.kpis.paidOrders} | Collected: ${formatMinorAmount(analytics.kpis.collectedRevenueMinor, analytics.currency, curCfg.currencies)} | Pending: ${formatMinorAmount(analytics.kpis.pendingRevenueMinor, analytics.currency, curCfg.currencies)} | AOV: ${formatMinorAmount(analytics.kpis.aovMinor, analytics.currency, curCfg.currencies)}`,
        generatedAtLabel: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        headers,
        rows,
        emptyText: 'No orders match the selected date range and filters.',
      });
      return new NextResponse(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="commerce-report-${dateTag}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    return NextResponse.json(analytics);
  } catch (err) {
    return toErrorResponse(err);
  }
}
