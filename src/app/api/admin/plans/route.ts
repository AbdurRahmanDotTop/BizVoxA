import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { getGlobalCurrencyConfig } from '@/lib/currency/global';

const CreatePlanSchema = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,40}$/),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(400).default(''),
  monthlyPriceMinor: z.number().int().nonnegative().nullable().default(null),
  annualPriceMinor: z.number().int().nonnegative().nullable().default(null),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  isCustomQuote: z.boolean().default(false),
  isPublic: z.boolean().default(true),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(10),
});

const UpdatePlanSchema = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,40}$/),
  monthlyPriceMinor: z.number().int().nonnegative().nullable(),
  annualPriceMinor: z.number().int().nonnegative().nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  isCustomQuote: z.boolean().optional(),
  isPublic: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export async function GET() {
  try {
    await requirePlatformRole('billing_operator');
    const admin = createServiceClient();
    const [plansRes, subsRes, tenantsRes] = await Promise.all([
      admin.from('plans').select('*').order('sort_order', { ascending: true }),
      admin.from('subscriptions').select('*').order('created_at', { ascending: false }).limit(200),
      admin.from('tenants').select('id, name, slug'),
    ]);

    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const pMap = new Map((plansRes.data ?? []).map((p) => [p.id, p]));
    const subscriptions = (subsRes.data ?? []).map((s) => ({
      ...s,
      tenantName: tMap.get(s.tenant_id)?.name ?? s.tenant_id,
      tenantSlug: tMap.get(s.tenant_id)?.slug ?? '',
      planName: pMap.get(s.plan_id)?.name ?? s.plan_id,
      planCode: pMap.get(s.plan_id)?.code ?? '',
    }));

    return NextResponse.json({
      data: plansRes.data ?? [],
      subscriptions,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreatePlanSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid plan payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }
    const admin = createServiceClient();
    const resolvedCurrency = parsed.data.currency ?? (await getGlobalCurrencyConfig()).defaultCurrency;
    const { data: created, error } = await admin
      .from('plans')
      .insert({
        code: parsed.data.code,
        name: parsed.data.name,
        description: parsed.data.description,
        monthly_price_minor: parsed.data.monthlyPriceMinor,
        annual_price_minor: parsed.data.annualPriceMinor,
        currency: resolvedCurrency,
        is_custom_quote: parsed.data.isCustomQuote,
        is_public: parsed.data.isPublic,
        is_active: parsed.data.isActive,
        sort_order: parsed.data.sortOrder,
      })
      .select('*')
      .single();

    if (error || !created) {
      if (error?.code === '23505') return NextResponse.json({ error: 'Plan code already exists.' }, { status: 409 });
      return NextResponse.json({ error: 'Could not create plan' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'plan.created',
      target_type: 'plan',
      target_id: created.id,
      metadata: { code: created.code, name: created.name },
    });

    return NextResponse.json({ ok: true, data: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpdatePlanSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid plan payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();
    const resolvedCurrency = parsed.data.currency ?? (await getGlobalCurrencyConfig()).defaultCurrency;
    const { data: updated, error: updateErr } = await admin
      .from('plans')
      .update({
        monthly_price_minor: parsed.data.monthlyPriceMinor,
        annual_price_minor: parsed.data.annualPriceMinor,
        currency: resolvedCurrency,
        ...(parsed.data.isCustomQuote !== undefined ? { is_custom_quote: parsed.data.isCustomQuote } : {}),
        ...(parsed.data.isPublic !== undefined ? { is_public: parsed.data.isPublic } : {}),
        ...(parsed.data.isActive !== undefined ? { is_active: parsed.data.isActive } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('code', parsed.data.code)
      .select('*')
      .maybeSingle();

    if (updateErr) return NextResponse.json({ error: 'Could not update plan' }, { status: 500 });
    if (!updated) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'plan.pricing_updated',
      target_type: 'plan',
      target_id: updated.id,
      metadata: {
        code: updated.code,
        monthly_price_minor: updated.monthly_price_minor,
        annual_price_minor: updated.annual_price_minor,
        currency: updated.currency,
      },
    });

    return NextResponse.json({ ok: true, data: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}
