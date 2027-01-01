'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  Palette,
  Plus,
  QrCode,
  Save,
  SlidersHorizontal,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { ShareQrCard } from '@/components/bizvoxa/share-qr-card';
import { DynamicContactFormRenderer } from '@/components/contacts/dynamic-contact-form-renderer';
import { AdminFeedbackBanner, AdminModal, readApiJson, useAdminAction } from '@/components/bizvoxa/super-admin/admin-ui';
import { StatusPill, formatDateTime } from '@/components/bizvoxa/super-admin/types';
import {
  CONTACT_FORM_FIELD_TYPES,
  DEFAULT_APPEARANCE,
  DEFAULT_CONTACT_FORM_FIELDS,
  DEFAULT_THANK_YOU,
  SUBMISSION_STATUSES,
  normalizeFieldKey,
  parseAppearance,
  parseFields,
  parseThankYou,
  slugifyFormSlug,
  type ContactFormAppearance,
  type ContactFormField,
  type ContactFormFieldMapTarget,
  type ContactFormFieldType,
  type ContactFormRecord,
  type ContactFormThankYou,
  type DuplicateStrategy,
} from '@/lib/contacts/public-forms';

type BuilderSubTab = 'share' | 'fields' | 'design' | 'tags' | 'preview' | 'submissions';

interface SubmissionRow {
  id: string;
  form_id: string;
  contact_id: string | null;
  was_duplicate_match: boolean;
  match_reason: string | null;
  values_json: Record<string, string>;
  assigned_tags: string[];
  status: string;
  created_at: string;
}

interface TagOption {
  id: string;
  name: string;
  color: string;
}

export function ContactFormsManagerModal({
  open,
  onClose,
  onContactsChanged,
}: {
  open: boolean;
  onClose: () => void;
  onContactsChanged?: () => void;
}) {
  return (
    <AdminModal
      open={open}
      onClose={onClose}
      title="Shareable Contact Forms & QR Codes"
      subtitle="Share your unique link or QR code, customize fields & Thank-You popup, auto-tag new contacts, and review submissions."
      icon={<QrCode className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
      size="xl"
    >
      <ContactFormsManager onContactsChanged={onContactsChanged} />
    </AdminModal>
  );
}

/**
 * Shared Form Builder & Share/QR Manager.
 * Works identically for Tenant `/contacts` (zero `adminFormId`) AND Super Admin
 * cross-tenant editing (`mode="admin"`, passing `initialFormId`).
 */
export function ContactFormsManager({
  mode = 'tenant',
  initialFormId,
  onSaved,
  onContactsChanged,
}: {
  mode?: 'tenant' | 'admin';
  initialFormId?: string;
  onSaved?: () => void;
  onContactsChanged?: () => void;
}) {
  const [forms, setForms] = useState<ContactFormRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>(initialFormId ?? '');
  const [tags, setTags] = useState<TagOption[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRow[]>([]);
  const [canManageForms, setCanManageForms] = useState(true);
  const [tenantName, setTenantName] = useState('Your Company');
  const [loading, setLoading] = useState(true);

  const [subTab, setSubTab] = useState<BuilderSubTab>('share');
  const [formName, setFormName] = useState('');
  const [formSlug, setFormSlug] = useState('');
  const [formActive, setFormActive] = useState(true);
  const [fields, setFields] = useState<ContactFormField[]>(DEFAULT_CONTACT_FORM_FIELDS);
  const [appearance, setAppearance] = useState<ContactFormAppearance>(DEFAULT_APPEARANCE);
  const [thankYou, setThankYou] = useState<ContactFormThankYou>(DEFAULT_THANK_YOU);
  const [autoTagIds, setAutoTagIds] = useState<string[]>([]);
  const [autoTagNames, setAutoTagNames] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState('');
  const [dupStrategy, setDupStrategy] = useState<DuplicateStrategy>('update_existing');
  const [dirty, setDirty] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ContactFormRecord | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newFormName, setNewFormName] = useState('');

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const applyFormToEditor = useCallback((f: ContactFormRecord) => {
    setFormName(f.name);
    setFormSlug(f.slug);
    setFormActive(f.is_active);
    setFields(parseFields(f.fields_json));
    setAppearance(parseAppearance(f.appearance_json));
    setThankYou(parseThankYou(f.thank_you_json));
    setAutoTagIds(Array.isArray(f.auto_tag_ids) ? f.auto_tag_ids.map(String) : []);
    setAutoTagNames(Array.isArray(f.auto_tag_names) ? f.auto_tag_names.map(String) : []);
    setDupStrategy(f.duplicate_strategy ?? 'update_existing');
    setDirty(false);
  }, []);

  const loadSubmissions = useCallback(
    async (formId: string) => {
      if (!formId) {
        setSubmissions([]);
        return;
      }
      const url =
        mode === 'admin'
          ? `/api/admin/contact-forms/${encodeURIComponent(formId)}`
          : `/api/contact-forms/${encodeURIComponent(formId)}/submissions`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as { data?: SubmissionRow[]; submissions?: SubmissionRow[]; tags?: TagOption[] };
      if (mode === 'admin') {
        setSubmissions(body.submissions ?? []);
        if (body.tags) setTags(body.tags);
      } else {
        setSubmissions(body.data ?? []);
      }
    },
    [mode]
  );

  const loadAll = useCallback(
    async (keepId?: string) => {
      if (mode === 'admin' && initialFormId) {
        const res = await fetch(`/api/admin/contact-forms/${encodeURIComponent(initialFormId)}`, { cache: 'no-store' });
        const body = await readApiJson<{
          data?: ContactFormRecord;
          tags?: TagOption[];
          submissions?: SubmissionRow[];
          error?: string;
        }>(res, 'Could not load contact form');
        if (body.data) {
          setForms([body.data]);
          setSelectedId(body.data.id);
          setTenantName(body.data.tenantName ?? 'Company');
          applyFormToEditor(body.data);
          setTags(body.tags ?? []);
          setSubmissions(body.submissions ?? []);
          setCanManageForms(true);
        }
        return;
      }

      const res = await fetch('/api/contact-forms', { cache: 'no-store' });
      const body = await readApiJson<{
        data?: ContactFormRecord[];
        tags?: TagOption[];
        tenant?: { id: string; name: string; slug: string };
        permissions?: { canManageForms: boolean };
        error?: string;
      }>(res, 'Could not load contact forms');

      const list = body.data ?? [];
      setForms(list);
      setTags(body.tags ?? []);
      if (body.tenant?.name) setTenantName(body.tenant.name);
      setCanManageForms(body.permissions?.canManageForms ?? false);

      const target =
        list.find((x) => x.id === (keepId || selectedId)) ?? list[0] ?? null;
      if (target) {
        setSelectedId(target.id);
        applyFormToEditor(target);
        void loadSubmissions(target.id);
      }
    },
    [mode, initialFormId, selectedId, applyFormToEditor, loadSubmissions]
  );

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        await loadAll(initialFormId);
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load forms.' });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
    // Intentionally load once on mount / initialFormId change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFormId]);

  const activeForm = forms.find((f) => f.id === selectedId) ?? null;

  async function saveForm() {
    if (!activeForm) return;
    const url =
      mode === 'admin'
        ? `/api/admin/contact-forms/${encodeURIComponent(activeForm.id)}`
        : `/api/contact-forms/${encodeURIComponent(activeForm.id)}`;

    await runAction(
      'cf:save',
      'Saving contact form configuration...',
      async () => {
        const res = await fetch(url, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: formName.trim(),
            slug: slugifyFormSlug(formSlug || formName),
            isActive: formActive,
            fields,
            appearance,
            thankYou,
            autoTagIds,
            autoTagNames,
            duplicateStrategy: dupStrategy,
          }),
        });
        const body = await readApiJson<{ ok: boolean; data?: ContactFormRecord; error?: string }>(
          res,
          'Could not save contact form'
        );
        if (body.data) {
          setForms((prev) => prev.map((x) => (x.id === body.data!.id ? { ...x, ...body.data! } : x)));
          applyFormToEditor(body.data);
        }
        setDirty(false);
        onSaved?.();
      },
      'Contact form saved — public URL & QR updated live.'
    );
  }

  async function handleCreateNewForm() {
    const clean = newFormName.trim();
    if (clean.length < 2) return;
    const ok = await runAction(
      'cf:create',
      'Creating new contact form...',
      async () => {
        const res = await fetch('/api/contact-forms', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: clean,
            isActive: true,
            fields: DEFAULT_CONTACT_FORM_FIELDS,
            appearance: { ...DEFAULT_APPEARANCE, title: clean },
            thankYou: DEFAULT_THANK_YOU,
            autoTagIds: [],
            autoTagNames: ['Website Lead'],
            duplicateStrategy: 'update_existing',
          }),
        });
        const body = await readApiJson<{ ok: boolean; data?: ContactFormRecord; error?: string }>(
          res,
          'Could not create form'
        );
        if (body.data) {
          await loadAll(body.data.id);
        }
        return true;
      },
      `Created "${clean}" with a unique shareable URL & QR code.`
    );
    if (ok) {
      setCreatingNew(false);
      setNewFormName('');
    }
  }

  async function handleDeleteForm() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const url =
      mode === 'admin'
        ? `/api/admin/contact-forms/${encodeURIComponent(target.id)}`
        : `/api/contact-forms/${encodeURIComponent(target.id)}`;
    const ok = await runAction(
      `cf:del:${target.id}`,
      `Deleting form "${target.name}"...`,
      async () => {
        const res = await fetch(url, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete form');
        setDeleteTarget(null);
        await loadAll();
        onSaved?.();
        return true;
      },
      `Deleted form "${target.name}".`
    );
    if (!ok) setDeleteTarget(null);
  }

  function addField(type: ContactFormFieldType) {
    setDirty(true);
    const id = `f-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const labelMap: Record<ContactFormFieldType, string> = {
      text: 'Custom Text',
      email: 'Email Address',
      phone: 'Phone Number',
      textarea: 'Comments',
      number: 'Number',
      date: 'Preferred Date',
      dropdown: 'Select Option',
      radio: 'Choose One',
      checkbox: 'Select Options',
    };
    const label = labelMap[type];
    const next: ContactFormField = {
      id,
      key: normalizeFieldKey(`${label}_${fields.length + 1}`),
      label,
      type,
      placeholder: '',
      description: '',
      required: false,
      width: type === 'textarea' ? 'full' : 'half',
      options: type === 'dropdown' || type === 'radio' ? ['Option 1', 'Option 2'] : [],
      validation: {},
      mapTo: type === 'email' && !fields.some((f) => f.mapTo === 'email') ? 'email' : type === 'phone' && !fields.some((f) => f.mapTo === 'phone') ? 'phone' : 'custom',
    };
    setFields((prev) => [...prev, next]);
  }

  function updateField(id: string, patch: Partial<ContactFormField>) {
    setDirty(true);
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }

  function moveField(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= fields.length) return;
    setDirty(true);
    setFields((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  function removeField(id: string) {
    if (fields.length <= 1) return;
    setDirty(true);
    setFields((prev) => prev.filter((f) => f.id !== id));
  }

  function addCustomTagName() {
    const clean = newTagInput.trim().slice(0, 60);
    if (!clean) return;
    if (!autoTagNames.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setDirty(true);
      setAutoTagNames((prev) => [...prev, clean]);
    }
    setNewTagInput('');
  }

  async function updateSubmissionStatus(subId: string, status: string) {
    if (!activeForm) return;
    await runAction(
      `sub:st:${subId}`,
      'Updating submission status...',
      async () => {
        const res =
          mode === 'admin'
            ? await fetch(`/api/admin/contact-forms/${encodeURIComponent(activeForm.id)}`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ submissionUpdate: { id: subId, status } }),
              })
            : await fetch(`/api/contact-forms/${encodeURIComponent(activeForm.id)}/submissions`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ submissionId: subId, status }),
              });
        await readApiJson(res, 'Could not update status');
        await loadSubmissions(activeForm.id);
      },
      'Submission status updated.'
    );
  }

  async function deleteSubmission(subId: string) {
    if (!activeForm) return;
    await runAction(
      `sub:del:${subId}`,
      'Deleting submission...',
      async () => {
        const url =
          mode === 'admin'
            ? `/api/admin/contact-forms/${encodeURIComponent(activeForm.id)}?submissionId=${encodeURIComponent(subId)}`
            : `/api/contact-forms/${encodeURIComponent(activeForm.id)}/submissions?submissionId=${encodeURIComponent(subId)}`;
        const res = await fetch(url, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete submission');
        await loadSubmissions(activeForm.id);
        onContactsChanged?.();
      },
      'Submission deleted.'
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#006B5C]" aria-hidden="true" />
        Loading contact forms &amp; QR codes...
      </div>
    );
  }

  const publicUrl =
    activeForm?.publicUrl ||
    (typeof window !== 'undefined' && activeForm ? `${window.location.origin}/form/${activeForm.slug}` : '');

  return (
    <div className="space-y-4">
      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* Form selector toolbar (tenant mode supports multiple forms) */}
      {mode === 'tenant' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select contact form"
              value={selectedId}
              onChange={(e) => {
                const picked = forms.find((f) => f.id === e.target.value);
                if (picked) {
                  setSelectedId(picked.id);
                  applyFormToEditor(picked);
                  void loadSubmissions(picked.id);
                }
              }}
              className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold"
            >
              {forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.is_active ? 'Active' : 'Inactive'})
                </option>
              ))}
            </select>
            {activeForm && <StatusPill status={formActive ? 'active' : 'inactive'} />}
          </div>
          {canManageForms && (
            <div className="flex flex-wrap items-center gap-2">
              {creatingNew ? (
                <div className="flex items-center gap-1.5">
                  <input
                    value={newFormName}
                    onChange={(e) => setNewFormName(e.target.value)}
                    placeholder="New form name..."
                    className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={isBusy || newFormName.trim().length < 2}
                    onClick={() => void handleCreateNewForm()}
                    className="rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Create
                  </button>
                  <button type="button" onClick={() => setCreatingNew(false)} className="rounded p-1 hover:bg-muted">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreatingNew(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  New Form
                </button>
              )}
              {activeForm && forms.length > 1 && (
                <button
                  type="button"
                  onClick={() => setDeleteTarget(activeForm)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#BA1A1A]/30 bg-card px-2.5 py-1.5 text-xs font-semibold text-[#BA1A1A] hover:bg-[#FFEDEA]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete
                </button>
              )}
              <button
                type="button"
                disabled={isBusy || !activeForm}
                onClick={() => void saveForm()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
              >
                {busyKey === 'cf:save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                Save Form{dirty ? ' *' : ''}
              </button>
            </div>
          )}
        </div>
      )}

      {mode === 'admin' && canManageForms && activeForm && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 p-3">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-bold">{tenantName}</span>
            <StatusPill status={formActive ? 'active' : 'inactive'} />
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void saveForm()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
          >
            {busyKey === 'cf:save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
            Save Changes{dirty ? ' *' : ''}
          </button>
        </div>
      )}

      {/* Sub-tabs */}
      <nav aria-label="Contact form builder tabs" className="flex gap-1.5 overflow-x-auto rounded-xl border border-border bg-muted/30 p-1">
        {[
          { id: 'share' as const, label: 'Share URL & QR', icon: QrCode },
          { id: 'fields' as const, label: `Fields (${fields.length})`, icon: SlidersHorizontal },
          { id: 'design' as const, label: 'Appearance & Popup', icon: Palette },
          { id: 'tags' as const, label: 'Tags & Dedupe', icon: Tag },
          { id: 'preview' as const, label: 'Live Preview', icon: Eye },
          { id: 'submissions' as const, label: `Submissions (${activeForm?.submission_count ?? submissions.length})`, icon: FileText },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setSubTab(t.id);
                if (t.id === 'submissions' && activeForm) void loadSubmissions(activeForm.id);
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                active ? 'bg-[#006B5C] text-white' : 'text-foreground hover:bg-card'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </nav>

      {/* SHARE & QR TAB */}
      {subTab === 'share' && activeForm && (
        <div className="space-y-4">
          <ShareQrCard
            url={publicUrl}
            title={formName || activeForm.name}
            subtitle="Anyone can open this link or scan the QR code without logging in. Submissions automatically create or update Contacts with your tags."
            shareText={`Fill out our quick contact form for *${tenantName}*:`}
            filenameSlug={activeForm.slug}
          />
          {canManageForms && (
            <div className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-3">
              <label className="text-xs font-semibold">
                Form Name
                <input
                  value={formName}
                  onChange={(e) => { setDirty(true); setFormName(e.target.value); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-normal"
                />
              </label>
              <label className="text-xs font-semibold">
                Public URL Slug
                <input
                  value={formSlug}
                  onChange={(e) => { setDirty(true); setFormSlug(slugifyFormSlug(e.target.value)); }}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-xs font-normal"
                />
              </label>
              <label className="flex items-center gap-2 pt-5 text-xs font-semibold">
                <input
                  type="checkbox"
                  checked={formActive}
                  onChange={(e) => { setDirty(true); setFormActive(e.target.checked); }}
                  className="h-4 w-4 accent-[#006B5C]"
                />
                Form Published (Accepting submissions)
              </label>
            </div>
          )}
        </div>
      )}

      {/* FIELDS BUILDER TAB */}
      {subTab === 'fields' && (
        <div className="space-y-4">
          {canManageForms && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-dashed border-[#006B5C]/40 bg-[#E6F4EE]/30 p-3">
              <span className="mr-1 text-xs font-bold text-[#00473D]">Add field:</span>
              {CONTACT_FORM_FIELD_TYPES.map((ft) => (
                <button
                  key={ft}
                  type="button"
                  onClick={() => addField(ft)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#006B5C]/30 bg-card px-2 py-1 text-[11px] font-semibold capitalize text-foreground hover:border-[#006B5C]"
                >
                  <Plus className="h-3 w-3 text-[#006B5C]" aria-hidden="true" />
                  {ft}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-2.5">
            {fields.map((field, idx) => (
              <div key={field.id} className="space-y-2.5 rounded-xl border border-border bg-card p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase">
                      {field.type}
                    </span>
                    <span className="font-bold text-foreground">{field.label}</span>
                    {field.mapTo !== 'custom' && (
                      <span className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">
                        → Contact.{field.mapTo}
                      </span>
                    )}
                  </div>
                  {canManageForms && (
                    <div className="flex items-center gap-1">
                      <button type="button" aria-label={`Move ${field.label} up`} disabled={idx === 0} onClick={() => moveField(idx, -1)} className="rounded border border-border p-1 hover:bg-muted disabled:opacity-35">
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button type="button" aria-label={`Move ${field.label} down`} disabled={idx === fields.length - 1} onClick={() => moveField(idx, 1)} className="rounded border border-border p-1 hover:bg-muted disabled:opacity-35">
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button type="button" aria-label={`Remove ${field.label}`} disabled={fields.length <= 1} onClick={() => removeField(field.id)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted disabled:opacity-35">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>

                {canManageForms && (
                  <div className="grid gap-2 sm:grid-cols-4">
                    <label className="font-semibold">
                      Label
                      <input value={field.label} onChange={(e) => updateField(field.id, { label: e.target.value })} className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-normal" />
                    </label>
                    <label className="font-semibold">
                      Placeholder
                      <input value={field.placeholder} onChange={(e) => updateField(field.id, { placeholder: e.target.value })} className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-normal" />
                    </label>
                    <label className="font-semibold">
                      Maps To
                      <select
                        value={field.mapTo}
                        onChange={(e) => updateField(field.id, { mapTo: e.target.value as ContactFormFieldMapTarget })}
                        className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-normal"
                      >
                        <option value="custom">Custom Field</option>
                        <option value="name">Contact Name</option>
                        <option value="phone">Contact Phone</option>
                        <option value="email">Contact Email</option>
                        <option value="company">Contact Company</option>
                      </select>
                    </label>
                    <div className="flex items-end gap-3 pb-1">
                      <label className="inline-flex items-center gap-1 font-semibold">
                        <input type="checkbox" checked={field.required} onChange={(e) => updateField(field.id, { required: e.target.checked })} className="accent-[#006B5C]" />
                        Required
                      </label>
                      <select
                        aria-label={`Width for ${field.label}`}
                        value={field.width}
                        onChange={(e) => updateField(field.id, { width: e.target.value as 'full' | 'half' })}
                        className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px] font-normal"
                      >
                        <option value="half">Half</option>
                        <option value="full">Full</option>
                      </select>
                    </div>
                    <label className="font-semibold sm:col-span-2">
                      Help Description
                      <input value={field.description} onChange={(e) => updateField(field.id, { description: e.target.value })} className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-normal" />
                    </label>
                    {(field.type === 'dropdown' || field.type === 'radio' || field.type === 'checkbox') && (
                      <label className="font-semibold sm:col-span-2">
                        Options (comma-separated)
                        <input
                          value={field.options.join(', ')}
                          onChange={(e) =>
                            updateField(field.id, {
                              options: e.target.value
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean),
                            })
                          }
                          placeholder="Option A, Option B, Option C"
                          className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-normal"
                        />
                      </label>
                    )}
                    {field.type === 'number' && (
                      <>
                        <label className="font-semibold">
                          Min Value
                          <input
                            type="number"
                            value={field.validation.min ?? ''}
                            onChange={(e) =>
                              updateField(field.id, {
                                validation: { ...field.validation, min: e.target.value === '' ? undefined : Number(e.target.value) },
                              })
                            }
                            className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-normal"
                          />
                        </label>
                        <label className="font-semibold">
                          Max Value
                          <input
                            type="number"
                            value={field.validation.max ?? ''}
                            onChange={(e) =>
                              updateField(field.id, {
                                validation: { ...field.validation, max: e.target.value === '' ? undefined : Number(e.target.value) },
                              })
                            }
                            className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-normal"
                          />
                        </label>
                      </>
                    )}
                    {(field.type === 'text' || field.type === 'textarea') && (
                      <label className="font-semibold sm:col-span-2">
                        Validation Regex (optional)
                        <input
                          value={field.validation.pattern ?? ''}
                          onChange={(e) =>
                            updateField(field.id, {
                              validation: { ...field.validation, pattern: e.target.value || undefined },
                            })
                          }
                          placeholder="e.g. ^[0-9]{6}$"
                          className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-mono font-normal"
                        />
                      </label>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* APPEARANCE & THANK-YOU POPUP TAB */}
      {subTab === 'design' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-xs">
            <h4 className="text-sm font-bold">Form Appearance &amp; Layout</h4>
            <label className="block font-semibold">
              Form Heading
              <input value={appearance.title} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, title: e.target.value }); }} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-normal" />
            </label>
            <label className="block font-semibold">
              Subtitle
              <textarea rows={2} value={appearance.subtitle} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, subtitle: e.target.value }); }} className="mt-1 w-full rounded border border-border bg-background p-2 font-normal" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="font-semibold">
                Layout
                <select value={appearance.layout} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, layout: e.target.value as 'card' | 'split' | 'compact' }); }} className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 font-normal">
                  <option value="card">Single Card</option>
                  <option value="split">Two-Column Split</option>
                  <option value="compact">Compact Centered</option>
                </select>
              </label>
              <label className="font-semibold">
                Accent Color
                <div className="mt-1 flex items-center gap-2">
                  <input type="color" value={appearance.accentColor} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, accentColor: e.target.value }); }} className="h-8 w-10 rounded border border-border" />
                  <input value={appearance.accentColor} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, accentColor: e.target.value }); }} className="w-full rounded border border-border bg-background px-2 py-1 font-mono font-normal" />
                </div>
              </label>
            </div>
            <label className="block font-semibold">
              Submit Button Label
              <input value={appearance.submitLabel} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, submitLabel: e.target.value }); }} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-normal" />
            </label>
            <label className="inline-flex items-center gap-2 font-semibold">
              <input type="checkbox" checked={appearance.showConsent} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, showConsent: e.target.checked }); }} className="accent-[#006B5C]" />
              Show DPDP Consent Checkbox
            </label>
            {appearance.showConsent && (
              <textarea rows={2} value={appearance.consentText} onChange={(e) => { setDirty(true); setAppearance({ ...appearance, consentText: e.target.value }); }} className="w-full rounded border border-border bg-background p-2 font-normal" />
            )}
          </div>

          <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-xs">
            <h4 className="flex items-center gap-1.5 text-sm font-bold">
              <CheckCircle2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
              Customizable Thank-You Popup
            </h4>
            <label className="block font-semibold">
              Popup Title
              <input value={thankYou.title} onChange={(e) => { setDirty(true); setThankYou({ ...thankYou, title: e.target.value }); }} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-normal" />
            </label>
            <label className="block font-semibold">
              Popup Message
              <textarea rows={3} value={thankYou.message} onChange={(e) => { setDirty(true); setThankYou({ ...thankYou, message: e.target.value }); }} className="mt-1 w-full rounded border border-border bg-background p-2 font-normal" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="font-semibold">
                Button Label
                <input value={thankYou.buttonLabel} onChange={(e) => { setDirty(true); setThankYou({ ...thankYou, buttonLabel: e.target.value }); }} className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 font-normal" />
              </label>
              <label className="font-semibold">
                Auto-Redirect (sec, 0=off)
                <input type="number" min={0} max={60} value={thankYou.autoRedirectSeconds} onChange={(e) => { setDirty(true); setThankYou({ ...thankYou, autoRedirectSeconds: Math.max(0, Math.min(60, Number(e.target.value) || 0)) }); }} className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 font-normal" />
              </label>
            </div>
            <label className="block font-semibold">
              Optional Redirect URL (https:// or /path)
              <input value={thankYou.redirectUrl} onChange={(e) => { setDirty(true); setThankYou({ ...thankYou, redirectUrl: e.target.value }); }} placeholder="https://yourwebsite.com/thank-you" className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono font-normal" />
            </label>
            <label className="inline-flex items-center gap-2 font-semibold">
              <input type="checkbox" checked={thankYou.showSummary} onChange={(e) => { setDirty(true); setThankYou({ ...thankYou, showSummary: e.target.checked }); }} className="accent-[#006B5C]" />
              Show submitted summary inside Thank-You popup
            </label>
          </div>
        </div>
      )}

      {/* TAGS & DEDUPLICATION TAB */}
      {subTab === 'tags' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-xs">
            <h4 className="text-sm font-bold">Auto-Assign Contact Tags</h4>
            <p className="text-muted-foreground">Selected tags are automatically created (if needed) and attached to every contact submitted through this form.</p>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => {
                  const picked = autoTagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => {
                        setDirty(true);
                        setAutoTagIds((prev) =>
                          prev.includes(tag.id) ? prev.filter((x) => x !== tag.id) : [...prev, tag.id]
                        );
                      }}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                        picked ? 'border-[#006B5C] bg-[#006B5C] text-white' : 'border-border bg-background text-foreground hover:border-[#006B5C]'
                      }`}
                    >
                      {tag.name}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex gap-2 pt-2">
              <input
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomTagName(); } }}
                placeholder="Type tag name (e.g. Website Lead, Meta Ad)"
                className="flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
              />
              <button type="button" onClick={addCustomTagName} className="rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">
                Add Tag
              </button>
            </div>
            {autoTagNames.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {autoTagNames.map((tName) => (
                  <span key={tName} className="inline-flex items-center gap-1 rounded-full bg-[#E6F4EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#00473D]">
                    {tName}
                    <button
                      type="button"
                      aria-label={`Remove tag ${tName}`}
                      onClick={() => { setDirty(true); setAutoTagNames((prev) => prev.filter((x) => x !== tName)); }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-xs">
            <h4 className="text-sm font-bold">Duplicate Contact Matching Rule</h4>
            <p className="text-muted-foreground">Incoming submissions match existing contacts inside your workspace first by normalized <strong>Phone Number</strong>, then by case-insensitive <strong>Email Address</strong>.</p>
            <div className="space-y-2">
              {[
                { val: 'update_existing' as const, title: 'Update existing contact', desc: 'Overwrite non-empty standard fields and update custom values & tags.' },
                { val: 'fill_empty_only' as const, title: 'Fill empty fields only', desc: 'Keep existing contact values intact and fill only blank fields + add tags.' },
                { val: 'keep_existing' as const, title: 'Keep existing unchanged', desc: 'Record submission & attach tags without altering existing name/email/company.' },
              ].map((opt) => (
                <label
                  key={opt.val}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 ${
                    dupStrategy === opt.val ? 'border-[#006B5C] bg-[#E6F4EE]/40' : 'border-border bg-background'
                  }`}
                >
                  <input
                    type="radio"
                    name="dup-strategy"
                    checked={dupStrategy === opt.val}
                    onChange={() => { setDirty(true); setDupStrategy(opt.val); }}
                    className="mt-0.5 accent-[#006B5C]"
                  />
                  <span>
                    <span className="block font-bold text-foreground">{opt.title}</span>
                    <span className="text-muted-foreground">{opt.desc}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* LIVE PREVIEW TAB */}
      {subTab === 'preview' && (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 p-4">
          <DynamicContactFormRenderer
            tenantName={tenantName}
            fields={fields}
            appearance={appearance}
            previewThankYou={thankYou}
            mode="preview"
          />
        </div>
      )}

      {/* SUBMISSIONS TAB */}
      {subTab === 'submissions' && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-3.5 py-2.5">Submitted Values</th>
                <th className="px-3.5 py-2.5">Match / Tags</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5">Date</th>
                <th className="px-3.5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {submissions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                    No form submissions yet. Share your link or QR code to capture leads!
                  </td>
                </tr>
              ) : (
                submissions.map((sub) => (
                  <tr key={sub.id}>
                    <td className="max-w-sm px-3.5 py-2.5">
                      <dl className="space-y-0.5">
                        {Object.entries(sub.values_json ?? {})
                          .filter(([, v]) => Boolean(v))
                          .slice(0, 6)
                          .map(([k, v]) => (
                            <div key={k} className="truncate">
                              <span className="font-semibold text-foreground">{k}:</span>{' '}
                              <span className="text-muted-foreground">{String(v)}</span>
                            </div>
                          ))}
                      </dl>
                    </td>
                    <td className="px-3.5 py-2.5">
                      {sub.was_duplicate_match && (
                        <span className="mb-1 inline-block rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                          Matched by {sub.match_reason ?? 'existing'}
                        </span>
                      )}
                      <div className="flex flex-wrap gap-1">
                        {(sub.assigned_tags ?? []).map((tg) => (
                          <span key={tg} className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">
                            {tg}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5">
                      <StatusPill status={sub.status} />
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap text-muted-foreground">
                      {formatDateTime(sub.created_at)}
                    </td>
                    <td className="px-3.5 py-2.5">
                      <div className="flex items-center justify-end gap-1.5">
                        <select
                          aria-label={`Submission status ${sub.id}`}
                          value={sub.status}
                          onChange={(e) => void updateSubmissionStatus(sub.id, e.target.value)}
                          className="rounded border border-border bg-background px-1.5 py-1 text-[11px]"
                        >
                          {SUBMISSION_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          aria-label={`Delete submission ${sub.id}`}
                          onClick={() => void deleteSubmission(sub.id)}
                          className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Confirm Delete Form */}
      <AdminModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Contact Form"
        size="sm"
        tone="danger"
        role="alertdialog"
        busy={isBusy}
        footer={
          <>
            <button type="button" onClick={() => setDeleteTarget(null)} className="rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold">
              Cancel
            </button>
            <button type="button" disabled={isBusy} onClick={() => void handleDeleteForm()} className="rounded-lg bg-[#BA1A1A] px-4 py-2 text-xs font-semibold text-white">
              Confirm Delete
            </button>
          </>
        }
      >
        <p className="text-xs">
          Permanently delete <strong>{deleteTarget?.name}</strong> and its submission history? Existing Contacts created from it remain safe.
        </p>
      </AdminModal>
    </div>
  );
}
