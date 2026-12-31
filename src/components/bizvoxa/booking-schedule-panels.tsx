'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarCheck2,
  CalendarDays,
  CheckCircle2,
  Clock,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  Unlink,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  AdminModal,
  ConfirmActionBar,
  readApiJson,
} from '@/components/bizvoxa/super-admin/admin-ui';

export interface StaffRow {
  id: string;
  display_name: string;
  role_title?: string | null;
  email?: string | null;
  phone_e164?: string | null;
  is_active: boolean;
}

export interface ScheduleRuleRow {
  id: string;
  weekday: number;
  start_hhmm: string;
  end_hhmm: string;
  slot_interval_minutes: number;
}

export interface HolidayRow {
  id: string;
  blocked_range: string;
  reason: string | null;
  resource_id?: string | null;
  staff_id?: string | null;
}

export interface GoogleCalendarStatus {
  oauthConfigured: boolean;
  connected: boolean;
  status: 'not_configured' | 'disconnected' | 'connected' | 'needs_reauth';
  email: string | null;
  calendarId: string;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface HolidayConflictWarning {
  id: string;
  customer_name: string;
  starts_at: string;
  status: string;
}

export interface ActionPopupState {
  phase: 'processing' | 'success' | 'error';
  title: string;
  message: string;
  details?: string[];
}

export function BookingActionPopup({
  state,
  onClose,
}: {
  state: ActionPopupState | null;
  onClose: () => void;
}) {
  if (!state) return null;
  const isProcessing = state.phase === 'processing';
  const isSuccess = state.phase === 'success';
  return (
    <AdminModal
      open
      onClose={isProcessing ? () => undefined : onClose}
      title={state.title}
      subtitle={isProcessing ? 'Please wait while we complete this request.' : isSuccess ? 'Action completed successfully.' : 'Please review the error details below.'}
      size="sm"
      busy={isProcessing}
    >
      <div className="space-y-4" role={state.phase === 'error' ? 'alert' : 'status'} aria-live="polite">
        <div
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
            isProcessing
              ? 'border-[#006B5C]/25 bg-[#E6F4EE]/50 text-[#00382E]'
              : isSuccess
                ? 'border-[#006B5C]/30 bg-[#E6F4EE] text-[#00382E]'
                : 'border-[#F5B5A8] bg-[#FFEDE9] text-[#5D1807]'
          }`}
        >
          {isProcessing ? (
            <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-[#006B5C]" aria-hidden="true" />
          ) : isSuccess ? (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#006B5C]" aria-hidden="true" />
          ) : (
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#BA1A1A]" aria-hidden="true" />
          )}
          <div className="min-w-0 space-y-1.5">
            <p className="font-semibold leading-snug">{state.message}</p>
            {state.details && state.details.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                {state.details.map((d) => (
                  <span key={d} className="rounded bg-white/85 px-2 py-0.5 font-mono text-[#101828]">
                    {d}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        {!isProcessing && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B]"
            >
              {isSuccess ? 'Done' : 'Close'}
            </button>
          </div>
        )}
      </div>
    </AdminModal>
  );
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// Display order Mon -> Sun
const MON_TO_SUN = [1, 2, 3, 4, 5, 6, 0];

function formatHolidayRange(rangeStr: string, tz = 'Asia/Kolkata'): string {
  const m = String(rangeStr ?? '').match(/^[\[(]"?([^",]+)"?,\s*"?([^"\])]+)"?[\])]$/);
  if (!m) return rangeStr;
  const s = new Date(m[1]);
  const e = new Date(m[2]);
  if (!Number.isFinite(s.getTime()) || !Number.isFinite(e.getTime())) return rangeStr;
  const sDate = s.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: tz });
  const eAdj = new Date(e.getTime() - 1000);
  const eDate = eAdj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: tz });
  const sTime = s.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: tz });
  const eTime = e.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: tz });
  const isFullDay = sTime.startsWith('12:00 am') && (eTime.startsWith('11:59 pm') || eTime.startsWith('12:00 am'));
  if (sDate === eDate) {
    return isFullDay ? sDate : `${sDate} (${sTime} – ${eTime})`;
  }
  return isFullDay ? `${sDate} → ${eDate}` : `${sDate} ${sTime} → ${eDate} ${eTime}`;
}

export function GoogleCalendarCard({
  status,
  isBusy,
  busyKey,
  runAction,
  onReload,
}: {
  status: GoogleCalendarStatus | null;
  isBusy: boolean;
  busyKey: string | null;
  runAction: <T>(key: string, msg: string, fn: () => Promise<T>, okMsg?: string) => Promise<T | null>;
  onReload: () => Promise<void>;
}) {
  const badge =
    status?.status === 'connected'
      ? { text: 'Connected', cls: 'bg-[#E6F4EE] text-[#00473D]' }
      : status?.status === 'needs_reauth'
        ? { text: 'Needs Reconnect', cls: 'bg-[#FEF3C7] text-[#78350F]' }
        : status?.status === 'not_configured'
          ? { text: 'OAuth Env Not Set', cls: 'bg-muted text-muted-foreground' }
          : { text: 'Disconnected', cls: 'bg-muted text-muted-foreground' };

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CalendarCheck2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Google Calendar Sync</h2>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badge.cls}`}>{badge.text}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Blocks slots overlapping existing Google Calendar events and auto-creates, updates, or deletes events for confirmed, rescheduled, and cancelled bookings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {status?.connected ? (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void runAction(
                    'gcal:sync',
                    'Syncing upcoming confirmed bookings to Google Calendar...',
                    async () => {
                      const res = await fetch('/api/v1/booking-calendar', { method: 'POST' });
                      await readApiJson(res, 'Google Calendar sync failed');
                      await onReload();
                    },
                    'Google Calendar sync completed.'
                  )
                }
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-muted disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'gcal:sync' ? 'animate-spin' : ''}`} aria-hidden="true" />
                Sync Now
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void runAction(
                    'gcal:disconnect',
                    'Disconnecting Google Calendar...',
                    async () => {
                      const res = await fetch('/api/v1/booking-calendar', { method: 'DELETE' });
                      await readApiJson(res, 'Could not disconnect Google Calendar');
                      await onReload();
                    },
                    'Google Calendar disconnected.'
                  )
                }
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#BA1A1A]/40 px-3 text-xs font-semibold text-[#BA1A1A] hover:bg-[#FFEDE9] disabled:opacity-60"
              >
                <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                Disconnect
              </button>
            </>
          ) : (
            <a
              href="/api/integrations/google-calendar/connect"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#006B5C] px-3.5 text-xs font-semibold text-white hover:bg-[#00584B]"
            >
              Connect Google Calendar
            </a>
          )}
        </div>
      </div>

      {status?.email && (
        <p className="mt-2.5 text-xs text-foreground">
          Connected account: <strong className="font-mono">{status.email}</strong>
          {status.lastSyncedAt && (
            <span className="ml-2 text-muted-foreground">
              · Last synced: {new Date(status.lastSyncedAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Kolkata' })} IST
            </span>
          )}
        </p>
      )}

      {status?.status === 'not_configured' && (
        <p className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
          Live Google OAuth requires <code className="font-mono">GOOGLE_CLIENT_ID</code> and <code className="font-mono">GOOGLE_CLIENT_SECRET</code> in server environment variables (redirect URI:{' '}
          <code className="font-mono">/api/integrations/google-calendar/callback</code>). Until configured, bookings remain protected by BizVoxa&apos;s internal working hours, holidays &amp; GiST double-booking guard.
        </p>
      )}

      {status?.lastError && (
        <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#FFEDE9] px-3 py-2 text-xs font-medium text-[#5D1807]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Sync error: {status.lastError}
        </p>
      )}
    </section>
  );
}

export function StaffManagementCard({
  staff,
  isBusy,
  busyKey,
  runAction,
  onReload,
}: {
  staff: StaffRow[];
  isBusy: boolean;
  busyKey: string | null;
  runAction: <T>(key: string, msg: string, fn: () => Promise<T>, okMsg?: string) => Promise<T | null>;
  onReload: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  const [editStaff, setEditStaff] = useState<StaffRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<StaffRow | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'staff:create',
      `Adding staff member "${name}"...`,
      async () => {
        const res = await fetch('/api/v1/staff', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ displayName: name, roleTitle, email, phone }),
        });
        await readApiJson(res, 'Could not add staff member');
        await onReload();
        return true;
      },
      `Staff member "${name}" added.`
    );
    if (ok) {
      setName('');
      setRoleTitle('');
      setEmail('');
      setPhone('');
    }
  }

  function openEdit(s: StaffRow) {
    setEditStaff(s);
    setEditName(s.display_name);
    setEditRole(s.role_title ?? '');
    setEditEmail(s.email ?? '');
    setEditPhone(s.phone_e164 ?? '');
    setEditActive(s.is_active !== false);
  }

  async function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editStaff) return;
    const ok = await runAction(
      `staff:edit:${editStaff.id}`,
      `Updating "${editName}"...`,
      async () => {
        const res = await fetch(`/api/v1/staff/${editStaff.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            displayName: editName,
            roleTitle: editRole,
            email: editEmail,
            phone: editPhone,
            isActive: editActive,
          }),
        });
        await readApiJson(res, 'Could not update staff member');
        await onReload();
        return true;
      },
      `Updated "${editName}".`
    );
    if (ok) setEditStaff(null);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    const ok = await runAction(
      `staff:del:${deleteTarget.id}`,
      `Removing "${deleteTarget.display_name}"...`,
      async () => {
        const res = await fetch(`/api/v1/staff/${deleteTarget.id}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not remove staff member');
        await onReload();
        return true;
      },
      `"${deleteTarget.display_name}" removed.`
    );
    if (ok) setDeleteTarget(null);
  }

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="flex items-center gap-2">
        <Users className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
        <h2 className="text-base font-semibold text-foreground">Staff Members ({staff.length})</h2>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Each staff member is protected by PostgreSQL double-booking exclusion so two overlapping bookings cannot assign the same person.
      </p>

      <form onSubmit={(e) => void handleCreate(e)} className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="text-xs font-medium text-foreground">
          Full Name *
          <input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Dr. Ayesha Khan" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-medium text-foreground">
          Role / Title
          <input value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} placeholder="e.g. Consultant" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-medium text-foreground">
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="staff@company.com" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-medium text-foreground">
          Phone
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 9876543210" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm" />
        </label>
        <button type="submit" disabled={isBusy} className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60">
          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
          {busyKey === 'staff:create' ? 'Adding...' : 'Add Staff Member'}
        </button>
      </form>

      {deleteTarget && (
        <div className="mt-3">
          <ConfirmActionBar
            title={`Remove staff "${deleteTarget.display_name}"?`}
            description="Existing bookings retain their history; future slots will not list this person."
            confirmLabel="Remove"
            busy={busyKey === `staff:del:${deleteTarget.id}`}
            onConfirm={() => void handleDelete()}
            onCancel={() => setDeleteTarget(null)}
          />
        </div>
      )}

      <ul className="mt-3 divide-y divide-border text-sm">
        {staff.length === 0 ? (
          <li className="py-2 text-xs text-muted-foreground">No staff members added yet. Add consultants, doctors, or hosts above.</li>
        ) : (
          staff.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  {s.display_name}
                  {s.role_title && <span className="ml-1.5 text-xs font-normal text-muted-foreground">· {s.role_title}</span>}
                  {!s.is_active && <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Inactive</span>}
                </p>
                {(s.email || s.phone_e164) && (
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {[s.email, s.phone_e164].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button type="button" aria-label={`Edit staff ${s.display_name}`} onClick={() => openEdit(s)} className="rounded border border-border p-1.5 hover:bg-muted">
                  <Pencil className="h-3 w-3" aria-hidden="true" />
                </button>
                <button type="button" aria-label={`Delete staff ${s.display_name}`} onClick={() => setDeleteTarget(s)} className="rounded border border-border p-1.5 text-[#BA1A1A] hover:bg-muted">
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </li>
          ))
        )}
      </ul>

      <AdminModal open={Boolean(editStaff)} onClose={() => setEditStaff(null)} title={`Edit Staff: ${editStaff?.display_name ?? ''}`} size="md" busy={Boolean(editStaff && busyKey === `staff:edit:${editStaff.id}`)}>
        <form onSubmit={(e) => void handleUpdate(e)} className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium sm:col-span-2">
            Full Name
            <input required value={editName} onChange={(e) => setEditName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Role / Title
            <input value={editRole} onChange={(e) => setEditRole(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium">
            Email
            <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium">
            Phone
            <input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="flex items-center gap-2 text-xs font-medium sm:col-span-2">
            <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />
            Active &amp; assignable to bookings
          </label>
          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEditStaff(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Changes</button>
          </div>
        </form>
      </AdminModal>
    </section>
  );
}

export function WorkingHoursAndHolidaysGrid({
  rules,
  holidays,
  resources,
  staff,
  timeZone,
  isBusy,
  runAction,
  onReload,
}: {
  rules: ScheduleRuleRow[];
  holidays: HolidayRow[];
  resources: Array<{ id: string; name: string }>;
  staff: Array<{ id: string; display_name: string }>;
  timeZone: string;
  isBusy: boolean;
  runAction: <T>(key: string, msg: string, fn: () => Promise<T>, okMsg?: string) => Promise<T | null>;
  onReload: () => Promise<void>;
}) {
  const [ruleWeekday, setRuleWeekday] = useState('1');
  const [ruleStart, setRuleStart] = useState('10:00');
  const [ruleEnd, setRuleEnd] = useState('18:00');
  const [ruleInterval, setRuleInterval] = useState('30');

  const [blockMode, setBlockMode] = useState<'single' | 'range' | 'slot'>('single');
  const [holidayStart, setHolidayStart] = useState('');
  const [holidayEnd, setHolidayEnd] = useState('');
  const [slotStartHhmm, setSlotStartHhmm] = useState('13:00');
  const [slotEndHhmm, setSlotEndHhmm] = useState('14:00');
  const [holidayReason, setHolidayReason] = useState('Holiday / Unavailable');
  const [holidayResourceId, setHolidayResourceId] = useState('');
  const [holidayStaffId, setHolidayStaffId] = useState('');
  const [conflicts, setConflicts] = useState<HolidayConflictWarning[]>([]);

  const rulesByDay = new Map<number, ScheduleRuleRow[]>();
  for (const r of rules) {
    const list = rulesByDay.get(r.weekday) ?? [];
    list.push(r);
    rulesByDay.set(r.weekday, list);
  }

  async function handleToggleDay(weekday: number, working: boolean) {
    await runAction(
      `day:${weekday}`,
      `${working ? 'Enabling' : 'Marking off'} ${WEEKDAYS[weekday]}...`,
      async () => {
        const res = await fetch('/api/v1/booking-schedules', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'weekday_toggle', weekday, working, startHhmm: '10:00', endHhmm: '18:00', slotIntervalMinutes: 30 }),
        });
        await readApiJson(res, 'Could not update working day');
        await onReload();
      },
      `${WEEKDAYS[weekday]} marked ${working ? 'working' : 'non-working'}.`
    );
  }

  async function handleAddRule(e: React.FormEvent) {
    e.preventDefault();
    await runAction(
      'rule:add',
      'Saving working hours interval...',
      async () => {
        const res = await fetch('/api/v1/booking-schedules', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind: 'rule',
            weekday: Number(ruleWeekday),
            startHhmm: ruleStart,
            endHhmm: ruleEnd,
            slotIntervalMinutes: Number(ruleInterval),
          }),
        });
        await readApiJson(res, 'Could not save working hours interval');
        await onReload();
      },
      'Working hours interval added.'
    );
  }

  async function handleAddHoliday(e: React.FormEvent) {
    e.preventDefault();
    setConflicts([]);
    const ok = await runAction(
      'holiday:add',
      'Saving holiday / blocked window...',
      async () => {
        const res = await fetch('/api/v1/booking-schedules', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind: 'holiday',
            dateIso: holidayStart,
            endDateIso: blockMode === 'range' ? holidayEnd : '',
            startHhmm: blockMode === 'slot' ? slotStartHhmm : '',
            endHhmm: blockMode === 'slot' ? slotEndHhmm : '',
            reason: holidayReason,
            resourceId: holidayResourceId || null,
            staffId: holidayStaffId || null,
          }),
        });
        const data = (await readApiJson(res, 'Could not save blocked window')) as { conflicts?: HolidayConflictWarning[] };
        if (data.conflicts && data.conflicts.length > 0) setConflicts(data.conflicts);
        await onReload();
        return true;
      },
      'Blocked window saved.'
    );
    if (ok) {
      setHolidayStart('');
      setHolidayEnd('');
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Mon–Sun Multi-Interval Working Hours */}
      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-foreground">Working Days &amp; Hours (Mon–Sun)</h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Toggle days working/off and add multiple intervals per day (e.g. morning 09:00–13:00 &amp; evening 15:00–19:00). Timezone: <code className="font-mono">{timeZone}</code>.
        </p>

        <div className="mt-3 divide-y divide-border rounded-lg border border-border">
          {MON_TO_SUN.map((dayIdx) => {
            const dayRules = rulesByDay.get(dayIdx) ?? [];
            const isWorking = rules.length === 0 ? dayIdx !== 0 : dayRules.length > 0;
            return (
              <div key={dayIdx} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                <label className="flex min-w-[115px] items-center gap-2 font-semibold text-foreground">
                  <input
                    type="checkbox"
                    checked={isWorking}
                    disabled={isBusy}
                    onChange={(e) => void handleToggleDay(dayIdx, e.target.checked)}
                    aria-label={`Mark ${WEEKDAYS[dayIdx]} as working day`}
                  />
                  {WEEKDAYS[dayIdx]}
                </label>
                <div className="flex flex-1 flex-wrap items-center justify-end gap-1.5">
                  {dayRules.length === 0 ? (
                    <span className="text-muted-foreground">
                      {rules.length === 0 && dayIdx !== 0 ? 'Default 10:00–18:00' : 'Closed / Off'}
                    </span>
                  ) : (
                    dayRules.map((r) => (
                      <span key={r.id} className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[11px]">
                        {r.start_hhmm}–{r.end_hhmm} ({r.slot_interval_minutes}m)
                        <button
                          type="button"
                          aria-label={`Delete ${WEEKDAYS[r.weekday]} ${r.start_hhmm}-${r.end_hhmm}`}
                          onClick={() =>
                            void runAction(
                              `rule:del:${r.id}`,
                              'Removing window...',
                              async () => {
                                const res = await fetch(`/api/v1/booking-schedules?kind=rule&id=${r.id}`, { method: 'DELETE' });
                                await readApiJson(res, 'Could not remove interval');
                                await onReload();
                              },
                              'Working hours interval removed.'
                            )
                          }
                          className="text-[#BA1A1A] hover:opacity-70"
                        >
                          <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <form onSubmit={(e) => void handleAddRule(e)} className="mt-3 grid gap-2 sm:grid-cols-4">
          <select aria-label="Working weekday" value={ruleWeekday} onChange={(e) => setRuleWeekday(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
            {MON_TO_SUN.map((idx) => <option key={idx} value={idx}>{WEEKDAYS[idx]}</option>)}
          </select>
          <input type="time" aria-label="Interval start time" value={ruleStart} onChange={(e) => setRuleStart(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
          <input type="time" aria-label="Interval end time" value={ruleEnd} onChange={(e) => setRuleEnd(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
          <input type="number" min={5} max={240} aria-label="Slot step minutes" value={ruleInterval} onChange={(e) => setRuleInterval(e.target.value)} placeholder="step" className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
          <button type="submit" disabled={isBusy} className="sm:col-span-4 rounded-md bg-[#006B5C] px-3 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60">
            Add Working Interval
          </button>
        </form>
      </section>

      {/* Holidays & Blocked Dates (Single / Range / Time Slot + Conflict Warning) */}
      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-foreground">Holidays &amp; Blocked Dates ({holidays.length})</h2>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Holiday block mode">
          {([
            ['single', 'Single Date'],
            ['range', 'Date Range'],
            ['slot', 'Time Slot'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={blockMode === key}
              onClick={() => setBlockMode(key)}
              className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                blockMode === key ? 'bg-[#101828] text-white' : 'border border-border bg-background text-foreground hover:bg-muted'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleAddHoliday(e)} className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="text-[11px] font-medium text-foreground">
            {blockMode === 'range' ? 'Start Date *' : 'Date *'}
            <input required type="date" aria-label="Block start date" value={holidayStart} onChange={(e) => setHolidayStart(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
          </label>
          {blockMode === 'range' && (
            <label className="text-[11px] font-medium text-foreground">
              End Date *
              <input required type="date" aria-label="Block end date" value={holidayEnd} onChange={(e) => setHolidayEnd(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
            </label>
          )}
          {blockMode === 'slot' && (
            <div className="grid grid-cols-2 gap-1.5">
              <label className="text-[11px] font-medium text-foreground">
                From
                <input required type="time" aria-label="Block start time" value={slotStartHhmm} onChange={(e) => setSlotStartHhmm(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs" />
              </label>
              <label className="text-[11px] font-medium text-foreground">
                To
                <input required type="time" aria-label="Block end time" value={slotEndHhmm} onChange={(e) => setSlotEndHhmm(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs" />
              </label>
            </div>
          )}
          <label className="text-[11px] font-medium text-foreground sm:col-span-2">
            Reason
            <input value={holidayReason} onChange={(e) => setHolidayReason(e.target.value)} placeholder="Holiday / Maintenance / Break" aria-label="Holiday reason" className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs" />
          </label>
          <select aria-label="Apply block to resource" value={holidayResourceId} onChange={(e) => setHolidayResourceId(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
            <option value="">All seats / rooms</option>
            {resources.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <select aria-label="Apply block to staff" value={holidayStaffId} onChange={(e) => setHolidayStaffId(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
            <option value="">All staff</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}
          </select>
          <button type="submit" disabled={isBusy} className="sm:col-span-2 rounded-md bg-[#101828] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1D2939] disabled:opacity-60">
            Save Blocked Window
          </button>
        </form>

        {conflicts.length > 0 && (
          <div role="alert" className="mt-3 rounded-lg border border-[#FCD34D] bg-[#FEF3C7] p-3 text-xs text-[#78350F]">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Warning: {conflicts.length} existing active booking(s) overlap this blocked window:
            </p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {conflicts.map((c) => (
                <li key={c.id}>
                  <strong>{c.customer_name}</strong> ({c.status}) — {new Date(c.starts_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone })}
                </li>
              ))}
            </ul>
          </div>
        )}

        <ul className="mt-3 divide-y divide-border text-xs">
          {holidays.length === 0 ? (
            <li className="py-2 text-muted-foreground">No holidays or blocked slots configured.</li>
          ) : (
            holidays.map((h) => {
              const scopeLabel = [
                h.resource_id ? resources.find((r) => r.id === h.resource_id)?.name : null,
                h.staff_id ? staff.find((s) => s.id === h.staff_id)?.display_name : null,
              ].filter(Boolean).join(' · ');
              return (
                <li key={h.id} className="flex items-center justify-between gap-2 py-2">
                  <div>
                    <span className="font-mono font-semibold text-foreground">{formatHolidayRange(h.blocked_range, timeZone)}</span>
                    <span className="ml-1.5 text-muted-foreground">· {h.reason || 'Blocked'}{scopeLabel ? ` [${scopeLabel}]` : ''}</span>
                  </div>
                  <button
                    type="button"
                    aria-label="Remove holiday"
                    onClick={() =>
                      void runAction(
                        `hol:del:${h.id}`,
                        'Removing blocked window...',
                        async () => {
                          const res = await fetch(`/api/v1/booking-schedules?kind=holiday&id=${h.id}`, { method: 'DELETE' });
                          await readApiJson(res, 'Could not remove holiday');
                          await onReload();
                        },
                        'Blocked window removed.'
                      )
                    }
                    className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </section>
    </div>
  );
}

interface RescheduleSlot {
  startsAtIso: string;
  label: string;
  availableResourceIds: string[];
  availableStaffIds: string[];
}

export function BookingRescheduleModal({
  booking,
  tenantSlug,
  resources,
  staff,
  busy,
  onClose,
  onSubmit,
}: {
  booking: {
    id: string;
    service_id?: string;
    service_name?: string;
    customer_name: string;
    starts_at: string;
    resource_id?: string | null;
    staff_id?: string | null;
  } | null;
  tenantSlug: string;
  resources: Array<{ id: string; name: string }>;
  staff: Array<{ id: string; display_name: string }>;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: { startsAtIso: string; resourceId: string | null; staffId: string | null; reason: string }) => Promise<void>;
}) {
  const [dateIso, setDateIso] = useState('');
  const [slots, setSlots] = useState<RescheduleSlot[]>([]);
  const [selectedIso, setSelectedIso] = useState('');
  const [resId, setResId] = useState('');
  const [stfId, setStfId] = useState('');
  const [reason, setReason] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);

  useEffect(() => {
    if (!booking) return;
    setDateIso(new Date(booking.starts_at).toISOString().slice(0, 10));
    setResId(booking.resource_id ?? '');
    setStfId(booking.staff_id ?? '');
    setReason('');
    setSelectedIso('');
  }, [booking]);

  const loadSlots = useCallback(async () => {
    if (!booking?.service_id || !tenantSlug || !dateIso) return;
    setLoadingSlots(true);
    try {
      const qs = new URLSearchParams({
        serviceId: booking.service_id,
        date: dateIso,
        excludeBookingId: booking.id,
      });
      const res = await fetch(`/api/public/book/${encodeURIComponent(tenantSlug)}/availability?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { slots?: RescheduleSlot[] };
        const list = data.slots ?? [];
        setSlots(list);
        setSelectedIso(list[0]?.startsAtIso ?? '');
      }
    } finally {
      setLoadingSlots(false);
    }
  }, [booking?.id, booking?.service_id, tenantSlug, dateIso]);

  useEffect(() => {
    if (booking && dateIso) void loadSlots();
  }, [booking, dateIso, loadSlots]);

  const activeSlot = slots.find((s) => s.startsAtIso === selectedIso);
  const availRes = activeSlot ? resources.filter((r) => activeSlot.availableResourceIds.includes(r.id)) : resources;
  const availStf = activeSlot ? staff.filter((s) => activeSlot.availableStaffIds.includes(s.id)) : staff;

  return (
    <AdminModal
      open={Boolean(booking)}
      onClose={onClose}
      title={`Reschedule: ${booking?.customer_name ?? ''}`}
      subtitle={`Service: ${booking?.service_name ?? 'Booking'}. Old slot & resource release atomically upon update.`}
      size="md"
      busy={busy}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!selectedIso) return;
          void onSubmit({ startsAtIso: selectedIso, resourceId: resId || null, staffId: stfId || null, reason });
        }}
        className="space-y-3"
      >
        <label className="block text-xs font-medium">
          New Date
          <input required type="date" value={dateIso} onChange={(e) => setDateIso(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        </label>
        <div>
          <span className="text-xs font-medium">Available Slots</span>
          {loadingSlots ? (
            <p className="mt-1 text-xs text-muted-foreground">Loading live slots...</p>
          ) : slots.length === 0 ? (
            <p className="mt-1 text-xs text-muted-foreground">No free slots on this date.</p>
          ) : (
            <div className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {slots.map((s) => (
                <button
                  key={s.startsAtIso}
                  type="button"
                  onClick={() => setSelectedIso(s.startsAtIso)}
                  className={`rounded border px-2 py-1.5 text-xs font-semibold ${selectedIso === s.startsAtIso ? 'border-[#006B5C] bg-[#006B5C] text-white' : 'border-border bg-background hover:border-[#006B5C]'}`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium">
            Seat / Room
            <select value={resId} onChange={(e) => setResId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
              <option value="">Unassigned / Any</option>
              {availRes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <label className="text-xs font-medium">
            Staff
            <select value={stfId} onChange={(e) => setStfId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
              <option value="">Unassigned / Any</option>
              {availStf.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}
            </select>
          </label>
        </div>
        <label className="block text-xs font-medium">
          Reason (optional, sent to customer)
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Requested earlier slot" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
          <button type="submit" disabled={busy || !selectedIso} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
            {busy ? 'Rescheduling...' : 'Save New Slot'}
          </button>
        </div>
      </form>
    </AdminModal>
  );
}
