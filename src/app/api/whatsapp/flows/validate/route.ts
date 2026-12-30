import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { validateMetaFlowJson } from '@/lib/flows-meta/validator';

export async function POST(request: NextRequest) {
  try {
    await requirePermission('whatsapp:manage');
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }
    const result = validateMetaFlowJson(body);
    return NextResponse.json(result, { status: result.valid ? 200 : 422 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
