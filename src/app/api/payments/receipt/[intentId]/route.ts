import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

function esc(v: string): string {
  return v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/**
 * Printable Payment Receipt / Invoice HTML (strictly scoped to owning tenant member OR super_admin).
 * Never exposes secrets, keys, or other tenants' records.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ intentId: string }> }
) {
  const { intentId } = await context.params;
  if (!z.string().uuid().safeParse(intentId).success) {
    return NextResponse.json({ error: 'Invalid receipt id' }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const admin = createServiceClient();
  const { data: intent } = await admin
    .from('platform_payment_intents')
    .select('*')
    .eq('id', intentId)
    .maybeSingle();

  if (!intent) return NextResponse.json({ error: 'Receipt not found' }, { status: 404 });

  // Authorization check: owning active tenant member OR super_admin
  const [{ data: mem }, { data: role }] = await Promise.all([
    admin.from('tenant_memberships').select('id').eq('tenant_id', intent.tenant_id).eq('user_id', user.id).eq('is_active', true).maybeSingle(),
    admin.from('platform_role_assignments').select('role').eq('user_id', user.id).eq('role', 'super_admin').maybeSingle(),
  ]);
  if (!mem && !role) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const [{ data: tenant }, { data: plan }, { data: inv }] = await Promise.all([
    admin.from('tenants').select('name, slug').eq('id', intent.tenant_id).maybeSingle(),
    intent.plan_id ? admin.from('plans').select('name').eq('id', intent.plan_id).maybeSingle() : Promise.resolve({ data: null }),
    intent.platform_invoice_id ? admin.from('platform_invoices').select('invoice_number, issued_at').eq('id', intent.platform_invoice_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);

  const ref = inv?.invoice_number ?? intent.id.slice(0, 12);
  const amt = `${intent.currency} ${(Number(intent.amount_paid_minor || intent.amount_minor) / 100).toFixed(2)}`;
  const dateStr = new Date(intent.verified_at ?? intent.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Payment Receipt ${esc(ref)} — BizVoxa</title>
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    body{font-family:Manrope,system-ui,-apple-system,sans-serif;background:#F7F9FC;color:#182230;margin:0;padding:32px}
    .card{max-width:680px;margin:0 auto;background:#fff;border:1px solid #E4E9F0;border-radius:16px;padding:32px}
    .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #E4E9F0;padding-bottom:20px}
    .brand{font-size:22px;font-weight:800;color:#101828}
    .badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;background:${['paid', 'offline_verified'].includes(intent.status) ? '#E6F4EE' : '#FEF3C7'};color:${['paid', 'offline_verified'].includes(intent.status) ? '#00473D' : '#92400E'}}
    table{width:100%;border-collapse:collapse;margin-top:24px;font-size:14px}
    td{padding:10px 0;border-bottom:1px solid #F0F3F8}
    td:first-child{color:#667085;width:42%}
    td:last-child{font-weight:700;text-align:right;font-family:ui-monospace,monospace}
    .foot{margin-top:24px;font-size:12px;color:#667085;line-height:1.6}
    .print{margin-top:20px;background:#006B5C;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:700;cursor:pointer}
    @media print{.print{display:none}body{background:#fff;padding:0}.card{border:0}}
  </style>
</head>
<body>
  <div class="card">
    <div class="top">
      <div>
        <div class="brand">BizVoxa</div>
        <div style="font-size:12px;color:#667085;margin-top:4px">Titwala, Kalyan, Mumbai, Maharashtra, India - 421605</div>
        <div style="font-size:12px;color:#667085">Support@BizVoxa.Top · +91 7542908913</div>
      </div>
      <div style="text-align:right">
        <div class="badge">${esc(intent.status.toUpperCase())}</div>
        <div style="font-size:12px;color:#667085;margin-top:6px;font-family:ui-monospace,monospace">${esc(ref)}</div>
      </div>
    </div>
    <table>
      <tr><td>Company / Workspace</td><td>${esc(tenant?.name ?? intent.tenant_id)}</td></tr>
      <tr><td>Plan / Purpose</td><td>${esc(plan?.name ?? intent.purpose)} (${esc(intent.billing_interval ?? 'monthly')})</td></tr>
      <tr><td>Payment Method</td><td>${esc(intent.provider)}</td></tr>
      <tr><td>Gateway / UTR Ref</td><td>${esc(intent.provider_reference_id ?? intent.offline_reference_note ?? '—')}</td></tr>
      <tr><td>Date</td><td>${esc(dateStr)}</td></tr>
      <tr><td style="font-size:16px;color:#101828;font-weight:800">Total Amount</td><td style="font-size:18px;color:#006B5C">${esc(amt)}</td></tr>
    </table>
    <div class="foot">
      Pass-through third-party costs (Meta WhatsApp messaging, AI token usage, and payment-gateway fees) are billed separately by each provider.
      For billing inquiries contact Support@BizVoxa.Top.
    </div>
    <button class="print" onclick="window.print()">Print / Save PDF Receipt</button>
  </div>
</body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}
