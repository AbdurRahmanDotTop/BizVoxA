'use client';

import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Loader2,
  Mail,
  Monitor,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './admin-ui';

interface TemplateOverrideData {
  subjectTemplate: string;
  headingTemplate: string;
  bodyHtmlTemplate: string;
  textTemplate: string;
  ctaLabel: string;
  badgeText: string;
  badgeTone: 'teal' | 'amber' | 'red' | 'blue';
  secondaryNote: string;
  isActive: boolean;
  updatedAt: string | null;
}

interface LifecycleTemplate {
  event: string;
  label: string;
  subject: string;
  defaultSubject?: string;
  html: string;
  text: string;
  category: 'auth' | 'billing' | 'subscription' | 'admin';
  isCustomized?: boolean;
  override?: TemplateOverrideData | null;
}

interface SupabaseAuthTemplate {
  id: string;
  supabaseSettingName: string;
  subject: string;
  html: string;
}

interface DeliveryLogRow {
  id: string;
  event_key: string;
  recipient_email: string;
  subject: string;
  provider: string;
  status: 'sent' | 'dry_run' | 'failed';
  message_id: string | null;
  error_code: string | null;
  created_at: string;
}

interface Payload {
  brevoConfigured: boolean;
  siteOrigin?: string;
  senderAddress: { email: string; name: string };
  placeholders?: string[];
  smtpDisclosure: string;
  lifecycleTemplates: LifecycleTemplate[];
  supabaseAuthTemplates: SupabaseAuthTemplate[];
  deliveryLogs?: DeliveryLogRow[];
}

export function EmailTemplatesPanel() {
  const [data, setData] = useState<Payload | null>(null);
  const [mode, setMode] = useState<'lifecycle' | 'supabase'>('lifecycle');
  const [selectedId, setSelectedId] = useState<string>('email_verification');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const [form, setForm] = useState<{
    label: string;
    subjectTemplate: string;
    headingTemplate: string;
    bodyHtmlTemplate: string;
    textTemplate: string;
    ctaLabel: string;
    badgeText: string;
    badgeTone: 'teal' | 'amber' | 'red' | 'blue';
    secondaryNote: string;
    isActive: boolean;
  }>({
    label: '',
    subjectTemplate: '',
    headingTemplate: '',
    bodyHtmlTemplate: '',
    textTemplate: '',
    ctaLabel: '',
    badgeText: '',
    badgeTone: 'teal',
    secondaryNote: '',
    isActive: true,
  });

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  async function loadAll(): Promise<Payload> {
    const res = await fetch('/api/admin/email-templates', { cache: 'no-store' });
    return readApiJson<Payload & { error?: string }>(res, 'Could not load email templates');
  }

  async function refresh() {
    await runAction('refresh', 'Loading branded email templates...', async () => {
      const b = await loadAll();
      setData(b);
    }, 'Email templates refreshed.');
  }

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const b = await loadAll();
        if (!cancelled) setData(b);
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load email templates.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  const activeLifecycle = data?.lifecycleTemplates.find((t) => t.event === selectedId) ?? data?.lifecycleTemplates[0];
  const activeAuth = data?.supabaseAuthTemplates.find((t) => t.id === selectedId) ?? data?.supabaseAuthTemplates[0];
  const previewSubject = mode === 'lifecycle' ? activeLifecycle?.subject : activeAuth?.subject;
  const previewHtml = mode === 'lifecycle' ? activeLifecycle?.html : activeAuth?.html;

  function openEditor(tpl: LifecycleTemplate) {
    setForm({
      label: tpl.label,
      subjectTemplate: tpl.override?.subjectTemplate ?? tpl.defaultSubject ?? tpl.subject,
      headingTemplate: tpl.override?.headingTemplate ?? tpl.label,
      bodyHtmlTemplate:
        tpl.override?.bodyHtmlTemplate ??
        `Hello {{recipientName}},\n\nThis is an update regarding {{companyName}} on the {{planName}} plan.\n\nReference: {{referenceId}}`,
      textTemplate: tpl.override?.textTemplate ?? '',
      ctaLabel: tpl.override?.ctaLabel ?? 'Open BizVoxa',
      badgeText: tpl.override?.badgeText ?? tpl.category.toUpperCase(),
      badgeTone: tpl.override?.badgeTone ?? 'teal',
      secondaryNote: tpl.override?.secondaryNote ?? '',
      isActive: tpl.override?.isActive ?? true,
    });
    setEditing(true);
  }

  async function saveOverride(e: React.FormEvent) {
    e.preventDefault();
    if (!activeLifecycle) return;
    await runAction('save', 'Saving email template override...', async () => {
      const res = await fetch('/api/admin/email-templates', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventKey: activeLifecycle.event, ...form }),
      });
      await readApiJson(res, 'Could not save template');
      const b = await loadAll();
      setData(b);
      setEditing(false);
    }, `Saved custom template for "${activeLifecycle.label}".`);
  }

  async function resetOverride() {
    if (!activeLifecycle) return;
    if (!window.confirm(`Reset "${activeLifecycle.label}" back to BizVoxa's default template?`)) return;
    await runAction('reset', 'Resetting template to default...', async () => {
      const res = await fetch(`/api/admin/email-templates?event=${encodeURIComponent(activeLifecycle.event)}`, {
        method: 'DELETE',
      });
      await readApiJson(res, 'Could not reset template');
      const b = await loadAll();
      setData(b);
      setEditing(false);
    }, `Reset "${activeLifecycle.label}" to default.`);
  }

  async function sendTest() {
    if (!activeLifecycle) return;
    if (!testEmail.trim() || !testEmail.includes('@')) {
      setFeedback({ tone: 'err', text: 'Enter a valid email address to send a test email.' });
      return;
    }
    await runAction('test', `Sending test email to ${testEmail.trim()}...`, async () => {
      const res = await fetch('/api/admin/email-templates/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventKey: activeLifecycle.event, toEmail: testEmail.trim() }),
      });
      const out = await readApiJson<{ dryRun?: boolean; message?: string; error?: string }>(res, 'Test send failed');
      const b = await loadAll();
      setData(b);
      setFeedback({ tone: out.dryRun ? 'warn' : 'ok', text: out.message ?? 'Test processed.' });
    });
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setFeedback({ tone: 'ok', text: `Copied ${key === 'subject' ? 'subject line' : 'HTML template'} to clipboard.` });
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
      setFeedback({ tone: 'err', text: 'Clipboard copy failed — check browser permissions.' });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
            <Mail className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            BizVoxa Branded Email Templates ({data?.lifecycleTemplates.length ?? 0} Lifecycle · {data?.supabaseAuthTemplates.length ?? 0} Supabase Auth)
          </h2>
          <p className="text-sm text-muted-foreground">
            Customize, preview, test-send, and audit BizVoxa transactional emails. Active link origin:{' '}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
              {data?.siteOrigin ?? '—'}
            </code>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${
              data?.brevoConfigured ? 'bg-[#E6F4EE] text-[#00473D]' : 'bg-amber-500/15 text-amber-900 dark:text-amber-300'
            }`}
          >
            {data?.brevoConfigured ? 'Brevo API Connected' : 'Brevo API Key Not Set (Dry-Run Mode)'}
          </span>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
          >
            {busyKey === 'refresh' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      {initialLoading && <p className="text-sm text-muted-foreground">Loading email templates...</p>}

      <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-950 dark:text-amber-200">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>{data?.smtpDisclosure ?? 'Loading email provider status...'}</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-border bg-card p-1">
          <button
            type="button"
            onClick={() => {
              setMode('lifecycle');
              setSelectedId('email_verification');
              setEditing(false);
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${mode === 'lifecycle' ? 'bg-[#006B5C] text-white' : 'text-muted-foreground hover:text-foreground'}`}
          >
            App Lifecycle Emails ({data?.lifecycleTemplates.length ?? 15})
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('supabase');
              setSelectedId('confirmation');
              setEditing(false);
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${mode === 'supabase' ? 'bg-[#006B5C] text-white' : 'text-muted-foreground hover:text-foreground'}`}
          >
            Supabase Auth Templates ({data?.supabaseAuthTemplates.length ?? 5})
          </button>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-card p-1">
          <button
            type="button"
            aria-label="Desktop preview"
            onClick={() => setViewport('desktop')}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs ${viewport === 'desktop' ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground'}`}
          >
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />Desktop
          </button>
          <button
            type="button"
            aria-label="Mobile preview"
            onClick={() => setViewport('mobile')}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs ${viewport === 'mobile' ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground'}`}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />Mobile
          </button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[290px_minmax(0,1fr)]">
        <div className="max-h-[640px] space-y-1 overflow-y-auto rounded-xl border border-border bg-card p-2">
          {mode === 'lifecycle'
            ? (data?.lifecycleTemplates ?? []).map((tpl) => {
                const active = activeLifecycle?.event === tpl.event;
                return (
                  <button
                    key={tpl.event}
                    type="button"
                    onClick={() => {
                      setSelectedId(tpl.event);
                      setEditing(false);
                    }}
                    className={`w-full rounded-lg px-3 py-2 text-left text-xs transition ${
                      active ? 'bg-[#E6F4EE] text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#00BFA6]' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-bold">{tpl.label}</span>
                      {tpl.isCustomized && (
                        <span className="shrink-0 rounded bg-[#006B5C] px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">
                          Custom
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate opacity-80">{tpl.subject}</p>
                  </button>
                );
              })
            : (data?.supabaseAuthTemplates ?? []).map((tpl) => {
                const active = activeAuth?.id === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setSelectedId(tpl.id)}
                    className={`w-full rounded-lg px-3 py-2 text-left text-xs transition ${
                      active ? 'bg-[#E6F4EE] text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#00BFA6]' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <p className="font-bold">{tpl.supabaseSettingName}</p>
                    <p className="mt-0.5 truncate opacity-80">{tpl.subject}</p>
                  </button>
                );
              })}
        </div>

        <div className="space-y-4 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Subject Line</p>
              <p className="truncate text-sm font-bold text-foreground">{previewSubject ?? '—'}</p>
              <p className="text-[11px] text-muted-foreground">
                From: {data?.senderAddress.name ?? 'BizVoxa'} &lt;{data?.senderAddress.email ?? 'Support@BizVoxa.Top'}&gt;
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {mode === 'lifecycle' && activeLifecycle && (
                <>
                  <button
                    type="button"
                    onClick={() => (editing ? setEditing(false) : openEditor(activeLifecycle))}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted"
                  >
                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    {editing ? 'Cancel Edit' : 'Customize'}
                  </button>
                  {activeLifecycle.isCustomized && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void resetOverride()}
                      className="inline-flex items-center gap-1 rounded-md border border-red-300 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Reset
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => void copyText('subject', previewSubject ?? '')}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted"
              >
                {copiedKey === 'subject' ? <Check className="h-3.5 w-3.5 text-[#006B5C]" /> : <Copy className="h-3.5 w-3.5" />}
                Copy Subject
              </button>
              <button
                type="button"
                onClick={() => void copyText('html', previewHtml ?? '')}
                className="inline-flex items-center gap-1 rounded-md bg-[#006B5C] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B]"
              >
                {copiedKey === 'html' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                Copy HTML
              </button>
            </div>
          </div>

          {mode === 'lifecycle' && activeLifecycle && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
              <input
                type="email"
                value={testEmail}
                onChange={(e) => setTestEmail(e.target.value)}
                placeholder="Send test email to (e.g. you@company.com)"
                className="min-w-[220px] flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
              />
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void sendTest()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
              >
                {busyKey === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                Send Test Email
              </button>
            </div>
          )}

          {editing && mode === 'lifecycle' && activeLifecycle && (
            <form onSubmit={(e) => void saveOverride(e)} className="space-y-3 rounded-xl border border-[#006B5C]/30 bg-[#E6F4EE]/20 p-4 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-semibold text-foreground">Display Label</span>
                  <input
                    required
                    value={form.label}
                    onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1.5"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-foreground">Badge Text &amp; Tone</span>
                  <div className="flex gap-2">
                    <input
                      value={form.badgeText}
                      onChange={(e) => setForm((f) => ({ ...f, badgeText: e.target.value }))}
                      placeholder="e.g. Action Required"
                      className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5"
                    />
                    <select
                      value={form.badgeTone}
                      onChange={(e) => setForm((f) => ({ ...f, badgeTone: e.target.value as 'teal' | 'amber' | 'red' | 'blue' }))}
                      className="rounded-md border border-border bg-background px-2 py-1.5"
                    >
                      <option value="teal">Teal</option>
                      <option value="blue">Blue</option>
                      <option value="amber">Amber</option>
                      <option value="red">Red</option>
                    </select>
                  </div>
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-semibold text-foreground">Subject Template</span>
                <input
                  required
                  value={form.subjectTemplate}
                  onChange={(e) => setForm((f) => ({ ...f, subjectTemplate: e.target.value }))}
                  className="w-full rounded-md border border-border bg-background px-2.5 py-1.5"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold text-foreground">Heading</span>
                <input
                  required
                  value={form.headingTemplate}
                  onChange={(e) => setForm((f) => ({ ...f, headingTemplate: e.target.value }))}
                  className="w-full rounded-md border border-border bg-background px-2.5 py-1.5"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold text-foreground">Body Text (blank line creates paragraph · HTML is safely escaped)</span>
                <textarea
                  required
                  rows={5}
                  value={form.bodyHtmlTemplate}
                  onChange={(e) => setForm((f) => ({ ...f, bodyHtmlTemplate: e.target.value }))}
                  className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </label>
              <div className="flex flex-wrap gap-1">
                {(data?.placeholders ?? []).map((ph) => (
                  <button
                    key={ph}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, bodyHtmlTemplate: `${f.bodyHtmlTemplate}{{${ph}}}` }))}
                    className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] hover:bg-muted"
                  >
                    {`{{${ph}}}`}
                  </button>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-semibold text-foreground">CTA Button Label</span>
                  <input
                    value={form.ctaLabel}
                    onChange={(e) => setForm((f) => ({ ...f, ctaLabel: e.target.value }))}
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1.5"
                  />
                </label>
                <label className="flex items-center gap-2 pt-5 font-semibold text-foreground">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
                  />
                  Override Active
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-semibold text-foreground">Footer Security Note (optional)</span>
                <input
                  value={form.secondaryNote}
                  onChange={(e) => setForm((f) => ({ ...f, secondaryNote: e.target.value }))}
                  className="w-full rounded-md border border-border bg-background px-2.5 py-1.5"
                />
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={isBusy}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-3.5 py-1.5 font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
                >
                  {busyKey === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                  Save Template
                </button>
              </div>
            </form>
          )}

          <div className="flex justify-center overflow-x-auto rounded-lg bg-[#F0F3F8] p-4" tabIndex={0}>
            <iframe
              title={previewSubject ?? 'BizVoxa email preview'}
              sandbox=""
              srcDoc={previewHtml ?? ''}
              className={`h-[500px] rounded-lg border border-border bg-white shadow-sm transition-all ${
                viewport === 'mobile' ? 'w-[375px]' : 'w-full max-w-[660px]'
              }`}
            />
          </div>
        </div>
      </div>

      {/* Delivery & Idempotency Audit Logs */}
      <div className="rounded-xl border border-border bg-card p-4">
        <h3 className="text-sm font-bold text-foreground">Recent Email Delivery Logs</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Shows real delivery state (<code>sent</code>, <code>dry_run</code>, or <code>failed</code>) recorded by BizVoxa&apos;s transactional mailer.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[600px] text-left text-xs">
            <thead>
              <tr className="border-b border-border text-[11px] uppercase text-muted-foreground">
                <th className="py-2 pr-3">Event</th>
                <th className="py-2 pr-3">Recipient</th>
                <th className="py-2 pr-3">Subject</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Time</th>
              </tr>
            </thead>
            <tbody>
              {(data?.deliveryLogs ?? []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-4 text-center text-muted-foreground">
                    No transactional emails logged yet. Send a test email above to verify end-to-end delivery.
                  </td>
                </tr>
              ) : (
                (data?.deliveryLogs ?? []).map((row) => (
                  <tr key={row.id} className="border-b border-border/60 last:border-0">
                    <td className="py-2 pr-3 font-mono text-[11px]">{row.event_key}</td>
                    <td className="py-2 pr-3">{row.recipient_email}</td>
                    <td className="max-w-[240px] truncate py-2 pr-3">{row.subject}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          row.status === 'sent'
                            ? 'bg-[#E6F4EE] text-[#00473D]'
                            : row.status === 'dry_run'
                              ? 'bg-amber-500/15 text-amber-900 dark:text-amber-300'
                              : 'bg-red-500/15 text-red-700'
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="py-2 text-muted-foreground">
                      {new Date(row.created_at).toLocaleString('en-IN')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
