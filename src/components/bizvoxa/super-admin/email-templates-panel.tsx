'use client';

import { useEffect, useState } from 'react';
import { Check, Copy, Loader2, Mail, Monitor, RefreshCw, ShieldAlert, Smartphone } from 'lucide-react';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './admin-ui';

interface LifecycleTemplate {
  event: string;
  label: string;
  subject: string;
  html: string;
  text: string;
  category: 'auth' | 'billing' | 'subscription' | 'admin';
}

interface SupabaseAuthTemplate {
  id: string;
  supabaseSettingName: string;
  subject: string;
  html: string;
}

interface Payload {
  brevoConfigured: boolean;
  senderAddress: { email: string; name: string };
  smtpDisclosure: string;
  lifecycleTemplates: LifecycleTemplate[];
  supabaseAuthTemplates: SupabaseAuthTemplate[];
}

export function EmailTemplatesPanel() {
  const [data, setData] = useState<Payload | null>(null);
  const [mode, setMode] = useState<'lifecycle' | 'supabase'>('lifecycle');
  const [selectedId, setSelectedId] = useState<string>('email_verification');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  async function refresh() {
    await runAction('refresh', 'Loading branded email templates...', async () => {
      const res = await fetch('/api/admin/email-templates', { cache: 'no-store' });
      const b = await readApiJson<Payload & { error?: string }>(res, 'Could not load email templates');
      setData(b);
    }, 'Email templates refreshed.');
  }

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/email-templates', { cache: 'no-store' });
        const b = await readApiJson<Payload & { error?: string }>(res, 'Could not load email templates');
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

  const activeLifecycle = data?.lifecycleTemplates.find((t) => t.event === selectedId) ?? data?.lifecycleTemplates[0];
  const activeAuth = data?.supabaseAuthTemplates.find((t) => t.id === selectedId) ?? data?.supabaseAuthTemplates[0];
  const previewSubject = mode === 'lifecycle' ? activeLifecycle?.subject : activeAuth?.subject;
  const previewHtml = mode === 'lifecycle' ? activeLifecycle?.html : activeAuth?.html;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
            <Mail className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            BizVoxa Branded Email Templates ({data?.lifecycleTemplates.length ?? 0} Lifecycle · {data?.supabaseAuthTemplates.length ?? 0} Supabase Auth)
          </h2>
          <p className="text-sm text-muted-foreground">
            Official BizVoxa branding, event-specific subjects, responsive desktop/mobile layout, and zero Supabase default branding.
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
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${mode === 'lifecycle' ? 'bg-[#006B5C] text-white' : 'text-muted-foreground hover:text-foreground'}`}
          >
            App Lifecycle Emails (15)
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('supabase');
              setSelectedId('confirmation');
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${mode === 'supabase' ? 'bg-[#006B5C] text-white' : 'text-muted-foreground hover:text-foreground'}`}
          >
            Supabase Auth Templates (5)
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
        <div className="max-h-[600px] space-y-1 overflow-y-auto rounded-xl border border-border bg-card p-2">
          {mode === 'lifecycle'
            ? (data?.lifecycleTemplates ?? []).map((tpl) => {
                const active = activeLifecycle?.event === tpl.event;
                return (
                  <button
                    key={tpl.event}
                    type="button"
                    onClick={() => setSelectedId(tpl.event)}
                    className={`w-full rounded-lg px-3 py-2 text-left text-xs transition ${
                      active ? 'bg-[#E6F4EE] text-[#00473D] dark:bg-[#009F88]/20 dark:text-[#00BFA6]' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <p className="font-bold">{tpl.label}</p>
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

        <div className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Subject Line</p>
              <p className="truncate text-sm font-bold text-foreground">{previewSubject ?? '—'}</p>
              <p className="text-[11px] text-muted-foreground">
                From: {data?.senderAddress.name ?? 'BizVoxa'} &lt;{data?.senderAddress.email ?? 'Support@BizVoxa.Top'}&gt;
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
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

          <div className="flex justify-center overflow-x-auto rounded-lg bg-[#F0F3F8] p-4" tabIndex={0}>
            <iframe
              title={previewSubject ?? 'BizVoxa email preview'}
              sandbox=""
              srcDoc={previewHtml ?? ''}
              className={`h-[520px] rounded-lg border border-border bg-white shadow-sm transition-all ${
                viewport === 'mobile' ? 'w-[375px]' : 'w-full max-w-[660px]'
              }`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
