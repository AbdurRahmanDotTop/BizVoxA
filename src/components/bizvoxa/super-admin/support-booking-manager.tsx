'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Check,
  Download,
  FileSpreadsheet,
  Inbox,
  LifeBuoy,
  Loader2,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { AdminFeedbackBanner, AdminModal, readApiJson, useAdminAction } from './admin-ui';
import { StatusPill, formatDateTime } from './types';
import {
  BOOKING_STATUSES,
  CONTACT_STATUSES,
  DEFAULT_PLATFORM_SCHEDULE_CONFIG,
  formatTime12h,
  fromMinutes,
  toMinutes,
  type InquiryKind,
  type PlatformScheduleConfig,
} from '@/lib/booking/platform-schedule';

export interface PlatformInquiryRow {
  id: string;
  kind: InquiryKind;
  name: string;
  email: string;
  phone_e164: string | null;
  company: string | null;
  subject: string | null;
  message: string | null;
  team_size: string | null;
  booking_date: string | null;
  slot_start: string | null;
  slot_end: string | null;
  duration_minutes: number | null;
  preferred_slot_note: string | null;
  timezone: string;
  status: string;
  reference_code: string | null;
  admin_notes: string | null;
  created_at: string;
  updated_at: string | null;
}

interface InquiryCounts {
  contact: number;
  book_demo: number;
  meeting: number;
  appointment: number;
  total: number;
  newContact: number;
  activeBookings: number;
}

type SupportSubTab = 'contacts' | 'demos' | 'meetings' | 'appointments' | 'schedules' | 'sessions';

const SUB_TABS: Array<{ id: SupportSubTab; label: string; kind?: InquiryKind; icon: typeof Mail }> = [
  { id: 'contacts', label: 'Contact Enquiries', kind: 'contact', icon: Inbox },
  { id: 'demos', label: 'Demo Bookings', kind: 'book_demo', icon: CalendarDays },
  { id: 'meetings', label: 'Meetings', kind: 'meeting', icon: Users },
  { id: 'appointments', label: 'Appointments', kind: 'appointment', icon: CalendarClock },
  { id: 'schedules', label: 'Schedules & Availability', icon: CalendarPlus },
  { id: 'sessions', label: 'Support Sessions', icon: LifeBuoy },
];

const WEEKDAY_LABELS: Array<{ key: string; label: string }> = [
  { key: '1', label: 'Monday' },
  { key: '2', label: 'Tuesday' },
  { key: '3', label: 'Wednesday' },
  { key: '4', label: 'Thursday' },
  { key: '5', label: 'Friday' },
  { key: '6', label: 'Saturday' },
  { key: '0', label: 'Sunday' },
];

function kindDisplay(kind: InquiryKind): string {
  if (kind === 'book_demo') return 'Demo Booking';
  if (kind === 'meeting') return 'Meeting';
  if (kind === 'appointment') return 'Appointment';
  return 'Contact Enquiry';
}

function defaultSubTabFromUrl(): SupportSubTab {
  if (typeof window === 'undefined') return 'contacts';
  const raw = new URLSearchParams(window.location.search).get('subtab') ?? '';
  return SUB_TABS.some((t) => t.id === raw) ? (raw as SupportSubTab) : 'contacts';
}

export function SupportBookingManager({
  sessionsPanel,
  onSessionsRefresh,
}: {
  sessionsPanel: React.ReactNode;
  onSessionsRefresh?: () => Promise<void>;
}) {
  const [subTab, setSubTab] = useState<SupportSubTab>(defaultSubTabFromUrl);
  const [rows, setRows] = useState<PlatformInquiryRow[]>([]);
  const [counts, setCounts] = useState<InquiryCounts>({
    contact: 0,
    book_demo: 0,
    meeting: 0,
    appointment: 0,
    total: 0,
    newContact: 0,
    activeBookings: 0,
  });
  const [schedule, setSchedule] = useState<PlatformScheduleConfig>(DEFAULT_PLATFORM_SCHEDULE_CONFIG);
  const [upcomingCount, setUpcomingCount] = useState(0);
  const [scheduleWarnings, setScheduleWarnings] = useState<string[]>([]);
  const [scheduleDirty, setScheduleDirty] = useState(false);

  const [initialLoading, setInitialLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest' | 'date_asc' | 'date_desc'>('newest');

  // Record Create / Edit / Reschedule modal state
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingRow, setEditingRow] = useState<PlatformInquiryRow | null>(null);
  const [formKind, setFormKind] = useState<InquiryKind>('contact');
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formCompany, setFormCompany] = useState('');
  const [formSubject, setFormSubject] = useState('');
  const [formMessage, setFormMessage] = useState('');
  const [formTeamSize, setFormTeamSize] = useState('');
  const [formTimezone, setFormTimezone] = useState('Asia/Kolkata');
  const [formStatus, setFormStatus] = useState('new');
  const [formDate, setFormDate] = useState('');
  const [formStart, setFormStart] = useState('10:00');
  const [formEnd, setFormEnd] = useState('10:30');
  const [formNotes, setFormNotes] = useState('');
  const [formOverrideConflict, setFormOverrideConflict] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [formError, setFormError] = useState('');

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<PlatformInquiryRow | null>(null);

  // Quick-add rule inputs for Schedules editor
  const [holStart, setHolStart] = useState('');
  const [holEnd, setHolEnd] = useState('');
  const [holLabel, setHolLabel] = useState('');
  const [blkDate, setBlkDate] = useState('');
  const [blkStart, setBlkStart] = useState('11:00');
  const [blkEnd, setBlkEnd] = useState('12:00');
  const [blkLabel, setBlkLabel] = useState('');
  const [specDate, setSpecDate] = useState('');
  const [specEnabled, setSpecEnabled] = useState(true);
  const [specStart, setSpecStart] = useState('10:00');
  const [specEnd, setSpecEnd] = useState('14:00');
  const [specNote, setSpecNote] = useState('');

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const changeSubTab = useCallback((next: SupportSubTab) => {
    setSubTab(next);
    setStatusFilter('');
    setSearch('');
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'support');
      url.searchParams.set('subtab', next);
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const fetchData = useCallback(async () => {
    const [inqRes, schRes] = await Promise.all([
      fetch('/api/admin/inquiries?limit=500&sort=newest', { cache: 'no-store' }),
      fetch('/api/admin/inquiries/schedule', { cache: 'no-store' }),
    ]);
    const inqBody = await readApiJson<{ data?: PlatformInquiryRow[]; counts?: InquiryCounts; error?: string }>(
      inqRes,
      'Could not load inquiries and bookings'
    );
    const schBody = await readApiJson<{
      data?: PlatformScheduleConfig;
      upcomingCount?: number;
      error?: string;
    }>(schRes, 'Could not load booking schedule');

    setRows(inqBody.data ?? []);
    if (inqBody.counts) setCounts(inqBody.counts);
    if (schBody.data) {
      setSchedule(schBody.data);
      setScheduleDirty(false);
    }
    setUpcomingCount(schBody.upcomingCount ?? 0);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        await fetchData();
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load data.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [fetchData, setFeedback]);

  const activeKind: InquiryKind | null =
    SUB_TABS.find((t) => t.id === subTab)?.kind ?? null;

  const filteredRows = useMemo(() => {
    if (!activeKind) return [];
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (r.kind !== activeKind) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (!q) return true;
      return [
        r.reference_code,
        r.name,
        r.email,
        r.phone_e164,
        r.company,
        r.subject,
        r.message,
        r.admin_notes,
        r.booking_date,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });

    const sorted = [...list];
    if (sortOrder === 'oldest') {
      sorted.sort((a, b) => a.created_at.localeCompare(b.created_at));
    } else if (sortOrder === 'date_asc') {
      sorted.sort((a, b) => `${a.booking_date ?? '9999'} ${a.slot_start ?? ''}`.localeCompare(`${b.booking_date ?? '9999'} ${b.slot_start ?? ''}`));
    } else if (sortOrder === 'date_desc') {
      sorted.sort((a, b) => `${b.booking_date ?? ''} ${b.slot_start ?? ''}`.localeCompare(`${a.booking_date ?? ''} ${a.slot_start ?? ''}`));
    } else {
      sorted.sort((a, b) => b.created_at.localeCompare(a.created_at));
    }
    return sorted;
  }, [rows, activeKind, statusFilter, search, sortOrder]);

  const sectionKpis = useMemo(() => {
    if (!activeKind) return [];
    const pool = rows.filter((r) => r.kind === activeKind);
    if (activeKind === 'contact') {
      return [
        { label: 'Total Enquiries', value: pool.length },
        { label: 'New / Pending', value: pool.filter((r) => r.status === 'new' || r.status === 'pending').length },
        { label: 'In Progress', value: pool.filter((r) => r.status === 'in_progress' || r.status === 'contacted').length },
        { label: 'Resolved / Closed', value: pool.filter((r) => r.status === 'resolved' || r.status === 'closed').length },
      ];
    }
    return [
      { label: `Total ${kindDisplay(activeKind)}s`, value: pool.length },
      { label: 'Scheduled / Confirmed', value: pool.filter((r) => r.status === 'scheduled' || r.status === 'confirmed').length },
      { label: 'Completed', value: pool.filter((r) => r.status === 'completed').length },
      { label: 'Cancelled / Closed', value: pool.filter((r) => r.status === 'cancelled' || r.status === 'closed').length },
    ];
  }, [rows, activeKind]);

  function openCreateModal(kind: InquiryKind) {
    setModalMode('create');
    setEditingRow(null);
    setFormKind(kind);
    setFormName('');
    setFormEmail('');
    setFormPhone('');
    setFormCompany('');
    setFormSubject('');
    setFormMessage('');
    setFormTeamSize('1-5');
    setFormTimezone(schedule.timezone || 'Asia/Kolkata');
    setFormStatus(kind === 'contact' ? 'new' : 'scheduled');
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    setFormDate(kind === 'contact' ? '' : tomorrow);
    setFormStart('10:00');
    setFormEnd(fromMinutes(toMinutes('10:00') + schedule.slotDurationMinutes));
    setFormNotes('');
    setFormOverrideConflict(false);
    setFormDirty(false);
    setFormError('');
  }

  function openEditModal(row: PlatformInquiryRow) {
    setModalMode('edit');
    setEditingRow(row);
    setFormKind(row.kind);
    setFormName(row.name);
    setFormEmail(row.email);
    setFormPhone(row.phone_e164 ?? '');
    setFormCompany(row.company ?? '');
    setFormSubject(row.subject ?? '');
    setFormMessage(row.message ?? '');
    setFormTeamSize(row.team_size ?? '');
    setFormTimezone(row.timezone || schedule.timezone || 'Asia/Kolkata');
    setFormStatus(row.status);
    setFormDate(row.booking_date ?? '');
    setFormStart(row.slot_start ?? '10:00');
    setFormEnd(row.slot_end ?? fromMinutes(toMinutes(row.slot_start ?? '10:00') + (row.duration_minutes ?? schedule.slotDurationMinutes)));
    setFormNotes(row.admin_notes ?? '');
    setFormOverrideConflict(false);
    setFormDirty(false);
    setFormError('');
  }

  async function saveModalForm(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    const isBooking = formKind !== 'contact';
    if (isBooking && (!formDate || !formStart || !formEnd)) {
      setFormError('Date, start time, and end time are required for bookings.');
      return;
    }
    if (isBooking && toMinutes(formEnd) <= toMinutes(formStart)) {
      setFormError('End time must be after start time.');
      return;
    }

    const actionKey = modalMode === 'create' ? 'inq:create' : `inq:edit:${editingRow?.id}`;
    const ok = await runAction(
      actionKey,
      modalMode === 'create' ? `Creating ${kindDisplay(formKind)}...` : `Saving changes for ${formName.trim()}...`,
      async () => {
        const payload = {
          ...(modalMode === 'edit' && editingRow ? { id: editingRow.id } : {}),
          kind: formKind,
          name: formName.trim(),
          email: formEmail.trim(),
          phone: formPhone.trim() || null,
          company: formCompany.trim() || null,
          subject: formSubject.trim() || null,
          message: formMessage.trim() || null,
          team_size: isBooking ? (formTeamSize.trim() || null) : null,
          timezone: formTimezone || schedule.timezone,
          status: formStatus,
          admin_notes: formNotes.trim() || null,
          booking_date: isBooking ? formDate : null,
          slot_start: isBooking ? formStart : null,
          slot_end: isBooking ? formEnd : null,
          duration_minutes: isBooking ? toMinutes(formEnd) - toMinutes(formStart) : null,
          ignoreConflict: formOverrideConflict,
        };
        const res = await fetch('/api/admin/inquiries', {
          method: modalMode === 'create' ? 'POST' : 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setFormError(body.error ?? `Operation failed (HTTP ${res.status})`);
          throw new Error(body.error ?? `Operation failed (HTTP ${res.status})`);
        }
        await fetchData();
        return true;
      },
      modalMode === 'create'
        ? `${kindDisplay(formKind)} created successfully.`
        : `${kindDisplay(formKind)} updated successfully.`
    );
    if (ok) {
      setModalMode(null);
      setEditingRow(null);
      setFormDirty(false);
    }
  }

  async function quickUpdateStatus(row: PlatformInquiryRow, status: string) {
    await runAction(
      `inq:st:${row.id}`,
      `Updating status for ${row.name}...`,
      async () => {
        const res = await fetch('/api/admin/inquiries', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: row.id, status }),
        });
        await readApiJson(res, 'Could not update status');
        await fetchData();
      },
      `${row.reference_code ?? row.name} updated to "${status.replaceAll('_', ' ')}".`
    );
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const ok = await runAction(
      `inq:del:${target.id}`,
      `Deleting ${target.reference_code ?? target.name}...`,
      async () => {
        const res = await fetch(`/api/admin/inquiries?id=${encodeURIComponent(target.id)}`, {
          method: 'DELETE',
        });
        await readApiJson(res, 'Could not delete record');
        await fetchData();
        return true;
      },
      `Deleted ${kindDisplay(target.kind)} (${target.reference_code ?? target.name}).`
    );
    if (ok) setDeleteTarget(null);
  }

  async function downloadExport(kind: InquiryKind | 'all', format: 'csv' | 'xlsx') {
    await runAction(
      `exp:${kind}:${format}`,
      `Preparing ${format.toUpperCase()} export...`,
      async () => {
        const params = new URLSearchParams({ kind, format });
        if (kind !== 'all' && statusFilter) params.set('status', statusFilter);
        if (kind !== 'all' && search.trim()) params.set('search', search.trim());
        const res = await fetch(`/api/admin/inquiries/export?${params.toString()}`, { cache: 'no-store' });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error ?? `Export failed (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        const disp = res.headers.get('content-disposition') ?? '';
        const match = disp.match(/filename="([^"]+)"/);
        const filename = match?.[1] ?? `bizvoxa-${kind}.${format}`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        return filename;
      },
      (filename) => `Downloaded ${filename}.`
    );
  }

  async function saveScheduleConfig() {
    setScheduleWarnings([]);
    await runAction(
      'sched:save',
      'Saving platform booking schedule...',
      async () => {
        const res = await fetch('/api/admin/inquiries/schedule', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(schedule),
        });
        const body = await readApiJson<{ ok: boolean; data?: PlatformScheduleConfig; warnings?: string[]; error?: string }>(
          res,
          'Could not save schedule'
        );
        if (body.data) setSchedule(body.data);
        setScheduleWarnings(body.warnings ?? []);
        setScheduleDirty(false);
        return (body.warnings ?? []).length;
      },
      (warnCount) =>
        warnCount > 0
          ? `Schedule saved with ${warnCount} conflict warning(s) on existing bookings.`
          : 'Schedule & availability saved — live on /book-demo immediately.'
    );
  }

  function updateWorkingDay(dayKey: string, patch: { enabled?: boolean; windows?: Array<{ start: string; end: string }> }) {
    setScheduleDirty(true);
    setSchedule((prev) => ({
      ...prev,
      workingDays: {
        ...prev.workingDays,
        [dayKey]: {
          ...(prev.workingDays[dayKey] ?? { enabled: false, windows: [] }),
          ...patch,
        },
      },
    }));
  }

  function addHolidayRule() {
    if (!holStart) return;
    const end = holEnd && holEnd >= holStart ? holEnd : holStart;
    setScheduleDirty(true);
    setSchedule((prev) => ({
      ...prev,
      holidays: [
        ...prev.holidays,
        { id: `hol-${Date.now()}`, startDate: holStart, endDate: end, label: holLabel.trim() || 'Holiday' },
      ],
    }));
    setHolStart('');
    setHolEnd('');
    setHolLabel('');
  }

  function addBlockedSlotRule() {
    if (!blkDate || !blkStart || !blkEnd || toMinutes(blkEnd) <= toMinutes(blkStart)) return;
    setScheduleDirty(true);
    setSchedule((prev) => ({
      ...prev,
      blockedSlots: [
        ...prev.blockedSlots,
        { id: `blk-${Date.now()}`, date: blkDate, start: blkStart, end: blkEnd, label: blkLabel.trim() || 'Blocked' },
      ],
    }));
    setBlkDate('');
    setBlkLabel('');
  }

  function addSpecialScheduleRule() {
    if (!specDate) return;
    if (specEnabled && toMinutes(specEnd) <= toMinutes(specStart)) return;
    setScheduleDirty(true);
    setSchedule((prev) => ({
      ...prev,
      specialSchedules: [
        ...prev.specialSchedules.filter((s) => s.date !== specDate),
        {
          id: `spc-${Date.now()}`,
          date: specDate,
          enabled: specEnabled,
          windows: specEnabled ? [{ start: specStart, end: specEnd }] : [],
          note: specNote.trim() || (specEnabled ? 'Special hours' : 'Closed override'),
        },
      ],
    }));
    setSpecDate('');
    setSpecNote('');
  }

  const statusChoices = activeKind === 'contact' ? CONTACT_STATUSES : BOOKING_STATUSES;
  const modalStatusChoices = formKind === 'contact' ? CONTACT_STATUSES : BOOKING_STATUSES;

  function tabBadgeCount(id: SupportSubTab): number | null {
    if (id === 'contacts') return counts.contact;
    if (id === 'demos') return counts.book_demo;
    if (id === 'meetings') return counts.meeting;
    if (id === 'appointments') return counts.appointment;
    if (id === 'schedules') return upcomingCount;
    return null;
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <LifeBuoy className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Support, Enquiries &amp; Platform Bookings
          </h2>
          <p className="text-xs text-muted-foreground">
            Manage Contact Enquiries, Demo Bookings, Meetings, Appointments, Availability Schedules, and Support Sessions independently.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void downloadExport('all', 'xlsx')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#006B5C]/40 bg-[#E6F4EE] px-3 py-1.5 text-xs font-semibold text-[#00473D] hover:bg-[#D5EEE3] disabled:opacity-60"
          >
            {busyKey === 'exp:all:xlsx' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Backup All (.xlsx)
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() =>
              void runAction(
                'refresh',
                'Refreshing enquiries, bookings, and schedules...',
                async () => {
                  await fetchData();
                  if (onSessionsRefresh) await onSessionsRefresh();
                },
                'All support & booking data refreshed.'
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* Clearly separated sub-tabs */}
      <nav
        aria-label="Support and booking sections"
        className="flex gap-1.5 overflow-x-auto rounded-xl border border-border bg-muted/40 p-1.5"
      >
        {SUB_TABS.map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          const badge = tabBadgeCount(t.id);
          return (
            <button
              key={t.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => changeSubTab(t.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap transition ${
                active
                  ? 'bg-[#006B5C] text-white shadow-xs'
                  : 'text-foreground hover:bg-card'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.label}</span>
              {badge !== null && (
                <span
                  className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    active ? 'bg-white/20 text-white' : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {initialLoading && <p className="text-sm text-muted-foreground">Loading support and booking records...</p>}

      {/* Support Sessions Tab (existing feature preserved untouched) */}
      {subTab === 'sessions' && sessionsPanel}

      {/* Separated Data Tabs: Contacts / Demos / Meetings / Appointments */}
      {activeKind && !initialLoading && (
        <div className="space-y-4">
          {/* KPI strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {sectionKpis.map((k) => (
              <div key={k.label} className="rounded-xl border border-border bg-card px-4 py-3">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{k.label}</p>
                <p className="mt-1 text-2xl font-extrabold text-foreground">{k.value}</p>
              </div>
            ))}
          </div>

          {/* Search, Filter, Sort, Export, Create */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card p-3.5">
            <div className="flex flex-1 flex-wrap items-center gap-2 min-w-[240px]">
              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, email, phone, ref..."
                  aria-label="Search records"
                  className="w-full rounded-lg border border-border bg-background py-1.5 pl-8 pr-3 text-xs focus-visible:outline-2 focus-visible:outline-[#006B5C]"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter by status"
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                <option value="">All statuses</option>
                {statusChoices.map((st) => (
                  <option key={st} value={st}>
                    {st.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
              <select
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as typeof sortOrder)}
                aria-label="Sort records"
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                {activeKind !== 'contact' && <option value="date_asc">Slot date (soonest)</option>}
                {activeKind !== 'contact' && <option value="date_desc">Slot date (latest)</option>}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void downloadExport(activeKind, 'csv')}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                CSV
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void downloadExport(activeKind, 'xlsx')}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
                Excel
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => openCreateModal(activeKind)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                New {kindDisplay(activeKind)}
              </button>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label={`${kindDisplay(activeKind)} table`}>
            <table className="w-full min-w-[820px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5">Ref</th>
                  <th className="px-4 py-2.5">Visitor / Company</th>
                  {activeKind === 'contact' ? (
                    <th className="px-4 py-2.5">Subject &amp; Message</th>
                  ) : (
                    <th className="px-4 py-2.5">Scheduled Slot</th>
                  )}
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Created</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                      No {kindDisplay(activeKind).toLowerCase()} records match your current filter.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => (
                    <tr key={row.id} className="hover:bg-muted/20">
                      <td className="px-4 py-3 font-mono text-[11px] font-semibold text-[#006B5C] whitespace-nowrap">
                        {row.reference_code ?? row.id.slice(0, 8)}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-foreground">
                          {row.name}
                          {row.company ? <span className="font-normal text-muted-foreground"> · {row.company}</span> : null}
                        </p>
                        <p className="font-mono text-[11px] text-muted-foreground">{row.email}</p>
                        {row.phone_e164 && <p className="font-mono text-[11px] text-muted-foreground">{row.phone_e164}</p>}
                      </td>
                      {activeKind === 'contact' ? (
                        <td className="max-w-xs px-4 py-3">
                          {row.subject && <p className="font-semibold text-foreground truncate">{row.subject}</p>}
                          <p className="line-clamp-2 text-muted-foreground">{row.message || '—'}</p>
                        </td>
                      ) : (
                        <td className="px-4 py-3 whitespace-nowrap">
                          {row.booking_date ? (
                            <>
                              <p className="font-semibold text-foreground">{row.booking_date}</p>
                              <p className="text-[11px] text-muted-foreground">
                                {row.slot_start ? formatTime12h(row.slot_start) : '—'}
                                {row.slot_end ? ` – ${formatTime12h(row.slot_end)}` : ''}
                                {` · ${row.timezone}`}
                              </p>
                            </>
                          ) : (
                            <span className="text-muted-foreground">{row.preferred_slot_note ?? 'Legacy request'}</span>
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <StatusPill status={row.status} />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                        {formatDateTime(row.created_at)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <select
                            disabled={isBusy}
                            aria-label={`Change status for ${row.name}`}
                            value={row.status}
                            onChange={(e) => void quickUpdateStatus(row, e.target.value)}
                            className="rounded border border-border bg-background px-1.5 py-1 text-[11px]"
                          >
                            {Array.from(new Set([...statusChoices, row.status])).map((st) => (
                              <option key={st} value={st}>
                                {st.replaceAll('_', ' ')}
                              </option>
                            ))}
                          </select>
                          {activeKind !== 'contact' && row.status !== 'confirmed' && row.status !== 'completed' && row.status !== 'cancelled' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              title="Confirm booking"
                              onClick={() => void quickUpdateStatus(row, 'confirmed')}
                              className="inline-flex items-center gap-0.5 rounded border border-[#006B5C]/40 bg-[#E6F4EE] px-2 py-1 text-[11px] font-semibold text-[#00473D] hover:bg-[#D5EEE3]"
                            >
                              <Check className="h-3 w-3" aria-hidden="true" />
                              Confirm
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label={`Edit ${row.name}`}
                            onClick={() => openEditModal(row)}
                            className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[11px] font-semibold hover:bg-muted"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            {activeKind === 'contact' ? 'View/Edit' : 'Edit/Reschedule'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label={`Delete ${row.name}`}
                            onClick={() => setDeleteTarget(row)}
                            className="rounded border border-border bg-card p-1 text-[#BA1A1A] hover:bg-muted"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Schedules & Availability Editor */}
      {subTab === 'schedules' && !initialLoading && (
        <div className="space-y-5">
          {scheduleWarnings.length > 0 && (
            <div role="alert" className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-950 dark:text-amber-200">
              <p className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                Conflicts detected with existing active bookings ({scheduleWarnings.length})
              </p>
              <ul className="list-disc pl-5 space-y-0.5">
                {scheduleWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Core rules */}
          <div className="rounded-xl border border-border bg-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold">Booking Parameters &amp; Enabled Types</h3>
                <p className="text-xs text-muted-foreground">Changes take effect immediately on <code className="font-mono">/book-demo</code> and Admin conflict validation.</p>
              </div>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void saveScheduleConfig()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
              >
                {busyKey === 'sched:save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                Save Schedule{scheduleDirty ? ' *' : ''}
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="text-xs font-semibold">
                Schedule Timezone
                <select
                  value={schedule.timezone}
                  onChange={(e) => { setScheduleDirty(true); setSchedule({ ...schedule, timezone: e.target.value }); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                >
                  <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                  <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                  <option value="Europe/London">Europe/London (GMT/BST)</option>
                  <option value="America/New_York">America/New_York (ET)</option>
                  <option value="UTC">UTC</option>
                </select>
              </label>
              <label className="text-xs font-semibold">
                Slot Duration (minutes)
                <input
                  type="number"
                  min={10}
                  max={240}
                  value={schedule.slotDurationMinutes}
                  onChange={(e) => { setScheduleDirty(true); setSchedule({ ...schedule, slotDurationMinutes: Number(e.target.value) || 30 }); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                />
              </label>
              <label className="text-xs font-semibold">
                Buffer Between Slots (minutes)
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={schedule.bufferMinutes}
                  onChange={(e) => { setScheduleDirty(true); setSchedule({ ...schedule, bufferMinutes: Number(e.target.value) || 0 }); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                />
              </label>
              <label className="text-xs font-semibold">
                Max Bookings Per Slot (Capacity)
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={schedule.capacityPerSlot}
                  onChange={(e) => { setScheduleDirty(true); setSchedule({ ...schedule, capacityPerSlot: Math.max(1, Number(e.target.value) || 1) }); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                />
              </label>
              <label className="text-xs font-semibold">
                Minimum Notice (minutes)
                <input
                  type="number"
                  min={0}
                  max={10080}
                  value={schedule.minNoticeMinutes}
                  onChange={(e) => { setScheduleDirty(true); setSchedule({ ...schedule, minNoticeMinutes: Math.max(0, Number(e.target.value) || 0) }); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                />
              </label>
              <label className="text-xs font-semibold">
                Max Advance Window (days)
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={schedule.maxAdvanceDays}
                  onChange={(e) => { setScheduleDirty(true); setSchedule({ ...schedule, maxAdvanceDays: Math.max(1, Number(e.target.value) || 45) }); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                />
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 border-t border-border pt-3">
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <span className="font-semibold text-muted-foreground">Enabled booking types:</span>
                {(['book_demo', 'meeting', 'appointment'] as const).map((k) => (
                  <label key={k} className="inline-flex items-center gap-1.5 font-semibold">
                    <input
                      type="checkbox"
                      checked={schedule.enabledKinds[k]}
                      onChange={(e) => {
                        setScheduleDirty(true);
                        setSchedule({
                          ...schedule,
                          enabledKinds: { ...schedule.enabledKinds, [k]: e.target.checked },
                        });
                      }}
                      className="h-3.5 w-3.5 accent-[#006B5C]"
                    />
                    {kindDisplay(k)}
                  </label>
                ))}
              </div>
              <label className="text-xs font-semibold">
                Ops Notification Email
                <input
                  type="email"
                  value={schedule.defaultNotificationEmail}
                  onChange={(e) => { setScheduleDirty(true); setSchedule({ ...schedule, defaultNotificationEmail: e.target.value }); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                />
              </label>
            </div>
          </div>

          {/* Working Days & Multiple Windows */}
          <div className="rounded-xl border border-border bg-card p-5 space-y-3">
            <h3 className="text-sm font-bold">Working Days &amp; Time Windows (Mon–Sun)</h3>
            <div className="divide-y divide-border">
              {WEEKDAY_LABELS.map(({ key, label }) => {
                const day = schedule.workingDays[key] ?? { enabled: false, windows: [] };
                return (
                  <div key={key} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
                    <label className="flex w-36 shrink-0 items-center gap-2 text-xs font-bold">
                      <input
                        type="checkbox"
                        checked={day.enabled}
                        onChange={(e) =>
                          updateWorkingDay(key, {
                            enabled: e.target.checked,
                            windows: e.target.checked && day.windows.length === 0
                              ? [{ start: '10:00', end: '18:00' }]
                              : day.windows,
                          })
                        }
                        className="h-4 w-4 accent-[#006B5C]"
                      />
                      {label}
                    </label>
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      {!day.enabled ? (
                        <span className="text-xs text-muted-foreground">Closed / Non-working</span>
                      ) : (
                        <>
                          {day.windows.map((win, idx) => (
                            <div key={idx} className="flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-xs">
                              <input
                                type="time"
                                value={win.start}
                                aria-label={`${label} window ${idx + 1} start`}
                                onChange={(e) => {
                                  const next = day.windows.map((w, i) => (i === idx ? { ...w, start: e.target.value } : w));
                                  updateWorkingDay(key, { windows: next });
                                }}
                                className="bg-transparent text-xs"
                              />
                              <span className="text-muted-foreground">–</span>
                              <input
                                type="time"
                                value={win.end}
                                aria-label={`${label} window ${idx + 1} end`}
                                onChange={(e) => {
                                  const next = day.windows.map((w, i) => (i === idx ? { ...w, end: e.target.value } : w));
                                  updateWorkingDay(key, { windows: next });
                                }}
                                className="bg-transparent text-xs"
                              />
                              <button
                                type="button"
                                aria-label={`Remove ${label} window ${idx + 1}`}
                                onClick={() => updateWorkingDay(key, { windows: day.windows.filter((_, i) => i !== idx) })}
                                className="ml-1 text-muted-foreground hover:text-[#BA1A1A]"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              updateWorkingDay(key, {
                                windows: [...day.windows, { start: '14:00', end: '18:00' }],
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[#006B5C]/50 px-2.5 py-1 text-xs font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/50"
                          >
                            <Plus className="h-3 w-3" aria-hidden="true" />
                            Add window
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Holidays, Blocked Slots & Special Schedules */}
          <div className="grid gap-5 lg:grid-cols-3">
            {/* Holidays */}
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h3 className="text-sm font-bold">Holidays &amp; Date Ranges</h3>
              <div className="space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <input type="date" aria-label="Holiday start date" value={holStart} onChange={(e) => setHolStart(e.target.value)} className="rounded border border-border bg-background px-2 py-1.5" />
                  <input type="date" aria-label="Holiday end date" value={holEnd} onChange={(e) => setHolEnd(e.target.value)} className="rounded border border-border bg-background px-2 py-1.5" />
                </div>
                <div className="flex gap-2">
                  <input placeholder="Label (e.g. Republic Day)" value={holLabel} onChange={(e) => setHolLabel(e.target.value)} className="flex-1 rounded border border-border bg-background px-2 py-1.5" />
                  <button type="button" onClick={addHolidayRule} className="rounded bg-[#006B5C] px-3 py-1.5 font-semibold text-white">Add</button>
                </div>
              </div>
              <ul className="divide-y divide-border text-xs">
                {schedule.holidays.length === 0 ? <li className="py-2 text-muted-foreground">No holidays configured.</li> : schedule.holidays.map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-2 py-2">
                    <div>
                      <p className="font-semibold">{h.label}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">
                        {h.startDate === h.endDate ? h.startDate : `${h.startDate} → ${h.endDate}`}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove holiday ${h.label}`}
                      onClick={() => { setScheduleDirty(true); setSchedule({ ...schedule, holidays: schedule.holidays.filter((x) => x.id !== h.id) }); }}
                      className="text-[#BA1A1A] hover:opacity-80"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            {/* Blocked Slots */}
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h3 className="text-sm font-bold">Blocked Time Slots</h3>
              <div className="space-y-2 text-xs">
                <input type="date" aria-label="Blocked slot date" value={blkDate} onChange={(e) => setBlkDate(e.target.value)} className="w-full rounded border border-border bg-background px-2 py-1.5" />
                <div className="grid grid-cols-2 gap-2">
                  <input type="time" aria-label="Blocked slot start" value={blkStart} onChange={(e) => setBlkStart(e.target.value)} className="rounded border border-border bg-background px-2 py-1.5" />
                  <input type="time" aria-label="Blocked slot end" value={blkEnd} onChange={(e) => setBlkEnd(e.target.value)} className="rounded border border-border bg-background px-2 py-1.5" />
                </div>
                <div className="flex gap-2">
                  <input placeholder="Reason (e.g. Internal review)" value={blkLabel} onChange={(e) => setBlkLabel(e.target.value)} className="flex-1 rounded border border-border bg-background px-2 py-1.5" />
                  <button type="button" onClick={addBlockedSlotRule} className="rounded bg-[#006B5C] px-3 py-1.5 font-semibold text-white">Add</button>
                </div>
              </div>
              <ul className="divide-y divide-border text-xs">
                {schedule.blockedSlots.length === 0 ? <li className="py-2 text-muted-foreground">No blocked slots configured.</li> : schedule.blockedSlots.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-2 py-2">
                    <div>
                      <p className="font-semibold">{b.label}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">{b.date} · {b.start}–{b.end}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove blocked slot ${b.label}`}
                      onClick={() => { setScheduleDirty(true); setSchedule({ ...schedule, blockedSlots: schedule.blockedSlots.filter((x) => x.id !== b.id) }); }}
                      className="text-[#BA1A1A] hover:opacity-80"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            {/* Special Schedules */}
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h3 className="text-sm font-bold">Special Date Overrides</h3>
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <input type="date" aria-label="Special schedule date" value={specDate} onChange={(e) => setSpecDate(e.target.value)} className="flex-1 rounded border border-border bg-background px-2 py-1.5" />
                  <label className="inline-flex items-center gap-1 font-semibold">
                    <input type="checkbox" checked={specEnabled} onChange={(e) => setSpecEnabled(e.target.checked)} className="accent-[#006B5C]" />
                    Open
                  </label>
                </div>
                {specEnabled && (
                  <div className="grid grid-cols-2 gap-2">
                    <input type="time" value={specStart} onChange={(e) => setSpecStart(e.target.value)} className="rounded border border-border bg-background px-2 py-1.5" />
                    <input type="time" value={specEnd} onChange={(e) => setSpecEnd(e.target.value)} className="rounded border border-border bg-background px-2 py-1.5" />
                  </div>
                )}
                <div className="flex gap-2">
                  <input placeholder="Note (e.g. Extended Saturday)" value={specNote} onChange={(e) => setSpecNote(e.target.value)} className="flex-1 rounded border border-border bg-background px-2 py-1.5" />
                  <button type="button" onClick={addSpecialScheduleRule} className="rounded bg-[#006B5C] px-3 py-1.5 font-semibold text-white">Add</button>
                </div>
              </div>
              <ul className="divide-y divide-border text-xs">
                {schedule.specialSchedules.length === 0 ? <li className="py-2 text-muted-foreground">No date overrides configured.</li> : schedule.specialSchedules.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-2 py-2">
                    <div>
                      <p className="font-semibold">{s.date} · {s.enabled ? 'Custom hours' : 'Closed'}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {s.enabled && s.windows[0] ? `${s.windows[0].start}–${s.windows[0].end} · ` : ''}
                        {s.note}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove override ${s.date}`}
                      onClick={() => { setScheduleDirty(true); setSchedule({ ...schedule, specialSchedules: schedule.specialSchedules.filter((x) => x.id !== s.id) }); }}
                      className="text-[#BA1A1A] hover:opacity-80"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit / Reschedule Popup Modal */}
      <AdminModal
        open={modalMode !== null}
        onClose={() => { setModalMode(null); setEditingRow(null); setFormDirty(false); }}
        title={
          modalMode === 'create'
            ? `New ${kindDisplay(formKind)}`
            : `Edit ${kindDisplay(formKind)}${editingRow?.reference_code ? ` · ${editingRow.reference_code}` : ''}`
        }
        subtitle={
          formKind === 'contact'
            ? 'Manage contact enquiry details, status, and internal follow-up notes.'
            : 'Update details, confirm/cancel status, or reschedule with automatic double-booking checks.'
        }
        size="lg"
        busy={isBusy}
        isDirty={formDirty}
        footer={
          <>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => { setModalMode(null); setEditingRow(null); setFormDirty(false); }}
              className="rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="support-inquiry-modal-form"
              disabled={isBusy}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
            >
              {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {modalMode === 'create' ? `Create ${kindDisplay(formKind)}` : 'Save Changes'}
            </button>
          </>
        }
      >
        <form id="support-inquiry-modal-form" onSubmit={(e) => void saveModalForm(e)} className="space-y-4">
          {formError && (
            <div role="alert" className="rounded-lg border border-[#BA1A1A]/30 bg-[#FFEDEA] p-3 text-xs font-medium text-[#5D1807]">
              {formError}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold">
              Record Type
              <select
                value={formKind}
                onChange={(e) => {
                  const k = e.target.value as InquiryKind;
                  setFormDirty(true);
                  setFormKind(k);
                  setFormStatus(k === 'contact' ? 'new' : 'scheduled');
                }}
                className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
              >
                <option value="contact">Contact Enquiry</option>
                <option value="book_demo">Demo Booking</option>
                <option value="meeting">Meeting</option>
                <option value="appointment">Appointment</option>
              </select>
            </label>
            <label className="text-xs font-semibold">
              Status
              <select
                value={formStatus}
                onChange={(e) => { setFormDirty(true); setFormStatus(e.target.value); }}
                className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
              >
                {Array.from(new Set([...modalStatusChoices, formStatus])).map((st) => (
                  <option key={st} value={st}>
                    {st.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold">
              Full Name *
              <input
                required
                minLength={2}
                value={formName}
                onChange={(e) => { setFormDirty(true); setFormName(e.target.value); }}
                className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
              />
            </label>
            <label className="text-xs font-semibold">
              Email *
              <input
                required
                type="email"
                value={formEmail}
                onChange={(e) => { setFormDirty(true); setFormEmail(e.target.value); }}
                className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
              />
            </label>
            <label className="text-xs font-semibold">
              Phone / WhatsApp
              <input
                value={formPhone}
                onChange={(e) => { setFormDirty(true); setFormPhone(e.target.value); }}
                placeholder="+91 98000 00000"
                className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
              />
            </label>
            <label className="text-xs font-semibold">
              Company
              <input
                value={formCompany}
                onChange={(e) => { setFormDirty(true); setFormCompany(e.target.value); }}
                className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
              />
            </label>
          </div>

          <label className="block text-xs font-semibold">
            Subject / Title
            <input
              value={formSubject}
              onChange={(e) => { setFormDirty(true); setFormSubject(e.target.value); }}
              className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
            />
          </label>

          {formKind !== 'contact' && (
            <div className="space-y-3 rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE]/30 p-3.5">
              <p className="text-xs font-bold text-[#00473D]">Schedule &amp; Reschedule</p>
              <div className="grid gap-3 sm:grid-cols-4">
                <label className="text-xs font-semibold sm:col-span-2">
                  Date *
                  <input
                    required
                    type="date"
                    value={formDate}
                    onChange={(e) => { setFormDirty(true); setFormDate(e.target.value); }}
                    className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
                  />
                </label>
                <label className="text-xs font-semibold">
                  Start *
                  <input
                    required
                    type="time"
                    value={formStart}
                    onChange={(e) => {
                      const nextStart = e.target.value;
                      setFormDirty(true);
                      setFormStart(nextStart);
                      if (/^\d{2}:\d{2}$/.test(nextStart)) {
                        setFormEnd(fromMinutes(toMinutes(nextStart) + schedule.slotDurationMinutes));
                      }
                    }}
                    className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
                  />
                </label>
                <label className="text-xs font-semibold">
                  End *
                  <input
                    required
                    type="time"
                    value={formEnd}
                    onChange={(e) => { setFormDirty(true); setFormEnd(e.target.value); }}
                    className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold">
                  Timezone
                  <select
                    value={formTimezone}
                    onChange={(e) => { setFormDirty(true); setFormTimezone(e.target.value); }}
                    className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
                  >
                    <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                    <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                    <option value="Europe/London">Europe/London (GMT/BST)</option>
                    <option value="America/New_York">America/New_York (ET)</option>
                    <option value="UTC">UTC</option>
                  </select>
                </label>
                <label className="text-xs font-semibold">
                  Team Size
                  <input
                    value={formTeamSize}
                    onChange={(e) => { setFormDirty(true); setFormTeamSize(e.target.value); }}
                    placeholder="e.g. 6-20"
                    className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-normal"
                  />
                </label>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={formOverrideConflict}
                  onChange={(e) => setFormOverrideConflict(e.target.checked)}
                  className="accent-[#006B5C]"
                />
                Override slot capacity conflict (Super Admin emergency override)
              </label>
            </div>
          )}

          <label className="block text-xs font-semibold">
            {formKind === 'contact' ? 'Visitor Message' : 'Agenda / Focus Notes'}
            <textarea
              rows={3}
              value={formMessage}
              onChange={(e) => { setFormDirty(true); setFormMessage(e.target.value); }}
              className="mt-1 w-full rounded-lg border border-border bg-background p-2.5 text-xs font-normal"
            />
          </label>

          <label className="block text-xs font-semibold">
            Internal Admin Notes (private)
            <textarea
              rows={2}
              value={formNotes}
              onChange={(e) => { setFormDirty(true); setFormNotes(e.target.value); }}
              placeholder="Internal follow-up status, assigned owner, call summary..."
              className="mt-1 w-full rounded-lg border border-border bg-background p-2.5 text-xs font-normal"
            />
          </label>
        </form>
      </AdminModal>

      {/* Delete Confirmation Popup Modal */}
      <AdminModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={`Delete ${deleteTarget ? kindDisplay(deleteTarget.kind) : 'Record'}`}
        subtitle="This action permanently deletes the record from the database."
        size="sm"
        role="alertdialog"
        tone="danger"
        busy={isBusy}
        footer={
          <>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setDeleteTarget(null)}
              className="rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void confirmDelete()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#BA1A1A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#9B1515] disabled:opacity-60"
            >
              {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Confirm Delete
            </button>
          </>
        }
      >
        {deleteTarget && (
          <p className="text-xs leading-5 text-foreground">
            Are you sure you want to permanently remove{' '}
            <strong className="font-mono text-[#BA1A1A]">{deleteTarget.reference_code ?? deleteTarget.id.slice(0, 8)}</strong>{' '}
            for <strong>{deleteTarget.name}</strong> ({deleteTarget.email})?
          </p>
        )}
      </AdminModal>
    </div>
  );
}
