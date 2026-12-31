import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

/**
 * Read-only view of the current tenant's OWN BizVoxa platform subscription
 * & platform SaaS invoices (System A summary for tenant transparency).
 * NEVER exposes platform payment gateway credentials or other tenants' records.
 */
export async function GET() {
  try {
    const ctx = await requirePermission('payments:read');
    const admin = createServiceClient();

    const [subRes, invRes] = await Promise.all([
      admin
        .from('subscriptions')
        .select('id, status, billing_interval, current_period_start, current_period_end, plans(code, name, monthly_price_minor, annual_price_minor, currency, is_custom_quote)')
        .eq('tenant_id', ctx.tenantId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      admin
        .from('platform_invoices')
        .select('id, invoice_number, total_minor, currency, status, issued_at')
        .eq('tenant_id', ctx.tenantId)
        .order('issued_at', { ascending: false })
        .limit(20),
    ]);

    return NextResponse.json({
      subscription: subRes.data ?? null,
      platformInvoices: invRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
