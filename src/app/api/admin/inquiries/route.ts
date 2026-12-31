import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const UpdateInquirySchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['new', 'contacted', 'scheduled', 'closed', 'spam']),
});

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const { data, error } = await admin.from('public_inquiries').select('*').order('created_at', { ascending: false }).limit(200);
    if (error) return NextResponse.json({ error: 'Could not load inquiries' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpdateInquirySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid inquiry status payload' }, { status: 400 });
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('public_inquiries')
      .update({ status: parsed.data.status })
      .eq('id', parsed.data.id)
      .select('*')
      .maybeSingle();
    if (error || !data) return NextResponse.json({ error: 'Inquiry not found' }, { status: 404 });
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'inquiry.status_updated',
      target_type: 'public_inquiry',
      target_id: data.id,
      metadata: { status: parsed.data.status },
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
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid inquiry id' }, { status: 400 });
    const admin = createServiceClient();
    await admin.from('public_inquiries').delete().eq('id', id);
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'inquiry.deleted',
      target_type: 'public_inquiry',
      target_id: id,
    });
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
