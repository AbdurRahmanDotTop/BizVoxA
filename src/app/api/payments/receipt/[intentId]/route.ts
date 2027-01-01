import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { buildBrandedPdfReceipt } from '@/lib/export/formats';

function esc(v: string): string {
  return v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function formatMoney(minor: number, currency: string): string {
  const safeMinor = Number.isFinite(minor) ? minor : 0;
  return `${currency.toUpperCase()} ${(safeMinor / 100).toFixed(2)}`;
}

/**
 * Payment Receipt / Invoice Download API (strictly scoped to owning tenant member OR super_admin).
 * - `?format=pdf` (default): Real branded binary `%PDF-1.4` download (`application/pdf`).
 * - `?format=html`: Printable HTML view.
 * - Enforces verified-payment-only rule (`paid` / `offline_verified` -> HTTP 200; others -> HTTP 409).
 * - Friendly sign-in HTML page when a user opens the link directly in a browser tab without a session
 *   cookie (e.g. `localhost` vs `127.0.0.1` mismatch!). JSON API callers still receive HTTP 401 JSON.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ intentId: string }> }
) {
  const { intentId } = await context.params;
  if (!z.string().uuid().safeParse(intentId).success) {
    return NextResponse.json({ error: 'Invalid receipt id' }, { status: 400 });
  }

  const format = (request.nextUrl.searchParams.get('format') ?? 'pdf').toLowerCase();
  const acceptsHtml = (request.headers.get('accept') ?? '').includes('text/html');

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    if (acceptsHtml && format !== 'json') {
      const loginUrl = `/login?next=${encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)}`;
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Sign In Required — BizVoxa Receipt</title></head><body style="font-family:Manrope,system-ui,sans-serif;background:#F7F9FC;color:#182230;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px"><div style="max-width:460px;background:#fff;border:1px solid #E4E9F0;border-radius:16px;padding:28px;text-align:center"><h1 style="margin:0 0 8px;font-size:20px;color:#101828">Sign in to download this receipt</h1><p style="font-size:13px;color:#667085;line-height:1.5;margin:0 0 20px">Your session cookie was not found on <strong>${esc(request.nextUrl.host)}</strong>. (Note: <code style="font-family:monospace">localhost</code> and <code style="font-family:monospace">127.0.0.1</code> do not share cookies — sign in on the same host you used to open Billing.)</p><a href="${esc(loginUrl)}" style="display:inline-block;background:#006B5C;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:10px 20px;border-radius:8px">Sign in to BizVoxa</a></div></body></html>`;
      return new NextResponse(html, { status: 401, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = createServiceClient();
  let isTenantScope = false;
  const { data: platIntent } = await admin
    .from('platform_payment_intents')
    .select('*')
    .eq('id', intentId)
    .maybeSingle();

  let intent: Record<string, unknown> | null = platIntent;
  if (!intent) {
    const { data: tenIntent } = await admin
      .from('payment_intents')
      .select('*')
      .eq('id', intentId)
      .maybeSingle();
    if (tenIntent) {
      intent = tenIntent;
      isTenantScope = true;
    }
  }

  if (!intent) return NextResponse.json({ error: 'Receipt not found' }, { status: 404 });

  // Authorization check: owning active tenant member OR super_admin
  const [{ data: mem }, { data: role }] = await Promise.all([
    admin.from('tenant_memberships').select('id').eq('tenant_id', String(intent.tenant_id)).eq('user_id', user.id).eq('is_active', true).maybeSingle(),
    admin.from('platform_role_assignments').select('role').eq('user_id', user.id).eq('role', 'super_admin').maybeSingle(),
  ]);
  if (!mem && !role) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  // Only verified successful payments may produce an official receipt
  if (!['paid', 'offline_verified'].includes(String(intent.status))) {
    return NextResponse.json(
      { error: `Receipts are only generated for verified successful payments (current status: ${String(intent.status)}).` },
      { status: 409 }
    );
  }

  const [{ data: tenant }, { data: plan }, { data: inv }, { data: connMeta }] = await Promise.all([
    admin.from('tenants').select('name, slug').eq('id', String(intent.tenant_id)).maybeSingle(),
    !isTenantScope && intent.plan_id
      ? admin.from('plans').select('name').eq('id', String(intent.plan_id)).maybeSingle()
      : Promise.resolve({ data: null }),
    !isTenantScope && intent.platform_invoice_id
      ? admin.from('platform_invoices').select('invoice_number, total_minor, issued_at').eq('id', String(intent.platform_invoice_id)).maybeSingle()
      : Promise.resolve({ data: null }),
    isTenantScope && intent.connection_id
      ? admin.from('payment_provider_connections').select('provider, display_label').eq('id', String(intent.connection_id)).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  if (isTenantScope && connMeta) {
    intent = { ...intent, provider: connMeta.display_label || connMeta.provider };
  }

  const ref = inv?.invoice_number ?? `BVX-${String(intent.id).slice(0, 8).toUpperCase()}`;
  const totalMinor = Number(intent.amount_paid_minor || inv?.total_minor || intent.amount_minor || 0);
  const taxMinor = 0;
  const subtotalMinor = totalMinor;
  const currency = String(intent.currency || 'INR').toUpperCase();
  const dateStr = new Date(String(intent.verified_at ?? intent.updated_at ?? intent.created_at)).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const txnRef = String(intent.provider_reference_id ?? intent.offline_reference_note ?? intent.idempotency_key ?? '—');

  await admin.from('audit_logs').insert({
    tenant_id: String(intent.tenant_id),
    actor_user_id: user.id,
    actor_platform_role: role ? 'super_admin' : null,
    action: 'receipt.downloaded',
    target_type: isTenantScope ? 'payment_intent' : 'platform_payment_intent',
    target_id: String(intent.id),
    metadata: { format, receipt_number: ref },
  });

  if (format === 'html') {
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Payment Receipt ${esc(ref)} — BizVoxa</title>
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    body{font-family:Manrope,system-ui,-apple-system,sans-serif;background:#F7F9FC;color:#182230;margin:0;padding:32px}
    .card{max-width:680px;margin:0 auto;background:#fff;border:1px solid #E4E9F0;border-radius:16px;padding:32px}
    .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #E4E9F0;padding-bottom:20px;gap:16px;flex-wrap:wrap}
    .brand{font-size:22px;font-weight:800;color:#101828}
    .badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;background:#E6F4EE;color:#00473D}
    table{width:100%;border-collapse:collapse;margin-top:24px;font-size:14px}
    td{padding:10px 0;border-bottom:1px solid #F0F3F8}
    td:first-child{color:#667085;width:44%}
    td:last-child{font-weight:700;text-align:right;font-family:ui-monospace,monospace}
    .foot{margin-top:24px;font-size:12px;color:#667085;line-height:1.6}
    .btns{margin-top:20px;display:flex;gap:10px;flex-wrap:wrap}
    .btn{background:#006B5C;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:700;cursor:pointer;text-decoration:none;font-size:13px}
    .btn-outline{background:#fff;color:#182230;border:1px solid #E4E9F0}
    @media print{.btns{display:none}body{background:#fff;padding:0}.card{border:0}}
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
        <div class="badge">${esc(intent.status === 'offline_verified' ? 'VERIFIED (MANUAL)' : 'PAID & VERIFIED')}</div>
        <div style="font-size:12px;color:#667085;margin-top:6px;font-family:ui-monospace,monospace">${esc(ref)}</div>
      </div>
    </div>
    <table>
      <tr><td>Company / Workspace</td><td>${esc(String(tenant?.name ?? intent.tenant_id))}</td></tr>
      <tr><td>Plan / Purpose</td><td>${esc(String(plan?.name ?? intent.purpose ?? intent.purpose_type ?? 'Payment'))} (${esc(String(intent.billing_interval ?? (isTenantScope ? 'one-time' : 'monthly')))})</td></tr>
      <tr><td>Payment Gateway / Method</td><td>${esc(String(intent.provider ?? 'Workspace Gateway'))}</td></tr>
      <tr><td>Transaction / UTR Ref</td><td>${esc(txnRef)}</td></tr>
      <tr><td>Payment Date &amp; Time</td><td>${esc(dateStr)}</td></tr>
      <tr><td>Subtotal</td><td>${esc(formatMoney(subtotalMinor, currency))}</td></tr>
      <tr><td>Applicable Taxes</td><td>${esc(formatMoney(taxMinor, currency))}</td></tr>
      <tr><td style="font-size:16px;color:#101828;font-weight:800">Total Amount Paid</td><td style="font-size:18px;color:#006B5C">${esc(formatMoney(totalMinor, currency))}</td></tr>
    </table>
    <div class="foot">
      Pass-through third-party costs (Meta WhatsApp messaging, AI token usage, and payment-gateway fees) are billed separately by each provider.
      For billing inquiries contact Support@BizVoxa.Top.
    </div>
    <div class="btns">
      <a class="btn" href="?format=pdf">Download PDF Receipt</a>
      <button class="btn btn-outline" onclick="window.print()">Print Page</button>
    </div>
  </div>
</body>
</html>`;
    return new NextResponse(html, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  }

  const pdfBytes = await buildBrandedPdfReceipt({
    receiptNumber: ref,
    status: String(intent.status),
    companyName: tenant?.name ?? 'BizVoxa Workspace',
    companySlug: tenant?.slug ?? undefined,
    planName: plan?.name ?? String(intent.purpose ?? intent.purpose_type ?? 'Payment'),
    billingInterval: String(intent.billing_interval ?? (isTenantScope ? 'one-time' : 'monthly')),
    paymentGateway: String(intent.provider ?? 'Workspace Gateway'),
    transactionRef: txnRef,
    paidAtLabel: dateStr,
    currency,
    subtotalLabel: formatMoney(subtotalMinor, currency),
    taxLabel: formatMoney(taxMinor, currency),
    totalLabel: formatMoney(totalMinor, currency),
    customerEmail: user.email ?? undefined,
    isManualVerified: intent.status === 'offline_verified',
  });

  const safeFilename = ref.replace(/[^a-zA-Z0-9._-]/g, '_');
  return new NextResponse(Buffer.from(pdfBytes), {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="BizVoxa-Receipt-${safeFilename}.pdf"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  });
}
