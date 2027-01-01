import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLATFORM_SCHEDULE_CONFIG,
  computeDayAvailability,
  generateReferenceCode,
  type PlatformScheduleConfig,
} from './platform-schedule';

const baseConfig: PlatformScheduleConfig = {
  ...DEFAULT_PLATFORM_SCHEDULE_CONFIG,
  timezone: 'Asia/Kolkata',
  slotDurationMinutes: 30,
  bufferMinutes: 15,
  capacityPerSlot: 1,
  minNoticeMinutes: 60,
  maxAdvanceDays: 30,
  workingDays: {
    '0': { enabled: false, windows: [] },
    '1': { enabled: true, windows: [{ start: '10:00', end: '12:00' }] },
    '2': { enabled: true, windows: [{ start: '10:00', end: '12:00' }] },
    '3': { enabled: true, windows: [{ start: '10:00', end: '12:00' }] },
    '4': { enabled: true, windows: [{ start: '10:00', end: '12:00' }] },
    '5': { enabled: true, windows: [{ start: '10:00', end: '12:00' }] },
    '6': { enabled: false, windows: [] },
  },
  holidays: [{ id: 'h1', startDate: '2027-01-05', endDate: '2027-01-06', label: 'Team Offsite' }],
  blockedSlots: [{ id: 'b1', date: '2027-01-04', start: '10:45', end: '11:15', label: 'Internal Sync' }],
  specialSchedules: [{ id: 's1', date: '2027-01-09', enabled: true, windows: [{ start: '11:00', end: '12:00' }], note: 'Special Saturday' }],
};

describe('platform booking schedule & availability engine', () => {
  it('blocks past dates, holidays, and non-working days', () => {
    const now = new Date('2027-01-04T04:00:00Z'); // 09:30 AM IST on Mon 2027-01-04
    expect(computeDayAvailability({ config: baseConfig, targetDate: '2027-01-03', activeBookings: [], now }).reason).toBe('Past date');
    expect(computeDayAvailability({ config: baseConfig, targetDate: '2027-01-05', activeBookings: [], now }).reason).toBe('Team Offsite');
    expect(computeDayAvailability({ config: baseConfig, targetDate: '2027-01-10', activeBookings: [], now }).reason).toBe('Non-working day');
  });

  it('respects minNoticeMinutes, blocked slots, booked slots, buffer spacing, and special Saturday override', () => {
    // 09:30 AM IST on Mon 2027-01-04 -> 10:00 is < 60 min notice (past), 10:45 is blocked, 11:30 is available
    const now = new Date('2027-01-04T04:00:00Z');
    const res = computeDayAvailability({
      config: baseConfig,
      targetDate: '2027-01-04',
      activeBookings: [
        { id: 'bk-1', booking_date: '2027-01-04', slot_start: '11:30', slot_end: '12:00', capacity_units: 1, status: 'confirmed' },
      ],
      now,
    });
    expect(res.slots.map((s) => `${s.start}:${s.status}`)).toEqual([
      '10:00:past',
      '10:45:blocked',
      '11:30:booked',
    ]);
    expect(res.availableCount).toBe(0);

    // Special Saturday override turns Sat 2027-01-09 open
    const sat = computeDayAvailability({ config: baseConfig, targetDate: '2027-01-09', activeBookings: [], now });
    expect(sat.isDateAvailable).toBe(true);
    expect(sat.slots[0].start).toBe('11:00');
  });

  it('releases slot immediately when booking is cancelled and honors capacityPerSlot > 1', () => {
    const now = new Date('2027-01-04T02:00:00Z'); // 07:30 AM IST
    const multiCap = { ...baseConfig, capacityPerSlot: 2 };
    const res = computeDayAvailability({
      config: multiCap,
      targetDate: '2027-01-04',
      activeBookings: [
        { id: 'bk-1', booking_date: '2027-01-04', slot_start: '10:00', slot_end: '10:30', capacity_units: 1, status: 'scheduled' },
        { id: 'bk-2', booking_date: '2027-01-04', slot_start: '10:00', slot_end: '10:30', capacity_units: 1, status: 'cancelled' },
      ],
      now,
    });
    const tenAm = res.slots.find((s) => s.start === '10:00');
    expect(tenAm?.status).toBe('available');
    expect(tenAm?.remainingCapacity).toBe(1);
    expect(generateReferenceCode('book_demo', 'ab12cd34')).toBe('BVX-DEMO-2027-AB12CD');
  });
});
