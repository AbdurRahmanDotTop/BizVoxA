import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { createServiceClient } from '@/lib/supabase/service';
import {
  parseAppearance,
  parseFields,
  parseThankYou,
  safeRedirectUrl,
  validateContactFormSubmission,
} from '@/lib/contacts/public-forms';
import {
  resolveTenantAccountOwner,
  syncContactFormSubmissionToContacts,
} from '@/lib/contacts/public-forms-server';
import { emitLog } from '@/lib/observability/redact-logger';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const admin = createServiceClient();

  const { data: form, error } = await admin
    .from('contact_forms')
    .select('id, tenant_id, name, slug, description, is_active, fields_json, appearance_json')
    .eq('slug', slug.toLowerCase())
    .maybeSingle();

  if (error || !form) {
    return NextResponse.json(
      { error: 'Contact form not found.' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (!form.is_active) {
    return NextResponse.json(
      { error: 'This contact form is currently inactive.', inactive: true },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { data: tenant } = await admin
    .from('tenants')
    .select('name, status')
    .eq('id', form.tenant_id)
    .maybeSingle();

  if (!tenant || tenant.status === 'archived' || tenant.status === 'suspended') {
    return NextResponse.json(
      { error: 'This workspace form is currently unavailable.' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // Strictly expose ONLY public visual & field metadata — never auto_tag_ids, account_id, or internal notes.
  return NextResponse.json(
    {
      ok: true,
      form: {
        name: form.name,
        slug: form.slug,
        description: form.description,
        tenantName: tenant.name,
        fields: parseFields(form.fields_json),
        appearance: parseAppearance(form.appearance_json),
      },
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const ip = getClientIp(request);
  const rl = checkRateLimit(`public-form:${slug}:${ip}`, { limit: 10, windowMs: 60_000 });
  if (!rl.success) {
    return NextResponse.json(
      { error: 'Too many submissions. Please wait a minute and try again.' },
      { status: 429 }
    );
  }

  let body: { values?: Record<string, unknown>; consent?: boolean; website?: string } | null = null;
  try {
    body = (await request.json()) as { values?: Record<string, unknown>; consent?: boolean; website?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  // Honeypot silent drop
  if (body?.website && String(body.website).trim().length > 0) {
    return NextResponse.json({ ok: true, honeypot: true }, { status: 201 });
  }

  const admin = createServiceClient();
  const { data: form } = await admin
    .from('contact_forms')
    .select('*')
    .eq('slug', slug.toLowerCase())
    .maybeSingle();

  if (!form || !form.is_active) {
    return NextResponse.json({ error: 'This contact form is not accepting submissions right now.' }, { status: 404 });
  }

  const meta = await resolveTenantAccountOwner(admin, form.tenant_id);
  if (!meta) {
    return NextResponse.json({ error: 'Workspace unavailable.' }, { status: 404 });
  }

  const appearance = parseAppearance(form.appearance_json);
  if (appearance.showConsent && body?.consent !== true) {
    return NextResponse.json(
      { error: 'Please accept the consent checkbox before submitting.' },
      { status: 400 }
    );
  }

  const fields = parseFields(form.fields_json);
  const validated = validateContactFormSubmission(fields, body?.values ?? {});
  if (!validated.ok) {
    const firstMsg = Object.values(validated.errors)[0] ?? 'Please check the required fields.';
    return NextResponse.json(
      { error: firstMsg, fieldErrors: validated.errors },
      { status: 400 }
    );
  }

  // Require at least a phone OR email OR name so a contact record is always meaningful
  if (!validated.standard.phone && !validated.standard.email && !validated.standard.name) {
    return NextResponse.json(
      { error: 'Please provide at least your name, phone number, or email address.' },
      { status: 400 }
    );
  }

  const sync = await syncContactFormSubmissionToContacts({
    admin,
    accountId: meta.accountId,
    ownerUserId: meta.ownerUserId,
    duplicateStrategy: form.duplicate_strategy,
    autoTagIds: Array.isArray(form.auto_tag_ids) ? form.auto_tag_ids.map(String) : [],
    autoTagNames: Array.isArray(form.auto_tag_names) ? form.auto_tag_names.map(String) : [],
    validated,
  });

  if (!sync.contactId) {
    emitLog('error', 'public_form_contact_sync_failed', {
      meta: { form_id: form.id, tenant_id: form.tenant_id },
    });
    return NextResponse.json(
      { error: 'Could not save your details right now. Please try again.' },
      { status: 500 }
    );
  }

  const ipHash = crypto.createHash('sha256').update(ip).digest('hex');
  const { data: sub, error: subErr } = await admin
    .from('contact_form_submissions')
    .insert({
      form_id: form.id,
      tenant_id: meta.tenantId,
      account_id: meta.accountId,
      contact_id: sync.contactId,
      was_duplicate_match: sync.wasDuplicate,
      match_reason: sync.matchReason,
      values_json: validated.snapshot,
      assigned_tags: sync.assignedTags,
      consent_accepted: appearance.showConsent ? body?.consent === true : true,
      consent_version: 'dpdp-2026-12',
      ip_hash: ipHash,
      user_agent: (request.headers.get('user-agent') ?? '').slice(0, 240) || null,
      status: 'received',
    })
    .select('id, created_at')
    .single();

  if (subErr) {
    emitLog('warn', 'public_form_submission_log_failed', {
      error_code: subErr.code ?? subErr.message,
      meta: { form_id: form.id },
    });
  }

  await admin.rpc('increment_contact_form_submission_count', { p_form_id: form.id });

  const thankYouRaw = parseThankYou(form.thank_you_json);
  const safeRedirect = safeRedirectUrl(thankYouRaw.redirectUrl);

  return NextResponse.json(
    {
      ok: true,
      submissionId: sub?.id ?? null,
      wasDuplicateMatch: sync.wasDuplicate,
      thankYou: {
        title: thankYouRaw.title,
        message: thankYouRaw.message,
        buttonLabel: thankYouRaw.buttonLabel || 'Close',
        redirectUrl: safeRedirect,
        showSummary: thankYouRaw.showSummary,
        autoRedirectSeconds: safeRedirect ? thankYouRaw.autoRedirectSeconds : 0,
      },
      summary: thankYouRaw.showSummary ? validated.snapshot : undefined,
    },
    { status: 201 }
  );
}
