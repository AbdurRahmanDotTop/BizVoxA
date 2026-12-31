import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const UpdatePlanByIdSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(400).optional(),
  monthlyPriceMinor: z.number().int().nonnegative().nullable().optional(),
  annualPriceMinor: z.number().int().nonnegative().nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  isCustomQuote: z.boolean().optional(),
  isPublic: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid plan id' }, { status: 400 });
    }
    const parsed = UpdatePlanByIdSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid plan update payload' }, { status: 400 });
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    if (parsed.data.monthlyPriceMinor !== undefined) patch.monthly_price_minor = parsed.data.monthlyPriceMinor;
    if (parsed.data.annualPriceMinor !== undefined) patch.annual_price_minor = parsed.data.annualPriceMinor;
    if (parsed.data.currency !== undefined) patch.currency = parsed.data.currency;
    if (parsed.data.isCustomQuote !== undefined) patch.is_custom_quote = parsed.data.isCustomQuote;
    if (parsed.data.isPublic !== undefined) patch.is_public = parsed.data.isPublic;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
    if (parsed.data.sortOrder !== undefined) patch.sort_order = parsed.data.sortOrder;

    const admin = createServiceClient();
    const { data: updated, error } = await admin.from('plans').update(patch).eq('id', id).select('*').maybeSingle();
    if (error) return NextResponse.json({ error: 'Could not update plan' }, { status: 500 });
    if (!updated) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'plan.updated',
      target_type: 'plan',
      target_id: updated.id,
      metadata: parsed.data,
    });
    return NextResponse.json({ ok: true, data: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid plan id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data: deleted, error } = await admin.from('plans').delete().eq('id', id).select('id, code').maybeSingle();
    if (error) return NextResponse.json({ error: 'Plan is referenced by active subscriptions — deactivate it instead.' }, { status: 409 });
    if (!deleted) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'plan.deleted',
      target_type: 'plan',
      target_id: deleted.id,
      metadata: { code: deleted.code },
    });
    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
