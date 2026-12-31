import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { computeGstSplitMinor } from '@/lib/payments/adapter';

const CreateInvoiceSchema = z.object({
  intentId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2).max(160),
  customerGstin: z.string().trim().max(20).optional(),
  sellerStateCode: z.string().trim().min(2).max(4).default('MH'),
  placeOfSupplyStateCode: z.string().trim().min(2).max(4).default('MH'),
  subtotalMinor: z.number().int().nonnegative(),
  taxRateBps: z.number().int().min(0).max(5000).default(0), // configurable; never hardcoded!
  isGstInvoice: z.boolean().default(false),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  invoicePrefix: z.string().regex(/^[A-Z0-9-]{2,10}$/).default('BVX'),
});

function currentIndianFinancialYear(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1; // 1..12
  const fyStart = month >= 4 ? year : year - 1;
  return `${fyStart}-${String((fyStart + 1) % 100).padStart(2, '0')}`;
}

export async function GET() {
  try {
    const ctx = await requirePermission('invoices:read');
    await requireFeature('gst_invoices', ctx.tenantId);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('invoices')
      .select('id, invoice_number, financial_year, is_gst_invoice, customer_name, customer_gstin, place_of_supply_state, subtotal_minor, cgst_minor, sgst_minor, igst_minor, total_minor, currency, issued_at')
      .eq('tenant_id', ctx.tenantId)
      .order('issued_at', { ascending: false })
      .limit(100);
    if (error) return NextResponse.json({ error: 'Could not load invoices' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('invoices:write');
    await requireFeature('gst_invoices', ctx.tenantId);
    const parsed = CreateInvoiceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid invoice payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const split = parsed.data.isGstInvoice
      ? computeGstSplitMinor({
          subtotalMinor: parsed.data.subtotalMinor,
          taxRateBps: parsed.data.taxRateBps,
          sellerStateCode: parsed.data.sellerStateCode,
          placeOfSupplyStateCode: parsed.data.placeOfSupplyStateCode,
        })
      : { cgstMinor: 0, sgstMinor: 0, igstMinor: 0, totalMinor: parsed.data.subtotalMinor };

    const fy = currentIndianFinancialYear();
    const admin = createServiceClient();

    const { data: seqRow } = await admin
      .from('invoice_sequences')
      .select('last_number')
      .eq('tenant_id', ctx.tenantId)
      .eq('financial_year', fy)
      .maybeSingle();

    const nextSeq = Number(seqRow?.last_number ?? 0) + 1;
    await admin.from('invoice_sequences').upsert(
      { tenant_id: ctx.tenantId, financial_year: fy, last_number: nextSeq },
      { onConflict: 'tenant_id,financial_year' }
    );

    const invoiceNumber = `${parsed.data.invoicePrefix}/${fy}/${String(nextSeq).padStart(5, '0')}`;
    const { data: invoice, error: invErr } = await admin
      .from('invoices')
      .insert({
        tenant_id: ctx.tenantId,
        intent_id: parsed.data.intentId ?? null,
        invoice_number: invoiceNumber,
        financial_year: fy,
        is_gst_invoice: parsed.data.isGstInvoice,
        customer_name: parsed.data.customerName,
        customer_gstin: parsed.data.customerGstin ?? null,
        place_of_supply_state: parsed.data.placeOfSupplyStateCode.toUpperCase(),
        subtotal_minor: parsed.data.subtotalMinor,
        cgst_minor: split.cgstMinor,
        sgst_minor: split.sgstMinor,
        igst_minor: split.igstMinor,
        total_minor: split.totalMinor,
        currency: parsed.data.currency,
      })
      .select('id, invoice_number, financial_year, is_gst_invoice, subtotal_minor, cgst_minor, sgst_minor, igst_minor, total_minor, currency, issued_at')
      .single();

    if (invErr || !invoice) {
      if (invErr?.code === '23505') {
        return NextResponse.json({ error: 'Invoice numbering conflict; please retry.' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not issue invoice' }, { status: 500 });
    }

    return NextResponse.json({ data: invoice }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
