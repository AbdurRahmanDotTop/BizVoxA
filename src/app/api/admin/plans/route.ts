import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { DEFAULT_CMS_PLANS } from '@/lib/cms/catalog';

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
      return NextResponse.json({ error: 'Invalid plan payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      updatedBy: operator.userId,
      plan: parsed.data,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
