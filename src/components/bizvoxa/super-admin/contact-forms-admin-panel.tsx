'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  FileText,
  Loader2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import { AdminFeedbackBanner, AdminModal, readApiJson, useAdminAction } from './admin-ui';
import { ContactFormsManager } from '@/components/contacts/contact-forms-manager';
import { StatusPill, formatDateTime } from './types';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_CONTACT_FORM_FIELDS,
  DEFAULT_THANK_YOU,
  type ContactFormRecord,
} from '@/lib/contacts/public-forms';

interface TenantLite {
  id: string;
  name: string;
  slug: string;
}

interface AdminSubRow {
  id: string;
  form_id: string;
  tenantName: string;
  formName: string;
  was_duplicate_match: boolean;
  match_reason: string | null;
  values_json: Record<string, string>;
  assigned_tags: string[];
  status: string;
  created_at: string;
}

interface AdminContactRow {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
  company: string | null;
  tags: Array<{ id: string; name: string; color: string }>;
  created_at: string;
}

type AdminCfTab = 'forms' | 'submissions' | 'contacts';

export function ContactFormsAdminPanel() {
  const [tab, setTab] = useState<AdminCfTab>('forms');
  const [tenants, setTenants] = useState<TenantLite[]>([]);
  const [forms, setForms] = useState<ContactFormRecord[]>([]);
  const [submissions, setSubmissions] = useState<AdminSubRow[]>([]);
  const [tenantFilter, setTenantFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [editingFormId, setEditingFormId] = useState<string | null>(null);
  const [createFormOpen, setCreateFormOpen] = useState(false);
  const [newFormTenantId, setNewFormTenantId] = useState('');
  const [newFormName, setNewFormName] = useState('');
  const [deleteFormTarget, setDeleteFormTarget] = useState<ContactFormRecord | null>(null);

  // Tenant Contacts & Tags CRUD tab
  const [contactTenantId, setContactTenantId] = useState('');
  const [contacts, setContacts] = useState<AdminContactRow[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [contactModal, setContactModal] = useState<'create' | 'edit' | null>(null);
  const [editContact, setEditContact] = useState<AdminContactRow | null>(null);
  const [cName, setCName] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cCompany, setCCompany] = useState('');
  const [cTagsCsv, setCTagsCsv] = useState('');

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const loadForms = useCallback(async () => {
    const qs = new URLSearchParams();
    if (tenantFilter) qs.set('tenantId', tenantFilter);
    if (search.trim()) qs.set('search', search.trim());
    const res = await fetch(`/api/admin/contact-forms?${qs.toString()}`, { cache: 'no-store' });
    const body = await readApiJson<{
      data?: ContactFormRecord[];
      submissions?: AdminSubRow[];
      tenants?: TenantLite[];
      error?: string;
    }>(res, 'Could not load tenant contact forms');
    setForms(body.data ?? []);
    setSubmissions(body.submissions ?? []);
    const tList = body.tenants ?? [];
    setTenants(tList);
    if (!contactTenantId && tList[0]?.id) setContactTenantId(tList[0].id);
    if (!newFormTenantId && tList[0]?.id) setNewFormTenantId(tList[0].id);
  }, [tenantFilter, search, contactTenantId, newFormTenantId]);

  const loadContacts = useCallback(async (tid: string, q: string) => {
    if (!tid) return;
    const res = await fetch(
      `/api/admin/tenant-contacts?tenantId=${encodeURIComponent(tid)}&search=${encodeURIComponent(q)}`,
      { cache: 'no-store' }
    );
    const body = await readApiJson<{ data?: AdminContactRow[]; error?: string }>(
      res,
      'Could not load tenant contacts'
    );
    setContacts(body.data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        await loadForms();
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load data.' });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantFilter]);

  useEffect(() => {
    if (tab === 'contacts' && contactTenantId) {
      void loadContacts(contactTenantId, contactSearch);
    }
  }, [tab, contactTenantId, contactSearch, loadContacts]);

  async function handleCreateTenantForm(e: FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'adm-cf:create',
      'Creating tenant contact form...',
      async () => {
        const res = await fetch('/api/admin/contact-forms', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            tenantId: newFormTenantId,
            name: newFormName.trim(),
            isActive: true,
            fields: DEFAULT_CONTACT_FORM_FIELDS,
            appearance: { ...DEFAULT_APPEARANCE, title: newFormName.trim() },
            thankYou: DEFAULT_THANK_YOU,
            autoTagIds: [],
            autoTagNames: ['Website Lead'],
            duplicateStrategy: 'update_existing',
          }),
        });
        await readApiJson(res, 'Could not create contact form');
        await loadForms();
        return true;
      },
      'Tenant contact form created.'
    );
    if (ok) {
      setCreateFormOpen(false);
      setNewFormName('');
    }
  }

  async function toggleFormActive(f: ContactFormRecord) {
    await runAction(
      `adm-cf:tog:${f.id}`,
      `${f.is_active ? 'Deactivating' : 'Activating'} form...`,
      async () => {
        const res = await fetch(`/api/admin/contact-forms/${encodeURIComponent(f.id)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ isActive: !f.is_active }),
        });
        await readApiJson(res, 'Could not update status');
        await loadForms();
      },
      `Form "${f.name}" ${f.is_active ? 'deactivated' : 'activated'}.`
    );
  }

  async function confirmDeleteForm() {
    if (!deleteFormTarget) return;
    const t = deleteFormTarget;
    const ok = await runAction(
      `adm-cf:del:${t.id}`,
      'Deleting tenant contact form...',
      async () => {
        const res = await fetch(`/api/admin/contact-forms/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete form');
        await loadForms();
        return true;
      },
      `Deleted form "${t.name}".`
    );
    if (ok) setDeleteFormTarget(null);
  }

  async function saveContact(e: FormEvent) {
    e.preventDefault();
    const tagNames = cTagsCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const ok = await runAction(
      'adm-c:save',
      contactModal === 'create' ? 'Creating contact...' : 'Updating contact...',
      async () => {
        const res = await fetch('/api/admin/tenant-contacts', {
          method: contactModal === 'create' ? 'POST' : 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...(contactModal === 'edit' && editContact ? { id: editContact.id } : {}),
            tenantId: contactTenantId,
            name: cName.trim(),
            phone: cPhone.trim(),
            email: cEmail.trim(),
            company: cCompany.trim() || null,
            tagNames,
          }),
        });
        await readApiJson(res, 'Could not save contact');
        await loadContacts(contactTenantId, contactSearch);
        return true;
      },
      contactModal === 'create' ? 'Contact created.' : 'Contact updated.'
    );
    if (ok) setContactModal(null);
  }

  async function deleteContact(c: AdminContactRow) {
    await runAction(
      `adm-c:del:${c.id}`,
      `Deleting ${c.name ?? c.phone}...`,
      async () => {
        const res = await fetch(
          `/api/admin/tenant-contacts?id=${encodeURIComponent(c.id)}&tenantId=${encodeURIComponent(contactTenantId)}`,
          { method: 'DELETE' }
        );
        await readApiJson(res, 'Could not delete contact');
        await loadContacts(contactTenantId, contactSearch);
      },
      'Contact deleted.'
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <QrCode className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Tenant Contact Forms, QR Codes &amp; CRM CRUD
          </h2>
          <p className="text-xs text-muted-foreground">
            Super Admin centralized control over every company&apos;s public contact forms, URLs, QR codes, submissions, contacts, and tags.
          </p>
        </div>
        <button
          type="button"
          disabled={isBusy}
          onClick={() =>
            void runAction(
              'adm-cf:refresh',
              'Refreshing contact forms...',
              async () => {
                await loadForms();
                if (tab === 'contacts' && contactTenantId) await loadContacts(contactTenantId, contactSearch);
              },
              'Refreshed.'
            )
          }
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:bg-muted"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'adm-cf:refresh' ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      <nav className="flex gap-1.5 overflow-x-auto rounded-xl border border-border bg-muted/40 p-1.5">
        {[
          { id: 'forms' as const, label: `All Contact Forms (${forms.length})`, icon: QrCode },
          { id: 'submissions' as const, label: `Submissions (${submissions.length})`, icon: FileText },
          { id: 'contacts' as const, label: 'Tenant Contacts & Tags', icon: Users },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold ${
                active ? 'bg-[#006B5C] text-white' : 'text-foreground hover:bg-card'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </nav>

      {loading && <p className="text-sm text-muted-foreground">Loading tenant contact forms...</p>}

      {!loading && tab === 'forms' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by company"
                value={tenantFilter}
                onChange={(e) => setTenantFilter(e.target.value)}
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                <option value="">All Companies</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void loadForms(); }}
                  placeholder="Search form name or slug..."
                  className="rounded-lg border border-border bg-background py-1.5 pl-8 pr-3 text-xs"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCreateFormOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Create Tenant Form
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5">Company</th>
                  <th className="px-4 py-2.5">Form / URL</th>
                  <th className="px-4 py-2.5">Submissions</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {forms.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No contact forms yet.</td></tr>
                ) : forms.map((f) => (
                  <tr key={f.id}>
                    <td className="px-4 py-2.5 font-semibold">{f.tenantName}</td>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-foreground">{f.name}</p>
                      <a href={f.publicUrl} target="_blank" rel="noopener noreferrer" className="font-mono text-[11px] text-[#006B5C] hover:underline">
                        /form/{f.slug}
                      </a>
                    </td>
                    <td className="px-4 py-2.5 font-mono">{f.submission_count}</td>
                    <td className="px-4 py-2.5"><StatusPill status={f.is_active ? 'active' : 'inactive'} /></td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-1.5">
                        <button type="button" onClick={() => void toggleFormActive(f)} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted">
                          {f.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                        <button type="button" onClick={() => setEditingFormId(f.id)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] font-semibold hover:bg-muted">
                          <Pencil className="h-3 w-3" />Edit / QR
                        </button>
                        <button type="button" aria-label={`Delete ${f.name}`} onClick={() => setDeleteFormTarget(f)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!loading && tab === 'submissions' && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5">Company / Form</th>
                <th className="px-4 py-2.5">Values</th>
                <th className="px-4 py-2.5">Tags</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {submissions.length === 0 ? (
                <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No form submissions recorded yet.</td></tr>
              ) : submissions.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2.5"><p className="font-semibold">{s.tenantName}</p><p className="text-[11px] text-muted-foreground">{s.formName}</p></td>
                  <td className="max-w-sm px-4 py-2.5">
                    {Object.entries(s.values_json ?? {}).filter(([, v]) => Boolean(v)).slice(0, 4).map(([k, v]) => (
                      <div key={k} className="truncate"><span className="font-semibold">{k}:</span> {String(v)}</div>
                    ))}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {(s.assigned_tags ?? []).map((t) => <span key={t} className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">{t}</span>)}
                    </div>
                  </td>
                  <td className="px-4 py-2.5"><StatusPill status={s.status} /></td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">{formatDateTime(s.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'contacts' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Select company for contacts"
                value={contactTenantId}
                onChange={(e) => setContactTenantId(e.target.value)}
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold"
              >
                {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <input
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder="Search contacts..."
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
              />
            </div>
            <button
              type="button"
              disabled={!contactTenantId}
              onClick={() => {
                setContactModal('create');
                setEditContact(null);
                setCName(''); setCPhone(''); setCEmail(''); setCCompany(''); setCTagsCsv('');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Plus className="h-3.5 w-3.5" />Add Contact
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5">Contact</th>
                  <th className="px-4 py-2.5">Phone / Email</th>
                  <th className="px-4 py-2.5">Tags</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {contacts.length === 0 ? (
                  <tr><td colSpan={4} className="px-4 py-8 text-center text-muted-foreground">No contacts found for this company.</td></tr>
                ) : contacts.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-2.5 font-semibold">{c.name || '—'}{c.company ? <span className="font-normal text-muted-foreground"> · {c.company}</span> : null}</td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">{c.phone || '—'}<br />{c.email || ''}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {c.tags.map((tg) => <span key={tg.id} className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">{tg.name}</span>)}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setContactModal('edit');
                            setEditContact(c);
                            setCName(c.name ?? '');
                            setCPhone(c.phone ?? '');
                            setCEmail(c.email ?? '');
                            setCCompany(c.company ?? '');
                            setCTagsCsv(c.tags.map((x) => x.name).join(', '));
                          }}
                          className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
                        >
                          Edit
                        </button>
                        <button type="button" onClick={() => void deleteContact(c)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Full Form Builder / QR Modal (reusing ContactFormsManager) */}
      <AdminModal
        open={Boolean(editingFormId)}
        onClose={() => setEditingFormId(null)}
        title="Customize Tenant Contact Form & QR"
        size="xl"
      >
        {editingFormId && (
          <ContactFormsManager mode="admin" initialFormId={editingFormId} onSaved={() => void loadForms()} />
        )}
      </AdminModal>

      {/* Create Tenant Form Modal */}
      <AdminModal
        open={createFormOpen}
        onClose={() => setCreateFormOpen(false)}
        title="Create Contact Form for Tenant"
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setCreateFormOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" form="adm-new-cf-form" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">
              {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Create Form
            </button>
          </>
        }
      >
        <form id="adm-new-cf-form" onSubmit={(e) => void handleCreateTenantForm(e)} className="space-y-3 text-xs">
          <label className="block font-semibold">Company / Tenant *
            <select required value={newFormTenantId} onChange={(e) => setNewFormTenantId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal">
              {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="block font-semibold">Form Name *
            <input required minLength={2} value={newFormName} onChange={(e) => setNewFormName(e.target.value)} placeholder="e.g. Sales Lead Form" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" />
          </label>
        </form>
      </AdminModal>

      {/* Tenant Contact Create / Edit Modal */}
      <AdminModal
        open={contactModal !== null}
        onClose={() => setContactModal(null)}
        title={contactModal === 'create' ? 'Create Tenant Contact' : 'Edit Tenant Contact'}
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setContactModal(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" form="adm-c-form" disabled={isBusy} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Contact</button>
          </>
        }
      >
        <form id="adm-c-form" onSubmit={(e) => void saveContact(e)} className="space-y-3 text-xs">
          <label className="block font-semibold">Full Name *<input required value={cName} onChange={(e) => setCName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Phone<input value={cPhone} onChange={(e) => setCPhone(e.target.value)} placeholder="+91 98000 00000" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Email<input type="email" value={cEmail} onChange={(e) => setCEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Company<input value={cCompany} onChange={(e) => setCCompany(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Tags (comma-separated)<input value={cTagsCsv} onChange={(e) => setCTagsCsv(e.target.value)} placeholder="Website Lead, VIP" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
        </form>
      </AdminModal>

      {/* Delete Form Confirm */}
      <AdminModal
        open={Boolean(deleteFormTarget)}
        onClose={() => setDeleteFormTarget(null)}
        title="Delete Tenant Contact Form"
        size="sm"
        tone="danger"
        role="alertdialog"
        busy={isBusy}
        footer={
          <>
            <button type="button" onClick={() => setDeleteFormTarget(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="button" disabled={isBusy} onClick={() => void confirmDeleteForm()} className="rounded-lg bg-[#BA1A1A] px-4 py-2 text-xs font-semibold text-white">Confirm Delete</button>
          </>
        }
      >
        <p className="text-xs">Permanently delete <strong>{deleteFormTarget?.name}</strong> for <strong>{deleteFormTarget?.tenantName}</strong>?</p>
      </AdminModal>
    </div>
  );
}
