import { SiteHeader } from '@/components/bizvoxa/site-header';
import { SiteFooter } from '@/components/bizvoxa/site-footer';

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-[#F7F9FC] text-[#182230]">
      <SiteHeader />
      <main id="main-content" className="flex-1">
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
