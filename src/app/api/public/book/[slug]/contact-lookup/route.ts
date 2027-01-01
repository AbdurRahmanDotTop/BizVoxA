import { NextResponse, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Tenant-Scoped Returning Customer Lookup (`/api/public/book/[slug]/contact-lookup`).
 *
 * Security & privacy guardrails:
 * - Rate-limited per IP+slug (25 req/min) to prevent contact enumeration.
 * - Strictly scoped to `tenant.legacy_account_id` (zero cross-tenant lookup).
 * - Requires a valid normalized phone number (>= 10 digits).
 * - Returns ONLY minimal autofillable fields (`name`, `email`, `company`) —
 *   never exposes IDs, tags, notes, deal values, or conversation history.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const ip = getClientIp(request);
  const rl = checkRateLimit(`bk-contact-lookup:${ip}:${slug}`, { limit: 25, windowMs: 60_000 });
  if (!rl.success) {
    return rateLimitResponse(rl);
  }

  const rawPhone = (request.nextUrl.searchParams.get('phone') ?? '').trim();
  const phoneE164 = normalizeToE164(rawPhone, 'IN');
  const digits = phoneE164 ? phoneE164.replace(/\D/g, '') : '';
  if (!phoneE164 || digits.length < 10) {
    return NextResponse.json({ found: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  const admin = createServiceClient();
  const { data: tenant } = await admin
    .from('tenants')
    .select('id, legacy_account_id, status')
    .eq('slug', slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ found: false }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  let name = '';
  let email = '';
  let company = '';

  if (tenant.legacy_account_id) {
    const { data: contact } = await admin
      .from('contacts')
      .select('name, email, company')
      .eq('account_id', tenant.legacy_account_id)
      .eq('phone_normalized', digits)
      .maybeSingle();

    if (contact) {
      name = contact.name?.trim() ?? '';
      email = contact.email?.trim() ?? '';
      company = contact.company?.trim() ?? '';
    }
  }

  // Fallback to latest booking under THIS tenant if contact wasn't synced yet or missed email
  if (!name || !email) {
    const { data: lastBooking } = await admin
      .from('bookings')
      .select('customer_name, customer_email')
      .eq('tenant_id', tenant.id)
      .eq('customer_phone_e164', phoneE164)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lastBooking) {
      if (!name && lastBooking.customer_name) name = lastBooking.customer_name.trim();
      if (!email && lastBooking.customer_email) email = lastBooking.customer_email.trim();
    }
  }

  // Fallback to latest order under THIS tenant if contact wasn't synced or missed email
  if (!name || !email) {
    const { data: lastOrder } = await admin
      .from('orders')
      .select('customer_name, customer_email')
      .eq('tenant_id', tenant.id)
      .eq('customer_phone_e164', phoneE164)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lastOrder) {
      if (!name && lastOrder.customer_name) name = lastOrder.customer_name.trim();
      if (!email && lastOrder.customer_email) email = lastOrder.customer_email.trim();
    }
  }

  if (!name && !email && !company) {
    return NextResponse.json({ found: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  return NextResponse.json(
    {
      found: true,
      contact: {
        name,
        email,
        company,
      },
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
