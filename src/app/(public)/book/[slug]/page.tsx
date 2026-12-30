import { BookingQrPreview } from '@/components/bizvoxa/booking-qr-preview';
import { Breadcrumbs } from '@/components/bizvoxa/templates';

export default async function PublicBusinessBookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ label: 'Booking', href: '/appointment-booking' }, { label: slug }]} />
      <h1 className="text-2xl font-extrabold text-[#101828] sm:text-3xl">
        Public Booking Page — <span className="font-mono text-[#006B5C]">{slug}</span>
      </h1>
      <p className="mt-2 text-sm text-[#475467]">
        Shares the exact same PostgreSQL availability, seats/resources, and atomic hold engine as WhatsApp chat and Flows. Live slots populate once this business slug is active in Supabase.
      </p>
      <div className="mt-8">
        <BookingQrPreview />
      </div>
    </div>
  );
}
