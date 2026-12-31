'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  MailCheck,
  MailWarning,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from 'lucide-react';
import {
  AdminFeedbackBanner,
  AdminModal,
  readApiJson,
  useAdminAction,
  type AdminFeedback,
} from './admin-ui';
import {
  PLATFORM_ROLE_LIST,
  TENANT_ROLE_LIST,
  StatusPill,
  formatDateTime,
  type TenantRow,
  type UserRow,
} from './types';

interface UserDetail {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  emailConfirmed: boolean;
  emailConfirmedAt: string | null;
  isBanned: boolean;
  bannedUntil: string | null;
  createdAt: string;
  updatedAt: string | null;
  lastSignInAt: string | null;
  platformRoles: string[];
  platformRoleDetails?: Array<{ role: string; created_at: string }>;
  memberships: Array<{
    id: string;
    tenantId: string;
    tenantName: string;
    tenantSlug: string;
    tenantStatus?: string;
    role: string;
    isActive: boolean;
    createdAt: string;
  }>;
  profile: {
    full_name?: string | null;
    email?: string | null;
    account_id?: string | null;
    account_role?: string | null;
    created_at?: string | null;
  } | null;
  auditSummary?: {
    totalEvents: number;
    lastAction: string | null;
    lastAt: string | null;
  };
}

type ActiveModal =
  | { type: 'create' }
  | { type: 'view'; user: UserRow }
  | { type: 'edit'; user: UserRow }
  | { type: 'roles'; userId: string }
  | { type: 'status'; user: UserRow; nextAction: 'suspend' | 'activate' }
  | { type: 'delete'; user: UserRow }
  | null;

export function UsersPanel() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [search, setSearch] = useState('');
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [modalFeedback, setModalFeedback] = useState<AdminFeedback | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Create form state
  const [createName, setCreateName] = useState('');
  const [createEmail, setCreateEmail] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [showCreatePwd, setShowCreatePwd] = useState(false);
  const [createPlatformRole, setCreatePlatformRole] = useState('');
  const [createTenantId, setCreateTenantId] = useState('');
  const [createTenantRole, setCreateTenantRole] = useState('agent');

  // View user live detail state
  const [viewDetail, setViewDetail] = useState<UserDetail | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  // Edit form state
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [showEditPwd, setShowEditPwd] = useState(false);

  // Role & company management state
  const [assignPlatformRole, setAssignPlatformRole] = useState('');
  const [assignTenantId, setAssignTenantId] = useState('');
  const [assignTenantRole, setAssignTenantRole] = useState('agent');

  // Delete confirmation state
  const [confirmEmail, setConfirmEmail] = useState('');
  const [deleteSoloTenant, setDeleteSoloTenant] = useState(true);

  const fetchAll = useCallback(async (query = '') => {
    const [uRes, tRes] = await Promise.all([
      fetch(`/api/admin/users?q=${encodeURIComponent(query)}`, { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    const uBody = await readApiJson<{ data?: UserRow[]; error?: string }>(uRes, 'Could not load users');
    const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
    setUsers(uBody.data ?? []);
    setTenants(tBody.data ?? []);
    return (uBody.data ?? []).length;
  }, []);

  const load = useCallback(
    async (query = '') => {
      await runAction(
        'refresh',
        'Loading users and companies...',
        () => fetchAll(query),
        (n) => `Loaded ${n} user account${n === 1 ? '' : 's'}.`
      );
    },
    [fetchAll, runAction]
  );

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [uRes, tRes] = await Promise.all([
          fetch('/api/admin/users', { cache: 'no-store' }),
          fetch('/api/admin/tenants', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        const uBody = await readApiJson<{ data?: UserRow[]; error?: string }>(uRes, 'Could not load users');
        const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
        if (!cancelled) {
          setUsers(uBody.data ?? []);
          setTenants(tBody.data ?? []);
        }
      } catch (err) {
        if (!cancelled) {
          setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Could not load users.' });
        }
      }
    }
    void init();
    return () => {
      cancelled = true;
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [setFeedback]);

  // Fetch live detail when View modal is open
  const viewUserId = activeModal?.type === 'view' ? activeModal.user.id : null;
  useEffect(() => {
    if (!viewUserId) return;
    let cancelled = false;
    async function fetchDetail() {
      setViewLoading(true);
      try {
        const res = await fetch(`/api/admin/users/${viewUserId}`, { cache: 'no-store' });
        const body = await readApiJson<{ data?: UserDetail; error?: string }>(res, 'Could not load user details');
        if (!cancelled) setViewDetail(body.data ?? null);
      } catch (err) {
        if (!cancelled) {
          setModalFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Could not load user details.' });
        }
      } finally {
        if (!cancelled) setViewLoading(false);
      }
    }
    void fetchDetail();
    return () => {
      cancelled = true;
    };
  }, [viewUserId]);

  const rolesTargetUser = useMemo(() => {
    if (activeModal?.type !== 'roles') return null;
    return users.find((u) => u.id === activeModal.userId) ?? null;
  }, [activeModal, users]);

  const closeModal = useCallback(() => {
    setActiveModal(null);
    setModalFeedback(null);
    setViewDetail(null);
    setCopiedId(false);
    setShowCreatePwd(false);
    setShowEditPwd(false);
  }, []);

  const openCreateModal = useCallback(() => {
    setCreateName('');
    setCreateEmail('');
    setCreatePassword('');
    setShowCreatePwd(false);
    setCreatePlatformRole('');
    setCreateTenantId('');
    setCreateTenantRole('agent');
    setModalFeedback(null);
    setActiveModal({ type: 'create' });
  }, []);

  const openViewModal = useCallback((u: UserRow) => {
    setViewDetail(null);
    setCopiedId(false);
    setModalFeedback(null);
    setActiveModal({ type: 'view', user: u });
  }, []);

  const openEditModal = useCallback((u: UserRow) => {
    setEditName(u.fullName || '');
    setEditEmail(u.email);
    setEditPassword('');
    setShowEditPwd(false);
    setModalFeedback(null);
    setActiveModal({ type: 'edit', user: u });
  }, []);

  const openRolesModal = useCallback((u: UserRow) => {
    setAssignPlatformRole('');
    setAssignTenantId('');
    setAssignTenantRole('agent');
    setModalFeedback(null);
    setActiveModal({ type: 'roles', userId: u.id });
  }, []);

  const openStatusModal = useCallback((u: UserRow) => {
    setModalFeedback(null);
    setActiveModal({ type: 'status', user: u, nextAction: u.isBanned ? 'activate' : 'suspend' });
  }, []);

  const openDeleteModal = useCallback((u: UserRow) => {
    setConfirmEmail('');
    setDeleteSoloTenant(true);
    setModalFeedback(null);
    setActiveModal({ type: 'delete', user: u });
  }, []);

  const isCreateDirty =
    activeModal?.type === 'create' &&
    Boolean(createName.trim() || createEmail.trim() || createPassword || createPlatformRole || createTenantId);

  const isEditDirty =
    activeModal?.type === 'edit' &&
    (editName.trim() !== (activeModal.user.fullName || '').trim() ||
      editEmail.trim().toLowerCase() !== activeModal.user.email.toLowerCase() ||
      editPassword.length > 0);

  async function handleSearchChange(val: string) {
    setSearch(val);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      void load(val);
    }, 280);
  }

  async function runModalMutation<T>(
    key: string,
    loadingText: string,
    fn: () => Promise<T>,
    successText: string | ((result: T) => string),
    closeOnSuccess: boolean
  ): Promise<boolean> {
    setModalFeedback({ tone: 'loading', text: loadingText });
    try {
      const res = await runAction(key, loadingText, async () => {
        try {
          return await fn();
        } catch (innerErr) {
          const msg = innerErr instanceof Error ? innerErr.message : 'Request failed. Please try again.';
          setModalFeedback({ tone: 'err', text: msg });
          throw innerErr;
        }
      }, successText);
      if (res !== null) {
        if (closeOnSuccess) {
          closeModal();
        } else {
          const msg = typeof successText === 'function' ? successText(res) : successText;
          setModalFeedback({ tone: 'ok', text: msg });
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    const emailClean = createEmail.trim();
    const nameClean = createName.trim();
    if (nameClean.length < 2) {
      setModalFeedback({ tone: 'err', text: 'Full name must be at least 2 characters.' });
      return;
    }
    if (createPassword.length < 8) {
      setModalFeedback({ tone: 'err', text: 'Initial password must be at least 8 characters.' });
      return;
    }
    await runModalMutation(
      'user:create',
      `Creating user account ${emailClean}...`,
      async () => {
        const res = await fetch('/api/admin/users', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: emailClean,
            password: createPassword,
            fullName: nameClean,
            platformRole: createPlatformRole || null,
            tenantId: createTenantId || null,
            tenantRole: createTenantId ? createTenantRole : undefined,
          }),
        });
        await readApiJson(res, 'Could not create user');
        await fetchAll(search);
        return true;
      },
      `User account ${emailClean} created & email-confirmed.`,
      true
    );
  }

  async function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (activeModal?.type !== 'edit') return;
    const target = activeModal.user;
    const payload: Record<string, unknown> = {};
    if (editName.trim() !== (target.fullName || '').trim()) {
      if (editName.trim().length < 2) {
        setModalFeedback({ tone: 'err', text: 'Full name must be at least 2 characters.' });
        return;
      }
      payload.fullName = editName.trim();
    }
    if (editEmail.trim().toLowerCase() !== target.email.toLowerCase()) {
      if (!editEmail.trim()) {
        setModalFeedback({ tone: 'err', text: 'Email address cannot be empty.' });
        return;
      }
      payload.email = editEmail.trim();
    }
    if (editPassword.length > 0) {
      if (editPassword.length < 8) {
        setModalFeedback({ tone: 'err', text: 'New password must be at least 8 characters.' });
        return;
      }
      payload.newPassword = editPassword;
    }
    if (Object.keys(payload).length === 0) {
      setModalFeedback({ tone: 'warn', text: 'Make at least one change before saving.' });
      return;
    }
    await runModalMutation(
      'user:edit',
      `Updating user profile for ${target.email}...`,
      async () => {
        const res = await fetch(`/api/admin/users/${target.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await readApiJson(res, 'Could not update user');
        await fetchAll(search);
        return true;
      },
      `User profile for ${target.email} updated across the platform.`,
      true
    );
  }

  async function submitRoleOrStatus(
    id: string,
    payload: Record<string, unknown>,
    loadingText: string,
    successText: string,
    closeOnSuccess: boolean
  ) {
    await runModalMutation(
      `user:action:${id}`,
      loadingText,
      async () => {
        const res = await fetch(`/api/admin/users/${id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await readApiJson(res, 'Action failed');
        await fetchAll(search);
        return true;
      },
      successText,
      closeOnSuccess
    );
  }

  async function submitDelete() {
    if (activeModal?.type !== 'delete') return;
    const target = activeModal.user;
    if (confirmEmail.trim().toLowerCase() !== target.email.toLowerCase()) {
      setModalFeedback({ tone: 'err', text: `Type "${target.email}" exactly to confirm deletion.` });
      return;
    }
    await runModalMutation(
      `user:delete:${target.id}`,
      `Deleting user ${target.email} and cleaning linked records...`,
      async () => {
        const res = await fetch(`/api/admin/users/${target.id}`, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ confirmEmail: confirmEmail.trim(), deleteSoloTenant }),
        });
        const body = await readApiJson<{
          error?: string;
          deletedSoloTenantIds?: string[];
          transferredAccounts?: string[];
          removedStorageFiles?: number;
        }>(res, 'Could not delete user');
        await fetchAll(search);
        const notes: string[] = [`User ${target.email} deleted cleanly.`];
        if ((body.deletedSoloTenantIds?.length ?? 0) > 0) {
          notes.push(`Removed ${body.deletedSoloTenantIds?.length} solo workspace(s).`);
        }
        if ((body.transferredAccounts?.length ?? 0) > 0) {
          notes.push(`Transferred ${body.transferredAccounts?.length} shared account owner(s).`);
        }
        if ((body.removedStorageFiles ?? 0) > 0) {
          notes.push(`Cleaned ${body.removedStorageFiles} uploaded file(s).`);
        }
        return notes.join(' ');
      },
      (msg) => msg,
      true
    );
  }

  const deleteMatches =
    activeModal?.type === 'delete' &&
    confirmEmail.trim().toLowerCase() === activeModal.user.email.toLowerCase();

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
            <Users className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            User &amp; Role Management ({users.length})
          </h2>
          <p className="text-sm text-muted-foreground">
            Manage platform users, profiles, passwords, roles, companies, and safe deletions using responsive popup modals.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:w-60 sm:flex-initial">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <input
              value={search}
              onChange={(e) => void handleSearchChange(e.target.value)}
              placeholder="Search email or name..."
              aria-label="Search users by email or name"
              className="min-h-[40px] w-full rounded-lg border border-border bg-card py-1.5 pr-3 pl-8 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C] sm:min-h-[36px]"
            />
          </div>
          <button
            type="button"
            onClick={() => void load(search)}
            disabled={busyKey === 'refresh'}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60 sm:min-h-[36px]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#006B5C] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-[#00584B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C] sm:min-h-[36px]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Create User
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* Desktop / Tablet Table */}
      <div
        className="hidden overflow-x-auto rounded-xl border border-border bg-card md:block"
        tabIndex={0}
        aria-label="Platform users table"
      >
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-3">User</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Platform Roles</th>
              <th className="px-4 py-3">Companies</th>
              <th className="px-4 py-3">Last Login</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {users.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  No users found{search.trim() ? ` matching "${search.trim()}"` : ''}.
                </td>
              </tr>
            ) : (
              users.map((u) => (
                <tr key={u.id} className="hover:bg-muted/25">
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => openViewModal(u)}
                      className="text-left hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
                    >
                      <p className="font-semibold text-foreground">{u.fullName || 'Unnamed user'}</p>
                      <p className="font-mono text-xs text-muted-foreground">{u.email}</p>
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill status={u.isBanned ? 'suspended' : 'active'} />
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {u.platformRoles.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {u.platformRoles.map((r) => (
                          <span
                            key={r}
                            className="rounded bg-[#E6F4EE] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#B2F5EA]"
                          >
                            {r}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {u.memberships.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <div className="space-y-0.5">
                        {u.memberships.map((m) => (
                          <div key={m.id} className="font-mono text-[11px]">
                            {m.tenantSlug}: <strong>{m.role}</strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">{formatDateTime(u.lastSignInAt)}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => openViewModal(u)}
                        aria-label={`View ${u.email}`}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
                      >
                        <Eye className="h-3 w-3" aria-hidden="true" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(u)}
                        aria-label={`Edit ${u.email}`}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => openRolesModal(u)}
                        aria-label={`Manage roles for ${u.email}`}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
                      >
                        <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                        Roles
                      </button>
                      <button
                        type="button"
                        onClick={() => openStatusModal(u)}
                        aria-label={`${u.isBanned ? 'Activate' : 'Suspend'} ${u.email}`}
                        className={`inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted ${
                          u.isBanned ? 'text-[#006B5C]' : 'text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {u.isBanned ? <UserCheck className="h-3 w-3" aria-hidden="true" /> : <UserX className="h-3 w-3" aria-hidden="true" />}
                        {u.isBanned ? 'Activate' : 'Suspend'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openDeleteModal(u)}
                        aria-label={`Delete ${u.email}`}
                        className="inline-flex items-center gap-1 rounded-md border border-[#BA1A1A]/30 bg-background px-2.5 py-1 text-xs font-medium text-[#BA1A1A] hover:bg-[#FFEDE9]/60"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile Responsive Cards (< md) */}
      <div className="space-y-3 md:hidden" aria-label="Platform users list">
        {users.length === 0 ? (
          <div className="rounded-xl border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
            No users found{search.trim() ? ` matching "${search.trim()}"` : ''}.
          </div>
        ) : (
          users.map((u) => (
            <article key={u.id} className="space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => openViewModal(u)}
                    className="block max-w-full truncate text-left text-sm font-bold text-foreground hover:underline"
                  >
                    {u.fullName || 'Unnamed user'}
                  </button>
                  <p className="truncate font-mono text-xs text-muted-foreground">{u.email}</p>
                </div>
                <StatusPill status={u.isBanned ? 'suspended' : 'active'} />
              </div>

              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {u.platformRoles.map((r) => (
                  <span
                    key={r}
                    className="rounded bg-[#E6F4EE] px-2 py-0.5 font-mono font-semibold text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#B2F5EA]"
                  >
                    {r}
                  </span>
                ))}
                {u.memberships.map((m) => (
                  <span key={m.id} className="rounded border border-border bg-background px-2 py-0.5 font-mono">
                    {m.tenantSlug}: <strong>{m.role}</strong>
                  </span>
                ))}
                {u.platformRoles.length === 0 && u.memberships.length === 0 && (
                  <span className="text-muted-foreground">No platform or company roles</span>
                )}
              </div>

              <p className="text-[11px] text-muted-foreground">Last login: {formatDateTime(u.lastSignInAt)}</p>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => openViewModal(u)}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-muted"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  View
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(u)}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-muted"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => openRolesModal(u)}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-muted"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Roles
                </button>
                <button
                  type="button"
                  onClick={() => openStatusModal(u)}
                  className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-muted ${
                    u.isBanned ? 'text-[#006B5C]' : 'text-amber-800 dark:text-amber-300'
                  }`}
                >
                  {u.isBanned ? <UserCheck className="h-3.5 w-3.5" aria-hidden="true" /> : <UserX className="h-3.5 w-3.5" aria-hidden="true" />}
                  {u.isBanned ? 'Activate' : 'Suspend'}
                </button>
                <button
                  type="button"
                  onClick={() => openDeleteModal(u)}
                  className="col-span-2 inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#BA1A1A]/30 bg-background px-3 text-xs font-semibold text-[#BA1A1A] hover:bg-[#FFEDE9]/60"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete User
                </button>
              </div>
            </article>
          ))
        )}
      </div>

      {/* === 1. CREATE USER MODAL === */}
      <AdminModal
        open={activeModal?.type === 'create'}
        onClose={closeModal}
        title="Create New User Account"
        subtitle="Account is created pre-confirmed and immediately usable."
        icon={<UserPlus className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
        size="lg"
        busy={busyKey === 'user:create'}
        isDirty={isCreateDirty}
        footer={
          <>
            <button
              type="button"
              disabled={busyKey === 'user:create'}
              onClick={closeModal}
              className="min-h-[42px] rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60 sm:min-h-[38px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="bizvoxa-create-user-form"
              disabled={busyKey === 'user:create'}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60 sm:min-h-[38px]"
            >
              {busyKey === 'user:create' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {busyKey === 'user:create' ? 'Creating User...' : 'Create User'}
            </button>
          </>
        }
      >
        <form id="bizvoxa-create-user-form" onSubmit={(e) => void submitCreate(e)} className="space-y-4">
          <AdminFeedbackBanner feedback={modalFeedback} onDismiss={() => setModalFeedback(null)} />
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-xs font-semibold text-foreground">
              Full Name *
              <input
                data-autofocus="true"
                required
                minLength={2}
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder="e.g. Ayesha Khan"
                className="mt-1.5 min-h-[42px] w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
              />
            </label>
            <label className="text-xs font-semibold text-foreground">
              Email Address *
              <input
                required
                type="email"
                value={createEmail}
                onChange={(e) => setCreateEmail(e.target.value)}
                placeholder="user@company.com"
                className="mt-1.5 min-h-[42px] w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
              />
            </label>
            <label className="text-xs font-semibold text-foreground sm:col-span-2">
              Initial Password (min 8 characters) *
              <div className="relative mt-1.5">
                <input
                  required
                  type={showCreatePwd ? 'text' : 'password'}
                  minLength={8}
                  value={createPassword}
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="Enter a strong initial password"
                  className="min-h-[42px] w-full rounded-lg border border-border bg-background py-2 pr-11 pl-3 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
                />
                <button
                  type="button"
                  onClick={() => setShowCreatePwd((v) => !v)}
                  aria-label={showCreatePwd ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  {showCreatePwd ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
            </label>
            <label className="text-xs font-semibold text-foreground">
              Platform Role (optional)
              <select
                value={createPlatformRole}
                onChange={(e) => setCreatePlatformRole(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
              >
                <option value="">None (regular user)</option>
                {PLATFORM_ROLE_LIST.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-semibold text-foreground">
              Assign Company (optional)
              <select
                value={createTenantId}
                onChange={(e) => setCreateTenantId(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
              >
                <option value="">No company yet</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.slug})
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-semibold text-foreground sm:col-span-2">
              Company Role {createTenantId ? '' : '(select a company above first)'}
              <select
                disabled={!createTenantId}
                value={createTenantRole}
                onChange={(e) => setCreateTenantRole(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
              >
                {TENANT_ROLE_LIST.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </label>
          </div>
        </form>
      </AdminModal>

      {/* === 2. VIEW USER DETAILS MODAL === */}
      <AdminModal
        open={activeModal?.type === 'view'}
        onClose={closeModal}
        title={activeModal?.type === 'view' ? activeModal.user.fullName || 'User Details' : 'User Details'}
        subtitle={activeModal?.type === 'view' ? activeModal.user.email : undefined}
        icon={<Eye className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
        size="lg"
        footer={
          activeModal?.type === 'view' ? (
            <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={() => openDeleteModal(activeModal.user)}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#BA1A1A]/35 px-3.5 py-2 text-xs font-semibold text-[#BA1A1A] hover:bg-[#FFEDE9]/60 sm:min-h-[36px]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete
              </button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <button
                  type="button"
                  onClick={() => openRolesModal(activeModal.user)}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3.5 py-2 text-xs font-semibold hover:bg-muted sm:min-h-[36px]"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Manage Roles
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(activeModal.user)}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] sm:min-h-[36px]"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit User
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        {activeModal?.type === 'view' && (
          <div className="space-y-4">
            <AdminFeedbackBanner feedback={modalFeedback} onDismiss={() => setModalFeedback(null)} />

            {viewLoading && (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#006B5C]" aria-hidden="true" />
                Fetching latest account details...
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={(viewDetail?.isBanned ?? activeModal.user.isBanned) ? 'suspended' : 'active'} />
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  (viewDetail?.emailConfirmed ?? activeModal.user.emailConfirmed)
                    ? 'bg-[#E6F4EE] text-[#00473D]'
                    : 'bg-amber-500/15 text-amber-900 dark:text-amber-300'
                }`}
              >
                {(viewDetail?.emailConfirmed ?? activeModal.user.emailConfirmed) ? (
                  <>
                    <MailCheck className="h-3 w-3" aria-hidden="true" />
                    Email Verified
                  </>
                ) : (
                  <>
                    <MailWarning className="h-3 w-3" aria-hidden="true" />
                    Email Unverified
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(activeModal.user.id);
                  setCopiedId(true);
                  setTimeout(() => setCopiedId(false), 1800);
                }}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:bg-muted"
              >
                {copiedId ? <CheckCircle2 className="h-3 w-3 text-[#006B5C]" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}
                {copiedId ? 'Copied ID' : `${activeModal.user.id.slice(0, 8)}…`}
              </button>
            </div>

            <dl className="grid gap-3 rounded-xl border border-border bg-muted/20 p-4 text-xs sm:grid-cols-2">
              <div>
                <dt className="font-semibold text-muted-foreground">Full Name</dt>
                <dd className="mt-0.5 text-sm font-medium text-foreground">{viewDetail?.fullName || activeModal.user.fullName || '—'}</dd>
              </div>
              <div>
                <dt className="font-semibold text-muted-foreground">Email</dt>
                <dd className="mt-0.5 break-all font-mono text-foreground">{viewDetail?.email || activeModal.user.email}</dd>
              </div>
              <div>
                <dt className="font-semibold text-muted-foreground">Created At</dt>
                <dd className="mt-0.5 text-foreground">{formatDateTime(viewDetail?.createdAt ?? activeModal.user.createdAt)}</dd>
              </div>
              <div>
                <dt className="font-semibold text-muted-foreground">Last Sign-In</dt>
                <dd className="mt-0.5 text-foreground">{formatDateTime(viewDetail?.lastSignInAt ?? activeModal.user.lastSignInAt)}</dd>
              </div>
              <div>
                <dt className="font-semibold text-muted-foreground">Phone</dt>
                <dd className="mt-0.5 font-mono text-foreground">{viewDetail?.phone || '—'}</dd>
              </div>
              <div>
                <dt className="font-semibold text-muted-foreground">Audit Events</dt>
                <dd className="mt-0.5 text-foreground">
                  {viewDetail?.auditSummary ? (
                    <span>
                      <strong>{viewDetail.auditSummary.totalEvents}</strong>
                      {viewDetail.auditSummary.lastAction ? ` (last: ${viewDetail.auditSummary.lastAction})` : ''}
                    </span>
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
            </dl>

            <div className="space-y-2 rounded-xl border border-border bg-background p-4">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
                Platform Roles
              </h4>
              {(viewDetail?.platformRoles ?? activeModal.user.platformRoles).length === 0 ? (
                <p className="text-xs text-muted-foreground">No platform-level roles assigned.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {(viewDetail?.platformRoles ?? activeModal.user.platformRoles).map((r) => (
                    <span
                      key={r}
                      className="rounded-md bg-[#E6F4EE] px-2 py-1 font-mono text-xs font-semibold text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#B2F5EA]"
                    >
                      {r}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-xl border border-border bg-background p-4">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">
                <Building2 className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
                Company Memberships
              </h4>
              {(viewDetail?.memberships ?? activeModal.user.memberships).length === 0 ? (
                <p className="text-xs text-muted-foreground">Not assigned to any company workspace.</p>
              ) : (
                <ul className="divide-y divide-border/70">
                  {(viewDetail?.memberships ?? activeModal.user.memberships).map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-foreground">{m.tenantName}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">{m.tenantSlug}</p>
                      </div>
                      <span className="rounded bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold">
                        {m.role}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </AdminModal>

      {/* === 3. EDIT USER MODAL === */}
      <AdminModal
        open={activeModal?.type === 'edit'}
        onClose={closeModal}
        title="Edit User Profile"
        subtitle={activeModal?.type === 'edit' ? activeModal.user.email : undefined}
        icon={<Pencil className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
        size="md"
        busy={busyKey === 'user:edit'}
        isDirty={isEditDirty}
        footer={
          <>
            <button
              type="button"
              disabled={busyKey === 'user:edit'}
              onClick={closeModal}
              className="min-h-[42px] rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60 sm:min-h-[38px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="bizvoxa-edit-user-form"
              disabled={busyKey === 'user:edit'}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60 sm:min-h-[38px]"
            >
              {busyKey === 'user:edit' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {busyKey === 'user:edit' ? 'Saving Changes...' : 'Save Changes'}
            </button>
          </>
        }
      >
        <form id="bizvoxa-edit-user-form" onSubmit={(e) => void submitEdit(e)} className="space-y-4">
          <AdminFeedbackBanner feedback={modalFeedback} onDismiss={() => setModalFeedback(null)} />
          <label className="block text-xs font-semibold text-foreground">
            Full Name
            <input
              data-autofocus="true"
              required
              minLength={2}
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
            />
          </label>
          <label className="block text-xs font-semibold text-foreground">
            Email Address
            <input
              required
              type="email"
              value={editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
            />
          </label>
          <label className="block text-xs font-semibold text-foreground">
            New Password (optional, min 8 characters)
            <div className="relative mt-1.5">
              <input
                type={showEditPwd ? 'text' : 'password'}
                minLength={8}
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="Leave blank to keep unchanged"
                className="min-h-[42px] w-full rounded-lg border border-border bg-background py-2 pr-11 pl-3 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C]"
              />
              <button
                type="button"
                onClick={() => setShowEditPwd((v) => !v)}
                aria-label={showEditPwd ? 'Hide new password' : 'Show new password'}
                className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
              >
                {showEditPwd ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
          </label>
          <p className="text-[11px] text-muted-foreground">
            Profile updates sync across authentication and workspace profile records immediately.
          </p>
        </form>
      </AdminModal>

      {/* === 4. MANAGE ROLES & COMPANIES MODAL === */}
      <AdminModal
        open={activeModal?.type === 'roles' && Boolean(rolesTargetUser)}
        onClose={closeModal}
        title="Manage Roles & Companies"
        subtitle={rolesTargetUser ? `${rolesTargetUser.fullName || 'Unnamed'} · ${rolesTargetUser.email}` : undefined}
        icon={<ShieldAlert className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
        size="lg"
        busy={Boolean(rolesTargetUser && busyKey === `user:action:${rolesTargetUser.id}`)}
        footer={
          <button
            type="button"
            onClick={closeModal}
            className="min-h-[42px] rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold hover:bg-muted sm:min-h-[38px]"
          >
            Done
          </button>
        }
      >
        {rolesTargetUser && (
          <div className="space-y-5">
            <AdminFeedbackBanner feedback={modalFeedback} onDismiss={() => setModalFeedback(null)} />

            {/* Platform Roles */}
            <section className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
              <h4 className="text-sm font-bold text-foreground">Platform Roles</h4>
              {rolesTargetUser.platformRoles.length === 0 ? (
                <p className="text-xs text-muted-foreground">No platform roles currently assigned.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {rolesTargetUser.platformRoles.map((r) => (
                    <span
                      key={r}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#E6F4EE] px-2.5 py-1 font-mono text-xs font-semibold text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#B2F5EA]"
                    >
                      {r}
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`Revoke platform role ${r}`}
                        onClick={() =>
                          void submitRoleOrStatus(
                            rolesTargetUser.id,
                            { action: 'remove_platform_role', platformRole: r },
                            `Revoking platform role ${r}...`,
                            `Platform role "${r}" revoked.`,
                            false
                          )
                        }
                        className="rounded px-1 text-[#BA1A1A] hover:bg-[#FFEDE9] disabled:opacity-50"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-end">
                <label className="flex-1 text-xs font-semibold text-foreground">
                  Grant Platform Role
                  <select
                    value={assignPlatformRole}
                    onChange={(e) => setAssignPlatformRole(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-normal"
                  >
                    <option value="">Select platform role...</option>
                    {PLATFORM_ROLE_LIST.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!assignPlatformRole || isBusy}
                  onClick={() =>
                    void submitRoleOrStatus(
                      rolesTargetUser.id,
                      { action: 'assign_platform_role', platformRole: assignPlatformRole },
                      `Granting platform role ${assignPlatformRole}...`,
                      `Platform role "${assignPlatformRole}" granted.`,
                      false
                    )
                  }
                  className="min-h-[40px] rounded-lg bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
                >
                  Grant Role
                </button>
              </div>
            </section>

            {/* Company Memberships */}
            <section className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
              <h4 className="text-sm font-bold text-foreground">Company Memberships</h4>
              {rolesTargetUser.memberships.length === 0 ? (
                <p className="text-xs text-muted-foreground">Not linked to any company workspace.</p>
              ) : (
                <ul className="divide-y divide-border/70 rounded-lg border border-border bg-card">
                  {rolesTargetUser.memberships.map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-foreground">{m.tenantName}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          {m.tenantSlug} · role: <strong>{m.role}</strong>
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`Remove ${rolesTargetUser.email} from ${m.tenantSlug}`}
                        onClick={() =>
                          void submitRoleOrStatus(
                            rolesTargetUser.id,
                            { action: 'remove_membership', membershipId: m.id },
                            `Removing from ${m.tenantSlug}...`,
                            `Removed from ${m.tenantSlug}.`,
                            false
                          )
                        }
                        className="min-h-[34px] rounded-md border border-[#BA1A1A]/35 px-2.5 py-1 text-xs font-semibold text-[#BA1A1A] hover:bg-[#FFEDE9]/60 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="grid gap-2 pt-1 sm:grid-cols-[1fr_140px_auto] sm:items-end">
                <label className="text-xs font-semibold text-foreground">
                  Company
                  <select
                    value={assignTenantId}
                    onChange={(e) => setAssignTenantId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-normal"
                  >
                    <option value="">Select company...</option>
                    {tenants.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-semibold text-foreground">
                  Company Role
                  <select
                    value={assignTenantRole}
                    onChange={(e) => setAssignTenantRole(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-normal"
                  >
                    {TENANT_ROLE_LIST.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!assignTenantId || isBusy}
                  onClick={() =>
                    void submitRoleOrStatus(
                      rolesTargetUser.id,
                      { action: 'assign_tenant', tenantId: assignTenantId, tenantRole: assignTenantRole },
                      'Updating company membership...',
                      'Company membership updated.',
                      false
                    )
                  }
                  className="min-h-[40px] rounded-lg bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
                >
                  Assign
                </button>
              </div>
            </section>
          </div>
        )}
      </AdminModal>

      {/* === 5. SUSPEND / ACTIVATE CONFIRMATION MODAL === */}
      <AdminModal
        open={activeModal?.type === 'status'}
        onClose={closeModal}
        title={
          activeModal?.type === 'status'
            ? activeModal.nextAction === 'suspend'
              ? 'Suspend User Account'
              : 'Reactivate User Account'
            : 'Update Status'
        }
        subtitle={activeModal?.type === 'status' ? activeModal.user.email : undefined}
        icon={
          activeModal?.type === 'status' && activeModal.nextAction === 'activate' ? (
            <UserCheck className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
          ) : (
            <UserX className="h-5 w-5 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          )
        }
        role="alertdialog"
        tone={activeModal?.type === 'status' && activeModal.nextAction === 'suspend' ? 'warn' : 'default'}
        size="sm"
        busy={activeModal?.type === 'status' && busyKey === `user:action:${activeModal.user.id}`}
        footer={
          activeModal?.type === 'status' ? (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={closeModal}
                className="min-h-[42px] rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60 sm:min-h-[38px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void submitRoleOrStatus(
                    activeModal.user.id,
                    { action: activeModal.nextAction },
                    activeModal.nextAction === 'suspend'
                      ? `Suspending ${activeModal.user.email}...`
                      : `Reactivating ${activeModal.user.email}...`,
                    activeModal.nextAction === 'suspend'
                      ? `${activeModal.user.email} suspended.`
                      : `${activeModal.user.email} reactivated.`,
                    true
                  )
                }
                className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 sm:min-h-[38px] ${
                  activeModal.nextAction === 'suspend' ? 'bg-amber-700 hover:bg-amber-800' : 'bg-[#006B5C] hover:bg-[#00584B]'
                }`}
              >
                {busyKey === `user:action:${activeModal.user.id}` && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                {activeModal.nextAction === 'suspend' ? 'Confirm Suspend' : 'Confirm Activate'}
              </button>
            </>
          ) : undefined
        }
      >
        {activeModal?.type === 'status' && (
          <div className="space-y-3">
        <AdminFeedbackBanner feedback={modalFeedback} onDismiss={() => setModalFeedback(null)} />
            <p className="text-sm text-foreground">
              {activeModal.nextAction === 'suspend'
                ? `Suspending ${activeModal.user.email} immediately blocks their ability to sign in across BizVoxa until reactivated. Company data and history stay intact.`
                : `Reactivating ${activeModal.user.email} restores sign-in access using their existing roles and memberships.`}
            </p>
          </div>
        )}
      </AdminModal>

      {/* === 6. DELETE USER CONFIRMATION MODAL === */}
      <AdminModal
        open={activeModal?.type === 'delete'}
        onClose={closeModal}
        title="Permanently Delete User"
        subtitle={activeModal?.type === 'delete' ? activeModal.user.email : undefined}
        icon={<Trash2 className="h-5 w-5 text-[#BA1A1A]" aria-hidden="true" />}
        role="alertdialog"
        tone="danger"
        size="md"
        busy={activeModal?.type === 'delete' && busyKey === `user:delete:${activeModal.user.id}`}
        footer={
          activeModal?.type === 'delete' ? (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={closeModal}
                className="min-h-[42px] rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60 sm:min-h-[38px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBusy || !deleteMatches}
                onClick={() => void submitDelete()}
                className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[#BA1A1A] px-4 py-2 text-sm font-semibold text-white hover:bg-[#9B1515] disabled:opacity-50 sm:min-h-[38px]"
              >
                {busyKey === `user:delete:${activeModal.user.id}` && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                {busyKey === `user:delete:${activeModal.user.id}` ? 'Deleting User...' : 'Permanently Delete'}
              </button>
            </>
          ) : undefined
        }
      >
        {activeModal?.type === 'delete' && (
          <div className="space-y-4">
            <AdminFeedbackBanner feedback={modalFeedback} onDismiss={() => setModalFeedback(null)} />
            <div className="rounded-lg border border-[#BA1A1A]/30 bg-[#FFEDE9]/60 p-3 text-xs leading-relaxed text-[#5D1807] dark:bg-[#5D1807]/25 dark:text-[#FFDAD3]">
              This permanently removes the authentication user and profile. Shared company accounts automatically transfer ownership to another member inside the same company — unrelated users and tenants are never touched.
            </div>
            <label className="flex items-start gap-2.5 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                checked={deleteSoloTenant}
                onChange={(e) => setDeleteSoloTenant(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#BA1A1A]"
              />
              <span>
                Also remove solo unshared workspace &amp; uploaded proof files (only if this user is the sole member).
              </span>
            </label>
            <label className="block text-xs font-semibold text-foreground">
              Type <span className="font-mono text-[#BA1A1A]">{activeModal.user.email}</span> to confirm
              <input
                data-autofocus="true"
                value={confirmEmail}
                onChange={(e) => setConfirmEmail(e.target.value)}
                placeholder={activeModal.user.email}
                autoComplete="off"
                className="mt-1.5 min-h-[42px] w-full rounded-lg border border-[#BA1A1A]/40 bg-background px-3 py-2 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BA1A1A]"
              />
            </label>
          </div>
        )}
      </AdminModal>
    </div>
  );
}
