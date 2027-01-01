export function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes ?? 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  is_agency: boolean;
  demo_mode: boolean;
  suspended_reason: string | null;
  expires_at: string | null;
  email_verified?: boolean;
  email_verified_at?: string | null;
  payment_verification_status?: string;
  account_activation_status?: string;
  activation_rejection_reason?: string | null;
  selected_plan_id?: string | null;
  selectedPlanName?: string | null;
  activated_at?: string | null;
  created_at: string;
  memberCount?: number;
  backupCount?: number;
  lastBackupAt?: string | null;
  subscription?: { status: string; billing_interval: string; plan_id: string; planName?: string } | null;
}

export interface UserRow {
  id: string;
  email: string;
  fullName: string;
  emailConfirmed: boolean;
  isBanned: boolean;
  lastSignInAt: string | null;
  createdAt: string;
  platformRoles: string[];
  memberships: Array<{
    id: string;
    tenantId: string;
    tenantName: string;
    tenantSlug: string;
    role: string;
    isActive: boolean;
  }>;
}

export const PLATFORM_ROLE_LIST = [
  'super_admin',
  'platform_support',
  'billing_operator',
  'security_audit',
] as const;

export const TENANT_ROLE_LIST = [
  'owner',
  'admin',
  'manager',
  'agent',
  'sales',
  'booking_desk',
  'finance',
  'analyst_viewer',
  'developer',
] as const;

export function StatusPill({ status }: { status: string }) {
  const positive = ['active', 'completed', 'confirmed', 'connected', 'published', 'enabled', 'restored', 'scheduled', 'resolved', 'closed', 'verified', 'paid', 'offline_verified'].includes(status);
  const warn = ['pending', 'in_progress', 'trialing', 'past_due', 'contacted', 'new', 'pending_email', 'pending_payment', 'pending_review', 'pending_gateway', 'pending_manual_review', 'not_started', 'offline_awaiting_verification', 'refund_pending', 'created'].includes(status);
  const danger = ['suspended', 'failed', 'cancelled', 'banned', 'restricted', 'spam', 'rejected', 'inactive'].includes(status);
  const cls = positive
    ? 'bg-[#E6F4EE] text-[#00473D] dark:bg-[#009F88]/15 dark:text-[#B2F5EA]'
    : danger
      ? 'bg-[#FFEDE9] text-[#5D1807] dark:bg-[#5D1807]/30 dark:text-[#FFDAD3]'
      : warn
        ? 'bg-amber-500/15 text-amber-900 dark:text-amber-300'
        : 'bg-muted text-muted-foreground';
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${cls}`}>
      {status.replaceAll('_', ' ')}
    </span>
  );
}
