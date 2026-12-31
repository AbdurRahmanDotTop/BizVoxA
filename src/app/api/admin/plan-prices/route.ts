import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const UpsertPlanPriceSchema = z.object({
  planId: z.string().uuid(),
  currencyCode: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  monthlyPriceMinor: z.number().int().nonnegative().nullable(),
  annualPriceMinor: z.number().int().nonnegative().nullable(),
  isActive: z.boolean().default(true),
});

export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('billing_operator');
    const planId = request.nextUrl.searchParams.get('planId');
    const admin = createServiceClient();
    const query = admin.from('plan_prices').select('*').order('currency_code', { ascending: true });
    const { data, error } = planId && z.string().uuid().safeParse(planId).success
      ? await query.eq('plan_id', planId)
      : await query;
    if (error) return NextResponse.json({ error: 'Could not load plan prices' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpsertPlanPriceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid plan price payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();
    const [{ data: cur }, { data: plan }] = await Promise.all([
      admin.from('currencies').select('code, is_default, is_active').eq('code', parsed.data.currencyCode).maybeSingle(),
      admin.from('plans').select('id, code, currency').eq('id', parsed.data.planId).maybeSingle(),
    ]);

    if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
    if (!cur) return NextResponse.json({ error: `Currency ${parsed.data.currencyCode} is not configured.` }, { status: 400 });

    const { data, error } = await admin
      .from('plan_prices')
      .upsert(
        {
          plan_id: parsed.data.planId,
          currency_code: parsed.data.currencyCode,
          monthly_price_minor: parsed.data.monthlyPriceMinor,
          annual_price_minor: parsed.data.annualPriceMinor,
          is_active: parsed.data.isActive,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'plan_id,currency_code' }
      )
      .select('*')
      .single();

    if (error || !data) return NextResponse.json({ error: 'Could not save plan price' }, { status: 500 });

    // Mirror to legacy `public.plans` columns ONLY when editing the platform default currency
    if (cur.is_default || plan.currency === parsed.data.currencyCode) {
      await admin
        .from('plans')
        .update({
          monthly_price_minor: parsed.data.monthlyPriceMinor,
          annual_price_minor: parsed.data.annualPriceMinor,
          currency: parsed.data.currencyCode,
          updated_at: new Date().toISOString(),
        })
        .eq('id', plan.id);
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'plan_price.upserted',
      target_type: 'plan_price',
      target_id: data.id,
      metadata: {
        plan_code: plan.code,
        currency_code: data.currency_code,
        monthly_price_minor: data.monthly_price_minor,
        annual_price_minor: data.annual_price_minor,
      },
    });

    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });

    const admin = createServiceClient();
    const { data: deleted } = await admin.from('plan_prices').delete().eq('id', id).select('id, currency_code').maybeSingle();
    if (!deleted) return NextResponse.json({ error: 'Plan price not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'plan_price.deleted',
      target_type: 'plan_price',
      target_id: deleted.id,
      metadata: { currency_code: deleted.currency_code },
    });

    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
