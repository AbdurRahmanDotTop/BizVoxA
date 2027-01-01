import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { requirePlatformRole } from '@/lib/auth/platform';
import { resolveTenantContext } from '@/lib/tenancy/context';
import { detectSafeImageFormat, IMAGE_MIME_BY_FORMAT } from '@/lib/payments/upi-qr';

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB strict limit
const BUCKET = 'payment-media';

/**
 * Secure Payment Media Upload (Super Admin UPI QR, Tenant UPI QR, Manual Payment Proofs).
 * - Checks real image magic bytes (PNG/JPEG/WebP only — blocks SVG/HTML XSS!).
 * - Stores under isolated prefix: `platform/qr/...`, `tenant/<tenantId>/qr/...`, `activation/<tenantId>/proof/...`.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const formData = await request.formData().catch(() => null);
  if (!formData) return NextResponse.json({ error: 'Expected multipart/form-data' }, { status: 400 });

  const purpose = String(formData.get('purpose') ?? '').trim();
  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Missing image file' }, { status: 400 });
  }
  if (file.size <= 0 || file.size > MAX_BYTES) {
    return NextResponse.json({ error: 'Image must be between 1 byte and 5 MB.' }, { status: 400 });
  }

  const buf = new Uint8Array(await file.arrayBuffer());
  const fmt = detectSafeImageFormat(buf);
  if (!fmt) {
    return NextResponse.json(
      { error: 'Only PNG, JPEG, and WebP images are permitted (SVG/HTML blocked).' },
      { status: 400 }
    );
  }

  if (purpose === 'product_image') {
    const ctx = await resolveTenantContext().catch(() => null);
    if (!ctx) return NextResponse.json({ error: 'Workspace context missing' }, { status: 403 });
    const catPath = `${ctx.tenantId}/${crypto.randomUUID()}.${fmt}`;
    const admin = createServiceClient();
    const { error: upErr } = await admin.storage.from('catalogue-media').upload(catPath, buf, {
      contentType: IMAGE_MIME_BY_FORMAT[fmt],
      upsert: false,
    });
    if (upErr) return NextResponse.json({ error: 'Could not store product image' }, { status: 500 });
    const { data: pub } = admin.storage.from('catalogue-media').getPublicUrl(catPath);
    return NextResponse.json({ ok: true, path: catPath, publicUrl: pub.publicUrl, format: fmt }, { status: 201 });
  }

  let objectPath = '';
  if (purpose === 'platform_qr') {
    const isAdmin = await requirePlatformRole('super_admin').then(() => true).catch(() => false);
    if (!isAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    objectPath = `platform/qr/${crypto.randomUUID()}.${fmt}`;
  } else if (purpose === 'tenant_qr' || purpose === 'activation_proof' || purpose === 'tenant_proof') {
    const ctx = await resolveTenantContext().catch(() => null);
    if (!ctx) return NextResponse.json({ error: 'Workspace context missing' }, { status: 403 });
    const folder = purpose === 'tenant_qr' ? 'qr' : 'proof';
    objectPath = `${purpose === 'activation_proof' ? 'activation' : 'tenant'}/${ctx.tenantId}/${folder}/${crypto.randomUUID()}.${fmt}`;
  } else {
    return NextResponse.json({ error: 'Invalid upload purpose' }, { status: 400 });
  }

  const admin = createServiceClient();
  const { error } = await admin.storage.from(BUCKET).upload(objectPath, buf, {
    contentType: IMAGE_MIME_BY_FORMAT[fmt],
    upsert: false,
  });
  if (error) {
    return NextResponse.json({ error: 'Could not store payment image' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, path: objectPath, format: fmt }, { status: 201 });
}

/** Issues short-lived signed URLs scoped strictly to authorized owner/admin/tenant. */
export async function GET(request: NextRequest) {
  const path = (request.nextUrl.searchParams.get('path') ?? '').trim();
  if (!path || path.includes('..') || path.includes('\\')) {
    return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
  }

  const admin = createServiceClient();

  // Platform QR codes are intentionally viewable during tenant onboarding/checkout
  if (path.startsWith('platform/qr/')) {
    const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(path, 300);
    if (error || !data) return NextResponse.json({ error: 'Image unavailable' }, { status: 404 });
    return NextResponse.json({ signedUrl: data.signedUrl });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const isAdmin = await requirePlatformRole('super_admin').then(() => true).catch(() => false);
  if (!isAdmin) {
    const ctx = await resolveTenantContext().catch(() => null);
    if (!ctx) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const allowedPrefix1 = `tenant/${ctx.tenantId}/`;
    const allowedPrefix2 = `activation/${ctx.tenantId}/`;
    if (!path.startsWith(allowedPrefix1) && !path.startsWith(allowedPrefix2)) {
      return NextResponse.json({ error: 'Forbidden cross-tenant media access' }, { status: 403 });
    }
  }

  const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(path, 300);
  if (error || !data) return NextResponse.json({ error: 'Image unavailable' }, { status: 404 });
  return NextResponse.json({ signedUrl: data.signedUrl });
}
