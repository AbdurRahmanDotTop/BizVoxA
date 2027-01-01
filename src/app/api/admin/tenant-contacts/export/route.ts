import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { resolveTenantAccountOwner } from '@/lib/contacts/public-forms-server';
import { buildTablePdfReport, buildUtf8CsvBytes, buildXlsxWorkbook } from '@/lib/export/formats';

const HEADERS = ['Company', 'Company Slug', 'Name', 'Phone', 'Email', 'Business', 'Opt-In', 'Tags', 'Created (IST)'] as const;

export async function GET(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const sp = request.nextUrl.searchParams;
    const tenantId = (sp.get('tenantId') ?? 'all').trim();
    const format = (sp.get('format') ?? 'xlsx').toLowerCase();
    const search = (sp.get('search') ?? '').trim().toLowerCase();
    const optInFilter = (sp.get('optInStatus') ?? '').trim().toLowerCase();
    const tagFilter = (sp.get('tag') ?? '').trim().toLowerCase();
    const sort = (sp.get('sort') ?? 'newest').trim().toLowerCase();
    const idsRaw = (sp.get('ids') ?? '').trim();
    const selectedIds = idsRaw
      ? new Set(idsRaw.split(',').map((s) => s.trim()).filter((s) => z.string().uuid().safeParse(s).success))
      : null;

    const admin = createServiceClient();
    const { data: tenantsRaw } = await admin.from('tenants').select('id, name, slug, legacy_account_id').order('name');
    const tenants = tenantsRaw ?? [];
    const targetTenants =
      tenantId && tenantId !== 'all' && z.string().uuid().safeParse(tenantId).success
        ? tenants.filter((t) => t.id === tenantId)
        : tenants;

    const accountMap = new Map<string, { name: string; slug: string }>();
    const accountIds: string[] = [];
    for (const t of targetTenants) {
      if (t.legacy_account_id) {
        accountMap.set(t.legacy_account_id, { name: t.name, slug: t.slug });
        accountIds.push(t.legacy_account_id);
      } else {
        const meta = await resolveTenantAccountOwner(admin, t.id);
        if (meta?.accountId) {
          accountMap.set(meta.accountId, { name: t.name, slug: t.slug });
          accountIds.push(meta.accountId);
        }
      }
    }

    const uniqueAccounts = Array.from(new Set(accountIds));
    const [{ data: contactsRaw }, { data: tagsRaw }] =
      uniqueAccounts.length > 0
        ? await Promise.all([
            admin
              .from('contacts')
              .select('id, account_id, name, phone, email, company, opt_in_status, created_at')
              .in('account_id', uniqueAccounts)
              .order('created_at', { ascending: false })
              .limit(5000),
            admin.from('tags').select('id, name').in('account_id', uniqueAccounts),
          ])
        : [{ data: [] }, { data: [] }];

    const cIds = (contactsRaw ?? []).map((c) => c.id);
    const tagById = new Map((tagsRaw ?? []).map((t) => [t.id, t.name]));
    const contactTagNames = new Map<string, string[]>();
    if (cIds.length > 0) {
      const { data: ctRows } = await admin.from('contact_tags').select('contact_id, tag_id').in('contact_id', cIds);
      for (const ct of ctRows ?? []) {
        const tn = tagById.get(ct.tag_id);
        if (tn) {
          const list = contactTagNames.get(ct.contact_id) ?? [];
          list.push(tn);
          contactTagNames.set(ct.contact_id, list);
        }
      }
    }

    const filtered = (contactsRaw ?? []).filter((c) => {
      if (selectedIds && !selectedIds.has(c.id)) return false;
      if (optInFilter && optInFilter !== 'all' && (c.opt_in_status ?? 'unknown').toLowerCase() !== optInFilter) return false;
      const tTags = contactTagNames.get(c.id) ?? [];
      if (tagFilter && !tTags.some((tg) => tg.toLowerCase().includes(tagFilter))) return false;
      if (search) {
        const tMeta = accountMap.get(c.account_id);
        const tags = tTags.join(' ');
        if (![c.name, c.phone, c.email, c.company, tMeta?.name, tMeta?.slug, tags].filter(Boolean).some((v) => String(v).toLowerCase().includes(search))) {
          return false;
        }
      }
      return true;
    });

    if (sort === 'name' || sort === 'name_asc') filtered.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
    else if (sort === 'name_desc') filtered.sort((a, b) => (b.name ?? '').localeCompare(a.name ?? ''));
    else if (sort === 'company' || sort === 'company_asc') filtered.sort((a, b) => (accountMap.get(a.account_id)?.name ?? '').localeCompare(accountMap.get(b.account_id)?.name ?? ''));
    else if (sort === 'company_desc') filtered.sort((a, b) => (accountMap.get(b.account_id)?.name ?? '').localeCompare(accountMap.get(a.account_id)?.name ?? ''));
    else if (sort === 'oldest') filtered.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

    const rows = filtered.map((c) => {
      const tMeta = accountMap.get(c.account_id);
      return [
        tMeta?.name ?? 'Unknown',
        tMeta?.slug ?? '',
        c.name ?? '',
        c.phone ?? '',
        c.email ?? '',
        c.company ?? '',
        c.opt_in_status ?? 'unknown',
        (contactTagNames.get(c.id) ?? []).join(', '),
        new Date(c.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
      ];
    });

    const companyLabel = tenantId === 'all' ? 'All Companies (Platform-Wide)' : (targetTenants[0]?.name ?? 'Company');
    const dateTag = new Date().toISOString().slice(0, 10);

    await admin.from('audit_logs').insert({
      tenant_id: tenantId !== 'all' && z.string().uuid().safeParse(tenantId).success ? tenantId : null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_contacts.exported',
      target_type: 'contact_export',
      target_id: tenantId,
      metadata: { format, row_count: rows.length, selected_only: Boolean(selectedIds) },
    });

    if (format === 'csv') {
      const bytes = buildUtf8CsvBytes(HEADERS, rows);
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="admin-contacts-${dateTag}.csv"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (format === 'pdf') {
      const bytes = await buildTablePdfReport({
        title: 'BizVoxa Admin Contacts Export',
        companyName: companyLabel,
        rowCountLabel: `${rows.length} contacts`,
        filterSummary: selectedIds ? 'Selected records only' : optInFilter && optInFilter !== 'all' ? `Opt-in: ${optInFilter}` : 'All matching records',
        generatedAtLabel: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        headers: HEADERS,
        rows,
        emptyText: 'No contacts match the selected filters.',
      });
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="admin-contacts-${dateTag}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    const bytes = buildXlsxWorkbook([{ name: 'Tenant Contacts', headers: HEADERS, rows }]);
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="admin-contacts-${dateTag}.xlsx"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
