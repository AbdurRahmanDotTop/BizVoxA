/**
 * BizVoxa Granular RBAC Matrix (PRD-02 §5.2 & §5.3, PRD-P1 §P1.2).
 * Pure, unit-testable, deny-by-default. Single source of truth for API & UI gates.
 */

import type { AccountRole } from '@/lib/auth/roles';

export type PlatformRole =
  | 'super_admin'
  | 'platform_support'
  | 'billing_operator'
  | 'security_audit';

export type TenantRole =
  | 'owner'
  | 'admin'
  | 'manager'
  | 'agent'
  | 'sales'
  | 'booking_desk'
  | 'finance'
  | 'analyst_viewer'
  | 'developer';

export type Permission =
  | 'tenant:manage'
  | 'members:manage'
  | 'billing:read'
  | 'billing:write'
  | 'settings:write'
  | 'audit:read'
  | 'whatsapp:manage'
  | 'templates:submit'
  | 'inbox:read'
  | 'inbox:reply'
  | 'inbox:assign'
  | 'inbox:export'
  | 'contacts:read'
  | 'contacts:write'
  | 'contacts:export'
  | 'deals:read'
  | 'deals:write'
  | 'campaigns:read'
  | 'campaigns:launch'
  | 'automations:read'
  | 'automations:write'
  | 'ai:configure'
  | 'ai:use'
  | 'bookings:read'
  | 'bookings:write'
  | 'bookings:configure'
  | 'payments:read'
  | 'payments:link'
  | 'payments:verify_offline'
  | 'payments:refund'
  | 'invoices:read'
  | 'invoices:write'
  | 'commerce:read'
  | 'commerce:write'
  | 'api_keys:manage'
  | 'webhooks:manage'
  | 'reports:read'
  | 'agency:manage';

export const PLATFORM_ROLES: readonly PlatformRole[] = [
  'super_admin',
  'platform_support',
  'billing_operator',
  'security_audit',
] as const;

export const TENANT_ROLES: readonly TenantRole[] = [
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

const ALL_PERMISSIONS: readonly Permission[] = [
  'tenant:manage',
  'members:manage',
  'billing:read',
  'billing:write',
  'settings:write',
  'audit:read',
  'whatsapp:manage',
  'templates:submit',
  'inbox:read',
  'inbox:reply',
  'inbox:assign',
  'inbox:export',
  'contacts:read',
  'contacts:write',
  'contacts:export',
  'deals:read',
  'deals:write',
  'campaigns:read',
  'campaigns:launch',
  'automations:read',
  'automations:write',
  'ai:configure',
  'ai:use',
  'bookings:read',
  'bookings:write',
  'bookings:configure',
  'payments:read',
  'payments:link',
  'payments:verify_offline',
  'payments:refund',
  'invoices:read',
  'invoices:write',
  'commerce:read',
  'commerce:write',
  'api_keys:manage',
  'webhooks:manage',
  'reports:read',
  'agency:manage',
];

export const TENANT_ROLE_PERMISSIONS: Record<TenantRole, ReadonlySet<Permission>> = {
  owner: new Set(ALL_PERMISSIONS),
  admin: new Set(
    ALL_PERMISSIONS.filter((p) => p !== 'tenant:manage' && p !== 'billing:write')
  ),
  manager: new Set<Permission>([
    'inbox:read',
    'inbox:reply',
    'inbox:assign',
    'inbox:export',
    'contacts:read',
    'contacts:write',
    'contacts:export',
    'deals:read',
    'deals:write',
    'campaigns:read',
    'campaigns:launch',
    'automations:read',
    'automations:write',
    'ai:use',
    'bookings:read',
    'bookings:write',
    'payments:read',
    'payments:link',
    'invoices:read',
    'commerce:read',
    'commerce:write',
    'reports:read',
  ]),
  agent: new Set<Permission>([
    'inbox:read',
    'inbox:reply',
    'contacts:read',
    'contacts:write',
    'deals:read',
    'ai:use',
    'bookings:read',
    'bookings:write',
    'payments:link',
  ]),
  sales: new Set<Permission>([
    'inbox:read',
    'inbox:reply',
    'contacts:read',
    'contacts:write',
    'deals:read',
    'deals:write',
    'bookings:read',
    'bookings:write',
    'payments:read',
    'payments:link',
    'commerce:read',
    'commerce:write',
    'ai:use',
  ]),
  booking_desk: new Set<Permission>([
    'contacts:read',
    'contacts:write',
    'bookings:read',
    'bookings:write',
    'payments:read',
    'payments:link',
    'invoices:read',
  ]),
  finance: new Set<Permission>([
    'billing:read',
    'payments:read',
    'payments:verify_offline',
    'payments:refund',
    'invoices:read',
    'invoices:write',
    'commerce:read',
    'reports:read',
    'audit:read',
  ]),
  analyst_viewer: new Set<Permission>([
    'contacts:read',
    'deals:read',
    'campaigns:read',
    'automations:read',
    'bookings:read',
    'payments:read',
    'invoices:read',
    'commerce:read',
    'reports:read',
  ]),
  developer: new Set<Permission>([
    'api_keys:manage',
    'webhooks:manage',
    'automations:read',
    'whatsapp:manage',
    'reports:read',
  ]),
};

/** Maps legacy wacrm 4-role enum to BizVoxa's 9-role tenant enum. */
export function mapLegacyAccountRole(role: AccountRole): TenantRole {
  switch (role) {
    case 'owner':
      return 'owner';
    case 'admin':
      return 'admin';
    case 'agent':
      return 'agent';
    case 'viewer':
      return 'analyst_viewer';
  }
}

export function hasPermission(role: TenantRole, permission: Permission): boolean {
  return TENANT_ROLE_PERMISSIONS[role].has(permission);
}

export function isPlatformRole(value: unknown): value is PlatformRole {
  return (
    typeof value === 'string' &&
    (PLATFORM_ROLES as readonly string[]).includes(value)
  );
}

export function isTenantRole(value: unknown): value is TenantRole {
  return (
    typeof value === 'string' &&
    (TENANT_ROLES as readonly string[]).includes(value)
  );
}
