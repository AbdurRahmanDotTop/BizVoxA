import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  buildContactsPdfReport,
  buildUtf8CsvBytes,
  buildXlsxWorkbook,
} from '@/lib/export/formats';
import { contactSearchFilter } from '@/lib/contacts/search-filter';
import { phoneCountryLikePattern } from '@/lib/contacts/phone-country';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('contacts:export');
    const format = (request.nextUrl.searchParams.get('format') ?? 'csv').toLowerCase();
    if (!['csv', 'xlsx', 'pdf'].includes(format)) {
      return NextResponse.json({ error: 'Supported formats: csv, xlsx, pdf.' }, { status: 400 });
    }

    const search = (request.nextUrl.searchParams.get('search') ?? '').trim();
    const country = (request.nextUrl.searchParams.get('country') ?? '').trim() || null;
    const tagParam = (request.nextUrl.searchParams.get('tags') ?? '').trim();
    const filterTagIds = tagParam ? tagParam.split(',').map((s) => s.trim()).filter(Boolean) : [];

    const admin = createServiceClient();
    const accountId = ctx.legacyAccountId ?? ctx.tenantId;

    const [{ data: tenantRow }, { data: tagsRows }, { data: customFieldRows }] = await Promise.all([
      admin.from('tenants').select('name, slug').eq('id', ctx.tenantId).maybeSingle(),
      admin.from('tags').select('id, name, color').eq('account_id', accountId),
      admin.from('custom_fields').select('id, field_name, field_type').eq('account_id', accountId).order('created_at', { ascending: true }),
    ]);

    const tagsMap = new Map((tagsRows ?? []).map((t) => [t.id, t.name]));
    const customFields = (customFieldRows ?? []) as Array<{ id: string; field_name: string; field_type: string }>;

    // Fetch ALL matching contacts in chunks of 1,000 so large datasets never truncate
    const contacts: Array<Record<string, unknown>> = [];
    const searchClause = contactSearchFilter(search, { includeEmail: true });
    const phonePattern = phoneCountryLikePattern(country);
    const BATCH = 1000;
    for (let offset = 0; offset < 50_000; offset += BATCH) {
      let query = admin
        .from('contacts')
        .select('*')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .range(offset, offset + BATCH - 1);
      if (searchClause) query = query.or(searchClause);
      if (phonePattern) query = query.like('phone_normalized', phonePattern);
      const { data, error } = await query;
      if (error || !data || data.length === 0) break;
      contacts.push(...(data as Array<Record<string, unknown>>));
      if (data.length < BATCH) break;
    }

    const contactIds = contacts.map((c) => String(c.id));
    const tagsByContact = new Map<string, string[]>();
    const tagIdsByContact = new Map<string, Set<string>>();
    const customValuesByContact = new Map<string, Map<string, string>>();

    // Chunked lookups avoid giant PostgREST IN clauses
    for (let i = 0; i < contactIds.length; i += 200) {
      const slice = contactIds.slice(i, i + 200);
      const [ctRes, cvRes] = await Promise.all([
        admin.from('contact_tags').select('contact_id, tag_id').in('contact_id', slice),
        customFields.length > 0
          ? admin.from('contact_custom_values').select('contact_id, custom_field_id, value').in('contact_id', slice)
          : Promise.resolve({ data: [] }),
      ]);
      for (const ct of ctRes.data ?? []) {
        const cid = String(ct.contact_id);
        const tid = String(ct.tag_id);
        const tName = tagsMap.get(tid);
        if (tName) {
          const arr = tagsByContact.get(cid) ?? [];
          arr.push(tName);
          tagsByContact.set(cid, arr);
        }
        const idSet = tagIdsByContact.get(cid) ?? new Set<string>();
        idSet.add(tid);
        tagIdsByContact.set(cid, idSet);
      }
      for (const cv of cvRes.data ?? []) {
        const cid = String((cv as Record<string, unknown>).contact_id);
        const fid = String((cv as Record<string, unknown>).custom_field_id);
        const val = (cv as Record<string, unknown>).value;
        const map = customValuesByContact.get(cid) ?? new Map<string, string>();
        map.set(fid, val === null || val === undefined ? '' : String(val));
        customValuesByContact.set(cid, map);
      }
    }

    const filteredContacts = filterTagIds.length > 0
      ? contacts.filter((c) => {
          const set = tagIdsByContact.get(String(c.id));
          return set ? filterTagIds.some((tid) => set.has(tid)) : false;
        })
      : contacts;

    const fullHeaders = [
      'ID',
      'Name',
      'Phone',
      'Email',
      'Company',
      'Tags',
      'Opt-In Status',
      'Created At',
      ...customFields.map((f) => f.field_name),
    ];

    const fullRows = filteredContacts.map((c) => {
      const cid = String(c.id);
      const cfMap = customValuesByContact.get(cid);
      return [
        cid,
        c.name ?? '',
        c.phone ?? '',
        c.email ?? '',
        c.company ?? '',
        (tagsByContact.get(cid) ?? []).join(', '),
        c.opt_in_status === 'opted_in'
          ? 'Opted In'
          : c.opt_in_status === 'opted_out'
            ? 'Opted Out'
            : 'Unknown',
        c.created_at ? new Date(String(c.created_at)).toISOString().slice(0, 19).replace('T', ' ') : '',
        ...customFields.map((f) => cfMap?.get(f.id) ?? ''),
      ];
    });

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'contacts.exported',
      target_type: 'contacts',
      target_id: accountId,
      metadata: { format, row_count: filteredContacts.length, filtered: Boolean(search || country || filterTagIds.length) },
    });

    const stamp = new Date().toISOString().slice(0, 10);
    const companySlug = (tenantRow?.slug ?? 'bizvoxa').replace(/[^a-zA-Z0-9_-]/g, '_');

    if (format === 'csv') {
      const bytes = buildUtf8CsvBytes(fullHeaders, fullRows);
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="BizVoxa-Contacts-${companySlug}-${stamp}.csv"`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    }

    if (format === 'xlsx') {
      const bytes = buildXlsxWorkbook([
        { name: 'Contacts', headers: fullHeaders, rows: fullRows },
        {
          name: 'Tags',
          headers: ['Tag ID', 'Tag Name', 'Color'],
          rows: (tagsRows ?? []).map((t) => [t.id, t.name, t.color ?? '']),
        },
        {
          name: 'Summary',
          headers: ['Field', 'Value'],
          rows: [
            ['Company', tenantRow?.name ?? ctx.tenantId],
            ['Total Contacts Exported', filteredContacts.length],
            ['Custom Fields Included', customFields.length],
            ['Search Filter', search || 'None'],
            ['Country Filter', country || 'All'],
            ['Generated At (UTC)', new Date().toISOString()],
          ],
        },
      ]);
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename="BizVoxa-Contacts-${companySlug}-${stamp}.xlsx"`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    }

    // PDF format (compact readable columns for landscape A4)
    const pdfHeaders = ['Name', 'Phone', 'Email', 'Company', 'Tags', 'Created'];
    const pdfRows = filteredContacts.map((c) => {
      const cid = String(c.id);
      return [
        c.name ?? 'Unnamed',
        c.phone ?? '',
        c.email ?? '',
        c.company ?? '',
        (tagsByContact.get(cid) ?? []).join(', '),
        c.created_at ? new Date(String(c.created_at)).toISOString().slice(0, 10) : '',
      ];
    });
    const filterParts: string[] = [];
    if (search) filterParts.push(`Search: ${search}`);
    if (country) filterParts.push(`Country: ${country}`);
    if (filterTagIds.length) filterParts.push(`Tags: ${filterTagIds.length}`);
    const pdfBytes = await buildContactsPdfReport({
      companyName: tenantRow?.name ?? 'BizVoxa Workspace',
      filterSummary: filterParts.length ? filterParts.join(' | ') : 'All contacts',
      generatedAtLabel: new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }),
      headers: pdfHeaders,
      rows: pdfRows,
    });
    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="BizVoxa-Contacts-${companySlug}-${stamp}.pdf"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
