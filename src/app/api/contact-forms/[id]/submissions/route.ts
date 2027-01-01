import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { SUBMISSION_STATUSES } from '@/lib/contacts/public-forms';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('contacts:read');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('contact_form_submissions')
      .select('*')
      .eq('form_id', id)
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (error) return NextResponse.json({ error: 'Could not load submissions.' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('contacts:write');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }
    const parsed = z
      .object({ submissionId: z.string().uuid(), status: z.enum(SUBMISSION_STATUSES) })
      .safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid submission update payload' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data, error } = await admin
      .from('contact_form_submissions')
      .update({ status: parsed.data.status })
      .eq('id', parsed.data.submissionId)
      .eq('form_id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('*')
      .maybeSingle();

    if (error || !data) return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('contacts:write');
    const { id } = await context.params;
    const submissionId = (request.nextUrl.searchParams.get('submissionId') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success || !z.string().uuid().safeParse(submissionId).success) {
      return NextResponse.json({ error: 'Invalid form or submission id' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: deleted } = await admin
      .from('contact_form_submissions')
      .delete()
      .eq('id', submissionId)
      .eq('form_id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id')
      .maybeSingle();

    if (!deleted) return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
