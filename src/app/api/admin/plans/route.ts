import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { DEFAULT_CMS_PLANS } from '@/lib/cms/catalog';
import { createServiceClient } from '@/lib/supabase/service';

const UpdatePlanSchema = z.object({
  code: z.enum(['starter', 'growth', 'business', 'agency', 'enterprise']),
  monthlyPriceMinor: z.number().int().nonnegative().nullable(),
  annualPriceMinor: z.number().int().nonnegative().nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  isCustomQuote: z.boolean().optional(),
  isPublic: z.boolean().optional(),
});

export async function GET() {
  try {
    await requirePlatformRole('billing_operator');
    return NextResponse.json({ data: DEFAULT_CMS_PLANS, pricingStatus: 'pending_owner_approval' });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpdatePlanSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid plan payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: updated, error: updateErr } = await admin
      .from('plans')
      .update({
        monthly_price_minor: parsed.data.monthlyPriceMinor,
        annual_price_minor: parsed.data.annualPriceMinor,
        currency: parsed.data.currency,
        ...(parsed.data.isCustomQuote !== undefined ? { is_custom_quote: parsed.data.isCustomQuote } : {}),
        ...(parsed.data.isPublic !== undefined ? { is_public: parsed.data.isPublic } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('code', parsed.data.code)
      .select('id, code, monthly_price_minor, annual_price_minor, currency, is_custom_quote, is_public, updated_at')
      .maybeSingle();

    if (updateErr) {
      return NextResponse.json({ error: 'Could not update plan' }, { status: 500 });
    }
    if (!updated) {
      return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
    }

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
