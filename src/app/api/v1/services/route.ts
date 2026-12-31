import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const CreateServiceSchema = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).default(''),
  priceMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  durationMinutes: z.number().int().min(5).max(1440),
  bufferBeforeMinutes: z.number().int().min(0).max(240).default(0),
  bufferAfterMinutes: z.number().int().min(0).max(240).default(0),
  paymentMode: z
    .enum(['none', 'online_full', 'deposit_fixed', 'deposit_percent', 'offline_allowed', 'pay_later'])
    .default('none'),
  depositValue: z.number().int().nonnegative().default(0),
  holdTtlMinutes: z.number().int().min(2).max(120).default(10),
  bookingKind: z.enum(['appointment', 'meeting']).default('appointment'),
  meetingType: z.enum(['in_person', 'online', 'phone', 'custom']).default('in_person'),
});

export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('booking_services')
      .select('id, name, description, price_minor, currency, duration_minutes, payment_mode, deposit_value, hold_ttl_minutes, booking_kind, meeting_type, is_active')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });
    if (error) return NextResponse.json({ error: 'Could not load services' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const parsed = CreateServiceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid service payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('booking_services')
      .insert({
        tenant_id: ctx.tenantId,
        name: parsed.data.name,
        description: parsed.data.description,
        price_minor: parsed.data.priceMinor,
        currency: parsed.data.currency,
        duration_minutes: parsed.data.durationMinutes,
        buffer_before_minutes: parsed.data.bufferBeforeMinutes,
        buffer_after_minutes: parsed.data.bufferAfterMinutes,
        payment_mode: parsed.data.paymentMode,
        deposit_value: parsed.data.depositValue,
        hold_ttl_minutes: parsed.data.holdTtlMinutes,
        booking_kind: parsed.data.bookingKind,
        meeting_type: parsed.data.meetingType,
      })
      .select('id, name, description, price_minor, currency, duration_minutes, payment_mode, booking_kind, meeting_type, is_active')
      .single();
    if (error) return NextResponse.json({ error: 'Could not create service' }, { status: 500 });
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
