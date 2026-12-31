import { describe, expect, it } from 'vitest';
import {
  buildIsoRangeForHoliday,
  computeAvailableSlotsForDate,
  findConflictingBookingsForRange,
  resolveServiceCandidates,
  verifyBookingWindowAvailability,
} from './availability';

describe('booking availability engine', () => {
  const ist = 'Asia/Kolkata';
  // 2027-01-04 is a Monday
  const mondayIso = '2027-01-04';
  // 2027-01-03 is a Sunday
  const sundayIso = '2027-01-03';
  const nowMs = Date.parse('2027-01-01T00:00:00Z');

  it('supports multiple intervals per weekday and marks unconfigured days non-working', () => {
    const rules = [
      { weekday: 1, start_hhmm: '09:00', end_hhmm: '11:00', slot_interval_minutes: 60 },
      { weekday: 1, start_hhmm: '14:00', end_hhmm: '16:00', slot_interval_minutes: 60 },
    ];
    const mon = computeAvailableSlotsForDate({
      isoDate: mondayIso,
      timeZone: ist,
      durationMinutes: 60,
      rules,
      exceptions: [],
      candidateResources: [],
      candidateStaff: [],
      activeBookings: [],
      nowMs,
    });
    expect(mon.isWorkingDay).toBe(true);
    expect(mon.slots.map((s) => s.label)).toEqual([
      '09:00 AM – 10:00 AM',
      '10:00 AM – 11:00 AM',
      '02:00 PM – 03:00 PM',
      '03:00 PM – 04:00 PM',
    ]);

    const sun = computeAvailableSlotsForDate({
      isoDate: sundayIso,
      timeZone: ist,
      durationMinutes: 60,
      rules,
      exceptions: [],
      candidateResources: [],
      candidateStaff: [],
      activeBookings: [],
      nowMs,
    });
    expect(sun.isWorkingDay).toBe(false);
    expect(sun.slots).toEqual([]);
  });

  it('blocks full-day holidays, date ranges, and partial-day time-slot blocks', () => {
    const rules = [{ weekday: 1, start_hhmm: '10:00', end_hhmm: '14:00', slot_interval_minutes: 60 }];
    const fullRange = buildIsoRangeForHoliday({ startDateIso: '2027-01-03', endDateIso: '2027-01-05', timeZone: ist });
    expect(fullRange).not.toBeNull();

    const blockedDay = computeAvailableSlotsForDate({
      isoDate: mondayIso,
      timeZone: ist,
      durationMinutes: 60,
      rules,
      exceptions: [{ blocked_range: fullRange!.pgRange, reason: 'Annual Closure' }],
      candidateResources: [],
      candidateStaff: [],
      activeBookings: [],
      nowMs,
    });
    expect(blockedDay.isHolidayBlocked).toBe(true);
    expect(blockedDay.holidayReason).toBe('Annual Closure');
    expect(blockedDay.slots).toEqual([]);

    const partialBlock = buildIsoRangeForHoliday({
      startDateIso: mondayIso,
      startHhmm: '11:00',
      endHhmm: '12:00',
      timeZone: ist,
    });
    const partialRes = computeAvailableSlotsForDate({
      isoDate: mondayIso,
      timeZone: ist,
      durationMinutes: 60,
      rules,
      exceptions: [{ blocked_range: partialBlock!.pgRange, reason: 'Staff Lunch' }],
      candidateResources: [],
      candidateStaff: [],
      activeBookings: [],
      nowMs,
    });
    expect(partialRes.slots.map((s) => s.label)).toEqual([
      '10:00 AM – 11:00 AM',
      '12:00 PM – 01:00 PM',
      '01:00 PM – 02:00 PM',
    ]);
  });

  it('hides booked exclusive seats/staff and enforces capacity pool quantities', () => {
    const rules = [{ weekday: 1, start_hhmm: '10:00', end_hhmm: '12:00', slot_interval_minutes: 60 }];
    const seat1 = { id: 'r1', name: 'Seat 1', kind: 'seat', capacity: 1, is_active: true };
    const seat2 = { id: 'r2', name: 'Seat 2', kind: 'seat', capacity: 1, is_active: true };
    const staff1 = { id: 's1', display_name: 'Dr. Ali', is_active: true };

    const result = computeAvailableSlotsForDate({
      isoDate: mondayIso,
      timeZone: ist,
      durationMinutes: 60,
      rules,
      exceptions: [],
      candidateResources: [seat1, seat2],
      candidateStaff: [staff1],
      activeBookings: [
        {
          id: 'b1',
          resource_id: 'r1',
          staff_id: null,
          starts_at: '2027-01-04T04:30:00.000Z', // 10:00 IST
          ends_at: '2027-01-04T05:30:00.000Z',
          status: 'confirmed',
        },
        {
          id: 'b2',
          resource_id: 'r2',
          staff_id: 's1',
          starts_at: '2027-01-04T05:30:00.000Z', // 11:00 IST
          ends_at: '2027-01-04T06:30:00.000Z',
          status: 'hold',
        },
      ],
      nowMs,
    });
    // 10:00 IST has seat2 & staff1 free; 11:00 IST has staff1 booked -> unavailable
    expect(result.slots).toHaveLength(1);
    expect(result.slots[0].label).toBe('10:00 AM – 11:00 AM');
    expect(result.slots[0].availableResourceIds).toEqual(['r2']);
    expect(result.slots[0].availableStaffIds).toEqual(['s1']);

    // Capacity pool checks remaining sum
    const pool = { id: 'p1', name: 'Hall', kind: 'capacity_pool', capacity: 3, is_active: true };
    const check = verifyBookingWindowAvailability({
      startsAtIso: '2027-01-04T04:30:00.000Z',
      durationMinutes: 60,
      quantity: 2,
      resourceId: 'p1',
      rules,
      exceptions: [],
      candidateResources: [pool],
      candidateStaff: [],
      activeBookings: [
        {
          id: 'b3',
          resource_id: 'p1',
          staff_id: null,
          starts_at: '2027-01-04T04:30:00.000Z',
          ends_at: '2027-01-04T05:30:00.000Z',
          status: 'confirmed',
          quantity: 2,
        },
      ],
    });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.code).toBe('resource_unavailable');
  });

  it('filters slots blocked by Google Calendar external busy events and detects holiday conflicts', () => {
    const rules = [{ weekday: 1, start_hhmm: '10:00', end_hhmm: '12:00', slot_interval_minutes: 60 }];
    const result = computeAvailableSlotsForDate({
      isoDate: mondayIso,
      timeZone: ist,
      durationMinutes: 60,
      rules,
      exceptions: [],
      candidateResources: [],
      candidateStaff: [],
      activeBookings: [],
      externalBusyIntervals: [
        { startMs: Date.parse('2027-01-04T04:30:00.000Z'), endMs: Date.parse('2027-01-04T05:30:00.000Z'), source: 'google_calendar' },
      ],
      nowMs,
    });
    expect(result.slots.map((s) => s.label)).toEqual(['11:00 AM – 12:00 PM']);

    const conflicts = findConflictingBookingsForRange(
      Date.parse('2027-01-04T00:00:00.000Z'),
      Date.parse('2027-01-05T00:00:00.000Z'),
      [
        { id: 'c1', resource_id: null, staff_id: null, starts_at: '2027-01-04T05:00:00.000Z', ends_at: '2027-01-04T06:00:00.000Z', status: 'confirmed' },
        { id: 'c2', resource_id: null, staff_id: null, starts_at: '2027-01-04T05:00:00.000Z', ends_at: '2027-01-04T06:00:00.000Z', status: 'cancelled' },
      ]
    );
    expect(conflicts.map((c) => c.id)).toEqual(['c1']);
  });

  it('restricts candidates to service assignments when provided', () => {
    const { candidateResources, candidateStaff } = resolveServiceCandidates({
      allResources: [
        { id: 'r1', name: 'Room A', kind: 'room', capacity: 1, is_active: true },
        { id: 'r2', name: 'Room B', kind: 'room', capacity: 1, is_active: true },
      ],
      allStaff: [
        { id: 's1', display_name: 'Alice', is_active: true },
        { id: 's2', display_name: 'Bob', is_active: true },
      ],
      assignedResourceIds: ['r2'],
      assignedStaffIds: ['s1'],
    });
    expect(candidateResources.map((r) => r.id)).toEqual(['r2']);
    expect(candidateStaff.map((s) => s.id)).toEqual(['s1']);
  });
});
