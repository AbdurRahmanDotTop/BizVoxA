/**
 * Shared Tenant-Scoped Booking Availability Context Loader.
 * Fetches rules, exceptions, resources, staff, service assignments,
 * active bookings, and optional Google Calendar FreeBusy busy windows.
 */

import { createServiceClient } from '@/lib/supabase/service';
import {
  ACTIVE_OCCUPYING_STATUSES,
  addDaysIsoDate,
  resolveServiceCandidates,
  zonedDateTimeToUtcMs,
  type ActiveBookingRow,
  type AvailabilityExceptionRow,
  type AvailabilityRuleRow,
  type BusyInterval,
  type ResourceCandidate,
  type StaffCandidate,
} from './availability';
import { fetchGoogleCalendarBusyIntervals } from './google-calendar';

export interface LoadedAvailabilityContext {
  timeZone: string;
  rules: AvailabilityRuleRow[];
  exceptions: AvailabilityExceptionRow[];
  allResources: ResourceCandidate[];
  allStaff: StaffCandidate[];
  candidateResources: ResourceCandidate[];
  candidateStaff: StaffCandidate[];
  activeBookings: ActiveBookingRow[];
  externalBusyIntervals: BusyInterval[];
}

export async function loadBookingAvailabilityContext(params: {
  tenantId: string;
  serviceId: string;
  windowStartIso: string;
  windowEndIso: string;
  includeGoogleBusy?: boolean;
}): Promise<LoadedAvailabilityContext> {
  const admin = createServiceClient();

  const [
    settingsRes,
    rulesRes,
    excRes,
    resourcesRes,
    staffRes,
    resAssignRes,
    staffAssignRes,
    bookingsRes,
  ] = await Promise.all([
    admin.from('tenant_settings').select('timezone').eq('tenant_id', params.tenantId).maybeSingle(),
    admin.from('availability_rules').select('id, weekday, start_hhmm, end_hhmm, slot_interval_minutes, resource_id, staff_id').eq('tenant_id', params.tenantId),
    admin.from('availability_exceptions').select('id, blocked_range, reason, resource_id, staff_id').eq('tenant_id', params.tenantId),
    admin.from('resources').select('id, name, kind, capacity, is_active').eq('tenant_id', params.tenantId).eq('is_active', true).order('name'),
    admin.from('staff_members').select('id, display_name, role_title, is_active').eq('tenant_id', params.tenantId).eq('is_active', true).order('display_name'),
    admin.from('resource_service_assignments').select('resource_id').eq('service_id', params.serviceId),
    admin.from('staff_service_assignments').select('staff_id').eq('service_id', params.serviceId),
    admin
      .from('bookings')
      .select('id, resource_id, staff_id, starts_at, ends_at, status, quantity, customer_name')
      .eq('tenant_id', params.tenantId)
      .in('status', [...ACTIVE_OCCUPYING_STATUSES])
      .lt('starts_at', params.windowEndIso)
      .gt('ends_at', params.windowStartIso),
  ]);

  const timeZone = settingsRes.data?.timezone || 'Asia/Kolkata';
  const allResources = (resourcesRes.data ?? []) as ResourceCandidate[];
  const allStaff = (staffRes.data ?? []) as StaffCandidate[];
  // Strictly intersect assignments with tenant's own active rows for defense-in-depth!
  const ownResIds = new Set(allResources.map((r) => r.id));
  const ownStaffIds = new Set(allStaff.map((s) => s.id));
  const assignedResourceIds = (resAssignRes.data ?? [])
    .map((a) => a.resource_id)
    .filter((id) => ownResIds.has(id));
  const assignedStaffIds = (staffAssignRes.data ?? [])
    .map((a) => a.staff_id)
    .filter((id) => ownStaffIds.has(id));

  const { candidateResources, candidateStaff } = resolveServiceCandidates({
    allResources,
    allStaff,
    assignedResourceIds,
    assignedStaffIds,
  });

  const externalBusyIntervals =
    params.includeGoogleBusy !== false
      ? await fetchGoogleCalendarBusyIntervals(params.tenantId, params.windowStartIso, params.windowEndIso)
      : [];

  return {
    timeZone,
    rules: (rulesRes.data ?? []) as AvailabilityRuleRow[],
    exceptions: (excRes.data ?? []) as AvailabilityExceptionRow[],
    allResources,
    allStaff,
    candidateResources,
    candidateStaff,
    activeBookings: (bookingsRes.data ?? []) as ActiveBookingRow[],
    externalBusyIntervals,
  };
}

export function getDayUtcWindow(isoDate: string, timeZone: string): { windowStartIso: string; windowEndIso: string } {
  const startMs = zonedDateTimeToUtcMs(isoDate, 0, timeZone);
  const endMs = zonedDateTimeToUtcMs(addDaysIsoDate(isoDate, 1), 0, timeZone);
  return {
    windowStartIso: new Date(startMs - 4 * 3600_000).toISOString(),
    windowEndIso: new Date(endMs + 4 * 3600_000).toISOString(),
  };
}
