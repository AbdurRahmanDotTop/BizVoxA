import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { buildTablePdfReport, buildUtf8CsvBytes, buildXlsxWorkbook } from '@/lib/export/formats';

const HEADERS = ['Company', 'Company Slug', 'Staff Name', 'Role / Title', 'Phone', 'Email', 'Status', 'Total Bookings', 'Completed Bookings'] as const;

export async function GET(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const sp = request.nextUrl.searchParams;
    const tenantId = (sp.get('tenantId') ?? 'all').trim();
    const format = (sp.get('format') ?? 'xlsx').toLowerCase();
    const search = (sp.get('search') ?? '').trim().toLowerCase();
    const statusFilter = (sp.get('status') ?? 'all').trim().toLowerCase();
    const sort = (sp.get('sort') ?? 'name_asc').trim().toLowerCase();
    const idsRaw = (sp.get('ids') ?? '').trim();
    const selectedIds = idsRaw
      ? new Set(idsRaw.split(',').map((s) => s.trim()).filter((s) => z.string().uuid().safeParse(s).success))
      : null;

    const admin = createServiceClient();
    let staffQ = admin
      .from('staff_members')
      .select('id, tenant_id, display_name, role_title, email, phone_e164, is_active, tenants(name, slug)')
      .order('display_name', { ascending: true })
      .limit(5000);
    if (tenantId && tenantId !== 'all' && z.string().uuid().safeParse(tenantId).success) {
      staffQ = staffQ.eq('tenant_id', tenantId);
    }

    const [staffRes, bkRes] = await Promise.all([
      staffQ,
      admin.from('bookings').select('staff_id, status').not('staff_id', 'is', null).limit(5000),
    ]);

    const bkStats = new Map<string, { total: number; completed: number }>();
    for (const b of bkRes.data ?? []) {
      if (!b.staff_id) continue;
      const st = bkStats.get(b.staff_id) ?? { total: 0, completed: 0 };
      st.total += 1;
      if (b.status === 'completed') st.completed += 1;
      bkStats.set(b.staff_id, st);
    }

    const filtered = (staffRes.data ?? []).filter((s) => {
      if (selectedIds && !selectedIds.has(s.id)) return false;
      if (statusFilter === 'active' && !s.is_active) return false;
      if (statusFilter === 'inactive' && s.is_active) return false;
      if (search) {
        const ten = (s as { tenants?: { name?: string } | Array<{ name?: string }> | null }).tenants;
        const tName = Array.isArray(ten) ? ten[0]?.name : ten?.name;
        if (![s.display_name, s.role_title, s.email, s.phone_e164, tName].filter(Boolean).some((v) => String(v).toLowerCase().includes(search))) {
          return false;
        }
      }
      return true;
    });

    const getTen = (s: { tenants?: unknown }) => {
      const t = s.tenants as { name?: string; slug?: string } | Array<{ name?: string; slug?: string }> | null | undefined;
      return Array.isArray(t) ? t[0] : t;
    };

    if (sort === 'company' || sort === 'company_asc') filtered.sort((a, b) => (getTen(a)?.name ?? '').localeCompare(getTen(b)?.name ?? '') || a.display_name.localeCompare(b.display_name));
    else if (sort === 'company_desc') filtered.sort((a, b) => (getTen(b)?.name ?? '').localeCompare(getTen(a)?.name ?? '') || a.display_name.localeCompare(b.display_name));
    else if (sort === 'name_desc') filtered.sort((a, b) => b.display_name.localeCompare(a.display_name));
    else if (sort === 'bookings') filtered.sort((a, b) => (bkStats.get(b.id)?.total ?? 0) - (bkStats.get(a.id)?.total ?? 0));

    const rows = filtered.map((s) => {
      const tObj = getTen(s);
      const bs = bkStats.get(s.id) ?? { total: 0, completed: 0 };
      return [
        tObj?.name ?? 'Unknown',
        tObj?.slug ?? '',
        s.display_name,
        s.role_title ?? '',
        s.phone_e164 ?? '',
        s.email ?? '',
        s.is_active ? 'Active' : 'Inactive',
        bs.total,
        bs.completed,
      ];
    });

    const dateTag = new Date().toISOString().slice(0, 10);
    await admin.from('audit_logs').insert({
      tenant_id: tenantId !== 'all' && z.string().uuid().safeParse(tenantId).success ? tenantId : null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'admin.tenant_staff.exported',
      target_type: 'staff_export',
      target_id: tenantId,
      metadata: { format, row_count: rows.length, selected_only: Boolean(selectedIds) },
    });

    if (format === 'csv') {
      const bytes = buildUtf8CsvBytes(HEADERS, rows);
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="admin-staff-${dateTag}.csv"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (format === 'pdf') {
      const bytes = await buildTablePdfReport({
        title: 'BizVoxa Admin Staff Directory Export',
        companyName: tenantId === 'all' ? 'All Companies (Platform-Wide)' : (rows[0]?.[0] ? String(rows[0][0]) : 'Selected Company'),
        rowCountLabel: `${rows.length} staff member(s)`,
        filterSummary: selectedIds ? 'Selected records only' : `Status: ${statusFilter}`,
        generatedAtLabel: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        headers: HEADERS,
        rows,
        emptyText: 'No staff records match the selected filters.',
      });
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="admin-staff-${dateTag}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    const bytes = buildXlsxWorkbook([{ name: 'Tenant Staff', headers: HEADERS, rows }]);
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="admin-staff-${dateTag}.xlsx"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
