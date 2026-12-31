/**
 * Real-Time Timezone-Safe Booking Availability & Resource/Staff Conflict Engine.
 *
 * Single source of truth for:
 * - Mon–Sun multi-interval working hours (non-working day support once rules exist)
 * - Single-date, date-range, and partial-day time-slot holiday blocks
 * - Exclusive seats/rooms/equipment AND capacity pools
 * - Staff availability + service↔resource/staff assignments
 * - Google Calendar FreeBusy busy intervals
 * - Conflict detection when admins block holidays over existing bookings
 */

import { rangesOverlap } from './engine';

export const ACTIVE_OCCUPYING_STATUSES = [
  'hold',
  'pending_payment',
  'confirmed',
  'checked_in',
] as const;

export interface AvailabilityRuleRow {
  id?: string;
  weekday: number; // 0=Sun .. 6=Sat
  start_hhmm: string;
  end_hhmm: string;
  slot_interval_minutes: number;
  resource_id?: string | null;
  staff_id?: string | null;
}

export interface AvailabilityExceptionRow {
  id?: string;
  blocked_range: string;
  reason?: string | null;
  resource_id?: string | null;
  staff_id?: string | null;
}

export interface ResourceCandidate {
  id: string;
  name: string;
  kind: string;
  capacity: number;
  is_active?: boolean;
}

export interface StaffCandidate {
  id: string;
  display_name: string;
  role_title?: string | null;
  is_active?: boolean;
}

export interface ActiveBookingRow {
  id?: string;
  resource_id: string | null;
  staff_id: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  quantity?: number;
  customer_name?: string;
}

export interface BusyInterval {
  startMs: number;
  endMs: number;
  source?: string;
}

export interface AvailableSlotOption {
  startsAtIso: string;
  endsAtIso: string;
  label: string;
  availableResourceIds: string[];
  availableStaffIds: string[];
}

export function isOccupyingBookingStatus(status: string): boolean {
  return (ACTIVE_OCCUPYING_STATUSES as readonly string[]).includes(status);
}

/** Parses Postgres tstzrange `[start,end)` or `["start","end"]` into epoch ms tuple safely. */
export function parseTstzRange(rangeStr: string): [number, number] | null {
  const m = String(rangeStr ?? '').match(/^[\[(]"?([^",]+)"?,\s*"?([^"\])]+)"?[\])]$/);
  if (!m) return null;
  const start = Date.parse(m[1]);
  const end = Date.parse(m[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return [start, end];
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.min(24 * 60, h * 60 + m));
}

export function formatMinutes12h(totalMins: number): string {
  const wrapped = ((totalMins % 1440) + 1440) % 1440;
  const h24 = Math.floor(wrapped / 60);
  const mins = wrapped % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(mins).padStart(2, '0')} ${ampm}`;
}

/** Computes timezone offset (local - UTC) in ms at a specific UTC instant using IANA tz. */
export function getTimezoneOffsetMs(utcMs: number, timeZone: string): number {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const parts = dtf.formatToParts(new Date(utcMs));
    const map: Record<string, number> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = Number(p.value);
    }
    const hour = map.hour === 24 ? 0 : map.hour;
    const asUtc = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute, map.second);
    return asUtc - utcMs;
  } catch {
    // Safe fallback to IST (+05:30) if an invalid tz string is passed
    return 330 * 60_000;
  }
}

/** Converts a local calendar date (`YYYY-MM-DD`) + minutes-from-midnight in `timeZone` to UTC epoch ms. */
export function zonedDateTimeToUtcMs(isoDate: string, minutesFromMidnight: number, timeZone: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  const naiveUtc = Date.UTC(y, m - 1, d, 0, minutesFromMidnight, 0);
  const offset1 = getTimezoneOffsetMs(naiveUtc, timeZone);
  const candidate = naiveUtc - offset1;
  // Re-evaluate once across DST boundaries
  const offset2 = getTimezoneOffsetMs(candidate, timeZone);
  return naiveUtc - offset2;
}

export function getWeekdayForIsoDate(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDaysIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function isResourceFreeForWindow(params: {
  resource: ResourceCandidate;
  requestedQty: number;
  windowStartMs: number;
  windowEndMs: number;
  activeBookings: readonly ActiveBookingRow[];
  exceptions: readonly AvailabilityExceptionRow[];
}): boolean {
  if (params.resource.is_active === false) return false;
  if (params.requestedQty > params.resource.capacity) return false;

  const blockedByExc = params.exceptions.some((ex) => {
    if (ex.resource_id && ex.resource_id !== params.resource.id) return false;
    if (ex.staff_id) return false; // staff-only exception
    const range = parseTstzRange(ex.blocked_range);
    return Boolean(range && rangesOverlap(params.windowStartMs, params.windowEndMs, range[0], range[1]));
  });
  if (blockedByExc) return false;

  const overlapping = params.activeBookings.filter((b) => {
    if (b.resource_id !== params.resource.id) return false;
    if (!isOccupyingBookingStatus(b.status)) return false;
    const bStart = Date.parse(b.starts_at);
    const bEnd = Date.parse(b.ends_at);
    return rangesOverlap(params.windowStartMs, params.windowEndMs, bStart, bEnd);
  });

  if (params.resource.kind === 'capacity_pool') {
    const used = overlapping.reduce((acc, b) => acc + Math.max(1, Number(b.quantity ?? 1)), 0);
    return used + params.requestedQty <= params.resource.capacity;
  }
  return overlapping.length === 0;
}

export function isStaffFreeForWindow(params: {
  staff: StaffCandidate;
  windowStartMs: number;
  windowEndMs: number;
  activeBookings: readonly ActiveBookingRow[];
  exceptions: readonly AvailabilityExceptionRow[];
}): boolean {
  if (params.staff.is_active === false) return false;

  const blockedByExc = params.exceptions.some((ex) => {
    if (ex.staff_id && ex.staff_id !== params.staff.id) return false;
    if (ex.resource_id) return false; // resource-only exception
    const range = parseTstzRange(ex.blocked_range);
    return Boolean(range && rangesOverlap(params.windowStartMs, params.windowEndMs, range[0], range[1]));
  });
  if (blockedByExc) return false;

  const busy = params.activeBookings.some((b) => {
    if (b.staff_id !== params.staff.id) return false;
    if (!isOccupyingBookingStatus(b.status)) return false;
    return rangesOverlap(params.windowStartMs, params.windowEndMs, Date.parse(b.starts_at), Date.parse(b.ends_at));
  });
  return !busy;
}

/** Filters candidate resources/staff by service assignments (empty assignment = all active allowed). */
export function resolveServiceCandidates(params: {
  allResources: readonly ResourceCandidate[];
  allStaff: readonly StaffCandidate[];
  assignedResourceIds?: readonly string[];
  assignedStaffIds?: readonly string[];
}): { candidateResources: ResourceCandidate[]; candidateStaff: StaffCandidate[] } {
  const resSet = params.assignedResourceIds && params.assignedResourceIds.length > 0
    ? new Set(params.assignedResourceIds)
    : null;
  const staffSet = params.assignedStaffIds && params.assignedStaffIds.length > 0
    ? new Set(params.assignedStaffIds)
    : null;

  return {
    candidateResources: params.allResources.filter((r) => r.is_active !== false && (!resSet || resSet.has(r.id))),
    candidateStaff: params.allStaff.filter((s) => s.is_active !== false && (!staffSet || staffSet.has(s.id))),
  };
}

/**
 * Computes real-time available slots for a single date (`YYYY-MM-DD`) in `timeZone`.
 * Respects multi-interval Mon–Sun rules, non-working days (once tenant saves >=1 rule),
 * full-day / date-range / time-slot holiday blocks, active bookings, resources, staff,
 * and external Google Calendar busy windows.
 */
export function computeAvailableSlotsForDate(params: {
  isoDate: string;
  timeZone?: string;
  durationMinutes: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  quantity?: number;
  rules: readonly AvailabilityRuleRow[];
  exceptions: readonly AvailabilityExceptionRow[];
  candidateResources: readonly ResourceCandidate[];
  candidateStaff: readonly StaffCandidate[];
  activeBookings: readonly ActiveBookingRow[];
  externalBusyIntervals?: readonly BusyInterval[];
  excludeBookingId?: string;
  nowMs?: number;
  maxSlots?: number;
}): {
  isoDate: string;
  weekday: number;
  isWorkingDay: boolean;
  isHolidayBlocked: boolean;
  holidayReason: string | null;
  slots: AvailableSlotOption[];
} {
  const tz = params.timeZone || 'Asia/Kolkata';
  const weekday = getWeekdayForIsoDate(params.isoDate);
  const now = params.nowMs ?? Date.now();
  const qty = Math.max(1, params.quantity ?? 1);
  const bufBeforeMs = Math.max(0, params.bufferBeforeMinutes ?? 0) * 60_000;
  const bufAfterMs = Math.max(0, params.bufferAfterMinutes ?? 0) * 60_000;
  const maxSlots = params.maxSlots ?? 48;

  const tenantWideRules = params.rules.filter((r) => !r.resource_id && !r.staff_id);
  const hasExplicitRules = tenantWideRules.length > 0;
  const dayRules = hasExplicitRules
    ? tenantWideRules.filter((r) => r.weekday === weekday)
    : weekday === 0
      ? [] // Default fallback: Mon–Sat working, Sun off
      : [{ weekday, start_hhmm: '10:00', end_hhmm: '18:00', slot_interval_minutes: Math.max(15, params.durationMinutes) }];

  const globalExceptions = params.exceptions.filter((ex) => !ex.resource_id && !ex.staff_id);
  const dayStartUtc = zonedDateTimeToUtcMs(params.isoDate, 0, tz);
  const dayEndUtc = zonedDateTimeToUtcMs(addDaysIsoDate(params.isoDate, 1), 0, tz);
  const fullDayBlock = globalExceptions.find((ex) => {
    const r = parseTstzRange(ex.blocked_range);
    return Boolean(r && r[0] <= dayStartUtc && r[1] >= dayEndUtc - 60_000);
  });

  if (dayRules.length === 0) {
    return {
      isoDate: params.isoDate,
      weekday,
      isWorkingDay: false,
      isHolidayBlocked: Boolean(fullDayBlock),
      holidayReason: fullDayBlock?.reason ?? null,
      slots: [],
    };
  }

  if (fullDayBlock) {
    return {
      isoDate: params.isoDate,
      weekday,
      isWorkingDay: true,
      isHolidayBlocked: true,
      holidayReason: fullDayBlock.reason ?? 'Holiday / Unavailable',
      slots: [],
    };
  }

  const bookingsToCheck = params.excludeBookingId
    ? params.activeBookings.filter((b) => b.id !== params.excludeBookingId)
    : params.activeBookings;
  const externalBusy = params.externalBusyIntervals ?? [];
  const seenStarts = new Set<number>();
  const slots: AvailableSlotOption[] = [];

  const sortedRules = [...dayRules].sort((a, b) => hhmmToMinutes(a.start_hhmm) - hhmmToMinutes(b.start_hhmm));

  for (const w of sortedRules) {
    const startMin = hhmmToMinutes(w.start_hhmm);
    const endMin = hhmmToMinutes(w.end_hhmm);
    const step = Math.max(5, Math.min(240, w.slot_interval_minutes || params.durationMinutes));

    for (let cur = startMin; cur + params.durationMinutes <= endMin && slots.length < maxSlots; cur += step) {
      const slotStartMs = zonedDateTimeToUtcMs(params.isoDate, cur, tz);
      const slotEndMs = slotStartMs + params.durationMinutes * 60_000;
      if (seenStarts.has(slotStartMs)) continue;
      if (slotStartMs <= now + 60_000) continue;

      const occStartMs = slotStartMs - bufBeforeMs;
      const occEndMs = slotEndMs + bufAfterMs;

      const blockedGlobally = globalExceptions.some((ex) => {
        const r = parseTstzRange(ex.blocked_range);
        return Boolean(r && rangesOverlap(occStartMs, occEndMs, r[0], r[1]));
      });
      if (blockedGlobally) continue;

      const blockedExternal = externalBusy.some((busy) =>
        rangesOverlap(occStartMs, occEndMs, busy.startMs, busy.endMs)
      );
      if (blockedExternal) continue;

      const freeResourceIds = params.candidateResources
        .filter((r) =>
          isResourceFreeForWindow({
            resource: r,
            requestedQty: qty,
            windowStartMs: occStartMs,
            windowEndMs: occEndMs,
            activeBookings: bookingsToCheck,
            exceptions: params.exceptions,
          })
        )
        .map((r) => r.id);

      const freeStaffIds = params.candidateStaff
        .filter((s) =>
          isStaffFreeForWindow({
            staff: s,
            windowStartMs: occStartMs,
            windowEndMs: occEndMs,
            activeBookings: bookingsToCheck,
            exceptions: params.exceptions,
          })
        )
        .map((s) => s.id);

      // If resources exist for this service, at least one must be available.
      if (params.candidateResources.length > 0 && freeResourceIds.length === 0) continue;
      // If staff exist for this service, at least one must be available.
      if (params.candidateStaff.length > 0 && freeStaffIds.length === 0) continue;

      seenStarts.add(slotStartMs);
      slots.push({
        startsAtIso: new Date(slotStartMs).toISOString(),
        endsAtIso: new Date(slotEndMs).toISOString(),
        label: `${formatMinutes12h(cur)} – ${formatMinutes12h(cur + params.durationMinutes)}`,
        availableResourceIds: freeResourceIds,
        availableStaffIds: freeStaffIds,
      });
    }
  }

  return {
    isoDate: params.isoDate,
    weekday,
    isWorkingDay: true,
    isHolidayBlocked: false,
    holidayReason: null,
    slots,
  };
}

/** Checks if a single proposed booking instant is allowed under rules, holidays, bookings, and GCal busy windows. */
export function verifyBookingWindowAvailability(params: {
  startsAtIso: string;
  durationMinutes: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  quantity?: number;
  resourceId?: string | null;
  staffId?: string | null;
  timeZone?: string;
  rules: readonly AvailabilityRuleRow[];
  exceptions: readonly AvailabilityExceptionRow[];
  candidateResources: readonly ResourceCandidate[];
  candidateStaff: readonly StaffCandidate[];
  activeBookings: readonly ActiveBookingRow[];
  externalBusyIntervals?: readonly BusyInterval[];
  excludeBookingId?: string;
}): { ok: true } | { ok: false; reason: string; code: 'blocked' | 'busy' | 'resource_unavailable' | 'staff_unavailable' } {
  const startMs = Date.parse(params.startsAtIso);
  if (!Number.isFinite(startMs)) {
    return { ok: false, reason: 'Invalid start time.', code: 'blocked' };
  }
  const endMs = startMs + params.durationMinutes * 60_000;
  const occStartMs = startMs - Math.max(0, params.bufferBeforeMinutes ?? 0) * 60_000;
  const occEndMs = endMs + Math.max(0, params.bufferAfterMinutes ?? 0) * 60_000;
  const bookingsToCheck = params.excludeBookingId
    ? params.activeBookings.filter((b) => b.id !== params.excludeBookingId)
    : params.activeBookings;

  const globalBlocked = params.exceptions.find((ex) => {
    if (ex.resource_id || ex.staff_id) return false;
    const r = parseTstzRange(ex.blocked_range);
    return Boolean(r && rangesOverlap(occStartMs, occEndMs, r[0], r[1]));
  });
  if (globalBlocked) {
    return {
      ok: false,
      reason: `This time falls on a holiday / blocked window${globalBlocked.reason ? ` (${globalBlocked.reason})` : ''}.`,
      code: 'blocked',
    };
  }

  const extBusy = (params.externalBusyIntervals ?? []).some((b) => rangesOverlap(occStartMs, occEndMs, b.startMs, b.endMs));
  if (extBusy) {
    return { ok: false, reason: 'This slot conflicts with an existing calendar event.', code: 'busy' };
  }

  const qty = Math.max(1, params.quantity ?? 1);
  if (params.resourceId) {
    const res = params.candidateResources.find((r) => r.id === params.resourceId);
    if (!res) {
      return { ok: false, reason: 'Selected seat/room is not available for this service.', code: 'resource_unavailable' };
    }
    if (
      !isResourceFreeForWindow({
        resource: res,
        requestedQty: qty,
        windowStartMs: occStartMs,
        windowEndMs: occEndMs,
        activeBookings: bookingsToCheck,
        exceptions: params.exceptions,
      })
    ) {
      return { ok: false, reason: `${res.name} is already booked or blocked for that slot.`, code: 'resource_unavailable' };
    }
  }

  if (params.staffId) {
    const staff = params.candidateStaff.find((s) => s.id === params.staffId);
    if (!staff) {
      return { ok: false, reason: 'Selected staff member is not available for this service.', code: 'staff_unavailable' };
    }
    if (
      !isStaffFreeForWindow({
        staff,
        windowStartMs: occStartMs,
        windowEndMs: occEndMs,
        activeBookings: bookingsToCheck,
        exceptions: params.exceptions,
      })
    ) {
      return { ok: false, reason: `${staff.display_name} is already booked or unavailable for that slot.`, code: 'staff_unavailable' };
    }
  }

  return { ok: true };
}

/** Finds existing active bookings that overlap a newly proposed holiday / blocked range. */
export function findConflictingBookingsForRange(
  rangeStartMs: number,
  rangeEndMs: number,
  activeBookings: readonly ActiveBookingRow[],
  filter?: { resourceId?: string | null; staffId?: string | null }
): ActiveBookingRow[] {
  return activeBookings.filter((b) => {
    if (!isOccupyingBookingStatus(b.status)) return false;
    if (filter?.resourceId && b.resource_id !== filter.resourceId) return false;
    if (filter?.staffId && b.staff_id !== filter.staffId) return false;
    return rangesOverlap(rangeStartMs, rangeEndMs, Date.parse(b.starts_at), Date.parse(b.ends_at));
  });
}

/** Formats an `isoDate` + `HH:mm` into an exact UTC ISO string using `timeZone`. */
export function buildIsoRangeForHoliday(params: {
  startDateIso: string;
  endDateIso?: string | null;
  startHhmm?: string | null;
  endHhmm?: string | null;
  timeZone?: string;
}): { startIso: string; endIso: string; pgRange: string } | null {
  const tz = params.timeZone || 'Asia/Kolkata';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.startDateIso)) return null;
  const endDate = params.endDateIso && /^\d{4}-\d{2}-\d{2}$/.test(params.endDateIso)
    ? params.endDateIso
    : params.startDateIso;

  let startMs: number;
  let endMs: number;
  if (params.startHhmm && params.endHhmm && /^\d{2}:\d{2}$/.test(params.startHhmm) && /^\d{2}:\d{2}$/.test(params.endHhmm)) {
    startMs = zonedDateTimeToUtcMs(params.startDateIso, hhmmToMinutes(params.startHhmm), tz);
    endMs = zonedDateTimeToUtcMs(endDate, hhmmToMinutes(params.endHhmm), tz);
  } else {
    startMs = zonedDateTimeToUtcMs(params.startDateIso, 0, tz);
    endMs = zonedDateTimeToUtcMs(addDaysIsoDate(endDate, 1), 0, tz);
  }

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();
  return { startIso, endIso, pgRange: `[${startIso},${endIso})` };
}
