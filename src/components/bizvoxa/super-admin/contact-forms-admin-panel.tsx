'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  ArrowLeftRight,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  DatabaseBackup,
  Download,
  Eye,
  FileText,
  Loader2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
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
  tenantId: string;
  tenantName: string;
  tenantSlug?: string;
  name: string | null;
  phone: string;
  email: string | null;
  company: string | null;
  opt_in_status?: string;
  tags: Array<{ id: string; name: string; color: string }>;
  created_at: string;
}

interface ContactDetail {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug?: string;
  name: string | null;
  phone: string;
  email: string | null;
  company: string | null;
  opt_in_status?: string;
  created_at: string;
  tags: Array<{ id: string; name: string; color: string }>;
  notes: Array<{ id: string; body: string; created_at: string }>;
  orders: Array<{ id: string; order_number: string | null; total_minor: number; currency: string; payment_status: string; fulfillment_status: string; created_at: string }>;
  bookings: Array<{ id: string; starts_at: string; status: string; price_minor: number; currency: string; booking_services?: { name?: string } | null }>;
}

interface AdminStaffRow {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug?: string;
  displayName: string;
  roleTitle: string | null;
  email: string | null;
  phone: string | null;
  isActive: boolean;
  totalBookings: number;
  completedBookings: number;
}

interface ContactStat {
  tenantId: string;
  tenantName: string;
  tenantSlug?: string;
  total: number;
  optedIn: number;
  optedOut: number;
  withEmail: number;
}

interface StaffStat {
  tenantId: string;
  tenantName: string;
  tenantSlug?: string;
  total: number;
  active: number;
  inactive: number;
}

type AdminCfTab = 'forms' | 'submissions' | 'contacts' | 'staff' | 'stats';

function PaginationBar({
  page,
  totalPages,
  totalCount,
  pageSize,
  onPage,
  onPageSize,
}: {
  page: number;
  totalPages: number;
  totalCount: number;
  pageSize: number;
  onPage: (p: number) => void;
  onPageSize: (sz: number) => void;
}) {
  const start = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(totalCount, page * pageSize);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-xs">
      <div className="flex items-center gap-2 text-muted-foreground">
        <span>Showing <strong className="font-mono text-foreground">{start}–{end}</strong> of <strong className="font-mono text-foreground">{totalCount}</strong></span>
        <select
          aria-label="Rows per page"
          value={pageSize}
          onChange={(e) => onPageSize(Number(e.target.value))}
          className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground"
        >
          {[10, 25, 50, 100].map((sz) => <option key={sz} value={sz}>{sz} / page</option>)}
        </select>
      </div>
      <div className="flex items-center gap-1.5">
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 font-semibold hover:bg-muted disabled:opacity-40">
          <ChevronLeft className="h-3.5 w-3.5" />Prev
        </button>
        <span className="px-2 font-mono">{page} / {totalPages}</span>
        <button type="button" disabled={page >= totalPages} onClick={() => onPage(page + 1)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 font-semibold hover:bg-muted disabled:opacity-40">
          Next<ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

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

  // Cross-tenant Contacts state
  const [contactTenantId, setContactTenantId] = useState('all');
  const [contacts, setContacts] = useState<AdminContactRow[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactTotal, setContactTotal] = useState(0);
  const [contactPage, setContactPage] = useState(1);
  const [contactPageSize, setContactPageSize] = useState(25);
  const [contactTotalPages, setContactTotalPages] = useState(1);
  const [contactStats, setContactStats] = useState<ContactStat[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [contactTagFilter, setContactTagFilter] = useState('');
  const [contactOptIn, setContactOptIn] = useState('all');
  const [contactSort, setContactSort] = useState('name_asc');
  const [selectedContacts, setSelectedContacts] = useState<Record<string, string>>({});
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkContactTargetTenant, setBulkContactTargetTenant] = useState('');
  const [bulkContactMode, setBulkContactMode] = useState<'move' | 'copy'>('move');
  const [bulkConfirmKind, setBulkConfirmKind] = useState<'contacts' | 'staff' | null>(null);
  const [contactDetail, setContactDetail] = useState<ContactDetail | null>(null);
  const [contactModal, setContactModal] = useState<'create' | 'edit' | null>(null);
  const [editContact, setEditContact] = useState<AdminContactRow | null>(null);
  const [cTargetTenantId, setCTargetTenantId] = useState('');
  const [cReassignTenantId, setCReassignTenantId] = useState('');
  const [cReassignMode, setCReassignMode] = useState<'move' | 'copy'>('move');
  const [cName, setCName] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cCompany, setCCompany] = useState('');
  const [cOptIn, setCOptIn] = useState('opted_in');
  const [cTagsCsv, setCTagsCsv] = useState('');

  // Cross-tenant Staff state
  const [staffTenantId, setStaffTenantId] = useState('all');
  const [staffRows, setStaffRows] = useState<AdminStaffRow[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [staffTotal, setStaffTotal] = useState(0);
  const [staffPage, setStaffPage] = useState(1);
  const [staffPageSize, setStaffPageSize] = useState(25);
  const [staffTotalPages, setStaffTotalPages] = useState(1);
  const [staffStats, setStaffStats] = useState<StaffStat[]>([]);
  const [staffSearch, setStaffSearch] = useState('');
  const [staffStatus, setStaffStatus] = useState('all');
  const [staffSort, setStaffSort] = useState('name_asc');
  const [selectedStaff, setSelectedStaff] = useState<Record<string, string>>({});
  const [bulkStaffTargetTenant, setBulkStaffTargetTenant] = useState('');
  const [bulkStaffMode, setBulkStaffMode] = useState<'move' | 'copy'>('move');
  const [staffModal, setStaffModal] = useState<'create' | 'edit' | null>(null);
  const [editStaff, setEditStaff] = useState<AdminStaffRow | null>(null);
  const [staffDetail, setStaffDetail] = useState<AdminStaffRow | null>(null);
  const [sTargetTenantId, setSTargetTenantId] = useState('');
  const [sReassignTenantId, setSReassignTenantId] = useState('');
  const [sReassignMode, setSReassignMode] = useState<'move' | 'copy'>('move');
  const [sName, setSName] = useState('');
  const [sRole, setSRole] = useState('');
  const [sPhone, setSPhone] = useState('');
  const [sEmail, setSEmail] = useState('');
  const [sActive, setSActive] = useState(true);

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const loadForms = useCallback(async () => {
    const qs = new URLSearchParams();
    if (tenantFilter) qs.set('tenantId', tenantFilter);
    if (search.trim()) qs.set('search', search.trim());
    const res = await fetch(`/api/admin/contact-forms?${qs.toString()}`, { cache: 'no-store' });
    const body = await readApiJson<{ data?: ContactFormRecord[]; submissions?: AdminSubRow[]; tenants?: TenantLite[]; error?: string }>(
      res,
      'Could not load tenant contact forms'
    );
    setForms(body.data ?? []);
    setSubmissions(body.submissions ?? []);
    const tList = body.tenants ?? [];
    setTenants(tList);
    if (!newFormTenantId && tList[0]?.id) setNewFormTenantId(tList[0].id);
    if (!cTargetTenantId && tList[0]?.id) setCTargetTenantId(tList[0].id);
    if (!sTargetTenantId && tList[0]?.id) setSTargetTenantId(tList[0].id);
  }, [tenantFilter, search, newFormTenantId, cTargetTenantId, sTargetTenantId]);

  const loadContacts = useCallback(async () => {
    setContactsLoading(true);
    try {
      const qs = new URLSearchParams({
        tenantId: contactTenantId,
        sort: contactSort,
        page: String(contactPage),
        pageSize: String(contactPageSize),
      });
      if (contactSearch.trim()) qs.set('search', contactSearch.trim());
      if (contactTagFilter.trim()) qs.set('tag', contactTagFilter.trim());
      if (contactOptIn !== 'all') qs.set('optInStatus', contactOptIn);
      const res = await fetch(`/api/admin/tenant-contacts?${qs.toString()}`, { cache: 'no-store' });
      const body = await readApiJson<{
        data?: AdminContactRow[];
        totalCount?: number;
        page?: number;
        totalPages?: number;
        tenantStats?: ContactStat[];
        error?: string;
      }>(res, 'Could not load tenant contacts');
      setContacts(body.data ?? []);
      setContactTotal(body.totalCount ?? (body.data?.length ?? 0));
      setContactTotalPages(body.totalPages ?? 1);
      setContactStats(body.tenantStats ?? []);
      setSelectedContacts({});
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load contacts.' });
    } finally {
      setContactsLoading(false);
    }
  }, [contactTenantId, contactSort, contactPage, contactPageSize, contactSearch, contactTagFilter, contactOptIn, setFeedback]);

  const loadStaff = useCallback(async () => {
    setStaffLoading(true);
    try {
      const qs = new URLSearchParams({
        tenantId: staffTenantId,
        status: staffStatus,
        sort: staffSort,
        page: String(staffPage),
        pageSize: String(staffPageSize),
      });
      if (staffSearch.trim()) qs.set('search', staffSearch.trim());
      const res = await fetch(`/api/admin/tenant-staff?${qs.toString()}`, { cache: 'no-store' });
      const body = await readApiJson<{
        data?: AdminStaffRow[];
        totalCount?: number;
        page?: number;
        totalPages?: number;
        tenantStats?: StaffStat[];
        error?: string;
      }>(res, 'Could not load tenant staff');
      setStaffRows(body.data ?? []);
      setStaffTotal(body.totalCount ?? (body.data?.length ?? 0));
      setStaffTotalPages(body.totalPages ?? 1);
      setStaffStats(body.tenantStats ?? []);
      setSelectedStaff({});
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load staff.' });
    } finally {
      setStaffLoading(false);
    }
  }, [staffTenantId, staffStatus, staffSort, staffPage, staffPageSize, staffSearch, setFeedback]);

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
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantFilter]);

  useEffect(() => {
    if (tab === 'contacts' || tab === 'stats') void loadContacts();
  }, [tab, loadContacts]);

  useEffect(() => {
    if (tab === 'staff' || tab === 'stats') void loadStaff();
  }, [tab, loadStaff]);

  async function triggerExport(url: string, filename: string) {
    await runAction('adm:export', `Preparing ${filename}...`, async () => {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('Export failed.');
      const blob = await res.blob();
      const dl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dl;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(dl);
    }, `Downloaded ${filename}.`);
  }

  async function triggerQuickBackup(scopeTenantId: string, sections: string[], label: string) {
    const scope = scopeTenantId && scopeTenantId !== 'all' ? 'tenant' : 'platform';
    await runAction('adm:backup', `Generating ${label} backup...`, async () => {
      const res = await fetch('/api/admin/backups', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scope,
          ...(scope === 'tenant' ? { tenantId: scopeTenantId } : {}),
          selectedSections: sections,
        }),
      });
      const body = await readApiJson<{ data?: { record_count?: number }; error?: string }>(res, 'Backup failed');
      return body.data?.record_count ?? 0;
    }, (n) => `${label} backup saved (${n} records). Click "Backups & Restore" to download or restore.`);
  }

  async function handleCreateTenantForm(e: FormEvent) {
    e.preventDefault();
    const ok = await runAction('adm-cf:create', 'Creating tenant contact form...', async () => {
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
    }, 'Tenant contact form created.');
    if (ok) { setCreateFormOpen(false); setNewFormName(''); }
  }

  async function toggleFormActive(f: ContactFormRecord) {
    await runAction(`adm-cf:tog:${f.id}`, `${f.is_active ? 'Deactivating' : 'Activating'} form...`, async () => {
      const res = await fetch(`/api/admin/contact-forms/${encodeURIComponent(f.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ isActive: !f.is_active }),
      });
      await readApiJson(res, 'Could not update status');
      await loadForms();
    }, `Form "${f.name}" ${f.is_active ? 'deactivated' : 'activated'}.`);
  }

  async function confirmDeleteForm() {
    if (!deleteFormTarget) return;
    const t = deleteFormTarget;
    const ok = await runAction(`adm-cf:del:${t.id}`, 'Deleting tenant contact form...', async () => {
      const res = await fetch(`/api/admin/contact-forms/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
      await readApiJson(res, 'Could not delete form');
      await loadForms();
      return true;
    }, `Deleted form "${t.name}".`);
    if (ok) setDeleteFormTarget(null);
  }

  async function saveContact(e: FormEvent) {
    e.preventDefault();
    const tagNames = cTagsCsv.split(',').map((s) => s.trim()).filter(Boolean);
    const tid = contactModal === 'edit' && editContact ? editContact.tenantId : cTargetTenantId;
    const ok = await runAction('adm-c:save', contactModal === 'create' ? 'Creating contact...' : 'Updating contact...', async () => {
      const res = await fetch('/api/admin/tenant-contacts', {
        method: contactModal === 'create' ? 'POST' : 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(contactModal === 'edit' && editContact ? { id: editContact.id } : {}),
          tenantId: tid,
          ...(contactModal === 'edit' && cReassignTenantId && cReassignTenantId !== tid
            ? { targetTenantId: cReassignTenantId, reassignMode: cReassignMode }
            : {}),
          name: cName.trim(),
          phone: cPhone.trim(),
          email: cEmail.trim(),
          company: cCompany.trim() || null,
          optInStatus: cOptIn,
          tagNames,
        }),
      });
      await readApiJson(res, 'Could not save contact');
      await loadContacts();
      return true;
    }, contactModal === 'create' ? 'Contact created.' : (cReassignTenantId && editContact && cReassignTenantId !== editContact.tenantId ? `Contact updated & ${cReassignMode === 'copy' ? 'copied' : 'reassigned'}.` : 'Contact updated.'));
    if (ok) setContactModal(null);
  }

  async function openContactDetail(c: AdminContactRow) {
    await runAction('adm-c:det', 'Loading contact profile...', async () => {
      const res = await fetch(`/api/admin/tenant-contacts?detailId=${encodeURIComponent(c.id)}&tenantId=${encodeURIComponent(c.tenantId)}`, { cache: 'no-store' });
      const body = await readApiJson<{ detail?: ContactDetail; error?: string }>(res, 'Could not load contact details');
      if (body.detail) setContactDetail(body.detail);
    });
  }

  async function deleteContact(c: AdminContactRow) {
    await runAction(`adm-c:del:${c.id}`, `Deleting ${c.name ?? c.phone}...`, async () => {
      const res = await fetch(`/api/admin/tenant-contacts?id=${encodeURIComponent(c.id)}&tenantId=${encodeURIComponent(c.tenantId)}`, { method: 'DELETE' });
      await readApiJson(res, 'Could not delete contact');
      await loadContacts();
    }, 'Contact deleted.');
  }

  async function bulkContactsAction(mode: 'tag' | 'opt_in' | 'reassign' | 'delete', optInVal?: string) {
    const items = Object.entries(selectedContacts).map(([id, tenantId]) => ({ id, tenantId }));
    if (items.length === 0) return;
    await runAction(`adm-c:bulk:${mode}`, `Processing ${items.length} contact(s)...`, async () => {
      const res =
        mode === 'delete'
          ? await fetch('/api/admin/tenant-contacts', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }) })
          : await fetch('/api/admin/tenant-contacts', {
              method: 'PATCH',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                action: 'bulk_update',
                items,
                ...(mode === 'tag'
                  ? { addTagName: bulkTagInput.trim() }
                  : mode === 'reassign'
                    ? { targetTenantId: bulkContactTargetTenant, reassignMode: bulkContactMode }
                    : { optInStatus: optInVal }),
              }),
            });
      const body = await readApiJson<{ updatedCount?: number; deletedCount?: number; skipped?: Array<{ id: string; reason: string }>; error?: string }>(res, 'Bulk action failed');
      setBulkTagInput('');
      setBulkConfirmKind(null);
      await loadContacts();
      return body;
    }, (b) => {
      const skipTxt = b?.skipped?.length ? ` (${b.skipped.length} skipped: ${b.skipped[0].reason})` : '';
      return mode === 'delete'
        ? `Deleted ${b?.deletedCount ?? 0} contact(s).`
        : `Updated ${b?.updatedCount ?? 0} contact(s).${skipTxt}`;
    });
  }

  async function saveStaff(e: FormEvent) {
    e.preventDefault();
    const tid = staffModal === 'edit' && editStaff ? editStaff.tenantId : sTargetTenantId;
    const ok = await runAction('adm-s:save', staffModal === 'create' ? 'Adding staff member...' : 'Updating staff...', async () => {
      const res = await fetch('/api/admin/tenant-staff', {
        method: staffModal === 'create' ? 'POST' : 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(staffModal === 'edit' && editStaff ? { id: editStaff.id } : {}),
          tenantId: tid,
          ...(staffModal === 'edit' && sReassignTenantId && sReassignTenantId !== tid
            ? { targetTenantId: sReassignTenantId, reassignMode: sReassignMode }
            : {}),
          displayName: sName.trim(),
          roleTitle: sRole.trim() || null,
          phone: sPhone.trim(),
          email: sEmail.trim(),
          isActive: sActive,
        }),
      });
      await readApiJson(res, 'Could not save staff member');
      await loadStaff();
      return true;
    }, staffModal === 'create' ? 'Staff member created.' : (sReassignTenantId && editStaff && sReassignTenantId !== editStaff.tenantId ? `Staff updated & ${sReassignMode === 'copy' ? 'copied' : 'reassigned'}.` : 'Staff member updated.'));
    if (ok) setStaffModal(null);
  }

  async function deleteStaff(s: AdminStaffRow) {
    await runAction(`adm-s:del:${s.id}`, `Deleting ${s.displayName}...`, async () => {
      const res = await fetch(`/api/admin/tenant-staff?id=${encodeURIComponent(s.id)}&tenantId=${encodeURIComponent(s.tenantId)}`, { method: 'DELETE' });
      await readApiJson(res, 'Could not delete staff member');
      await loadStaff();
    }, 'Staff member deleted.');
  }

  async function bulkStaffAction(mode: 'activate' | 'deactivate' | 'reassign' | 'delete') {
    const items = Object.entries(selectedStaff).map(([id, tenantId]) => ({ id, tenantId }));
    if (items.length === 0) return;
    await runAction(`adm-s:bulk:${mode}`, `Processing ${items.length} staff record(s)...`, async () => {
      const res =
        mode === 'delete'
          ? await fetch('/api/admin/tenant-staff', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }) })
          : await fetch('/api/admin/tenant-staff', {
              method: 'PATCH',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                action: 'bulk_update',
                items,
                ...(mode === 'reassign'
                  ? { targetTenantId: bulkStaffTargetTenant, reassignMode: bulkStaffMode }
                  : { isActive: mode === 'activate' }),
              }),
            });
      const body = await readApiJson<{ updatedCount?: number; deletedCount?: number; skipped?: Array<{ id: string; reason: string }>; error?: string }>(res, 'Bulk staff action failed');
      setBulkConfirmKind(null);
      await loadStaff();
      return body;
    }, (b) => {
      const skipTxt = b?.skipped?.length ? ` (${b.skipped.length} skipped: ${b.skipped[0].reason})` : '';
      return mode === 'delete'
        ? `Deleted ${b?.deletedCount ?? 0} staff record(s).`
        : `Completed bulk ${mode} for ${b?.updatedCount ?? 0} staff record(s).${skipTxt}`;
    });
  }

  const selectedContactIds = Object.keys(selectedContacts);
  const selectedStaffIds = Object.keys(selectedStaff);
  const statsChartData = tenants.map((t) => ({
    name: t.name.length > 16 ? `${t.name.slice(0, 15)}…` : t.name,
    Contacts: contactStats.find((c) => c.tenantId === t.id)?.total ?? 0,
    Staff: staffStats.find((s) => s.tenantId === t.id)?.total ?? 0,
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <QrCode className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Admin Contact, Staff &amp; Forms Control
          </h2>
          <p className="text-xs text-muted-foreground">
            Centralized Super Admin CRUD, tenant assignment/reassignment, bulk actions, A–Z sorting, pagination, CSV/Excel/PDF exports &amp; backups.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/admin?tab=backups" className="inline-flex items-center gap-1 rounded-lg border border-[#006B5C] px-3 py-1.5 text-xs font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/50">
            <DatabaseBackup className="h-3.5 w-3.5" />Backups &amp; Restore →
          </Link>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void runAction('adm-cf:refresh', 'Refreshing data...', async () => {
              await Promise.all([loadForms(), loadContacts(), loadStaff()]);
            }, 'Refreshed.')}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:bg-muted"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'adm-cf:refresh' ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      <nav className="flex gap-1.5 overflow-x-auto rounded-xl border border-border bg-muted/40 p-1.5">
        {[
          { id: 'forms' as const, label: `Forms (${forms.length})`, icon: QrCode },
          { id: 'submissions' as const, label: `Submissions (${submissions.length})`, icon: FileText },
          { id: 'contacts' as const, label: `Contacts (${contactTotal})`, icon: Users },
          { id: 'staff' as const, label: `Staff (${staffTotal})`, icon: UserCheck },
          { id: 'stats' as const, label: 'Stats & Reports', icon: BarChart3 },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button key={t.id} type="button" onClick={() => setTab(t.id)} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold ${active ? 'bg-[#006B5C] text-white' : 'text-foreground hover:bg-card'}`}>
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </nav>

      {loading && <p className="text-sm text-muted-foreground">Loading tenant CRM data...</p>}

      {!loading && tab === 'forms' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Filter by company" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs">
                <option value="">All Companies</option>
                {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void loadForms(); }} placeholder="Search form name or slug..." className="rounded-lg border border-border bg-background py-1.5 pl-8 pr-3 text-xs" />
              </div>
            </div>
            <button type="button" onClick={() => setCreateFormOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">
              <Plus className="h-3.5 w-3.5" />Create Tenant Form
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr><th className="px-4 py-2.5">Company</th><th className="px-4 py-2.5">Form / URL</th><th className="px-4 py-2.5">Submissions</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5 text-right">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {forms.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No contact forms yet.</td></tr> : forms.map((f) => (
                  <tr key={f.id}>
                    <td className="px-4 py-2.5 font-semibold">{f.tenantName}</td>
                    <td className="px-4 py-2.5"><p className="font-semibold text-foreground">{f.name}</p><a href={f.publicUrl} target="_blank" rel="noopener noreferrer" className="font-mono text-[11px] text-[#006B5C] hover:underline">/form/{f.slug}</a></td>
                    <td className="px-4 py-2.5 font-mono">{f.submission_count}</td>
                    <td className="px-4 py-2.5"><StatusPill status={f.is_active ? 'active' : 'inactive'} /></td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-1.5">
                        <button type="button" onClick={() => void toggleFormActive(f)} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted">{f.is_active ? 'Deactivate' : 'Activate'}</button>
                        <button type="button" onClick={() => setEditingFormId(f.id)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] font-semibold hover:bg-muted"><Pencil className="h-3 w-3" />Edit / QR</button>
                        <button type="button" aria-label={`Delete ${f.name}`} onClick={() => setDeleteFormTarget(f)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" /></button>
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
              <tr><th className="px-4 py-2.5">Company / Form</th><th className="px-4 py-2.5">Values</th><th className="px-4 py-2.5">Tags</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5">Date</th></tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {submissions.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No form submissions recorded yet.</td></tr> : submissions.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2.5"><p className="font-semibold">{s.tenantName}</p><p className="text-[11px] text-muted-foreground">{s.formName}</p></td>
                  <td className="max-w-sm px-4 py-2.5">{Object.entries(s.values_json ?? {}).filter(([, v]) => Boolean(v)).slice(0, 4).map(([k, v]) => <div key={k} className="truncate"><span className="font-semibold">{k}:</span> {String(v)}</div>)}</td>
                  <td className="px-4 py-2.5"><div className="flex flex-wrap gap-1">{(s.assigned_tags ?? []).map((t) => <span key={t} className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">{t}</span>)}</div></td>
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
              <select aria-label="Filter contacts by company" value={contactTenantId} onChange={(e) => { setContactTenantId(e.target.value); setContactPage(1); }} className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold">
                <option value="all">All Companies</option>
                {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <select aria-label="Filter contacts opt-in status" value={contactOptIn} onChange={(e) => { setContactOptIn(e.target.value); setContactPage(1); }} className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs">
                <option value="all">All Opt-In</option>
                <option value="opted_in">Opted In</option>
                <option value="opted_out">Opted Out</option>
                <option value="unknown">Unknown</option>
              </select>
              <select aria-label="Sort contacts" value={contactSort} onChange={(e) => { setContactSort(e.target.value); setContactPage(1); }} className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs">
                <option value="name_asc">Name A–Z</option>
                <option value="name_desc">Name Z–A</option>
                <option value="company_asc">Company A–Z</option>
                <option value="company_desc">Company Z–A</option>
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
              </select>
              <input value={contactTagFilter} onChange={(e) => { setContactTagFilter(e.target.value); setContactPage(1); }} placeholder="Filter tag..." className="w-28 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs" />
              <input value={contactSearch} onChange={(e) => { setContactSearch(e.target.value); setContactPage(1); }} placeholder="Search name, phone, email..." className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => {
                const qs = new URLSearchParams({ tenantId: contactTenantId, format: fmt, sort: contactSort });
                if (contactSearch.trim()) qs.set('search', contactSearch.trim());
                if (contactTagFilter.trim()) qs.set('tag', contactTagFilter.trim());
                if (contactOptIn !== 'all') qs.set('optInStatus', contactOptIn);
                if (selectedContactIds.length > 0) qs.set('ids', selectedContactIds.join(','));
                return (
                  <button key={fmt} type="button" onClick={() => void triggerExport(`/api/admin/tenant-contacts/export?${qs.toString()}`, `admin-contacts.${fmt}`)} className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold hover:bg-muted">
                    <Download className="h-3.5 w-3.5 text-[#006B5C]" />{fmt === 'xlsx' ? 'Excel' : fmt.toUpperCase()}
                  </button>
                );
              })}
              <button type="button" disabled={isBusy} onClick={() => void triggerQuickBackup(contactTenantId, ['contacts_crm'], contactTenantId === 'all' ? 'All Contacts' : 'Company Contacts')} className="inline-flex items-center gap-1 rounded-lg border border-[#006B5C] px-2.5 py-1.5 text-xs font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/50">
                <DatabaseBackup className="h-3.5 w-3.5" />Backup
              </button>
              <button type="button" onClick={() => { setContactModal('create'); setEditContact(null); setCTargetTenantId(contactTenantId !== 'all' ? contactTenantId : (tenants[0]?.id ?? '')); setCReassignTenantId(''); setCName(''); setCPhone(''); setCEmail(''); setCCompany(''); setCOptIn('opted_in'); setCTagsCsv(''); }} className="inline-flex items-center gap-1 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">
                <Plus className="h-3.5 w-3.5" />Add Contact
              </button>
            </div>
          </div>

          {selectedContactIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#006B5C]/40 bg-[#E6F4EE]/40 px-4 py-2.5 text-xs">
              <strong>{selectedContactIds.length} selected</strong>
              <input value={bulkTagInput} onChange={(e) => setBulkTagInput(e.target.value)} placeholder="Add tag..." className="w-28 rounded border border-border bg-card px-2 py-1 text-xs" />
              <button type="button" disabled={!bulkTagInput.trim() || isBusy} onClick={() => void bulkContactsAction('tag')} className="rounded bg-[#006B5C] px-2.5 py-1 font-semibold text-white disabled:opacity-50">Tag</button>
              <button type="button" disabled={isBusy} onClick={() => void bulkContactsAction('opt_in', 'opted_in')} className="rounded border border-border bg-card px-2.5 py-1 font-semibold">Opt-In</button>
              <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />
              <select aria-label="Bulk reassign target company" value={bulkContactTargetTenant} onChange={(e) => setBulkContactTargetTenant(e.target.value)} className="rounded border border-border bg-card px-2 py-1 text-xs">
                <option value="">Assign to company…</option>
                {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <select aria-label="Bulk reassign mode" value={bulkContactMode} onChange={(e) => setBulkContactMode(e.target.value as 'move' | 'copy')} className="rounded border border-border bg-card px-2 py-1 text-xs">
                <option value="move">Move</option>
                <option value="copy">Copy</option>
              </select>
              <button type="button" disabled={!bulkContactTargetTenant || isBusy} onClick={() => void bulkContactsAction('reassign')} className="inline-flex items-center gap-1 rounded bg-[#101828] px-2.5 py-1 font-semibold text-white disabled:opacity-50">
                <ArrowLeftRight className="h-3 w-3" />Assign
              </button>
              <button type="button" disabled={isBusy} onClick={() => setBulkConfirmKind('contacts')} className="rounded bg-[#BA1A1A] px-2.5 py-1 font-semibold text-white">Delete Selected</button>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[860px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="w-10 px-3 py-2.5"><input aria-label="Select all contacts" type="checkbox" checked={contacts.length > 0 && selectedContactIds.length === contacts.length} onChange={(e) => setSelectedContacts(e.target.checked ? Object.fromEntries(contacts.map((c) => [c.id, c.tenantId])) : {})} /></th>
                  <th className="px-3 py-2.5">Tenant Owner</th>
                  <th className="px-3 py-2.5">Contact</th>
                  <th className="px-3 py-2.5">Phone / Email</th>
                  <th className="px-3 py-2.5">Opt-In</th>
                  <th className="px-3 py-2.5">Tags</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {contactsLoading ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground"><Loader2 className="mr-1.5 inline h-4 w-4 animate-spin text-[#006B5C]" />Loading contacts...</td></tr>
                ) : contacts.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No contacts found matching these filters.</td></tr>
                ) : contacts.map((c) => (
                  <tr key={c.id}>
                    <td className="px-3 py-2.5"><input aria-label={`Select ${c.name ?? c.phone}`} type="checkbox" checked={Boolean(selectedContacts[c.id])} onChange={(e) => setSelectedContacts((prev) => { const next = { ...prev }; if (e.target.checked) next[c.id] = c.tenantId; else delete next[c.id]; return next; })} /></td>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-foreground">{c.tenantName}</p>
                      {c.tenantSlug && <p className="font-mono text-[10px] text-muted-foreground">{c.tenantSlug}</p>}
                    </td>
                    <td className="px-3 py-2.5 font-semibold">{c.name || '—'}{c.company ? <span className="font-normal text-muted-foreground"> · {c.company}</span> : null}</td>
                    <td className="px-3 py-2.5 font-mono text-[11px]">{c.phone || '—'}<br />{c.email || ''}</td>
                    <td className="px-3 py-2.5 capitalize">{(c.opt_in_status ?? 'unknown').replaceAll('_', ' ')}</td>
                    <td className="px-3 py-2.5"><div className="flex flex-wrap gap-1">{c.tags.map((tg) => <span key={tg.id} className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">{tg.name}</span>)}</div></td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex gap-1.5">
                        <button type="button" aria-label={`View ${c.name ?? c.phone}`} onClick={() => void openContactDetail(c)} className="rounded border border-border p-1 hover:bg-muted"><Eye className="h-3.5 w-3.5" /></button>
                        <button type="button" aria-label={`Edit ${c.name ?? c.phone}`} onClick={() => { setContactModal('edit'); setEditContact(c); setCTargetTenantId(c.tenantId); setCReassignTenantId(c.tenantId); setCReassignMode('move'); setCName(c.name ?? ''); setCPhone(c.phone ?? ''); setCEmail(c.email ?? ''); setCCompany(c.company ?? ''); setCOptIn(c.opt_in_status ?? 'unknown'); setCTagsCsv(c.tags.map((x) => x.name).join(', ')); }} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted">Edit</button>
                        <button type="button" aria-label={`Delete ${c.name ?? c.phone}`} onClick={() => void deleteContact(c)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar page={contactPage} totalPages={contactTotalPages} totalCount={contactTotal} pageSize={contactPageSize} onPage={setContactPage} onPageSize={(sz) => { setContactPageSize(sz); setContactPage(1); }} />
        </div>
      )}

      {!loading && tab === 'staff' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Filter staff by company" value={staffTenantId} onChange={(e) => { setStaffTenantId(e.target.value); setStaffPage(1); }} className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold">
                <option value="all">All Companies</option>
                {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <select aria-label="Filter staff status" value={staffStatus} onChange={(e) => { setStaffStatus(e.target.value); setStaffPage(1); }} className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs">
                <option value="all">All Status</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
              <select aria-label="Sort staff" value={staffSort} onChange={(e) => { setStaffSort(e.target.value); setStaffPage(1); }} className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs">
                <option value="name_asc">Name A–Z</option>
                <option value="name_desc">Name Z–A</option>
                <option value="company_asc">Company A–Z</option>
                <option value="company_desc">Company Z–A</option>
                <option value="bookings">Most Bookings</option>
              </select>
              <input value={staffSearch} onChange={(e) => { setStaffSearch(e.target.value); setStaffPage(1); }} placeholder="Search staff, role, email..." className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => {
                const qs = new URLSearchParams({ tenantId: staffTenantId, format: fmt, status: staffStatus, sort: staffSort });
                if (staffSearch.trim()) qs.set('search', staffSearch.trim());
                if (selectedStaffIds.length > 0) qs.set('ids', selectedStaffIds.join(','));
                return (
                  <button key={fmt} type="button" onClick={() => void triggerExport(`/api/admin/tenant-staff/export?${qs.toString()}`, `admin-staff.${fmt}`)} className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold hover:bg-muted">
                    <Download className="h-3.5 w-3.5 text-[#006B5C]" />{fmt === 'xlsx' ? 'Excel' : fmt.toUpperCase()}
                  </button>
                );
              })}
              <button type="button" disabled={isBusy} onClick={() => void triggerQuickBackup(staffTenantId, ['bookings_resources'], staffTenantId === 'all' ? 'All Staff & Bookings' : 'Company Staff & Bookings')} className="inline-flex items-center gap-1 rounded-lg border border-[#006B5C] px-2.5 py-1.5 text-xs font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/50">
                <DatabaseBackup className="h-3.5 w-3.5" />Backup
              </button>
              <button type="button" onClick={() => { setStaffModal('create'); setEditStaff(null); setSTargetTenantId(staffTenantId !== 'all' ? staffTenantId : (tenants[0]?.id ?? '')); setSReassignTenantId(''); setSName(''); setSRole(''); setSPhone(''); setSEmail(''); setSActive(true); }} className="inline-flex items-center gap-1 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">
                <Plus className="h-3.5 w-3.5" />Add Staff
              </button>
            </div>
          </div>

          {selectedStaffIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#006B5C]/40 bg-[#E6F4EE]/40 px-4 py-2.5 text-xs">
              <strong>{selectedStaffIds.length} selected</strong>
              <button type="button" disabled={isBusy} onClick={() => void bulkStaffAction('activate')} className="rounded bg-[#006B5C] px-2.5 py-1 font-semibold text-white">Activate</button>
              <button type="button" disabled={isBusy} onClick={() => void bulkStaffAction('deactivate')} className="rounded border border-border bg-card px-2.5 py-1 font-semibold">Deactivate</button>
              <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />
              <select aria-label="Bulk reassign staff company" value={bulkStaffTargetTenant} onChange={(e) => setBulkStaffTargetTenant(e.target.value)} className="rounded border border-border bg-card px-2 py-1 text-xs">
                <option value="">Assign to company…</option>
                {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <select aria-label="Bulk staff reassign mode" value={bulkStaffMode} onChange={(e) => setBulkStaffMode(e.target.value as 'move' | 'copy')} className="rounded border border-border bg-card px-2 py-1 text-xs">
                <option value="move">Move</option>
                <option value="copy">Copy</option>
              </select>
              <button type="button" disabled={!bulkStaffTargetTenant || isBusy} onClick={() => void bulkStaffAction('reassign')} className="inline-flex items-center gap-1 rounded bg-[#101828] px-2.5 py-1 font-semibold text-white disabled:opacity-50">
                <ArrowLeftRight className="h-3 w-3" />Assign
              </button>
              <button type="button" disabled={isBusy} onClick={() => setBulkConfirmKind('staff')} className="rounded bg-[#BA1A1A] px-2.5 py-1 font-semibold text-white">Delete Selected</button>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[820px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="w-10 px-3 py-2.5"><input aria-label="Select all staff" type="checkbox" checked={staffRows.length > 0 && selectedStaffIds.length === staffRows.length} onChange={(e) => setSelectedStaff(e.target.checked ? Object.fromEntries(staffRows.map((s) => [s.id, s.tenantId])) : {})} /></th>
                  <th className="px-3 py-2.5">Tenant Owner</th>
                  <th className="px-3 py-2.5">Staff Name / Role</th>
                  <th className="px-3 py-2.5">Phone / Email</th>
                  <th className="px-3 py-2.5">Bookings</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {staffLoading ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground"><Loader2 className="mr-1.5 inline h-4 w-4 animate-spin text-[#006B5C]" />Loading staff...</td></tr>
                ) : staffRows.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No staff members found matching these filters.</td></tr>
                ) : staffRows.map((s) => (
                  <tr key={s.id}>
                    <td className="px-3 py-2.5"><input aria-label={`Select ${s.displayName}`} type="checkbox" checked={Boolean(selectedStaff[s.id])} onChange={(e) => setSelectedStaff((prev) => { const next = { ...prev }; if (e.target.checked) next[s.id] = s.tenantId; else delete next[s.id]; return next; })} /></td>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-foreground">{s.tenantName}</p>
                      {s.tenantSlug && <p className="font-mono text-[10px] text-muted-foreground">{s.tenantSlug}</p>}
                    </td>
                    <td className="px-3 py-2.5"><p className="font-semibold">{s.displayName}</p><p className="text-[11px] text-muted-foreground">{s.roleTitle || '—'}</p></td>
                    <td className="px-3 py-2.5 font-mono text-[11px]">{s.phone || '—'}<br />{s.email || ''}</td>
                    <td className="px-3 py-2.5 font-mono">{s.completedBookings}/{s.totalBookings} done</td>
                    <td className="px-3 py-2.5"><StatusPill status={s.isActive ? 'active' : 'inactive'} /></td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex gap-1.5">
                        <button type="button" aria-label={`View ${s.displayName}`} onClick={() => setStaffDetail(s)} className="rounded border border-border p-1 hover:bg-muted"><Eye className="h-3.5 w-3.5" /></button>
                        <button type="button" aria-label={`Edit ${s.displayName}`} onClick={() => { setStaffModal('edit'); setEditStaff(s); setSTargetTenantId(s.tenantId); setSReassignTenantId(s.tenantId); setSReassignMode('move'); setSName(s.displayName); setSRole(s.roleTitle ?? ''); setSPhone(s.phone ?? ''); setSEmail(s.email ?? ''); setSActive(s.isActive); }} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted">Edit</button>
                        <button type="button" aria-label={`Delete ${s.displayName}`} onClick={() => void deleteStaff(s)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar page={staffPage} totalPages={staffTotalPages} totalCount={staffTotal} pageSize={staffPageSize} onPage={setStaffPage} onPageSize={(sz) => { setStaffPageSize(sz); setStaffPage(1); }} />
        </div>
      )}

      {!loading && tab === 'stats' && (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-border bg-card p-4"><p className="text-[11px] font-semibold uppercase text-muted-foreground">Total Contacts</p><p className="mt-1 font-mono text-2xl font-extrabold">{contactStats.reduce((a, b) => a + b.total, 0)}</p></div>
            <div className="rounded-xl border border-border bg-card p-4"><p className="text-[11px] font-semibold uppercase text-muted-foreground">Opted-In Contacts</p><p className="mt-1 font-mono text-2xl font-extrabold text-[#006B5C]">{contactStats.reduce((a, b) => a + b.optedIn, 0)}</p></div>
            <div className="rounded-xl border border-border bg-card p-4"><p className="text-[11px] font-semibold uppercase text-muted-foreground">Total Staff</p><p className="mt-1 font-mono text-2xl font-extrabold">{staffStats.reduce((a, b) => a + b.total, 0)}</p></div>
            <div className="rounded-xl border border-border bg-card p-4"><p className="text-[11px] font-semibold uppercase text-muted-foreground">Active Staff</p><p className="mt-1 font-mono text-2xl font-extrabold text-[#4F7DFF]">{staffStats.reduce((a, b) => a + b.active, 0)}</p></div>
          </div>

          <div className="rounded-xl border border-border bg-card p-4">
            <h3 className="mb-3 text-sm font-bold">Tenant-Wise Contacts &amp; Staff Distribution</h3>
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={statsChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="Contacts" fill="#006B5C" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Staff" fill="#4F7DFF" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr><th className="px-4 py-2.5">Company / Tenant</th><th className="px-3 py-2.5 text-right">Contacts</th><th className="px-3 py-2.5 text-right">Opted In</th><th className="px-3 py-2.5 text-right">With Email</th><th className="px-3 py-2.5 text-right">Staff (Active/Total)</th></tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {tenants.map((t) => {
                  const cs = contactStats.find((x) => x.tenantId === t.id);
                  const ss = staffStats.find((x) => x.tenantId === t.id);
                  return (
                    <tr key={t.id}>
                      <td className="px-4 py-2.5"><p className="font-semibold">{t.name}</p><p className="font-mono text-[10px] text-muted-foreground">{t.slug}</p></td>
                      <td className="px-3 py-2.5 text-right font-mono">{cs?.total ?? 0}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#006B5C]">{cs?.optedIn ?? 0}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{cs?.withEmail ?? 0}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{ss?.active ?? 0}/{ss?.total ?? 0}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modals */}
      <AdminModal open={Boolean(editingFormId)} onClose={() => setEditingFormId(null)} title="Customize Tenant Contact Form & QR" size="xl">
        {editingFormId && <ContactFormsManager mode="admin" initialFormId={editingFormId} onSaved={() => void loadForms()} />}
      </AdminModal>

      <AdminModal open={createFormOpen} onClose={() => setCreateFormOpen(false)} title="Create Contact Form for Tenant" size="sm" footer={<><button type="button" onClick={() => setCreateFormOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" form="adm-new-cf-form" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">{isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Create Form</button></>}>
        <form id="adm-new-cf-form" onSubmit={(e) => void handleCreateTenantForm(e)} className="space-y-3 text-xs">
          <label className="block font-semibold">Company / Tenant *<select required value={newFormTenantId} onChange={(e) => setNewFormTenantId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal">{tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}</select></label>
          <label className="block font-semibold">Form Name *<input required minLength={2} value={newFormName} onChange={(e) => setNewFormName(e.target.value)} placeholder="e.g. Sales Lead Form" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
        </form>
      </AdminModal>

      <AdminModal open={contactModal !== null} onClose={() => setContactModal(null)} title={contactModal === 'create' ? 'Create Tenant Contact' : 'Edit / Reassign Tenant Contact'} size="md" footer={<><button type="button" onClick={() => setContactModal(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" form="adm-c-form" disabled={isBusy} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Contact</button></>}>
        <form id="adm-c-form" onSubmit={(e) => void saveContact(e)} className="space-y-3 text-xs">
          {contactModal === 'create' ? (
            <label className="block font-semibold">Assign to Company / Tenant *<select required value={cTargetTenantId} onChange={(e) => setCTargetTenantId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal">{tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}</select></label>
          ) : (
            <div className="grid gap-2 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-[1fr_110px]">
              <label className="block font-semibold">Tenant Owner (Reassign)
                <select value={cReassignTenantId} onChange={(e) => setCReassignTenantId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-normal">
                  {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}
                </select>
              </label>
              <label className="block font-semibold">Mode
                <select value={cReassignMode} onChange={(e) => setCReassignMode(e.target.value as 'move' | 'copy')} className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 font-normal">
                  <option value="move">Move</option>
                  <option value="copy">Copy</option>
                </select>
              </label>
            </div>
          )}
          <label className="block font-semibold">Full Name *<input required value={cName} onChange={(e) => setCName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Phone<input value={cPhone} onChange={(e) => setCPhone(e.target.value)} placeholder="+91 98000 00000" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Email<input type="email" value={cEmail} onChange={(e) => setCEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Business / Company<input value={cCompany} onChange={(e) => setCCompany(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Opt-In Status<select value={cOptIn} onChange={(e) => setCOptIn(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal"><option value="opted_in">Opted In</option><option value="opted_out">Opted Out</option><option value="unknown">Unknown</option><option value="pending">Pending</option></select></label>
          <label className="block font-semibold">Tags (comma-separated)<input value={cTagsCsv} onChange={(e) => setCTagsCsv(e.target.value)} placeholder="Website Lead, VIP" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
        </form>
      </AdminModal>

      <AdminModal open={Boolean(contactDetail)} onClose={() => setContactDetail(null)} title={contactDetail?.name || 'Contact Profile'} subtitle={contactDetail ? `${contactDetail.tenantName}${contactDetail.tenantSlug ? ` (${contactDetail.tenantSlug})` : ''} · ${contactDetail.phone || contactDetail.email || ''}` : ''} size="lg">
        {contactDetail && (
          <div className="space-y-4 text-xs">
            <div className="grid gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-2">
              <div><span className="text-muted-foreground">Tenant Owner:</span> <strong>{contactDetail.tenantName}</strong> {contactDetail.tenantSlug && <code className="rounded bg-card px-1 font-mono text-[10px]">{contactDetail.tenantSlug}</code>}</div>
              <div><span className="text-muted-foreground">Tenant ID:</span> <code className="font-mono text-[10px]">{contactDetail.tenantId}</code></div>
              <div><span className="text-muted-foreground">Phone:</span> <strong className="font-mono">{contactDetail.phone || '—'}</strong></div>
              <div><span className="text-muted-foreground">Email:</span> <strong>{contactDetail.email || '—'}</strong></div>
              <div><span className="text-muted-foreground">Business:</span> <strong>{contactDetail.company || '—'}</strong></div>
              <div><span className="text-muted-foreground">Opt-In:</span> <strong className="capitalize">{(contactDetail.opt_in_status ?? 'unknown').replaceAll('_', ' ')}</strong></div>
            </div>
            <div className="flex flex-wrap gap-1.5">{contactDetail.tags.map((t) => <span key={t.id} className="rounded-full bg-[#E6F4EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#00473D]">{t.name}</span>)}</div>
            <div>
              <h4 className="mb-1.5 font-bold">Linked Orders ({contactDetail.orders.length})</h4>
              {contactDetail.orders.length === 0 ? <p className="text-muted-foreground">No orders found.</p> : contactDetail.orders.map((o) => <div key={o.id} className="flex justify-between border-b border-border py-1.5 font-mono"><span>{o.order_number || o.id.slice(0, 8)}</span><span>{o.currency} {(Number(o.total_minor) / 100).toFixed(2)} · {o.payment_status}</span></div>)}
            </div>
            <div>
              <h4 className="mb-1.5 font-bold">Linked Bookings ({contactDetail.bookings.length})</h4>
              {contactDetail.bookings.length === 0 ? <p className="text-muted-foreground">No bookings found.</p> : contactDetail.bookings.map((b) => <div key={b.id} className="flex justify-between border-b border-border py-1.5"><span>{b.booking_services?.name ?? 'Booking'}</span><span className="font-mono">{formatDateTime(b.starts_at)} · {b.status}</span></div>)}
            </div>
          </div>
        )}
      </AdminModal>

      <AdminModal open={staffModal !== null} onClose={() => setStaffModal(null)} title={staffModal === 'create' ? 'Add Tenant Staff Member' : 'Edit / Reassign Staff Member'} size="md" footer={<><button type="button" onClick={() => setStaffModal(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" form="adm-s-form" disabled={isBusy} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Staff</button></>}>
        <form id="adm-s-form" onSubmit={(e) => void saveStaff(e)} className="space-y-3 text-xs">
          {staffModal === 'create' ? (
            <label className="block font-semibold">Assign to Company / Tenant *<select required value={sTargetTenantId} onChange={(e) => setSTargetTenantId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal">{tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}</select></label>
          ) : (
            <div className="grid gap-2 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-[1fr_110px]">
              <label className="block font-semibold">Tenant Owner (Reassign)
                <select value={sReassignTenantId} onChange={(e) => setSReassignTenantId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-normal">
                  {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}
                </select>
              </label>
              <label className="block font-semibold">Mode
                <select value={sReassignMode} onChange={(e) => setSReassignMode(e.target.value as 'move' | 'copy')} className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 font-normal">
                  <option value="move">Move</option>
                  <option value="copy">Copy</option>
                </select>
              </label>
            </div>
          )}
          <label className="block font-semibold">Full Name *<input required minLength={2} value={sName} onChange={(e) => setSName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Role / Title<input value={sRole} onChange={(e) => setSRole(e.target.value)} placeholder="e.g. Stylist / Doctor / Consultant" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Phone<input value={sPhone} onChange={(e) => setSPhone(e.target.value)} placeholder="+91 98000 00000" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="block font-semibold">Email<input type="email" value={sEmail} onChange={(e) => setSEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 font-normal" /></label>
          <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={sActive} onChange={(e) => setSActive(e.target.checked)} /> Active &amp; assignable to bookings</label>
        </form>
      </AdminModal>

      <AdminModal open={Boolean(staffDetail)} onClose={() => setStaffDetail(null)} title={staffDetail?.displayName || 'Staff Profile'} subtitle={staffDetail ? `${staffDetail.tenantName}${staffDetail.tenantSlug ? ` (${staffDetail.tenantSlug})` : ''} · ${staffDetail.roleTitle || 'Team Member'}` : ''} size="sm">
        {staffDetail && (
          <div className="space-y-2 text-xs">
            <p><span className="text-muted-foreground">Tenant Owner:</span> <strong>{staffDetail.tenantName}</strong></p>
            <p><span className="text-muted-foreground">Tenant ID:</span> <code className="font-mono text-[10px]">{staffDetail.tenantId}</code></p>
            <p><span className="text-muted-foreground">Status:</span> <strong>{staffDetail.isActive ? 'Active' : 'Inactive'}</strong></p>
            <p><span className="text-muted-foreground">Phone:</span> <strong className="font-mono">{staffDetail.phone || '—'}</strong></p>
            <p><span className="text-muted-foreground">Email:</span> <strong>{staffDetail.email || '—'}</strong></p>
            <p><span className="text-muted-foreground">Bookings:</span> <strong className="font-mono">{staffDetail.completedBookings} completed / {staffDetail.totalBookings} total</strong></p>
          </div>
        )}
      </AdminModal>

      <AdminModal
        open={bulkConfirmKind !== null}
        onClose={() => setBulkConfirmKind(null)}
        title={`Confirm Bulk Delete (${bulkConfirmKind === 'contacts' ? selectedContactIds.length : selectedStaffIds.length})`}
        size="sm"
        tone="danger"
        role="alertdialog"
        busy={isBusy}
        footer={
          <>
            <button type="button" onClick={() => setBulkConfirmKind(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void (bulkConfirmKind === 'contacts' ? bulkContactsAction('delete') : bulkStaffAction('delete'))}
              className="rounded-lg bg-[#BA1A1A] px-4 py-2 text-xs font-semibold text-white"
            >
              Delete Permanently
            </button>
          </>
        }
      >
        <p className="text-xs">
          Permanently delete <strong>{bulkConfirmKind === 'contacts' ? selectedContactIds.length : selectedStaffIds.length}</strong> selected {bulkConfirmKind === 'contacts' ? 'contact' : 'staff'} record(s)? This action is audited and cannot be undone without restoring from a backup.
        </p>
      </AdminModal>

      <AdminModal open={Boolean(deleteFormTarget)} onClose={() => setDeleteFormTarget(null)} title="Delete Tenant Contact Form" size="sm" tone="danger" role="alertdialog" busy={isBusy} footer={<><button type="button" onClick={() => setDeleteFormTarget(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button><button type="button" disabled={isBusy} onClick={() => void confirmDeleteForm()} className="rounded-lg bg-[#BA1A1A] px-4 py-2 text-xs font-semibold text-white">Confirm Delete</button></>}>
        <p className="text-xs">Permanently delete <strong>{deleteFormTarget?.name}</strong> for <strong>{deleteFormTarget?.tenantName}</strong>?</p>
      </AdminModal>
    </div>
  );
}
