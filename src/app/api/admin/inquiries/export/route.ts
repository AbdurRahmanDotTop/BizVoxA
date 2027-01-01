import { NextResponse, type NextRequest } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { buildUtf8CsvBytes, buildXlsxWorkbook, type XlsxSheet } from '@/lib/export/formats';
import { ALL_INQUIRY_STATUSES, INQUIRY_KINDS } from '@/lib/booking/platform-schedule';

const CONTACT_HEADERS = [
  'Reference',
  'Status',
  'Full Name',
  'Email',
  'Phone',
  'Company',
  'Subject',
  'Message',
  'Admin Notes',
  'Consent Version',
  'Submitted At',
  'Updated At',
] as const;

const BOOKING_HEADERS = [
  'Reference',
  'Type',
  'Status',
  'Full Name',
  'Email',
  'Phone',
  'Company',
  'Booking Date',
  'Slot Start',
  'Slot End',
  'Duration (min)',
  'Timezone',
  'Team Size',
  'Topic / Message',
  'Admin Notes',
  'Created At',
  'Updated At',
] as const;

type Row = Record<string, unknown>;

function toContactRow(r: Row): unknown[] {
  return [
    r.reference_code ?? '',
    r.status ?? '',
    r.name ?? '',
    r.email ?? '',
    r.phone_e164 ?? '',
    r.company ?? '',
    r.subject ?? '',
    r.message ?? '',
    r.admin_notes ?? '',
    r.consent_version ?? '',
    r.created_at ?? '',
    r.updated_at ?? '',
  ];
}

function toBookingRow(r: Row): unknown[] {
  return [
    r.reference_code ?? '',
    r.kind ?? '',
    r.status ?? '',
    r.name ?? '',
    r.email ?? '',
    r.phone_e164 ?? '',
    r.company ?? '',
    r.booking_date ?? '',
    r.slot_start ?? '',
    r.slot_end ?? '',
    r.duration_minutes ?? '',
    r.timezone ?? '',
    r.team_size ?? '',
    r.message ?? '',
    r.admin_notes ?? '',
    r.created_at ?? '',
    r.updated_at ?? '',
  ];
}

export async function GET(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const kindParam = (request.nextUrl.searchParams.get('kind') ?? 'all').trim();
    const format = request.nextUrl.searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
    const statusParam = (request.nextUrl.searchParams.get('status') ?? '').trim();
    const search = (request.nextUrl.searchParams.get('search') ?? '').trim().toLowerCase();

    const admin = createServiceClient();
    let query = admin.from('public_inquiries').select('*').order('created_at', { ascending: false });
    if (kindParam !== 'all' && (INQUIRY_KINDS as readonly string[]).includes(kindParam)) {
      query = query.eq('kind', kindParam);
    }
    if ((ALL_INQUIRY_STATUSES as readonly string[]).includes(statusParam)) {
      query = query.eq('status', statusParam);
    }

    const { data, error } = await query.limit(5000);
    if (error) {
      return NextResponse.json({ error: 'Could not export records.' }, { status: 500 });
    }

    let rows = (data ?? []) as Row[];
    if (search) {
      rows = rows.filter((row) =>
        [
          row.name,
          row.email,
          row.phone_e164,
          row.company,
          row.subject,
          row.message,
          row.reference_code,
          row.admin_notes,
        ]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(search))
      );
    }

    const dateTag = new Date().toISOString().slice(0, 10);
    const slugLabel = kindParam === 'all' ? 'all-inquiries-and-bookings-backup' : `${kindParam.replaceAll('_', '-')}`;

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'inquiries.exported',
      target_type: 'public_inquiry_export',
      target_id: kindParam,
      metadata: { kind: kindParam, format, row_count: rows.length, status: statusParam || 'all' },
    });

    if (format === 'csv') {
      let bytes: Uint8Array;
      if (kindParam === 'contact') {
        bytes = buildUtf8CsvBytes(CONTACT_HEADERS, rows.map(toContactRow));
      } else if (kindParam === 'all') {
        const allHeaders = [
          'Reference',
          'Type',
          'Status',
          'Full Name',
          'Email',
          'Phone',
          'Company',
          'Subject',
          'Booking Date',
          'Slot Start',
          'Slot End',
          'Timezone',
          'Team Size',
          'Message',
          'Admin Notes',
          'Created At',
          'Updated At',
        ];
        bytes = buildUtf8CsvBytes(
          allHeaders,
          rows.map((r) => [
            r.reference_code ?? '',
            r.kind ?? '',
            r.status ?? '',
            r.name ?? '',
            r.email ?? '',
            r.phone_e164 ?? '',
            r.company ?? '',
            r.subject ?? '',
            r.booking_date ?? '',
            r.slot_start ?? '',
            r.slot_end ?? '',
            r.timezone ?? '',
            r.team_size ?? '',
            r.message ?? '',
            r.admin_notes ?? '',
            r.created_at ?? '',
            r.updated_at ?? '',
          ])
        );
      } else {
        bytes = buildUtf8CsvBytes(BOOKING_HEADERS, rows.map(toBookingRow));
      }

      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="bizvoxa-${slugLabel}-${dateTag}.csv"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    const sheets: XlsxSheet[] =
      kindParam === 'all'
        ? [
            {
              name: 'Contacts',
              headers: CONTACT_HEADERS,
              rows: rows.filter((r) => r.kind === 'contact').map(toContactRow),
            },
            {
              name: 'Demo Bookings',
              headers: BOOKING_HEADERS,
              rows: rows.filter((r) => r.kind === 'book_demo').map(toBookingRow),
            },
            {
              name: 'Meetings',
              headers: BOOKING_HEADERS,
              rows: rows.filter((r) => r.kind === 'meeting').map(toBookingRow),
            },
            {
              name: 'Appointments',
              headers: BOOKING_HEADERS,
              rows: rows.filter((r) => r.kind === 'appointment').map(toBookingRow),
            },
          ]
        : kindParam === 'contact'
          ? [{ name: 'Contacts', headers: CONTACT_HEADERS, rows: rows.map(toContactRow) }]
          : [
              {
                name:
                  kindParam === 'book_demo'
                    ? 'Demo Bookings'
                    : kindParam === 'meeting'
                      ? 'Meetings'
                      : 'Appointments',
                headers: BOOKING_HEADERS,
                rows: rows.map(toBookingRow),
              },
            ];

    const xlsxBytes = buildXlsxWorkbook(sheets);
    return new NextResponse(Buffer.from(xlsxBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="bizvoxa-${slugLabel}-${dateTag}.xlsx"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
