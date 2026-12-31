import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { sendLifecycleEmail } from '@/lib/email/templates';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

const RegisterTenantSchema = z.object({
  planId: z.string().uuid('Please choose a valid subscription plan first.'),
  billingInterval: z.enum(['monthly', 'annual']).default('monthly'),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('INR'),
  companyName: z.string().trim().min(2, 'Company name is required (min 2 chars).').max(160),
  fullName: z.string().trim().min(2, 'Full name is required.').max(120),
  email: z.string().trim().email('Enter a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  consentAccepted: z.boolean().refine((v) => v === true, 'You must accept the Privacy Policy and Terms.'),
});

function resolveSafeOrigin(request: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  const reqOrigin = request.nextUrl.origin.replace(/\/+$/, '');
  const headerOrigin = request.headers.get('origin')?.trim();
  if (!headerOrigin) return reqOrigin;
  try {
    const parsedOrigin = new URL(headerOrigin);
    if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') return reqOrigin;
    const allowedHosts = (process.env.ALLOWED_INVITE_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    if (
      parsedOrigin.origin === reqOrigin ||
      allowedHosts.includes(parsedOrigin.hostname.toLowerCase())
    ) {
      return parsedOrigin.origin;
    }
  } catch {
    // ignore malformed Origin header
  }
  return reqOrigin;
}

function toSlug(companyName: string): string {
  const base = companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const safeBase = base.length >= 2 ? base : 'workspace';
  return `${safeBase}-${crypto.randomBytes(2).toString('hex')}`;
}

/**
 * Subscription-First Company/Tenant Registration Endpoint.
 *
 * Enforces:
 * - Valid active non-custom plan MUST be selected BEFORE account creation.
 * - Tenant starts strictly locked (`email_verified = false`,
 *   `payment_verification_status = 'not_started'`,
 *   `account_activation_status = 'pending_email'`).
 * - Links existing `handle_new_user()` `profiles.account_id` cleanly as
 *   `legacy_account_id` so zero duplicate accounts are created.
 * - Sends BizVoxa-branded verification email via Brevo when `BREVO_API_KEY` is
 *   configured, otherwise triggers Supabase Auth confirmation email so real
 *   verification ALWAYS works.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`register-tenant:${ip}`, { limit: 5, windowMs: 60_000 });
  if (!rl.success) {
    return rateLimitResponse(rl);
  }

  const parsed = RegisterTenantSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please check your registration details.', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const admin = createServiceClient();
  const { data: plan } = await admin
    .from('plans')
    .select('id, code, name, is_public, is_active, is_custom_quote')
    .eq('id', parsed.data.planId)
    .maybeSingle();

  if (!plan || !plan.is_public || !plan.is_active) {
    return NextResponse.json({ error: 'Selected subscription plan is not available.' }, { status: 400 });
  }
  if (plan.is_custom_quote) {
    return NextResponse.json(
      { error: 'Enterprise custom-quote plans require contacting sales at Support@BizVoxa.Top.' },
      { status: 400 }
    );
  }

  const origin = resolveSafeOrigin(request);
  const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent('/onboarding/activate')}`;

  const useBrevo = Boolean(process.env.BREVO_API_KEY);
  let userId: string | null = null;
  let verificationSentVia: 'brevo' | 'supabase' = 'supabase';
  let hasSession = false;

  if (useBrevo) {
    const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
      type: 'signup',
      email: parsed.data.email,
      password: parsed.data.password,
      options: {
        data: {
          full_name: parsed.data.fullName,
          company_name: parsed.data.companyName,
          selected_plan_id: plan.id,
          billing_interval: parsed.data.billingInterval,
        },
        redirectTo,
      },
    });
    if (linkErr || !linkData?.user) {
      const msg = linkErr?.message ?? 'Could not create account.';
      const status = /already/i.test(msg) ? 409 : 400;
      return NextResponse.json({ error: msg }, { status });
    }
    userId = linkData.user.id;
    verificationSentVia = 'brevo';
    const actionLink = linkData.properties?.action_link;
    await sendLifecycleEmail(
      'email_verification',
      { email: parsed.data.email, name: parsed.data.fullName },
      {
        companyName: parsed.data.companyName,
        planName: plan.name,
        billingInterval: parsed.data.billingInterval,
        actionUrl: actionLink || `${origin}/onboarding/activate`,
      },
      { siteOrigin: origin }
    ).catch(() => null);
  } else {
    const supabase = await createClient();
    const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
      email: parsed.data.email,
      password: parsed.data.password,
      options: {
        data: {
          full_name: parsed.data.fullName,
          company_name: parsed.data.companyName,
          selected_plan_id: plan.id,
          billing_interval: parsed.data.billingInterval,
        },
        emailRedirectTo: redirectTo,
      },
    });
    if (signUpErr || !signUpData.user) {
      const msg = signUpErr?.message ?? 'Could not create account.';
      const status = /already/i.test(msg) ? 409 : 400;
      return NextResponse.json({ error: msg }, { status });
    }
    // Supabase returns obfuscated empty identities for duplicate emails when confirm email is enabled
    if (Array.isArray(signUpData.user.identities) && signUpData.user.identities.length === 0) {
      return NextResponse.json({ error: 'An account with this email already exists. Please sign in.' }, { status: 409 });
    }
    userId = signUpData.user.id;
    hasSession = Boolean(signUpData.session);
    verificationSentVia = 'supabase';
  }

  // Link to `accounts.id` created automatically by `handle_new_user()` trigger
  const { data: profile } = await admin
    .from('profiles')
    .select('account_id')
    .eq('user_id', userId)
    .maybeSingle();

  const slug = toSlug(parsed.data.companyName);
  const { data: tenant, error: tenantErr } = await admin
    .from('tenants')
    .insert({
      name: parsed.data.companyName,
      slug,
      status: 'trialing',
      legacy_account_id: profile?.account_id ?? null,
      selected_plan_id: plan.id,
      email_verified: false,
      payment_verification_status: 'not_started',
      account_activation_status: 'pending_email',
      is_agency: plan.code === 'agency',
    })
    .select('id, name, slug')
    .single();

  if (tenantErr || !tenant) {
    return NextResponse.json(
      { error: 'Account created, but workspace setup failed. Contact Support@BizVoxa.Top.' },
      { status: 500 }
    );
  }

  const [{ data: ws }] = await Promise.all([
    admin
      .from('workspaces')
      .insert({
        tenant_id: tenant.id,
        name: 'Default Workspace',
        slug: 'default',
        is_default: true,
        timezone: 'Asia/Kolkata',
        currency: parsed.data.currency,
        locale: 'en-IN',
      })
      .select('id')
      .single(),
    admin.from('tenant_settings').insert({
      tenant_id: tenant.id,
      business_email: parsed.data.email,
      country_code: 'IN',
      timezone: 'Asia/Kolkata',
      currency: parsed.data.currency,
      locale: 'en-IN',
    }),
  ]);

  await admin.from('tenant_memberships').insert({
    tenant_id: tenant.id,
    workspace_id: ws?.id ?? null,
    user_id: userId,
    role: 'owner',
    is_active: true,
  });

  await admin.from('audit_logs').insert({
    tenant_id: tenant.id,
    actor_user_id: userId,
    action: 'tenant.registered_pending_verification',
    target_type: 'tenant',
    target_id: tenant.id,
    metadata: {
      plan_id: plan.id,
      plan_code: plan.code,
      billing_interval: parsed.data.billingInterval,
      currency: parsed.data.currency,
      verification_sent_via: verificationSentVia,
      consent_accepted: true,
    },
  });

  return NextResponse.json(
    {
      ok: true,
      tenantId: tenant.id,
      companyName: tenant.name,
      planName: plan.name,
      billingInterval: parsed.data.billingInterval,
      currency: parsed.data.currency,
      verificationSentVia,
      hasSession,
      nextStep: '/onboarding/activate',
    },
    { status: 201 }
  );
}
