import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { encrypt } from '@/lib/whatsapp/encryption';

const CreateConnectionSchema = z.object({
  wabaId: z.string().trim().min(5).max(64),
  phoneNumberId: z.string().trim().min(5).max(64),
  accessToken: z.string().trim().min(10).max(2048),
  verifyToken: z.string().trim().min(8).max(256).optional(),
  displayPhoneNumber: z.string().trim().max(32).optional(),
  onboardingMode: z.enum(['manual_byo', 'embedded_signup']).default('manual_byo'),
});

/** Lists tenant-scoped non-secret WA connection metadata ONLY (never tokens!). */
export async function GET() {
  try {
    const ctx = await requirePermission('whatsapp:manage');
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('wa_connections')
      .select('id, waba_id, phone_number_id, display_phone_number, verified_name, onboarding_mode, is_coexistence, status, quality_rating, messaging_tier, last_health_check_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });
    if (error) return NextResponse.json({ error: 'Could not load WhatsApp connections' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('whatsapp:manage');
    const parsed = CreateConnectionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid connection payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const verifyToken = parsed.data.verifyToken ?? crypto.randomBytes(24).toString('base64url');
    // Encrypt both tokens before persistence; never echo plaintext tokens back.
    const accessTokenEnc = encrypt(parsed.data.accessToken);
    const verifyTokenEnc = encrypt(verifyToken);
    const verifyTokenHash = crypto.createHash('sha256').update(verifyToken).digest('hex');

    const admin = createServiceClient();
    const { data: conn, error: connErr } = await admin
      .from('wa_connections')
      .insert({
        tenant_id: ctx.tenantId,
        workspace_id: ctx.workspaceId,
        waba_id: parsed.data.wabaId,
        phone_number_id: parsed.data.phoneNumberId,
        display_phone_number: parsed.data.displayPhoneNumber ?? null,
        onboarding_mode: parsed.data.onboardingMode,
        status: 'pending',
      })
      .select('id, waba_id, phone_number_id, display_phone_number, onboarding_mode, status, created_at')
      .single();

    if (connErr || !conn) {
      if (connErr?.code === '23505') {
        return NextResponse.json({ error: 'This phone_number_id is already connected.' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not save WhatsApp connection' }, { status: 500 });
    }

    const { error: credErr } = await admin.from('wa_credentials').insert({
      connection_id: conn.id,
      tenant_id: ctx.tenantId,
      access_token_enc: accessTokenEnc,
      verify_token_enc: verifyTokenEnc,
      verify_token_hash: verifyTokenHash,
      key_version: 1,
    });

    if (credErr) {
      await admin.from('wa_connections').delete().eq('id', conn.id).eq('tenant_id', ctx.tenantId);
      return NextResponse.json({ error: 'Could not persist encrypted WhatsApp credentials' }, { status: 500 });
    }

    return NextResponse.json({ ok: true, data: conn }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
