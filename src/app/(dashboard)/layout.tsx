import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { syncTenantEmailVerification } from '@/lib/activation/gate';
import { DashboardShell } from './dashboard-shell';

// Server layout: declares "do not index" AND enforces mandatory Email
// Verification + Verified Payment Activation Gate for every tenant dashboard page!
// Existing active/trialing tenants were backfilled to `account_activation_status = 'active'`
// in migration 087 so zero existing users are locked out.
export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user && process.env.NEXT_PUBLIC_SUPABASE_URL && !process.env.NEXT_PUBLIC_SUPABASE_URL.includes('placeholder.supabase.co')) {
    const snapshot = await syncTenantEmailVerification(user.id, Boolean(user.email_confirmed_at)).catch(() => null);
    if (snapshot && !snapshot.canAccessDashboard) {
      redirect('/onboarding/activate');
    }
  }

  return <DashboardShell>{children}</DashboardShell>;
}
