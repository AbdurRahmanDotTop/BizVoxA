/**
 * Tenant-Scoped Booking -> Contacts Deduplicating Upsert & Auto-Tagging.
 *
 * When a customer books an Appointment or Meeting (via `/book/[slug]`, dashboard,
 * or WhatsApp), this helper:
 * 1. Resolves the tenant's `legacy_account_id` + `owner_user_id`.
 * 2. Matches existing contact by `phone_normalized` (unique DB key) or case-insensitive `email`.
 * 3. Updates existing contact details (no duplicates!) or inserts a new contact.
 * 4. Auto-creates & attaches tags (`Booking`, `Appointment`/`Meeting`, and mode tag if applicable).
 */

import { createServiceClient } from '@/lib/supabase/service';

export interface SyncBookingContactInput {
  tenantId: string;
  name: string;
  phoneE164: string;
  email?: string | null;
  company?: string | null;
  bookingKind?: string | null;
  meetingType?: string | null;
}

export interface SyncBookingContactResult {
  synced: boolean;
  contactId?: string;
  created?: boolean;
  tagsAssigned: string[];
  reason?: string;
}

const TAG_COLORS: Record<string, string> = {
  Booking: '#009F88',
  Appointment: '#006B5C',
  Meeting: '#4F7DFF',
  Online: '#2563EB',
  'In-Person': '#0F766E',
  Phone: '#6366F1',
};

function buildBookingTags(bookingKind?: string | null, meetingType?: string | null): string[] {
  const tags = ['Booking'];
  tags.push(bookingKind === 'meeting' ? 'Meeting' : 'Appointment');
  if (meetingType === 'online') tags.push('Online');
  else if (meetingType === 'in_person') tags.push('In-Person');
  else if (meetingType === 'phone') tags.push('Phone');
  return tags;
}

export async function syncBookingContact(input: SyncBookingContactInput): Promise<SyncBookingContactResult> {
  try {
    const admin = createServiceClient();

    const { data: tenant } = await admin
      .from('tenants')
      .select('id, legacy_account_id')
      .eq('id', input.tenantId)
      .maybeSingle();

    const legacyAccountId = tenant?.legacy_account_id ?? null;
    if (!legacyAccountId) {
      return { synced: false, tagsAssigned: [], reason: 'no_legacy_account' };
    }

    const { data: account } = await admin
      .from('accounts')
      .select('owner_user_id')
      .eq('id', legacyAccountId)
      .maybeSingle();

    if (!account?.owner_user_id) {
      return { synced: false, tagsAssigned: [], reason: 'no_account_owner' };
    }

    const ownerUserId = account.owner_user_id;
    const phoneDigits = input.phoneE164.replace(/\D/g, '');
    const cleanEmail = input.email?.trim().toLowerCase() || null;
    const cleanCompany = input.company?.trim().slice(0, 160) || null;
    const cleanName = input.name.trim().slice(0, 160);

    // 1. Match existing contact by phone_normalized first (authoritative DB unique key)
    let existing: { id: string; name: string | null; email: string | null; company: string | null } | null = null;
    if (phoneDigits) {
      const { data } = await admin
        .from('contacts')
        .select('id, name, email, company')
        .eq('account_id', legacyAccountId)
        .eq('phone_normalized', phoneDigits)
        .maybeSingle();
      existing = data ?? null;
    }

    // 2. Fallback: match by email inside the SAME account
    if (!existing && cleanEmail) {
      const { data } = await admin
        .from('contacts')
        .select('id, name, email, company')
        .eq('account_id', legacyAccountId)
        .ilike('email', cleanEmail)
        .limit(1)
        .maybeSingle();
      existing = data ?? null;
    }

    let contactId: string;
    let created = false;

    if (existing) {
      contactId = existing.id;
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (cleanName && (!existing.name || existing.name === 'Customer' || existing.name !== cleanName)) {
        patch.name = cleanName;
      }
      if (cleanEmail && (!existing.email || existing.email.toLowerCase() !== cleanEmail)) {
        patch.email = cleanEmail;
      }
      if (cleanCompany && (!existing.company || existing.company !== cleanCompany)) {
        patch.company = cleanCompany;
      }
      await admin.from('contacts').update(patch).eq('id', existing.id).eq('account_id', legacyAccountId);
    } else {
      const { data: inserted, error: insErr } = await admin
        .from('contacts')
        .insert({
          account_id: legacyAccountId,
          user_id: ownerUserId,
          phone: input.phoneE164,
          name: cleanName,
          email: cleanEmail,
          company: cleanCompany,
        })
        .select('id')
        .single();

      if (insErr || !inserted) {
        // Race condition fallback if concurrent booking inserted same phone_normalized
        if (insErr?.code === '23505' && phoneDigits) {
          const { data: retry } = await admin
            .from('contacts')
            .select('id')
            .eq('account_id', legacyAccountId)
            .eq('phone_normalized', phoneDigits)
            .maybeSingle();
          if (!retry) return { synced: false, tagsAssigned: [], reason: 'insert_conflict' };
          contactId = retry.id;
        } else {
          return { synced: false, tagsAssigned: [], reason: insErr?.message ?? 'insert_failed' };
        }
      } else {
        contactId = inserted.id;
        created = true;
      }
    }

    // 3. Auto-create & assign booking tags inside THIS account only
    const desiredTags = buildBookingTags(input.bookingKind, input.meetingType);
    const { data: existingTags } = await admin
      .from('tags')
      .select('id, name')
      .eq('account_id', legacyAccountId);

    const tagMap = new Map<string, string>();
    for (const t of existingTags ?? []) {
      tagMap.set(t.name.toLowerCase(), t.id);
    }

    const tagsAssigned: string[] = [];
    for (const tagName of desiredTags) {
      let tagId = tagMap.get(tagName.toLowerCase());
      if (!tagId) {
        const { data: newTag } = await admin
          .from('tags')
          .insert({
            account_id: legacyAccountId,
            user_id: ownerUserId,
            name: tagName,
            color: TAG_COLORS[tagName] ?? '#009F88',
          })
          .select('id')
          .maybeSingle();
        if (newTag?.id) {
          tagId = newTag.id;
          tagMap.set(tagName.toLowerCase(), newTag.id);
        }
      }
      if (tagId) {
        const { error: linkErr } = await admin
          .from('contact_tags')
          .upsert({ contact_id: contactId, tag_id: tagId }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });
        if (!linkErr) tagsAssigned.push(tagName);
      }
    }

    return { synced: true, contactId, created, tagsAssigned };
  } catch {
    return { synced: false, tagsAssigned: [], reason: 'sync_error' };
  }
}
