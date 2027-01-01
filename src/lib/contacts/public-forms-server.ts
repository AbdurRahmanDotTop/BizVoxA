import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizePhone, phoneVariants } from '@/lib/whatsapp/phone-utils';
import { planCustomValueWrites } from '@/lib/contacts/custom-value-writes';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_CONTACT_FORM_FIELDS,
  DEFAULT_THANK_YOU,
  slugifyFormSlug,
  type DuplicateStrategy,
  type ValidatedSubmissionResult,
} from './public-forms';

export function getPublicSiteOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL || 'https://bizvoxa.top';
  return raw.replace(/\/+$/, '');
}

export async function ensureUniqueFormSlug(
  admin: ReturnType<typeof createServiceClient>,
  desired: string,
  excludeId?: string
): Promise<string> {
  const base = slugifyFormSlug(desired);
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? base : `${base.slice(0, 66)}-${i + 1}`;
    let q = admin.from('contact_forms').select('id').eq('slug', candidate);
    if (excludeId) q = q.neq('id', excludeId);
    const { data } = await q.maybeSingle();
    if (!data) return candidate;
  }
  return `${base.slice(0, 60)}-${Date.now().toString(36).slice(-6)}`;
}

/**
 * Resolves a tenant's authoritative `(tenantId, legacyAccountId, ownerUserId, tenantSlug, tenantName)`
 * strictly on the server so contacts, tags, and custom fields always belong to the correct account.
 */
export async function resolveTenantAccountOwner(
  admin: ReturnType<typeof createServiceClient>,
  tenantId: string
): Promise<{
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  accountId: string;
  ownerUserId: string;
} | null> {
  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, slug, legacy_account_id')
    .eq('id', tenantId)
    .maybeSingle();

  if (!tenant) return null;

  let accountId: string | null = tenant.legacy_account_id ?? tenant.id;
  let { data: account } = await admin
    .from('accounts')
    .select('id, owner_user_id')
    .eq('id', accountId)
    .maybeSingle();

  // Fallback for tenants seeded before legacy_account_id linking (e.g. demo workspace):
  // resolve the earliest active owner's profile.account_id deterministically.
  if (!account?.owner_user_id) {
    const { data: ownerMembership } = await admin
      .from('tenant_memberships')
      .select('user_id')
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .order('created_at', { ascending: true })
      .limit(5);

    const candidateIds = (ownerMembership ?? []).map((m) => m.user_id);
    if (candidateIds.length > 0) {
      const { data: profRows } = await admin
        .from('profiles')
        .select('user_id, account_id')
        .in('user_id', candidateIds);
      const profByUser = new Map((profRows ?? []).map((p) => [p.user_id, p.account_id]));
      for (const uid of candidateIds) {
        const candAccountId = profByUser.get(uid);
        if (!candAccountId) continue;
        const { data: candAcc } = await admin
          .from('accounts')
          .select('id, owner_user_id')
          .eq('id', candAccountId)
          .maybeSingle();
        if (candAcc?.owner_user_id) {
          accountId = candAcc.id;
          account = candAcc;
          break;
        }
      }
    }
  }

  if (!account?.owner_user_id || !accountId) return null;
  return {
    tenantId: tenant.id,
    tenantName: tenant.name,
    tenantSlug: tenant.slug,
    accountId: account.id,
    ownerUserId: account.owner_user_id,
  };
}

/**
 * Lazily ensures a tenant always has one default shareable Contact Form on first open
 * of the `/contacts` Form Builder (mirroring instant share link & QR availability on `/bookings`).
 */
export async function ensureDefaultContactForm(
  admin: ReturnType<typeof createServiceClient>,
  tenantId: string,
  actorUserId?: string
): Promise<Record<string, unknown> | null> {
  const { data: existing } = await admin
    .from('contact_forms')
    .select('*')
    .eq('tenant_id', tenantId)
    .order('is_default', { ascending: false })
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (existing) return existing as Record<string, unknown>;

  const meta = await resolveTenantAccountOwner(admin, tenantId);
  if (!meta) return null;

  const slug = await ensureUniqueFormSlug(admin, meta.tenantSlug);
  const { data: created } = await admin
    .from('contact_forms')
    .insert({
      tenant_id: meta.tenantId,
      account_id: meta.accountId,
      name: `${meta.tenantName} Contact Form`,
      slug,
      description: 'Public shareable lead capture & contact form',
      is_default: true,
      is_active: true,
      fields_json: DEFAULT_CONTACT_FORM_FIELDS,
      appearance_json: {
        ...DEFAULT_APPEARANCE,
        title: `Contact ${meta.tenantName}`,
      },
      thank_you_json: DEFAULT_THANK_YOU,
      auto_tag_ids: [],
      auto_tag_names: ['Website Lead'],
      duplicate_strategy: 'update_existing',
      created_by: actorUserId ?? meta.ownerUserId,
    })
    .select('*')
    .maybeSingle();

  return (created as Record<string, unknown> | null) ?? null;
}

const DEFAULT_TAG_COLORS = ['#006B5C', '#009F88', '#4F7DFF', '#0F766E', '#6366F1', '#D97706'] as const;

function mapCustomFieldDbType(type: string): string {
  if (type === 'number' || type === 'date' || type === 'dropdown' || type === 'checkbox') {
    return type === 'dropdown' ? 'select' : type;
  }
  return 'text';
}

export async function syncContactFormSubmissionToContacts(params: {
  admin: ReturnType<typeof createServiceClient>;
  accountId: string;
  ownerUserId: string;
  duplicateStrategy: DuplicateStrategy;
  autoTagIds: string[];
  autoTagNames: string[];
  validated: ValidatedSubmissionResult;
}): Promise<{
  contactId: string | null;
  wasDuplicate: boolean;
  matchReason: 'phone' | 'email' | null;
  assignedTags: string[];
}> {
  const { admin, accountId, ownerUserId, duplicateStrategy, autoTagIds, autoTagNames, validated } = params;

  // Normalize phone to E.164 when provided (default IN fallback if national format entered)
  let formattedPhone = '';
  if (validated.standard.phone) {
    const parsed = parsePhoneNumberFromString(validated.standard.phone, 'IN');
    formattedPhone = parsed?.isValid() ? parsed.number : validated.standard.phone.trim();
  }
  const phoneDigits = normalizePhone(formattedPhone);
  const cleanEmail = validated.standard.email?.trim().toLowerCase() || '';
  const cleanName = validated.standard.name?.trim() || (cleanEmail ? cleanEmail.split('@')[0] : 'New Contact');
  const cleanCompany = validated.standard.company?.trim() || '';

  // 1. Deduplicate strictly within THIS account: phone first, then case-insensitive email
  let existing: { id: string; name: string | null; phone: string; email: string | null; company: string | null } | null = null;
  let matchReason: 'phone' | 'email' | null = null;

  if (phoneDigits) {
    const { data } = await admin
      .from('contacts')
      .select('id, name, phone, email, company')
      .eq('account_id', accountId)
      .in('phone_normalized', phoneVariants(phoneDigits))
      .limit(1)
      .maybeSingle();
    if (data) {
      existing = data;
      matchReason = 'phone';
    }
  }

  if (!existing && cleanEmail) {
    const { data } = await admin
      .from('contacts')
      .select('id, name, phone, email, company')
      .eq('account_id', accountId)
      .ilike('email', cleanEmail)
      .limit(1)
      .maybeSingle();
    if (data) {
      existing = data;
      matchReason = 'email';
    }
  }

  let contactId: string | null = null;
  let wasDuplicate = false;

  if (existing) {
    contactId = existing.id;
    wasDuplicate = true;

    if (duplicateStrategy !== 'keep_existing') {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      const canOverwrite = duplicateStrategy === 'update_existing';
      if (cleanName && (canOverwrite || !existing.name)) patch.name = cleanName;
      if (cleanEmail && (canOverwrite || !existing.email)) patch.email = cleanEmail;
      if (cleanCompany && (canOverwrite || !existing.company)) patch.company = cleanCompany;
      if (formattedPhone && (canOverwrite || !existing.phone)) patch.phone = formattedPhone;
      await admin.from('contacts').update(patch).eq('id', existing.id).eq('account_id', accountId);
    }
  } else {
    const { data: inserted, error: insErr } = await admin
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: ownerUserId,
        phone: formattedPhone || '',
        name: cleanName,
        email: cleanEmail || null,
        company: cleanCompany || null,
        opt_in_status: 'opted_in',
      })
      .select('id')
      .single();

    if (insErr || !inserted) {
      // Handle race on idx_contacts_account_phone_normalized cleanly
      if (insErr?.code === '23505' && phoneDigits) {
        const { data: retry } = await admin
          .from('contacts')
          .select('id')
          .eq('account_id', accountId)
          .in('phone_normalized', phoneVariants(phoneDigits))
          .limit(1)
          .maybeSingle();
        if (retry) {
          contactId = retry.id;
          wasDuplicate = true;
          matchReason = 'phone';
        }
      }
    } else {
      contactId = inserted.id;
    }
  }

  if (!contactId) {
    return { contactId: null, wasDuplicate: false, matchReason: null, assignedTags: [] };
  }

  // 2. Sync custom form fields -> `custom_fields` + `contact_custom_values` (reusing planCustomValueWrites!)
  if (validated.customValues.length > 0) {
    const { data: existingFields } = await admin
      .from('custom_fields')
      .select('id, field_name')
      .eq('account_id', accountId);
    const byId = new Set((existingFields ?? []).map((f) => f.id));
    const byName = new Map((existingFields ?? []).map((f) => [f.field_name.toLowerCase(), f.id]));

    const valuesToPlan: Record<string, string> = {};
    for (const cv of validated.customValues) {
      if (!cv.value) continue;
      let targetFieldId = cv.customFieldId && byId.has(cv.customFieldId) ? cv.customFieldId : undefined;
      if (!targetFieldId) targetFieldId = byName.get(cv.fieldLabel.toLowerCase());
      if (!targetFieldId) {
        const { data: createdField } = await admin
          .from('custom_fields')
          .insert({
            account_id: accountId,
            user_id: ownerUserId,
            field_name: cv.fieldLabel.slice(0, 120),
            field_type: mapCustomFieldDbType(cv.fieldType),
          })
          .select('id')
          .maybeSingle();
        if (createdField?.id) {
          targetFieldId = createdField.id;
          byId.add(createdField.id);
          byName.set(cv.fieldLabel.toLowerCase(), createdField.id);
        }
      }
      if (targetFieldId) valuesToPlan[targetFieldId] = cv.value;
    }

    const plan = planCustomValueWrites(contactId, valuesToPlan);
    if (plan.upserts.length > 0) {
      await admin
        .from('contact_custom_values')
        .upsert(plan.upserts, { onConflict: 'contact_id,custom_field_id' });
    }
  }

  // 3. Assign configured tags strictly scoped to THIS account
  const { data: accountTags } = await admin
    .from('tags')
    .select('id, name')
    .eq('account_id', accountId);

  const tagById = new Map((accountTags ?? []).map((t) => [t.id, t.name]));
  const tagIdByName = new Map((accountTags ?? []).map((t) => [t.name.toLowerCase(), t.id]));

  const resolvedTagEntries: Array<{ id: string; name: string }> = [];
  const seenTagIds = new Set<string>();

  for (const rawId of autoTagIds) {
    const tName = tagById.get(rawId);
    if (tName && !seenTagIds.has(rawId)) {
      seenTagIds.add(rawId);
      resolvedTagEntries.push({ id: rawId, name: tName });
    }
  }

  for (let i = 0; i < autoTagNames.length; i++) {
    const rawName = autoTagNames[i].trim().slice(0, 60);
    if (!rawName) continue;
    let tid = tagIdByName.get(rawName.toLowerCase());
    if (!tid) {
      const { data: createdTag } = await admin
        .from('tags')
        .insert({
          account_id: accountId,
          user_id: ownerUserId,
          name: rawName,
          color: DEFAULT_TAG_COLORS[i % DEFAULT_TAG_COLORS.length],
        })
        .select('id, name')
        .maybeSingle();
      if (createdTag?.id) {
        tid = createdTag.id;
        tagById.set(createdTag.id, createdTag.name);
        tagIdByName.set(createdTag.name.toLowerCase(), createdTag.id);
      }
    }
    if (tid && !seenTagIds.has(tid)) {
      seenTagIds.add(tid);
      resolvedTagEntries.push({ id: tid, name: tagById.get(tid) ?? rawName });
    }
  }

  if (resolvedTagEntries.length > 0) {
    await admin.from('contact_tags').upsert(
      resolvedTagEntries.map((t) => ({ contact_id: contactId, tag_id: t.id })),
      { onConflict: 'contact_id,tag_id', ignoreDuplicates: true }
    );
  }

  return {
    contactId,
    wasDuplicate,
    matchReason,
    assignedTags: resolvedTagEntries.map((t) => t.name),
  };
}
