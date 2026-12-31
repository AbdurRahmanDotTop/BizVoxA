'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  FileText,
  HelpCircle,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_PRICING_PAGE_CONTENT,
  type AddonCms,
  type FaqCms,
  type PassThroughCms,
  type PlanCardCms,
  type PricingFeatureItem,
  type PricingPageContent,
} from '@/lib/cms/pricing-cms';
import {
  AdminFeedbackBanner,
  AdminModal,
  ConfirmActionBar,
  readApiJson,
  useAdminAction,
} from './admin-ui';

interface PlanSummary {
  id: string;
  code: string;
  name: string;
  sort_order?: number;
}

interface CmsRow {
  id: string;
  namespace: 'pricing' | 'service_status' | 'faq' | 'announcement' | 'addon';
  entry_key: string;
  locale: string;
  payload: Record<string, unknown>;
  is_published: boolean;
}

type CmsSubTab = 'cards' | 'content' | 'addons' | 'faqs';

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Full CRUD Manager for `/pricing` page content, plan card badges/CTAs,
 * plan feature bullet points, add-ons, pass-through disclosures, and FAQs.
 * Reuses existing `/api/admin/cms` & `public.cms_entries` — ZERO duplicate tables or APIs.
 */
export function PricingPageCmsManager({ plans }: { plans: PlanSummary[] }) {
  const [subTab, setSubTab] = useState<CmsSubTab>('cards');
  const [rows, setRows] = useState<CmsRow[]>([]);
  const [selectedPlanCode, setSelectedPlanCode] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Page content state
  const [pageContent, setPageContent] = useState<PricingPageContent>(DEFAULT_PRICING_PAGE_CONTENT);

  // Plan Card CMS state
  const [cardState, setCardState] = useState<PlanCardCms>({
    badge: '',
    highlighted: false,
    ctaText: 'Get Started',
    ctaHref: '',
    priceNote: '',
    features: [],
  });

  // Feature modal state
  const [featModalOpen, setFeatModalOpen] = useState(false);
  const [editingFeat, setEditingFeat] = useState<PricingFeatureItem | null>(null);
  const [featLabel, setFeatLabel] = useState('');
  const [featDesc, setFeatDesc] = useState('');
  const [featEnabled, setFeatEnabled] = useState(true);
  const [featVisible, setFeatVisible] = useState(true);
  const [featLinkedKey, setFeatLinkedKey] = useState('');
  const [confirmDeleteFeat, setConfirmDeleteFeat] = useState<PricingFeatureItem | null>(null);

  // Addon / Pass-through / FAQ modal state
  const [addonModalOpen, setAddonModalOpen] = useState(false);
  const [editAddonRow, setEditAddonRow] = useState<CmsRow | null>(null);
  const [addonName, setAddonName] = useState('');
  const [addonDesc, setAddonDesc] = useState('');
  const [addonPriceLabel, setAddonPriceLabel] = useState('Add-on · Admin-set price pending');
  const [addonVisible, setAddonVisible] = useState(true);

  const [ptModalOpen, setPtModalOpen] = useState(false);
  const [editPtRow, setEditPtRow] = useState<CmsRow | null>(null);
  const [ptLabel, setPtLabel] = useState('');
  const [ptDetail, setPtDetail] = useState('');
  const [ptVisible, setPtVisible] = useState(true);

  const [faqModalOpen, setFaqModalOpen] = useState(false);
  const [editFaqRow, setEditFaqRow] = useState<CmsRow | null>(null);
  const [faqQ, setFaqQ] = useState('');
  const [faqA, setFaqA] = useState('');
  const [faqVisible, setFaqVisible] = useState(true);
  const [faqShowOnPricing, setFaqShowOnPricing] = useState(true);

  const [confirmDeleteCms, setConfirmDeleteCms] = useState<{ row: CmsRow; label: string } | null>(null);

  const loadCms = useCallback(async () => {
    const res = await fetch('/api/admin/cms', { cache: 'no-store' });
    const body = await readApiJson<{ data?: CmsRow[]; error?: string }>(res, 'Could not load pricing CMS entries');
    const list = body.data ?? [];
    setRows(list);
    const pcRow = list.find((r) => r.namespace === 'pricing' && r.entry_key === 'page_content');
    if (pcRow) {
      setPageContent({ ...DEFAULT_PRICING_PAGE_CONTENT, ...(pcRow.payload as Partial<PricingPageContent>) });
    }
    return list;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/cms', { cache: 'no-store' });
        if (cancelled) return;
        const body = await readApiJson<{ data?: CmsRow[]; error?: string }>(res, 'Could not load pricing CMS');
        if (!cancelled) {
          const list = body.data ?? [];
          setRows(list);
          const pcRow = list.find((r) => r.namespace === 'pricing' && r.entry_key === 'page_content');
          if (pcRow) {
            setPageContent({ ...DEFAULT_PRICING_PAGE_CONTENT, ...(pcRow.payload as Partial<PricingPageContent>) });
          }
        }
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load CMS.' });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  const effectivePlanCode = selectedPlanCode || plans[0]?.code || 'starter';

  useEffect(() => {
    const row = rows.find((r) => r.namespace === 'pricing' && r.entry_key === `plan_card.${effectivePlanCode}`);
    if (row) {
      const p = row.payload as Partial<PlanCardCms>;
      const feats = Array.isArray(p.features)
        ? [...(p.features as PricingFeatureItem[])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        : [];
      setCardState({
        badge: String(p.badge ?? ''),
        highlighted: Boolean(p.highlighted),
        ctaText: String(p.ctaText ?? 'Get Started'),
        ctaHref: String(p.ctaHref ?? ''),
        priceNote: String(p.priceNote ?? ''),
        features: feats,
      });
    } else {
      setCardState({ badge: '', highlighted: false, ctaText: 'Get Started', ctaHref: '', priceNote: '', features: [] });
    }
  }, [effectivePlanCode, rows]);

  async function saveCmsEntry(params: {
    namespace: CmsRow['namespace'];
    entryKey: string;
    payload: Record<string, unknown>;
    isPublished?: boolean;
  }) {
    const res = await fetch('/api/admin/cms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        namespace: params.namespace,
        entryKey: params.entryKey,
        locale: 'en',
        payload: params.payload,
        isPublished: params.isPublished ?? true,
      }),
    });
    await readApiJson(res, 'Could not save CMS entry');
    await loadCms();
  }

  async function handleSaveCardMeta(e?: React.FormEvent, nextCard?: PlanCardCms) {
    if (e) e.preventDefault();
    const payload = nextCard ?? cardState;
    await runAction(
      'cms:card',
      `Saving "${effectivePlanCode}" card & features...`,
      () => saveCmsEntry({ namespace: 'pricing', entryKey: `plan_card.${effectivePlanCode}`, payload: payload as unknown as Record<string, unknown> }),
      `Updated "${effectivePlanCode}" pricing card live on /pricing.`
    );
  }

  function openNewFeature() {
    setEditingFeat(null);
    setFeatLabel('');
    setFeatDesc('');
    setFeatEnabled(true);
    setFeatVisible(true);
    setFeatLinkedKey('');
    setFeatModalOpen(true);
  }

  function openEditFeature(f: PricingFeatureItem) {
    setEditingFeat(f);
    setFeatLabel(f.label);
    setFeatDesc(f.description ?? '');
    setFeatEnabled(f.enabled);
    setFeatVisible(f.visible);
    setFeatLinkedKey(f.linkedFeatureKey ?? '');
    setFeatModalOpen(true);
  }

  async function saveFeatureItem(e: React.FormEvent) {
    e.preventDefault();
    const nextFeatures = editingFeat
      ? cardState.features.map((f) =>
          f.id === editingFeat.id
            ? { ...f, label: featLabel, description: featDesc, enabled: featEnabled, visible: featVisible, linkedFeatureKey: featLinkedKey }
            : f
        )
      : [
          ...cardState.features,
          {
            id: makeId(effectivePlanCode),
            label: featLabel,
            description: featDesc,
            enabled: featEnabled,
            visible: featVisible,
            sortOrder: cardState.features.length + 1,
            linkedFeatureKey: featLinkedKey,
          },
        ];
    const nextCard = { ...cardState, features: nextFeatures.map((f, i) => ({ ...f, sortOrder: i + 1 })) };
    setCardState(nextCard);
    const ok = await runAction(
      'cms:feat:save',
      editingFeat ? 'Updating feature point...' : 'Adding feature point...',
      async () => {
        await saveCmsEntry({ namespace: 'pricing', entryKey: `plan_card.${effectivePlanCode}`, payload: nextCard as unknown as Record<string, unknown> });
        return true;
      },
      editingFeat ? 'Plan feature updated live on /pricing.' : 'Plan feature added live on /pricing.'
    );
    if (ok) setFeatModalOpen(false);
  }

  async function reorderFeature(idx: number, dir: -1 | 1) {
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= cardState.features.length) return;
    const copy = [...cardState.features];
    [copy[idx], copy[swapIdx]] = [copy[swapIdx], copy[idx]];
    const reindexed = copy.map((f, i) => ({ ...f, sortOrder: i + 1 }));
    const nextCard = { ...cardState, features: reindexed };
    setCardState(nextCard);
    await handleSaveCardMeta(undefined, nextCard);
  }

  async function toggleFeatureFlag(idx: number, field: 'enabled' | 'visible') {
    const nextFeatures = cardState.features.map((f, i) => (i === idx ? { ...f, [field]: !f[field] } : f));
    const nextCard = { ...cardState, features: nextFeatures };
    setCardState(nextCard);
    await handleSaveCardMeta(undefined, nextCard);
  }

  async function deleteFeatureConfirmed() {
    if (!confirmDeleteFeat) return;
    const nextFeatures = cardState.features
      .filter((f) => f.id !== confirmDeleteFeat.id)
      .map((f, i) => ({ ...f, sortOrder: i + 1 }));
    const nextCard = { ...cardState, features: nextFeatures };
    setCardState(nextCard);
    const ok = await runAction(
      'cms:feat:del',
      'Deleting feature point...',
      async () => {
        await saveCmsEntry({ namespace: 'pricing', entryKey: `plan_card.${effectivePlanCode}`, payload: nextCard as unknown as Record<string, unknown> });
        return true;
      },
      'Plan feature deleted live from /pricing.'
    );
    if (ok) setConfirmDeleteFeat(null);
  }

  async function handleSavePageContent(e: React.FormEvent) {
    e.preventDefault();
    await runAction(
      'cms:page',
      'Saving pricing page headings & sections...',
      () => saveCmsEntry({ namespace: 'pricing', entryKey: 'page_content', payload: pageContent as unknown as Record<string, unknown> }),
      'Pricing page headings & banners saved live on /pricing!'
    );
  }

  const addonRows = rows
    .filter((r) => r.namespace === 'addon')
    .sort((a, b) => Number(a.payload.sortOrder ?? 99) - Number(b.payload.sortOrder ?? 99));
  const ptRows = rows
    .filter((r) => r.namespace === 'pricing' && r.entry_key.startsWith('pass_through.'))
    .sort((a, b) => Number(a.payload.sortOrder ?? 99) - Number(b.payload.sortOrder ?? 99));
  const faqRows = rows
    .filter((r) => r.namespace === 'faq')
    .sort((a, b) => Number(a.payload.sortOrder ?? 99) - Number(b.payload.sortOrder ?? 99));

  async function saveAddon(e: React.FormEvent) {
    e.preventDefault();
    const key = editAddonRow?.entry_key ?? makeId('addon');
    const payload: AddonCms = {
      id: key,
      name: addonName,
      description: addonDesc,
      priceLabel: addonPriceLabel,
      sortOrder: editAddonRow ? Number(editAddonRow.payload.sortOrder ?? 1) : addonRows.length + 1,
      visible: addonVisible,
    };
    const ok = await runAction('cms:addon', 'Saving add-on...', async () => {
      await saveCmsEntry({ namespace: 'addon', entryKey: key, payload: payload as unknown as Record<string, unknown> });
      return true;
    }, 'Add-on saved live on /pricing.');
    if (ok) setAddonModalOpen(false);
  }

  async function savePassThrough(e: React.FormEvent) {
    e.preventDefault();
    const id = editPtRow ? editPtRow.entry_key.slice('pass_through.'.length) : makeId('pt');
    const key = `pass_through.${id}`;
    const payload: PassThroughCms = {
      id,
      label: ptLabel,
      detail: ptDetail,
      sortOrder: editPtRow ? Number(editPtRow.payload.sortOrder ?? 1) : ptRows.length + 1,
      visible: ptVisible,
    };
    const ok = await runAction('cms:pt', 'Saving disclosure...', async () => {
      await saveCmsEntry({ namespace: 'pricing', entryKey: key, payload: payload as unknown as Record<string, unknown> });
      return true;
    }, 'Pass-through disclosure saved live on /pricing.');
    if (ok) setPtModalOpen(false);
  }

  async function saveFaq(e: React.FormEvent) {
    e.preventDefault();
    const key = editFaqRow?.entry_key ?? makeId('faq');
    const payload: FaqCms = {
      id: key,
      question: faqQ,
      answer: faqA,
      sortOrder: editFaqRow ? Number(editFaqRow.payload.sortOrder ?? 1) : faqRows.length + 1,
      visible: faqVisible,
      showOnPricing: faqShowOnPricing,
    };
    const ok = await runAction('cms:faq', 'Saving FAQ...', async () => {
      await saveCmsEntry({ namespace: 'faq', entryKey: key, payload: payload as unknown as Record<string, unknown> });
      return true;
    }, 'Pricing FAQ saved live on /pricing.');
    if (ok) setFaqModalOpen(false);
  }

  async function swapCmsOrder(list: CmsRow[], idx: number, dir: -1 | 1) {
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= list.length) return;
    const a = list[idx];
    const b = list[swapIdx];
    await runAction('cms:reorder', 'Reordering items...', async () => {
      await Promise.all([
        saveCmsEntry({ namespace: a.namespace, entryKey: a.entry_key, payload: { ...a.payload, sortOrder: swapIdx + 1 } }),
        saveCmsEntry({ namespace: b.namespace, entryKey: b.entry_key, payload: { ...b.payload, sortOrder: idx + 1 } }),
      ]);
    }, 'Display order updated live.');
  }

  async function deleteCmsConfirmed() {
    if (!confirmDeleteCms) return;
    const target = confirmDeleteCms.row;
    const ok = await runAction('cms:del', `Deleting "${confirmDeleteCms.label}"...`, async () => {
      const res = await fetch(`/api/admin/cms?id=${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      await readApiJson(res, 'Could not delete CMS entry');
      await loadCms();
      return true;
    }, `Deleted "${confirmDeleteCms.label}".`);
    if (ok) setConfirmDeleteCms(null);
  }

  return (
    <section className="space-y-5 rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-bold text-foreground">
            <Sparkles className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            Public Pricing Page &amp; Plan Card Features CMS (Full CRUD)
          </h3>
          <p className="text-xs text-muted-foreground">
            Every heading, badge, CTA button, plan feature bullet, add-on, disclosure, and FAQ on <code className="font-mono">/pricing</code> is managed dynamically here.
          </p>
        </div>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void runAction('cms:refresh', 'Refreshing pricing CMS...', loadCms, 'Pricing CMS synced.')}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'cms:refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh CMS
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      <div className="flex flex-wrap gap-2 border-b border-border pb-3" role="tablist" aria-label="Pricing CMS sections">
        {(
          [
            ['cards', 'Plan Card Features & CTAs', Layers],
            ['content', 'Page Headings & Banners', FileText],
            ['addons', 'Add-ons & Pass-Through', Plus],
            ['faqs', 'Pricing FAQs', HelpCircle],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={subTab === k}
            onClick={() => setSubTab(k)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              subTab === k ? 'bg-[#006B5C] text-white' : 'border border-border text-foreground hover:bg-muted'
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />{label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading pricing CMS data...</p>
      ) : subTab === 'cards' ? (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs font-semibold">
              Select Plan:
              <select
                aria-label="Select plan to edit card features"
                value={effectivePlanCode}
                onChange={(e) => setSelectedPlanCode(e.target.value)}
                className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
              >
                {plans.map((p) => (
                  <option key={p.code} value={p.code}>{p.name} ({p.code})</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={openNewFeature}
              className="inline-flex items-center gap-1 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />Add Feature Point
            </button>
          </div>

          <form onSubmit={(e) => void handleSaveCardMeta(e)} className="grid gap-3 rounded-xl border border-border bg-background p-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-medium">
              Badge Label (blank = none)
              <input value={cardState.badge} onChange={(e) => setCardState((s) => ({ ...s, badge: e.target.value }))} placeholder="e.g. Popular tier" className="mt-1 w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs" />
            </label>
            <label className="text-xs font-medium">
              CTA Button Text
              <input required value={cardState.ctaText} onChange={(e) => setCardState((s) => ({ ...s, ctaText: e.target.value }))} placeholder="Get Started" className="mt-1 w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs" />
            </label>
            <label className="text-xs font-medium">
              CTA Link (optional, e.g. /contact)
              <input value={cardState.ctaHref} onChange={(e) => setCardState((s) => ({ ...s, ctaHref: e.target.value }))} placeholder="Default signup URL" className="mt-1 w-full rounded-md border border-border bg-card px-2.5 py-1.5 font-mono text-xs" />
            </label>
            <div className="flex items-end gap-3">
              <label className="flex items-center gap-1.5 text-xs font-medium">
                <input type="checkbox" checked={cardState.highlighted} onChange={(e) => setCardState((s) => ({ ...s, highlighted: e.target.checked }))} />
                Highlight Card
              </label>
              <button type="submit" disabled={isBusy} className="ml-auto rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60">
                Save Card Settings
              </button>
            </div>
            <label className="text-xs font-medium sm:col-span-2 lg:col-span-4">
              Custom Price Note (optional)
              <input value={cardState.priceNote} onChange={(e) => setCardState((s) => ({ ...s, priceNote: e.target.value }))} placeholder="Leave blank to use global pass-through disclosure note" className="mt-1 w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs" />
            </label>
          </form>

          {confirmDeleteFeat && (
            <ConfirmActionBar
              title={`Delete feature "${confirmDeleteFeat.label}"?`}
              description="It will be removed immediately from this plan card on /pricing."
              confirmLabel="Delete Feature"
              busy={busyKey === 'cms:feat:del'}
              onConfirm={() => void deleteFeatureConfirmed()}
              onCancel={() => setConfirmDeleteFeat(null)}
            />
          )}

          <div className="overflow-x-auto rounded-xl border border-border" tabIndex={0} aria-label="Plan card feature points table">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Feature Label &amp; Description</th>
                  <th className="px-3 py-2">Linked Key</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {cardState.features.length === 0 ? (
                  <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">No feature bullets added yet for this plan. Click &quot;Add Feature Point&quot; above.</td></tr>
                ) : (
                  cardState.features.map((f, idx) => (
                    <tr key={f.id}>
                      <td className="px-3 py-2 font-mono">{idx + 1}</td>
                      <td className="px-3 py-2">
                        <p className="font-semibold text-foreground">{f.label}</p>
                        {f.description && <p className="text-[11px] text-muted-foreground">{f.description}</p>}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">{f.linkedFeatureKey || '—'}</td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${f.enabled ? 'bg-[#E6F4EE] text-[#00473D]' : 'bg-muted text-muted-foreground'}`}>
                            {f.enabled ? 'Enabled' : 'Disabled'}
                          </span>
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${f.visible ? 'bg-[#EFF0FF] text-[#1953D5]' : 'bg-muted text-muted-foreground'}`}>
                            {f.visible ? 'Visible' : 'Hidden'}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1">
                          <button type="button" disabled={isBusy || idx === 0} aria-label="Move up" onClick={() => void reorderFeature(idx, -1)} className="rounded border border-border p-1 hover:bg-muted disabled:opacity-40"><ArrowUp className="h-3 w-3" aria-hidden="true" /></button>
                          <button type="button" disabled={isBusy || idx === cardState.features.length - 1} aria-label="Move down" onClick={() => void reorderFeature(idx, 1)} className="rounded border border-border p-1 hover:bg-muted disabled:opacity-40"><ArrowDown className="h-3 w-3" aria-hidden="true" /></button>
                          <button type="button" disabled={isBusy} aria-label={f.visible ? 'Hide feature' : 'Show feature'} onClick={() => void toggleFeatureFlag(idx, 'visible')} className="rounded border border-border p-1 hover:bg-muted">{f.visible ? <Eye className="h-3 w-3" aria-hidden="true" /> : <EyeOff className="h-3 w-3" aria-hidden="true" />}</button>
                          <button type="button" disabled={isBusy} onClick={() => void toggleFeatureFlag(idx, 'enabled')} className="rounded border border-border px-1.5 py-1 text-[10px] hover:bg-muted">{f.enabled ? 'Disable' : 'Enable'}</button>
                          <button type="button" disabled={isBusy} aria-label={`Edit ${f.label}`} onClick={() => openEditFeature(f)} className="rounded border border-border p-1 hover:bg-muted"><Pencil className="h-3 w-3" aria-hidden="true" /></button>
                          <button type="button" disabled={isBusy} aria-label={`Delete ${f.label}`} onClick={() => setConfirmDeleteFeat(f)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3 w-3" aria-hidden="true" /></button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : subTab === 'content' ? (
        <form onSubmit={(e) => void handleSavePageContent(e)} className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium sm:col-span-2">
            Hero Heading
            <input required value={pageContent.heroTitle} onChange={(e) => setPageContent((p) => ({ ...p, heroTitle: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Hero Subtitle
            <textarea rows={2} value={pageContent.heroSubtitle} onChange={(e) => setPageContent((p) => ({ ...p, heroSubtitle: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium">
            Live Pricing Banner Text (supports {'{currency}'})
            <input value={pageContent.bannerLiveText} onChange={(e) => setPageContent((p) => ({ ...p, bannerLiveText: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            Pending Pricing Banner Text (supports {'{currency}'})
            <input value={pageContent.bannerPendingText} onChange={(e) => setPageContent((p) => ({ ...p, bannerPendingText: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            Pass-Through Section Title
            <input value={pageContent.passThroughTitle} onChange={(e) => setPageContent((p) => ({ ...p, passThroughTitle: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            Pass-Through Subtitle
            <input value={pageContent.passThroughSubtitle} onChange={(e) => setPageContent((p) => ({ ...p, passThroughSubtitle: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            Add-Ons Section Title
            <input value={pageContent.addonsTitle} onChange={(e) => setPageContent((p) => ({ ...p, addonsTitle: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            Add-Ons Subtitle
            <input value={pageContent.addonsSubtitle} onChange={(e) => setPageContent((p) => ({ ...p, addonsSubtitle: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            FAQ Section Title
            <input value={pageContent.faqSectionTitle} onChange={(e) => setPageContent((p) => ({ ...p, faqSectionTitle: e.target.value }))} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="flex items-center gap-2 pt-5 text-xs font-medium">
            <input type="checkbox" checked={pageContent.showComparisonTable} onChange={(e) => setPageContent((p) => ({ ...p, showComparisonTable: e.target.checked }))} />
            Show Plan Feature Comparison Matrix
          </label>
          <div className="sm:col-span-2">
            <button type="submit" disabled={isBusy} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
              {busyKey === 'cms:page' ? 'Saving...' : 'Save Pricing Page Content'}
            </button>
          </div>
        </form>
      ) : subTab === 'addons' ? (
        <div className="space-y-5">
          {confirmDeleteCms && (
            <ConfirmActionBar
              title={`Delete "${confirmDeleteCms.label}"?`}
              description="Removes this item from /pricing immediately."
              confirmLabel="Delete"
              busy={busyKey === 'cms:del'}
              onConfirm={() => void deleteCmsConfirmed()}
              onCancel={() => setConfirmDeleteCms(null)}
            />
          )}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold">Optional BizVoxa Add-ons ({addonRows.length})</h4>
              <button type="button" onClick={() => { setEditAddonRow(null); setAddonName(''); setAddonDesc(''); setAddonPriceLabel('Add-on · Admin-set price pending'); setAddonVisible(true); setAddonModalOpen(true); }} className="inline-flex items-center gap-1 rounded-md bg-[#006B5C] px-3 py-1 text-xs font-semibold text-white"><Plus className="h-3 w-3" aria-hidden="true" />Add Add-on</button>
            </div>
            <ul className="divide-y divide-border rounded-xl border border-border text-xs">
              {addonRows.map((row, idx) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div>
                    <p className="font-semibold text-foreground">{String(row.payload.name ?? row.entry_key)} <span className="font-mono text-[11px] text-[#006B5C]">({String(row.payload.priceLabel ?? '')})</span></p>
                    <p className="text-muted-foreground">{String(row.payload.description ?? '')}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button type="button" disabled={idx === 0} aria-label="Move up" onClick={() => void swapCmsOrder(addonRows, idx, -1)} className="rounded border border-border p-1"><ArrowUp className="h-3 w-3" aria-hidden="true" /></button>
                    <button type="button" disabled={idx === addonRows.length - 1} aria-label="Move down" onClick={() => void swapCmsOrder(addonRows, idx, 1)} className="rounded border border-border p-1"><ArrowDown className="h-3 w-3" aria-hidden="true" /></button>
                    <button type="button" aria-label="Edit add-on" onClick={() => { setEditAddonRow(row); setAddonName(String(row.payload.name ?? '')); setAddonDesc(String(row.payload.description ?? '')); setAddonPriceLabel(String(row.payload.priceLabel ?? '')); setAddonVisible(row.payload.visible !== false); setAddonModalOpen(true); }} className="rounded border border-border p-1"><Pencil className="h-3 w-3" aria-hidden="true" /></button>
                    <button type="button" aria-label="Delete add-on" onClick={() => setConfirmDeleteCms({ row, label: String(row.payload.name ?? row.entry_key) })} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3 w-3" aria-hidden="true" /></button>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold">Third-Party Pass-Through Disclosures ({ptRows.length})</h4>
              <button type="button" onClick={() => { setEditPtRow(null); setPtLabel(''); setPtDetail(''); setPtVisible(true); setPtModalOpen(true); }} className="inline-flex items-center gap-1 rounded-md bg-[#101828] px-3 py-1 text-xs font-semibold text-white"><Plus className="h-3 w-3" aria-hidden="true" />Add Disclosure</button>
            </div>
            <ul className="divide-y divide-border rounded-xl border border-border text-xs">
              {ptRows.map((row, idx) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div>
                    <p className="font-semibold text-foreground">{String(row.payload.label ?? row.entry_key)}</p>
                    <p className="text-muted-foreground">{String(row.payload.detail ?? '')}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button type="button" disabled={idx === 0} aria-label="Move up" onClick={() => void swapCmsOrder(ptRows, idx, -1)} className="rounded border border-border p-1"><ArrowUp className="h-3 w-3" aria-hidden="true" /></button>
                    <button type="button" disabled={idx === ptRows.length - 1} aria-label="Move down" onClick={() => void swapCmsOrder(ptRows, idx, 1)} className="rounded border border-border p-1"><ArrowDown className="h-3 w-3" aria-hidden="true" /></button>
                    <button type="button" aria-label="Edit disclosure" onClick={() => { setEditPtRow(row); setPtLabel(String(row.payload.label ?? '')); setPtDetail(String(row.payload.detail ?? '')); setPtVisible(row.payload.visible !== false); setPtModalOpen(true); }} className="rounded border border-border p-1"><Pencil className="h-3 w-3" aria-hidden="true" /></button>
                    <button type="button" aria-label="Delete disclosure" onClick={() => setConfirmDeleteCms({ row, label: String(row.payload.label ?? row.entry_key) })} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3 w-3" aria-hidden="true" /></button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {confirmDeleteCms && (
            <ConfirmActionBar
              title={`Delete FAQ "${confirmDeleteCms.label}"?`}
              description="Removes this FAQ immediately from /pricing."
              confirmLabel="Delete FAQ"
              busy={busyKey === 'cms:del'}
              onConfirm={() => void deleteCmsConfirmed()}
              onCancel={() => setConfirmDeleteCms(null)}
            />
          )}
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold">Pricing FAQs ({faqRows.length})</h4>
            <button type="button" onClick={() => { setEditFaqRow(null); setFaqQ(''); setFaqA(''); setFaqVisible(true); setFaqShowOnPricing(true); setFaqModalOpen(true); }} className="inline-flex items-center gap-1 rounded-md bg-[#006B5C] px-3 py-1 text-xs font-semibold text-white"><Plus className="h-3 w-3" aria-hidden="true" />Add FAQ</button>
          </div>
          <ul className="divide-y divide-border rounded-xl border border-border text-xs">
            {faqRows.map((row, idx) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-foreground">{String(row.payload.question ?? row.entry_key)}</p>
                  <p className="text-muted-foreground">{String(row.payload.answer ?? '')}</p>
                </div>
                <div className="flex items-center gap-1">
                  <button type="button" disabled={idx === 0} aria-label="Move up" onClick={() => void swapCmsOrder(faqRows, idx, -1)} className="rounded border border-border p-1"><ArrowUp className="h-3 w-3" aria-hidden="true" /></button>
                  <button type="button" disabled={idx === faqRows.length - 1} aria-label="Move down" onClick={() => void swapCmsOrder(faqRows, idx, 1)} className="rounded border border-border p-1"><ArrowDown className="h-3 w-3" aria-hidden="true" /></button>
                  <button type="button" aria-label="Edit FAQ" onClick={() => { setEditFaqRow(row); setFaqQ(String(row.payload.question ?? '')); setFaqA(String(row.payload.answer ?? '')); setFaqVisible(row.payload.visible !== false); setFaqShowOnPricing(row.payload.showOnPricing !== false); setFaqModalOpen(true); }} className="rounded border border-border p-1"><Pencil className="h-3 w-3" aria-hidden="true" /></button>
                  <button type="button" aria-label="Delete FAQ" onClick={() => setConfirmDeleteCms({ row, label: String(row.payload.question ?? row.entry_key) })} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3 w-3" aria-hidden="true" /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Responsive CRUD Modals */}
      <AdminModal open={featModalOpen} onClose={() => setFeatModalOpen(false)} title={editingFeat ? 'Edit Plan Feature Point' : 'Add Plan Feature Point'} size="md" busy={busyKey === 'cms:feat:save'}>
        <form onSubmit={(e) => void saveFeatureItem(e)} className="space-y-3">
          <label className="block text-xs font-medium">
            Feature Display Label *
            <input required value={featLabel} onChange={(e) => setFeatLabel(e.target.value)} placeholder="e.g. Unlimited seat holds? No — exact quota!" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="block text-xs font-medium">
            Description (optional helper line)
            <input value={featDesc} onChange={(e) => setFeatDesc(e.target.value)} placeholder="Optional detail displayed below bullet" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="block text-xs font-medium">
            Linked Entitlement Key (optional, for plan consistency)
            <input value={featLinkedKey} onChange={(e) => setFeatLinkedKey(e.target.value)} placeholder="e.g. whatsapp_booking" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
          </label>
          <div className="flex flex-wrap gap-4 text-xs font-medium">
            <label className="flex items-center gap-2"><input type="checkbox" checked={featEnabled} onChange={(e) => setFeatEnabled(e.target.checked)} />Enabled</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={featVisible} onChange={(e) => setFeatVisible(e.target.checked)} />Visible on /pricing</label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setFeatModalOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" disabled={busyKey === 'cms:feat:save'} className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Feature</button>
          </div>
        </form>
      </AdminModal>

      <AdminModal open={addonModalOpen} onClose={() => setAddonModalOpen(false)} title={editAddonRow ? 'Edit Add-on' : 'Add BizVoxa Add-on'} size="md" busy={busyKey === 'cms:addon'}>
        <form onSubmit={(e) => void saveAddon(e)} className="space-y-3">
          <label className="block text-xs font-medium">Name *<input required value={addonName} onChange={(e) => setAddonName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" /></label>
          <label className="block text-xs font-medium">Description<textarea rows={2} value={addonDesc} onChange={(e) => setAddonDesc(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" /></label>
          <label className="block text-xs font-medium">Price Label<input value={addonPriceLabel} onChange={(e) => setAddonPriceLabel(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" /></label>
          <label className="flex items-center gap-2 text-xs font-medium"><input type="checkbox" checked={addonVisible} onChange={(e) => setAddonVisible(e.target.checked)} />Visible on /pricing</label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAddonModalOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Add-on</button>
          </div>
        </form>
      </AdminModal>

      <AdminModal open={ptModalOpen} onClose={() => setPtModalOpen(false)} title={editPtRow ? 'Edit Pass-Through Disclosure' : 'Add Pass-Through Disclosure'} size="md" busy={busyKey === 'cms:pt'}>
        <form onSubmit={(e) => void savePassThrough(e)} className="space-y-3">
          <label className="block text-xs font-medium">Label *<input required value={ptLabel} onChange={(e) => setPtLabel(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" /></label>
          <label className="block text-xs font-medium">Detail<textarea rows={3} value={ptDetail} onChange={(e) => setPtDetail(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" /></label>
          <label className="flex items-center gap-2 text-xs font-medium"><input type="checkbox" checked={ptVisible} onChange={(e) => setPtVisible(e.target.checked)} />Visible on /pricing</label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPtModalOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Disclosure</button>
          </div>
        </form>
      </AdminModal>

      <AdminModal open={faqModalOpen} onClose={() => setFaqModalOpen(false)} title={editFaqRow ? 'Edit Pricing FAQ' : 'Add Pricing FAQ'} size="md" busy={busyKey === 'cms:faq'}>
        <form onSubmit={(e) => void saveFaq(e)} className="space-y-3">
          <label className="block text-xs font-medium">Question *<input required value={faqQ} onChange={(e) => setFaqQ(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" /></label>
          <label className="block text-xs font-medium">Answer *<textarea required rows={3} value={faqA} onChange={(e) => setFaqA(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" /></label>
          <div className="flex flex-wrap gap-4 text-xs font-medium">
            <label className="flex items-center gap-2"><input type="checkbox" checked={faqVisible} onChange={(e) => setFaqVisible(e.target.checked)} />Visible</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={faqShowOnPricing} onChange={(e) => setFaqShowOnPricing(e.target.checked)} />Show on /pricing</label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setFaqModalOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save FAQ</button>
          </div>
        </form>
      </AdminModal>
    </section>
  );
}
