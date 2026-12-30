import type { Metadata } from 'next';
import { ProductPageTemplate } from '@/components/bizvoxa/templates';
import { BookingQrPreview } from '@/components/bizvoxa/booking-qr-preview';

export const metadata: Metadata = {
  title: 'Appointment, Seat & Resource Booking',
  description: 'Timezone-safe availability, numbered seats, rooms, staff calendars, atomic double-booking protection, and Meta WhatsApp Flows.',
  alternates: { canonical: '/appointment-booking' },
};

export default function BookingPage() {
  return (
    <ProductPageTemplate
      title="Appointment, Seat & Resource Booking"
      breadcrumb="Booking & Seats"
      status="beta"
      headline="Turn WhatsApp chats into conflict-free seat and appointment bookings"
      summary="Manage services, staff, rooms, and numbered seats across WhatsApp chat, encrypted Meta WhatsApp Flows, your internal calendar dashboard, and public booking pages — all backed by one authoritative PostgreSQL database."
      disclosure="Online booking deposits use your connected payment gateway. Double-booking is blocked atomically inside PostgreSQL."
      capabilities={[
        { title: 'Services, Staff & Seats', detail: 'Numbered seats, rooms, equipment, generic capacity pools, buffers, breaks, and holidays.' },
        { title: 'Atomic Temporary Holds', detail: 'PostgreSQL GiST exclusion constraints eliminate race conditions on the last available seat.' },
        { title: 'Meta WhatsApp Flows (Beta)', detail: 'Encrypted RSA-OAEP/AES-GCM dynamic date, slot, and seat selection with interactive fallback.' },
        { title: 'Timezone-Safe Engine', detail: 'UTC storage with Asia/Kolkata (IST) and arbitrary IANA display conversions.' },
        { title: 'Public Booking Pages', detail: 'Branded /book/[slug] links and embeddable widgets sharing the exact same availability engine.' },
        { title: 'Reminders & Calendar Sync', detail: 'Queued 24h/1h WhatsApp reminders plus Google Calendar/Meet sync.' },
      ]}
    >
      <BookingQrPreview />
    </ProductPageTemplate>
  );
}
