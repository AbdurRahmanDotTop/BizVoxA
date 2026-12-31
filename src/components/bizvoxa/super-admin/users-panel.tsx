'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Pencil, Plus, RefreshCw, Search, ShieldAlert, Trash2, Users, X } from 'lucide-react';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './admin-ui';
import {
  PLATFORM_ROLE_LIST,
  TENANT_ROLE_LIST,
  StatusPill,
  formatDateTime,
  type TenantRow,
  type UserRow,
} from './types';

export function UsersPanel() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [deleteSoloTenant, setDeleteSoloTenant] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Create form
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [platformRole, setPlatformRole] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [tenantRole, setTenantRole] = useState('agent');

  // Edit user drawer
  const [editTarget, setEditTarget] = useState<UserRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPassword, setEditPassword] = useState('');

  // Role & company management
  const [assignUserId, setAssignUserId] = useState<string | null>(null);
  const [assignTenantId, setAssignTenantId] = useState('');
  const [assignTenantRole, setAssignTenantRole] = useState('agent');
  const [assignPlatformRole, setAssignPlatformRole] = useState('');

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

  const load = useCallback(async (query = '') => {
    await runAction('refresh', 'Loading users and companies...', () => fetchAll(query), (n) => `Loaded ${n} user accounts.`);
  }, [fetchAll, runAction]);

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
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Could not load users.' });
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [setFeedback]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'user:create',
      `Creating user account ${email}...`,
      async () => {
        const res = await fetch('/api/admin/users', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email,
            password,
            fullName,
            platformRole: platformRole || null,
            tenantId: tenantId || null,
            tenantRole,
          }),
        });
        await readApiJson(res, 'Could not create user');
        await fetchAll(search);
        return true;
      },
      `User account ${email} created & confirmed.`
    );
    if (ok) {
      setEmail('');
      setPassword('');
      setFullName('');
      setPlatformRole('');
      setTenantId('');
    }
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    const payload: Record<string, unknown> = {};
    if (editName.trim() && editName.trim() !== editTarget.fullName) payload.fullName = editName.trim();
    if (editEmail.trim() && editEmail.trim().toLowerCase() !== editTarget.email.toLowerCase()) payload.email = editEmail.trim();
    if (editPassword.trim()) payload.newPassword = editPassword.trim();
    if (Object.keys(payload).length === 0) {
      setFeedback({ tone: 'err', text: 'Make at least one change before saving.' });
      return;
    }
    const target = editTarget;
    const ok = await runAction(
      'user:edit',
      `Updating user ${target.email}...`,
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
      `User profile for ${target.email} updated cleanly across platform.`
    );
    if (ok) {
      setEditTarget(null);
      setEditPassword('');
    }
  }

  async function userAction(id: string, payload: Record<string, unknown>, msg: string) {
    await runAction(
      `user:action:${id}`,
      'Updating user roles and status...',
      async () => {
        const res = await fetch(`/api/admin/users/${id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await readApiJson(res, 'Action failed');
        await fetchAll(search);
      },
      msg
    );
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const ok = await runAction(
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
        if ((body.deletedSoloTenantIds?.length ?? 0) > 0) notes.push(`Removed ${body.deletedSoloTenantIds?.length} solo workspace(s).`);
        if ((body.transferredAccounts?.length ?? 0) > 0) notes.push(`Transferred ${body.transferredAccounts?.length} shared account owner(s).`);
        if ((body.removedStorageFiles ?? 0) > 0) notes.push(`Cleaned ${body.removedStorageFiles} uploaded file(s).`);
        return notes.join(' ');
      },
      (msg) => msg
    );
    if (ok) {
      setDeleteTarget(null);
      setConfirmEmail('');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
            <Users className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            User &amp; Role Management ({users.length})
          </h2>
          <p className="text-sm text-muted-foreground">
            Full CRUD: create, edit profile/password, suspend/activate, manage roles &amp; companies, or safely delete users with FK &amp; storage cleanup.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                void load(e.target.value);
              }}
              placeholder="Search email or name..."
              className="rounded-lg border border-border bg-card py-1.5 pr-3 pl-8 text-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => void load(search)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      <form onSubmit={(e) => void handleCreate(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-3">
        <div className="sm:col-span-2 lg:col-span-3">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
            <Plus className="h-4 w-4 text-[#006B5C]" />
            Create New User Account
          </h3>
        </div>
        <label className="text-xs font-medium">
          Full Name
          <input required minLength={2} value={fullName} onChange={(e) => setFullName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        </label>
        <label className="text-xs font-medium">
          Email
          <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        </label>
        <label className="text-xs font-medium">
          Initial Password (min 8 chars)
          <input required type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        </label>
        <label className="text-xs font-medium">
          Platform Role (optional)
          <select value={platformRole} onChange={(e) => setPlatformRole(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">None (regular user)</option>
            {PLATFORM_ROLE_LIST.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium">
          Assign Company (optional)
          <select value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">No company yet</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}
          </select>
        </label>
        <label className="text-xs font-medium">
          Company Role
          <select value={tenantRole} onChange={(e) => setTenantRole(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
            {TENANT_ROLE_LIST.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <div className="sm:col-span-2 lg:col-span-3 flex justify-end">
          <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95 disabled:opacity-60">
            {busyKey === 'user:create' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busyKey === 'user:create' ? 'Creating User...' : 'Create User'}
          </button>
        </div>
      </form>

      {editTarget && (
        <form onSubmit={(e) => void handleEditSave(e)} className="rounded-xl border border-[#006B5C]/40 bg-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
              <Pencil className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
              Edit User: {editTarget.email}
            </h3>
            <button type="button" onClick={() => setEditTarget(null)} aria-label="Close edit user" className="rounded p-1 hover:bg-muted">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium">
              Full Name
              <input value={editName} onChange={(e) => setEditName(e.target.value)} minLength={2} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium">
              Email Address
              <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium">
              New Password (optional, min 8)
              <input type="password" minLength={8} value={editPassword} onChange={(e) => setEditPassword(e.target.value)} placeholder="Leave blank to keep unchanged" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditTarget(null)} className="rounded-md border border-border px-3 py-1.5 text-xs">Cancel</button>
            <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-60">
              {busyKey === 'user:edit' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {busyKey === 'user:edit' ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Platform users table">
        <table className="w-full min-w-[780px] text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-3">User</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Platform Roles</th>
              <th className="px-4 py-3">Companies</th>
              <th className="px-4 py-3">Last Login</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3">
                  <p className="font-semibold text-foreground">{u.fullName || '—'}</p>
                  <p className="font-mono text-xs text-muted-foreground">{u.email}</p>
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
                        <span key={r} className="rounded bg-[#E6F4EE] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#00473D]">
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
                    u.memberships.map((m) => (
                      <div key={m.id} className="flex items-center gap-1.5 font-mono text-[11px]">
                        <span>{m.tenantSlug}: <strong>{m.role}</strong></span>
                        <button
                          type="button"
                          onClick={() => void userAction(u.id, { action: 'remove_membership', membershipId: m.id }, `Removed ${u.email} from ${m.tenantSlug}.`)}
                          aria-label={`Remove ${u.email} from ${m.tenantSlug}`}
                          className="text-[#BA1A1A] hover:underline"
                        >
                          ×
                        </button>
                      </div>
                    ))
                  )}
                </td>
                <td className="px-4 py-3 text-xs text-muted-foreground">{formatDateTime(u.lastSignInAt)}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditTarget(u);
                        setEditName(u.fullName || '');
                        setEditEmail(u.email);
                        setEditPassword('');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssignUserId(assignUserId === u.id ? null : u.id)}
                      className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                    >
                      Roles
                    </button>
                    {u.isBanned ? (
                      <button
                        type="button"
                        onClick={() => void userAction(u.id, { action: 'activate' }, `${u.email} reactivated.`)}
                        className="rounded border border-border px-2 py-1 text-xs text-[#006B5C] hover:bg-muted"
                      >
                        Activate
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void userAction(u.id, { action: 'suspend' }, `${u.email} suspended.`)}
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        Suspend
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteTarget(u);
                        setConfirmEmail('');
                        setDeleteSoloTenant(true);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-[#BA1A1A] hover:bg-muted"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {assignUserId && (
        <div className="rounded-xl border border-border bg-card p-5 space-y-4">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <ShieldAlert className="h-4 w-4 text-[#006B5C]" />
            Manage Roles &amp; Company Assignment
          </h3>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex-1 text-xs font-medium">
                Platform Role
                <select value={assignPlatformRole} onChange={(e) => setAssignPlatformRole(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
                  <option value="">Select role...</option>
                  {PLATFORM_ROLE_LIST.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
              <button
                type="button"
                disabled={!assignPlatformRole}
                onClick={() => void userAction(assignUserId, { action: 'assign_platform_role', platformRole: assignPlatformRole }, 'Platform role granted.')}
                className="rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                Grant
              </button>
              <button
                type="button"
                disabled={!assignPlatformRole}
                onClick={() => void userAction(assignUserId, { action: 'remove_platform_role', platformRole: assignPlatformRole }, 'Platform role revoked.')}
                className="rounded-md border border-border px-3 py-1.5 text-xs disabled:opacity-50"
              >
                Revoke
              </button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex-1 text-xs font-medium">
                Company
                <select value={assignTenantId} onChange={(e) => setAssignTenantId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
                  <option value="">Select company...</option>
                  {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label className="text-xs font-medium">
                Role
                <select value={assignTenantRole} onChange={(e) => setAssignTenantRole(e.target.value)} className="mt-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
                  {TENANT_ROLE_LIST.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
              <button
                type="button"
                disabled={!assignTenantId}
                onClick={() => void userAction(assignUserId, { action: 'assign_tenant', tenantId: assignTenantId, tenantRole: assignTenantRole }, 'Company membership updated.')}
                className="rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                Assign
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div role="dialog" aria-modal="true" className="rounded-xl border border-[#BA1A1A]/40 bg-[#FFEDE9] p-5 text-[#5D1807]">
          <h3 className="text-sm font-bold">Confirm User Deletion: {deleteTarget.email}</h3>
          <p className="mt-1 text-xs">
            Shared company accounts automatically transfer ownership to another member inside the same company — unrelated users and tenants are never touched.
          </p>
          <label className="mt-2 inline-flex items-center gap-2 text-xs font-medium">
            <input type="checkbox" checked={deleteSoloTenant} onChange={(e) => setDeleteSoloTenant(e.target.checked)} />
            Also remove solo unshared workspace &amp; uploaded proof files (if this user is the only member)
          </label>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <input
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              placeholder={deleteTarget.email}
              className="rounded-md border border-[#9A4430]/40 bg-white px-3 py-1.5 font-mono text-sm text-[#101828]"
            />
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleDelete()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#BA1A1A] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              {busyKey === `user:delete:${deleteTarget.id}` && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {busyKey === `user:delete:${deleteTarget.id}` ? 'Deleting...' : 'Permanently Delete'}
            </button>
            <button type="button" onClick={() => setDeleteTarget(null)} className="rounded-md border border-[#9A4430]/40 bg-white px-3 py-1.5 text-xs text-[#101828]">
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
