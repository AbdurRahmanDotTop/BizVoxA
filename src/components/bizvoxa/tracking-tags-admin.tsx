'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Loader2,
  MessageSquareHeart,
  Plus,
  Power,
  RefreshCw,
  Tag,
  Trash2,
} from 'lucide-react';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './super-admin/admin-ui';
import {
  DEFAULT_TAWK_CONFIG,
  PROVIDER_ID_PATTERNS,
  normalizeProviderContainerId,
  type LoadStrategy,
  type TawkPosition,
  type TrackingProvider,
  type TrackingScope,
  type TrackingTagRecord,
} from '@/lib/tracking/tags';

interface FormState {
  name: string;
  provider: TrackingProvider;
  containerId: string;
  scope: TrackingScope;
  loadStrategy: LoadStrategy;
  sortOrder: number;
  enabled: boolean;
  tawkEnabled: boolean;
  desktopPosition: TawkPosition;
  desktopXOffset: number;
  desktopYOffset: number;
  mobilePosition: TawkPosition;
  mobileXOffset: number;
  mobileYOffset: number;
  zIndex: number;
  accentHex: string;
  headerBgHex: string;
}

const INITIAL_FORM: FormState = {
  name: '',
  provider: 'gtm',
  containerId: '',
  scope: 'all',
  loadStrategy: 'afterInteractive',
  sortOrder: 0,
  enabled: true,
  tawkEnabled: DEFAULT_TAWK_CONFIG.enabled,
  desktopPosition: DEFAULT_TAWK_CONFIG.desktopPosition,
  desktopXOffset: DEFAULT_TAWK_CONFIG.desktopXOffset,
  desktopYOffset: DEFAULT_TAWK_CONFIG.desktopYOffset,
  mobilePosition: DEFAULT_TAWK_CONFIG.mobilePosition,
  mobileXOffset: DEFAULT_TAWK_CONFIG.mobileXOffset,
  mobileYOffset: DEFAULT_TAWK_CONFIG.mobileYOffset,
  zIndex: DEFAULT_TAWK_CONFIG.zIndex,
  accentHex: DEFAULT_TAWK_CONFIG.accentHex,
  headerBgHex: DEFAULT_TAWK_CONFIG.headerBgHex,
};

function formFromTag(tag: TrackingTagRecord): FormState {
  const tawk = tag.config_json?.tawk ?? DEFAULT_TAWK_CONFIG;
  return {
    name: tag.name,
    provider: tag.provider,
    containerId: tag.container_id,
    scope: tag.scope,
    loadStrategy: tag.load_strategy,
    sortOrder: tag.sort_order,
    enabled: tag.enabled,
    tawkEnabled: tawk.enabled,
    desktopPosition: tawk.desktopPosition,
    desktopXOffset: tawk.desktopXOffset,
    desktopYOffset: tawk.desktopYOffset,
    mobilePosition: tawk.mobilePosition,
    mobileXOffset: tawk.mobileXOffset,
    mobileYOffset: tawk.mobileYOffset,
    zIndex: tawk.zIndex,
    accentHex: tawk.accentHex,
    headerBgHex: tawk.headerBgHex,
  };
}

export function TrackingTagsAdmin() {
  const [tags, setTags] = useState<TrackingTagRecord[]>([]);
  const [source, setSource] = useState<'database' | 'default_seed'>('default_seed');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [copiedPalette, setCopiedPalette] = useState(false);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const fetchTags = useCallback(async () => {
    const res = await fetch('/api/admin/tracking-tags', { cache: 'no-store' });
    const body = await readApiJson<{
      data?: TrackingTagRecord[];
      source?: 'database' | 'default_seed';
      note?: string;
      error?: string;
    }>(res, 'Could not load tracking tags');
    setTags(body.data ?? []);
    setSource(body.source ?? 'default_seed');
    return body.note;
  }, []);

  const loadTags = useCallback(async () => {
    await runAction('refresh', 'Loading tracking tags...', fetchTags, (note) => note ?? 'Tracking tags refreshed.');
  }, [fetchTags, runAction]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/tracking-tags', { cache: 'no-store' });
        const body = await readApiJson<{
          data?: TrackingTagRecord[];
          source?: 'database' | 'default_seed';
          note?: string;
          error?: string;
        }>(res, 'Could not load tracking tags');
        if (cancelled) return;
        setTags(body.data ?? []);
        setSource(body.source ?? 'default_seed');
        if (body.note) setFeedback({ tone: 'warn', text: body.note });
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to reach /api/admin/tracking-tags.' });
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [setFeedback]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      name: form.name,
      provider: form.provider,
      containerId: form.containerId,
      scope: form.scope,
      loadStrategy: form.loadStrategy,
      sortOrder: Number(form.sortOrder) || 0,
      enabled: form.enabled,
      configJson: {
        tawk: {
          enabled: form.tawkEnabled,
          desktopPosition: form.desktopPosition,
          desktopXOffset: Number(form.desktopXOffset),
          desktopYOffset: Number(form.desktopYOffset),
          mobilePosition: form.mobilePosition,
          mobileXOffset: Number(form.mobileXOffset),
          mobileYOffset: Number(form.mobileYOffset),
          zIndex: Number(form.zIndex),
          accentHex: form.accentHex,
          headerBgHex: form.headerBgHex,
          gradientStartHex: '#00BFA6',
          gradientEndHex: '#4F7DFF',
          hideWhenOffline: false,
          autoStart: true,
        },
      },
    };

    const url = editingId ? `/api/admin/tracking-tags/${editingId}` : '/api/admin/tracking-tags';
    const method = editingId ? 'PATCH' : 'POST';
    const ok = await runAction(
      'tag:save',
      editingId ? `Updating tracking tag "${form.name}"...` : `Creating tracking tag "${form.name}"...`,
      async () => {
        const res = await fetch(url, {
          method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await readApiJson(res, 'Save failed. Verify container ID format');
        await fetchTags();
        return true;
      },
      editingId ? 'Tracking tag updated.' : 'Tracking tag created.'
    );
    if (ok) {
      setEditingId(null);
      setForm(INITIAL_FORM);
    }
  }

  async function handleToggleEnabled(tag: TrackingTagRecord) {
    await runAction(
      `tag:toggle:${tag.id}`,
      `${!tag.enabled ? 'Enabling' : 'Disabling'} ${tag.container_id}...`,
      async () => {
        const res = await fetch(`/api/admin/tracking-tags/${tag.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: !tag.enabled }),
        });
        await readApiJson(res, 'Could not toggle tag status');
        await fetchTags();
      },
      `${tag.container_id} ${!tag.enabled ? 'enabled' : 'disabled'}.`
    );
  }

  async function handleDelete(id: string) {
    const ok = await runAction(
      `tag:delete:${id}`,
      'Deleting tracking tag...',
      async () => {
        const res = await fetch(`/api/admin/tracking-tags/${id}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete tag');
        await fetchTags();
        return true;
      },
      'Tracking tag deleted.'
    );
    if (ok) {
      setConfirmDeleteId(null);
      if (editingId === id) {
        setEditingId(null);
        setForm(INITIAL_FORM);
      }
    }
  }

  async function copyTawkBrandPalette() {
    const text = `BizVoxa Tawk.to Widget Palette\nHeader / Primary Accent: #009F88 (AA Text: #006B5C)\nGradient Start: #00BFA6\nGradient End: #4F7DFF\nDark Header / Ink: #101828\nWidget Position: Bottom Right (Desktop 24x24, Mobile 16x16)\nFont: Manrope`;
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedPalette(true);
    setTimeout(() => setCopiedPalette(false), 2000);
  }

  return (
    <section className="mt-8 rounded-xl border border-border bg-card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Tag className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-lg font-bold text-foreground">
              Google Tag Manager &amp; Tawk.to Manager (Full CRUD)
            </h2>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage GTM, GA4, Tawk.to, and Meta Pixel containers safely with strict ID validation (no raw arbitrary script injection).
            Source: <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{source}</code>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadTags()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="mt-4">
        <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      </div>

      <div className="mt-6 overflow-x-auto" tabIndex={0} aria-label="Configured tracking tags table">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-border text-xs uppercase text-muted-foreground">
              <th className="py-2 pr-4">Name</th>
              <th className="py-2 pr-4">Provider</th>
              <th className="py-2 pr-4">Container ID</th>
              <th className="py-2 pr-4">Scope</th>
              <th className="py-2 pr-4">Status</th>
              <th className="py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {tags.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-4 text-muted-foreground">
                  No tracking tags configured yet.
                </td>
              </tr>
            ) : (
              tags.map((tag) => (
                <tr key={tag.id} className="border-b border-border/60">
                  <td className="py-3 pr-4 font-medium text-foreground">{tag.name}</td>
                  <td className="py-3 pr-4 font-mono text-xs uppercase text-muted-foreground">{tag.provider}</td>
                  <td className="py-3 pr-4 font-mono text-xs text-foreground">{tag.container_id}</td>
                  <td className="py-3 pr-4 font-mono text-xs text-muted-foreground">{tag.scope}</td>
                  <td className="py-3 pr-4">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                        tag.enabled
                          ? 'bg-[#E6F4EE] text-[#00473D]'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {tag.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </td>
                  <td className="py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleToggleEnabled(tag)}
                        className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        <Power className="h-3 w-3" aria-hidden="true" />
                        {tag.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(tag.id);
                          setForm(formFromTag(tag));
                        }}
                        className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        <Edit3 className="h-3 w-3" aria-hidden="true" />
                        Edit
                      </button>
                      {confirmDeleteId === tag.id ? (
                        <button
                          type="button"
                          onClick={() => void handleDelete(tag.id)}
                          className="rounded bg-[#BA1A1A] px-2 py-1 text-xs font-semibold text-white"
                        >
                          Confirm delete
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(tag.id)}
                          className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-[#BA1A1A] hover:bg-muted"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          Delete
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-8 grid gap-4 rounded-xl border border-border bg-background/60 p-5 md:grid-cols-2 lg:grid-cols-3">
        <div className="flex items-center justify-between md:col-span-2 lg:col-span-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            {editingId ? 'Edit Tracking Tag' : 'Add Tracking Tag'}
          </h3>
          {editingId && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setForm(INITIAL_FORM);
              }}
              className="text-xs font-medium text-[#006B5C] underline"
            >
              Cancel edit
            </button>
          )}
        </div>

        <label className="text-xs font-medium text-foreground">
          Display name
          <input
            required
            minLength={2}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="e.g. Global GTM (Tawk.to)"
            className="mt-1 w-full rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground"
          />
        </label>

        <label className="text-xs font-medium text-foreground">
          Provider
          <select
            value={form.provider}
            onChange={(e) => setForm({ ...form, provider: e.target.value as TrackingProvider })}
            className="mt-1 w-full rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground"
          >
            <option value="gtm">Google Tag Manager (GTM)</option>
            <option value="ga4">Google Analytics 4 (GA4)</option>
            <option value="tawk_to">Tawk.to Direct Widget</option>
            <option value="meta_pixel">Meta Pixel</option>
          </select>
        </label>

        <label className="text-xs font-medium text-foreground">
          Container ID / Embed URL
          <input
            required
            value={form.containerId}
            onChange={(e) => setForm({ ...form, containerId: e.target.value })}
            placeholder={PROVIDER_ID_PATTERNS[form.provider].hint}
            className="mt-1 w-full rounded-md border border-border bg-card px-3 py-2 font-mono text-sm text-foreground"
          />
          {form.containerId.trim() && (() => {
            const normalized = normalizeProviderContainerId(form.provider, form.containerId);
            const valid = PROVIDER_ID_PATTERNS[form.provider].regex.test(normalized);
            if (valid && normalized !== form.containerId.trim()) {
              return (
                <span className="mt-1 block text-[11px] font-semibold text-[#006B5C]">
                  Auto-extracted ID: <code>{normalized}</code>
                </span>
              );
            }
            if (!valid) {
              return (
                <span className="mt-1 block text-[11px] text-[#BA1A1A]">
                  {PROVIDER_ID_PATTERNS[form.provider].hint}
                </span>
              );
            }
            return (
              <span className="mt-1 block text-[11px] text-muted-foreground">
                Valid ID: <code>{normalized}</code>
              </span>
            );
          })()}
          {!form.containerId.trim() && (
            <span className="mt-1 block text-[11px] text-muted-foreground">
              {PROVIDER_ID_PATTERNS[form.provider].hint}
            </span>
          )}
        </label>

        <label className="text-xs font-medium text-foreground">
          Page scope
          <select
            value={form.scope}
            onChange={(e) => setForm({ ...form, scope: e.target.value as TrackingScope })}
            className="mt-1 w-full rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground"
          >
            <option value="all">All pages (public + dashboard)</option>
            <option value="public">Public website only</option>
            <option value="dashboard">Authenticated app only</option>
          </select>
        </label>

        <label className="text-xs font-medium text-foreground">
          Load strategy
          <select
            value={form.loadStrategy}
            onChange={(e) => setForm({ ...form, loadStrategy: e.target.value as LoadStrategy })}
            className="mt-1 w-full rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground"
          >
            <option value="afterInteractive">afterInteractive (recommended)</option>
            <option value="lazyOnload">lazyOnload</option>
          </select>
        </label>

        <label className="text-xs font-medium text-foreground">
          Sort order
          <input
            type="number"
            min={0}
            max={999}
            value={form.sortOrder}
            onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })}
            className="mt-1 w-full rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground"
          />
        </label>

        <div className="rounded-lg border border-border bg-card p-4 md:col-span-2 lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-xs font-bold text-foreground">
              <MessageSquareHeart className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
              Tawk.to Widget Placement &amp; BizVoxa Brand Palette
            </p>
            <button
              type="button"
              onClick={() => void copyTawkBrandPalette()}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
            >
              {copiedPalette ? <Check className="h-3.5 w-3.5 text-[#006B5C]" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedPalette ? 'Copied palette' : 'Copy palette for Tawk.to Dashboard'}
            </button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Position defaults to <strong>bottom-right (br)</strong> so it never overlaps the left-side Back to Top button.
            Because Tawk.to renders inside a cross-origin iframe, apply the copied BizVoxa hex codes inside{' '}
            <em>Tawk.to Dashboard → Administration → Chat Widget → Appearance</em> to match the bubble and header colors inside the chat box.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-medium text-foreground">
              Desktop position
              <select
                value={form.desktopPosition}
                onChange={(e) => setForm({ ...form, desktopPosition: e.target.value as TawkPosition })}
                className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
              >
                <option value="br">Bottom Right (br)</option>
                <option value="bl">Bottom Left (bl)</option>
                <option value="tr">Top Right (tr)</option>
                <option value="tl">Top Left (tl)</option>
              </select>
            </label>
            <label className="text-xs font-medium text-foreground">
              Desktop offset X / Y (px)
              <div className="mt-1 flex gap-2">
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={form.desktopXOffset}
                  onChange={(e) => setForm({ ...form, desktopXOffset: Number(e.target.value) })}
                  className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                />
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={form.desktopYOffset}
                  onChange={(e) => setForm({ ...form, desktopYOffset: Number(e.target.value) })}
                  className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                />
              </div>
            </label>
            <label className="text-xs font-medium text-foreground">
              Accent Hex
              <input
                value={form.accentHex}
                onChange={(e) => setForm({ ...form, accentHex: e.target.value })}
                className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Header Ink Hex
              <input
                value={form.headerBgHex}
                onChange={(e) => setForm({ ...form, headerBgHex: e.target.value })}
                className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
              />
            </label>
          </div>
          <label className="mt-3 inline-flex items-center gap-2 text-xs font-medium text-foreground">
            <input
              type="checkbox"
              checked={form.tawkEnabled}
              onChange={(e) => setForm({ ...form, tawkEnabled: e.target.checked })}
            />
            Apply BizVoxa Tawk.to customStyle bootstrap
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 md:col-span-2 lg:col-span-3">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />
            Enabled on matching pages
          </label>
          <button
            type="submit"
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-5 py-2 text-sm font-semibold text-white hover:opacity-95 disabled:opacity-60"
          >
            {busyKey === 'tag:save' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busyKey === 'tag:save' ? 'Saving...' : editingId ? 'Save changes' : 'Create tracking tag'}
          </button>
        </div>
      </form>
    </section>
  );
}
