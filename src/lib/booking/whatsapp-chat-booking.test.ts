import { describe, expect, it } from 'vitest';
import {
  formatConfirmationMessage,
  generateAvailableDates,
  generateTimeSlotsForDate,
  isBookingTrigger,
} from './whatsapp-chat-booking';

describe('7-Step WhatsApp Chat-Based Booking Helpers', () => {
  it('recognizes English/Hindi booking triggers & interactive IDs', () => {
    expect(isBookingTrigger('Hi, I want to book an appointment')).toBe(true);
    expect(isBookingTrigger('मुझे अपॉइंटमेंट बुक करनी है')).toBe(true);
    expect(isBookingTrigger('hello', 'bvx_bk:svc:123')).toBe(true);
    expect(isBookingTrigger('what is your refund policy?')).toBe(false);
  });

  it('filters dates strictly by working days and excludes holidays', () => {
    // 2027-01-04 is Monday (weekday=1), 2027-01-05 is Tuesday (weekday=2)
    const nowMs = Date.UTC(2027, 0, 4, 2, 0, 0); // Mon morning IST
    const dates = generateAvailableDates(
      [
        { weekday: 1, start_hhmm: '10:00', end_hhmm: '14:00', slot_interval_minutes: 60 },
        { weekday: 2, start_hhmm: '10:00', end_hhmm: '14:00', slot_interval_minutes: 60 },
      ],
      [
        {
          blocked_range: '[2027-01-04T00:00:00+05:30,2027-01-04T23:59:59+05:30]',
          reason: 'Holiday',
        },
      ],
      7,
      nowMs,
      330
    );
    expect(dates.some((d) => d.isoDate === '2027-01-04')).toBe(false); // holiday excluded
    expect(dates.some((d) => d.isoDate === '2027-01-05')).toBe(true); // Tuesday open
  });

  it('generates 1-hour slots inside configured working hours', () => {
    const slots = generateTimeSlotsForDate({
      isoDate: '2027-01-06',
      weekday: 3,
      durationMinutes: 60,
      rules: [{ weekday: 3, start_hhmm: '10:00', end_hhmm: '13:00', slot_interval_minutes: 60 }],
      nowMs: Date.UTC(2027, 0, 5, 0, 0, 0),
    });
    expect(slots.map((s) => s.label)).toEqual([
      '10:00 AM – 11:00 AM',
      '11:00 AM – 12:00 PM',
      '12:00 PM – 01:00 PM',
    ]);
  });

  it('formats complete WhatsApp confirmation message with all mandatory fields', () => {
    const msg = formatConfirmationMessage({
      companyName: 'ABC Company',
      customerName: 'Riya Verma',
      phone: '+919876543210',
      serviceName: 'Service A',
      priceLabel: '₹500',
      dateLabel: '06 Jan 2027',
      timeLabel: '10:00 AM – 11:00 AM (IST)',
      seatName: 'Seat 2',
      bookingRef: 'AB12CD34',
      paymentStatus: 'Confirmed (No prepay)',
    });
    for (const expected of ['ABC Company', 'Riya Verma', '+919876543210', 'Service A', '₹500', '06 Jan 2027', '10:00 AM', 'Seat 2', 'AB12CD34']) {
      expect(msg).toContain(expected);
    }
  });
});
