import { describe, expect, it } from 'vitest';
import {
  buildBookingConfirmationMessage,
  buildBookingLinkMessage,
  buildWhatsAppShareUrl,
  parseBookingPageConfig,
} from './share';

describe('booking share, config & WhatsApp helpers', () => {
  it('parses booking page config with safe defaults', () => {
    const cfg = parseBookingPageConfig({ allowMeetings: true, allowAppointments: true, defaultKind: 'meeting' });
    expect(cfg.defaultKind).toBe('meeting');
    expect(cfg.allowAppointments).toBe(true);
    expect(cfg.confirmationMessage.length).toBeGreaterThan(5);
  });

  it('builds safe wa.me links with or without a target phone number', () => {
    const withPhone = buildWhatsAppShareUrl({ phone: '+91 98765 43210', message: 'BOOK' });
    expect(withPhone).toBe('https://wa.me/919876543210?text=BOOK');

    const generic = buildWhatsAppShareUrl({ message: 'Hello BizVoxa' });
    expect(generic).toBe('https://wa.me/?text=Hello%20BizVoxa');
  });

  it('formats appointment & meeting confirmation messages and booking link shares', () => {
    const linkMsg = buildBookingLinkMessage({ businessName: 'Acme Clinic', bookingUrl: 'https://app.bizvoxa.top/book/acme', kind: 'meeting' });
    expect(linkMsg).toContain('meeting');
    expect(linkMsg).toContain('https://app.bizvoxa.top/book/acme');

    const confirm = buildBookingConfirmationMessage({
      businessName: 'Acme Clinic',
      bookingRef: 'ABC12345',
      customerName: 'Ayesha',
      serviceName: 'Strategy Call',
      bookingKind: 'meeting',
      startsAtLabel: '1 Jan 2027, 10:00 AM IST',
      status: 'confirmed',
      amountLabel: 'Free',
    });
    expect(confirm).toContain('*Meeting CONFIRMED*');
    expect(confirm).toContain('Ref: ABC12345');
  });
});
