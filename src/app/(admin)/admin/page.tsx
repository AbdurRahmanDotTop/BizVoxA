import { Suspense } from 'react';
import Link from 'next/link';
import { requirePlatformRole } from '@/lib/auth/platform';
import { SuperAdminControlCenter } from '@/components/bizvoxa/super-admin/control-center';

export const dynamic = 'force-dynamic';

export default async function SuperAdminDashboardPage() {
  // Always verify platform role on the server — never rely on client UI hiding.
  let authorized = false;
  let errorMessage = '';
  let operatorEmail: string | undefined;
  try {
    const ctx = await requirePlatformRole('super_admin');
    authorized = true;
    operatorEmail = ctx.email;
  } catch (err) {
    errorMessage =
      err instanceof Error ? err.message : 'Platform operator access required.';
  }

  if (!authorized) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-20">
        <div className="rounded-xl border border-border bg-card p-8">
          <h1 className="text-xl font-bold text-foreground">
            Super Admin Access Restricted
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">{errorMessage}</p>
          <p className="mt-4 text-xs text-muted-foreground">
            Platform operator accounts require an explicit{' '}
            <code className="font-mono">platform_role_assignments</code> record
            and MFA. Zero tenant plaintext credentials are ever exposed here.
          </p>
          <Link
            href="/dashboard"
            className="mt-6 inline-flex rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
          >
            Return to workspace
          </Link>
        </div>
      </main>
    );
  }

  return (
    <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">Loading Super Admin Console...</div>}>
      <SuperAdminControlCenter operatorEmail={operatorEmail} />
    </Suspense>
  );
}
