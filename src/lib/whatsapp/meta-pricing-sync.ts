/**
 * Single Shared Official Meta WhatsApp Pricing Synchronization Service.
 *
 * Used identically by:
 *   1. Manual Super Admin button (`POST /api/admin/meta-pricing/sync`)
 *   2. Cloudflare Workers 24-hour Cron Trigger (`scheduled()` in `worker.ts`)
 *   3. Protected Cron API (`POST /api/cron/meta-pricing`)
 *
 * Parses Meta's REAL official `.xlsx` rate cards (served with `.csv` filenames
 * on `scontent*.fbcdn.net`) in pure TypeScript using `fflate` (already
 * installed) — 100% Cloudflare Workers compatible, ZERO new dependencies,
 * ZERO unofficial sources, ZERO SSRF risk.
 */

import { unzipSync, strFromU8 } from 'fflate';
import { createServiceClient } from '@/lib/supabase/service';
import { BrevoEmailAdapter } from '@/lib/email/adapter';
import { emitLog } from '@/lib/observability/redact-logger';
import {
  META_OFFICIAL_PRICING_DOC_URL,
  META_SUPPORTED_CURRENCIES,
  buildMetaWhatsAppPricingFaqs,
  formatMetaRateDisplay,
  getCallingCodesForMarket,
  type MetaMessageCategory,
  type MetaPolicyMarkers,
  type MetaRateSummaryRow,
} from './meta-pricing-catalog';

const STALE_LOCK_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const SYNC_CADENCE_HOURS = 24;
const ALLOWED_HOST_SUFFIXES = ['developers.facebook.com', '.fbcdn.net', '.facebook.com'] as const;

export interface ParsedRateCardRow {
  currency_code: string;
  market: string;
  calling_codes: string[];
  category: MetaMessageCategory;
  rate_type: 'list_rate' | 'volume_tier';
  tier_from: number;
  tier_to: number | null;
  rate_decimal: number | null;
  rate_display: string;
  vs_list_rate: number | null;
}

export interface DiscoveredMetaLink {
  label: string;
  url: string;
  currencyCode: string;
  kind: 'combined' | 'list' | 'volume';
  effectiveDate: string | null;
}

export interface PendingVerificationAlert {
  id: string;
  severity: 'warn' | 'error';
  code: string;
  message: string;
  detectedAt: string;
  resolved?: boolean;
}

export interface MetaSyncResult {
  runId: string | null;
  status: 'completed' | 'unchanged' | 'pending_verification' | 'failed' | 'already_running';
  triggerSource: 'manual' | 'scheduled' | 'api_cron';
  effectiveDate: string | null;
  versionTag: string | null;
  currenciesSynced: number;
  marketsSynced: number;
  recordsInserted: number;
  recordsUpdated: number;
  faqsUpdated: number;
  pendingAlerts: PendingVerificationAlert[];
  message: string;
  error?: string;
}

/** SSRF guard: strictly permits HTTPS URLs hosted by official Meta domains only. */
export function isAllowedMetaUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_HOST_SUFFIXES.some((s) => (s.startsWith('.') ? host.endsWith(s) : host === s));
  } catch {
    return false;
  }
}

async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function normalizeTextCell(raw: string): string {
  return decodeXmlEntities(raw).replace(/\s+/g, ' ').trim();
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

/**
 * Pure-TypeScript XLSX worksheet parser backed by `fflate`.
 * Handles both sharedStrings (`t="s"` incl. rich-text `<r><t>`), `inlineStr`,
 * formula strings (`t="str"`), numeric `<v>`, and self-closing `<c .../>` safely.
 */
export function parseXlsxWorkbook(buffer: ArrayBuffer | Uint8Array): {
  sheets: Record<string, string[][]>;
  sheetOrder: string[];
} {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const files = unzipSync(bytes);

  // Map sheet names from xl/workbook.xml + xl/_rels/workbook.xml.rels
  const wbXml = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : '';
  const relsXml = files['xl/_rels/workbook.xml.rels'] ? strFromU8(files['xl/_rels/workbook.xml.rels']) : '';
  const relTargetById = new Map<string, string>();
  for (const rel of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = rel[1].match(/\bId="([^"]+)"/)?.[1];
    const target = rel[1].match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) {
      const normalized = target.replace(/^\/+/, '');
      relTargetById.set(id, normalized.startsWith('xl/') ? normalized : `xl/${normalized}`);
    }
  }

  const sheetEntries: Array<{ name: string; path: string }> = [];
  for (const sm of wbXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = decodeXmlEntities(sm[1].match(/\bname="([^"]+)"/)?.[1] ?? 'Sheet1');
    const rid = sm[1].match(/\br:id="([^"]+)"/)?.[1];
    const path = rid ? relTargetById.get(rid) : undefined;
    if (path && files[path]) sheetEntries.push({ name, path });
  }
  if (sheetEntries.length === 0) {
    for (const k of Object.keys(files).sort()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) {
        sheetEntries.push({ name: k, path: k });
      }
    }
  }

  // Parse shared strings
  const shared: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    const sstXml = strFromU8(files['xl/sharedStrings.xml']);
    for (const si of sstXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const textParts: string[] = [];
      for (const tm of si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
        textParts.push(decodeXmlEntities(tm[1]));
      }
      shared.push(textParts.join(''));
    }
  }

  const sheets: Record<string, string[][]> = {};
  const sheetOrder: string[] = [];

  for (const entry of sheetEntries) {
    const xml = strFromU8(files[entry.path]);
    const rows: string[][] = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const rowXml = rm[1];
      const row: string[] = [];
      let pos = 0;
      while (pos < rowXml.length) {
        const openIdx = rowXml.indexOf('<c ', pos);
        if (openIdx === -1) break;
        const gtIdx = rowXml.indexOf('>', openIdx);
        if (gtIdx === -1) break;
        const rawTag = rowXml.slice(openIdx + 3, gtIdx);
        const isSelfClosing = rawTag.trimEnd().endsWith('/');
        const attrs = isSelfClosing ? rawTag.trimEnd().slice(0, -1) : rawTag;
        let inner = '';
        if (isSelfClosing) {
          pos = gtIdx + 1;
        } else {
          const closeIdx = rowXml.indexOf('</c>', gtIdx + 1);
          if (closeIdx === -1) break;
          inner = rowXml.slice(gtIdx + 1, closeIdx);
          pos = closeIdx + 4;
        }

        const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1];
        const cellType = attrs.match(/\bt="([^"]+)"/)?.[1] ?? '';
        const ci = ref ? colRefToIndex(ref) : row.length;

        let val = '';
        if (cellType === 'inlineStr') {
          const parts: string[] = [];
          for (const tm of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
            parts.push(decodeXmlEntities(tm[1]));
          }
          val = parts.join('');
        } else {
          const vm = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          if (vm) {
            if (cellType === 's') {
              val = shared[Number(vm[1])] ?? '';
            } else {
              val = decodeXmlEntities(vm[1]);
            }
          }
        }
        row[ci] = val;
      }
      if (row.some((c) => typeof c === 'string' && c.trim().length > 0)) {
        rows.push(row.map((c) => (typeof c === 'string' ? c : '')));
      }
    }
    sheets[entry.name] = rows;
    sheetOrder.push(entry.name);
  }

  return { sheets, sheetOrder };
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

export function parseEffectiveDateFromText(text: string): string | null {
  const en = text.match(
    /(?:effective\s+)?(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),?\s+(20\d{2})/i
  );
  if (en) {
    const mm = MONTH_MAP[en[1].toLowerCase()];
    if (mm) return `${en[3]}-${mm}-${en[2].padStart(2, '0')}`;
  }
  // Support localized Meta CDN edge labels (e.g. "1er janv. 2027", "1 oct. 2026")
  const frMap: Record<string, string> = {
    janv: '01', janvier: '01', 'févr': '02', fevr: '02', mars: '03',
    avr: '04', avril: '04', mai: '05', juin: '06', juil: '07', juillet: '07',
    'août': '08', aout: '08', sept: '09', oct: '10', nov: '11', 'déc': '12', dec: '12',
  };
  const fr = text.match(/\b(\d{1,2})(?:er)?\s+(janv|janvier|févr|fevr|mars|avr|avril|mai|juin|juil|juillet|août|aout|sept|oct|nov|déc|dec)\.?\s+(20\d{2})\b/i);
  if (fr) {
    const mm = frMap[fr[2].toLowerCase()];
    if (mm) return `${fr[3]}-${mm}-${fr[1].padStart(2, '0')}`;
  }
  return null;
}

function unescapeMetaJsonHtml(html: string): string {
  return html
    .replace(/\\\\\//g, '/')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\u0026/g, '&')
    .replace(/\\u003d/g, '=')
    .replace(/\\u2013/g, '–')
    .replace(/\\u2014/g, '—')
    .replace(/\\u2019/g, '’')
    .replace(/&amp;/g, '&');
}

export function extractMetaDocLinksAndMarkers(rawHtml: string): {
  links: DiscoveredMetaLink[];
  markers: MetaPolicyMarkers;
} {
  const unesc = unescapeMetaJsonHtml(rawHtml);
  const linkRe =
    /"href":"(https:\/\/scontent[a-z0-9.-]*\.fbcdn\.net\/[^"]+\.(?:csv|xlsx)[^"]*)"[\s\S]{0,160}?"children":\["([^"]+)"\]/gi;
  const seenUrls = new Set<string>();
  const links: DiscoveredMetaLink[] = [];

  for (const m of unesc.matchAll(linkRe)) {
    const url = m[1];
    const label = m[2].trim();
    if (seenUrls.has(url) || !isAllowedMetaUrl(url)) continue;
    seenUrls.add(url);

    const curMatch = label.match(/\b([A-Z]{3})\b/);
    const currencyCode = curMatch?.[1] ?? '';
    if (!META_SUPPORTED_CURRENCIES.includes(currencyCode as (typeof META_SUPPORTED_CURRENCIES)[number])) {
      continue;
    }

    const effDate = parseEffectiveDateFromText(label);
    let kind: DiscoveredMetaLink['kind'] = 'combined';
    if (/list rates|^tarifs\s+en\b/i.test(label) && !effDate) kind = 'list';
    else if (/volume tiers|niveaux\s+de\s+volume/i.test(label) && !effDate) kind = 'volume';

    links.push({ label, url, currencyCode, kind, effectiveDate: effDate });
  }

  const effectiveDates = Array.from(
    new Set(
      (unesc.match(/(?:January|April|July|October)\s+1,\s+20\d{2}/gi) || []).map(
        (d) => parseEffectiveDateFromText(d) ?? d
      )
    )
  ).sort();

  const marketsMatch = unesc.match(/\b(\d{2,3})\s+markets\s+on\s+its\s+rate\s+card/i);
  const freeSvcMatch = unesc.match(/first\s+([\d,]+)\s+service\s+messages\s+(?:each|per)\s+month/i);
  const fepMatch = unesc.match(/up\s+to\s+(\d+)\s+days|for\s+(\d+)\s+days|(\d+)\s+days\./i);
  const tokenRateMatch = unesc.match(/\$?\s*\d+(?:\.\d+)?\s*(?:USD)?\s*(?:\/|per)\s*(?:1\s*M|million)\s*(?:\(million\)\s*)?tokens/i);
  const supportedCurDetected = META_SUPPORTED_CURRENCIES.filter((cur) =>
    links.some((l) => l.currencyCode === cur)
  );

  const hasJan2027Notice = /Rate cards effective January 1, 2027/i.test(unesc);

  return {
    links,
    markers: {
      effectiveDatesDetected: effectiveDates,
      supportsPerMessagePricing: /per-message/i.test(unesc),
      freeServiceMessageAllowance: freeSvcMatch ? Number(freeSvcMatch[1].replace(/,/g, '')) : 1000,
      freeEntryPointDays: fepMatch ? Number(fepMatch[1] || fepMatch[2] || fepMatch[3] || 7) : 7,
      hasMetaBusinessAgent: /Meta Business Agent/i.test(unesc),
      metaBusinessAgentRateDisplay: tokenRateMatch ? tokenRateMatch[0].trim() : null,
      hasIndiaInrMigrationNotice:
        /migrated\s+to\s+INR/i.test(unesc) || (/India/i.test(unesc) && /December 31, 2026/i.test(unesc)),
      marketsCountOnPage: marketsMatch ? Number(marketsMatch[1]) : null,
      hasVolumeTiers: /volume\s+tiers/i.test(unesc),
      hasCallingRatesReference: /calling\s+rates|WhatsApp Business Calling/i.test(unesc),
      hasPricingAnalyticsReference: /pricing_analytics/i.test(unesc),
      supportedCurrenciesDetected: supportedCurDetected,
      jan2027SummaryNote: hasJan2027Notice
        ? 'Jan 1, 2027 FX update: INR rates for India unchanged; USD rates for India & Indonesia decrease; INR rates for other markets increase.'
        : null,
    },
  };
}

function parseNumericRate(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned || /^n\/?a$/i.test(cleaned) || cleaned === '-' || cleaned === '—') return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0 || n >= 100_000) return null;
  return n;
}

function parseTierBound(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned || /^n\/?a$/i.test(cleaned) || /∞|infinity|above|plus|\+/i.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

/** Parses a Meta "List rates" worksheet into normalized rows + detected effective date. */
export function parseMetaListRatesSheet(
  rows: string[][],
  expectedCurrency: string
): { rows: ParsedRateCardRow[]; effectiveDate: string | null; errors: string[] } {
  const errors: string[] = [];
  let effectiveDate: string | null = null;
  for (const r of rows.slice(0, 6)) {
    const joined = r.join(' ');
    const d = parseEffectiveDateFromText(joined);
    if (d) {
      effectiveDate = d;
      break;
    }
  }

  // Locate header row containing "Market" and "Marketing"
  const headerIdx = rows.findIndex((r) => {
    const lower = r.map((c) => normalizeTextCell(c).toLowerCase());
    return lower.some((c) => c === 'market' || c.startsWith('market')) && lower.some((c) => c === 'marketing');
  });
  if (headerIdx < 0) {
    return { rows: [], effectiveDate, errors: [`Missing Market/Marketing header in ${expectedCurrency} list rates`] };
  }

  const headers = rows[headerIdx].map((c) => normalizeTextCell(c).toLowerCase());
  const marketCol = headers.findIndex((h) => h.startsWith('market'));
  const curCol = headers.findIndex((h) => h.includes('currency'));
  const mktCol = headers.findIndex((h) => h === 'marketing');
  const utilCol = headers.findIndex((h) => h === 'utility');
  const authCol = headers.findIndex((h) => h === 'authentication');
  const authIntlCol = headers.findIndex((h) => h.includes('authentication') && h.includes('international'));
  const svcCol = headers.findIndex((h) => h === 'service');
  const mbaCol = headers.findIndex((h) => h.includes('business agent'));

  if (mktCol < 0 || utilCol < 0 || authCol < 0 || svcCol < 0) {
    return { rows: [], effectiveDate, errors: [`Incomplete category columns in ${expectedCurrency} list rates`] };
  }

  const out: ParsedRateCardRow[] = [];
  for (const r of rows.slice(headerIdx + 1)) {
    const market = normalizeTextCell(r[marketCol] ?? '');
    if (!market || /^note|^some markets|^learn more|^cost per message/i.test(market)) continue;
    const rowCur = curCol >= 0 ? normalizeTextCell(r[curCol] ?? '').toUpperCase() : expectedCurrency;
    if (rowCur && rowCur !== expectedCurrency) continue;

    const callingCodes = getCallingCodesForMarket(market);
    const pushCat = (category: MetaMessageCategory, colIdx: number) => {
      if (colIdx < 0) return;
      const raw = normalizeTextCell(r[colIdx] ?? '');
      if (!raw) return;
      const numeric = parseNumericRate(raw);
      out.push({
        currency_code: expectedCurrency,
        market,
        calling_codes: callingCodes,
        category,
        rate_type: 'list_rate',
        tier_from: 0,
        tier_to: null,
        rate_decimal: numeric,
        rate_display: numeric !== null ? formatMetaRateDisplay(numeric, expectedCurrency) : raw,
        vs_list_rate: null,
      });
    };

    pushCat('marketing', mktCol);
    pushCat('utility', utilCol);
    pushCat('authentication', authCol);
    pushCat('authentication_international', authIntlCol);
    pushCat('service', svcCol);
    pushCat('meta_business_agent', mbaCol);
  }

  const uniqueMarkets = new Set(out.map((x) => x.market)).size;
  if (uniqueMarkets < 35) {
    errors.push(`Schema anomaly in ${expectedCurrency}: only ${uniqueMarkets} markets parsed (expected >= 35)`);
  }
  return { rows: out, effectiveDate, errors };
}

/** Parses a Meta "Volume tiers" worksheet for Utility, Authentication & Auth-International. */
export function parseMetaVolumeTiersSheet(
  rows: string[][],
  expectedCurrency: string
): { rows: ParsedRateCardRow[]; effectiveDate: string | null } {
  let effectiveDate: string | null = null;
  for (const r of rows.slice(0, 4)) {
    const d = parseEffectiveDateFromText(r.join(' '));
    if (d) {
      effectiveDate = d;
      break;
    }
  }

  const headerIdx = rows.findIndex((r) => {
    const lower = r.map((c) => normalizeTextCell(c).toLowerCase());
    return lower.filter((c) => c === 'from').length >= 2 && lower.filter((c) => c === 'rate').length >= 2;
  });
  if (headerIdx < 0) return { rows: [], effectiveDate };

  const out: ParsedRateCardRow[] = [];
  let currentMarket = '';
  const blocks: Array<{ category: MetaMessageCategory; fromCol: number; toCol: number; rateCol: number; vsCol: number }> = [
    { category: 'utility', fromCol: 2, toCol: 3, rateCol: 5, vsCol: 6 },
    { category: 'authentication', fromCol: 7, toCol: 8, rateCol: 10, vsCol: 11 },
    { category: 'authentication_international', fromCol: 12, toCol: 13, rateCol: 15, vsCol: 16 },
  ];

  for (const r of rows.slice(headerIdx + 1)) {
    const maybeMarket = normalizeTextCell(r[0] ?? '');
    if (maybeMarket && !/^note|^volume tiers|^cost per/i.test(maybeMarket)) {
      currentMarket = maybeMarket;
    }
    if (!currentMarket) continue;
    const rowCur = normalizeTextCell(r[1] ?? '').toUpperCase();
    if (rowCur && rowCur !== expectedCurrency) continue;

    const callingCodes = getCallingCodesForMarket(currentMarket);
    for (const blk of blocks) {
      const rateNum = parseNumericRate(normalizeTextCell(r[blk.rateCol] ?? ''));
      if (rateNum === null) continue;
      const from = parseTierBound(normalizeTextCell(r[blk.fromCol] ?? '')) ?? 0;
      const to = parseTierBound(normalizeTextCell(r[blk.toCol] ?? ''));
      const vsRaw = parseNumericRate(normalizeTextCell(r[blk.vsCol] ?? '').replace(/^-/, ''));
      const vsText = normalizeTextCell(r[blk.vsCol] ?? '');
      const vsSigned = vsRaw === null ? null : vsText.startsWith('-') ? -vsRaw : vsRaw;
      out.push({
        currency_code: expectedCurrency,
        market: currentMarket,
        calling_codes: callingCodes,
        category: blk.category,
        rate_type: 'volume_tier',
        tier_from: from,
        tier_to: to,
        rate_decimal: rateNum,
        rate_display: formatMetaRateDisplay(rateNum, expectedCurrency),
        vs_list_rate: vsSigned,
      });
    }
  }
  return { rows: out, effectiveDate };
}

function selectActiveLinksForToday(
  links: DiscoveredMetaLink[],
  todayIso: string
): { activeLinks: DiscoveredMetaLink[]; scheduledLinks: DiscoveredMetaLink[]; effectiveDate: string | null } {
  const datedCombined = links.filter((l) => l.kind === 'combined' && l.effectiveDate);
  const eligibleCombinedDates = Array.from(
    new Set(datedCombined.filter((l) => (l.effectiveDate as string) <= todayIso).map((l) => l.effectiveDate as string))
  ).sort();
  const futureCombinedDates = Array.from(
    new Set(datedCombined.filter((l) => (l.effectiveDate as string) > todayIso).map((l) => l.effectiveDate as string))
  ).sort();

  if (eligibleCombinedDates.length > 0) {
    const chosen = eligibleCombinedDates[eligibleCombinedDates.length - 1];
    return {
      activeLinks: datedCombined.filter((l) => l.effectiveDate === chosen),
      scheduledLinks: futureCombinedDates.length > 0 ? datedCombined.filter((l) => l.effectiveDate === futureCombinedDates[0]) : [],
      effectiveDate: chosen,
    };
  }

  // Fallback to separate list + volume sets (e.g. Oct 1, 2026 layout)
  const listLinks = links.filter((l) => l.kind === 'list');
  return {
    activeLinks: listLinks,
    scheduledLinks: futureCombinedDates.length > 0 ? datedCombined.filter((l) => l.effectiveDate === futureCombinedDates[0]) : [],
    effectiveDate: null,
  };
}

async function fetchWithTimeout(url: string): Promise<Response> {
  if (!isAllowedMetaUrl(url)) {
    throw new Error(`Blocked non-Meta URL: ${url.slice(0, 80)}`);
  }
  return fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; BizVoxaPricingSync/1.0)',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
}

async function notifySuperAdminsOnSyncEvent(subject: string, summaryLines: string[]): Promise<void> {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) return;
  try {
    const admin = createServiceClient();
    const { data: roleRows } = await admin
      .from('platform_role_assignments')
      .select('user_id')
      .eq('role', 'super_admin')
      .limit(5);
    const recipients: { email: string }[] = [];
    for (const row of roleRows ?? []) {
      const { data: u } = await admin.auth.admin.getUserById(row.user_id);
      if (u.user?.email) recipients.push({ email: u.user.email });
    }
    if (recipients.length === 0) return;
    const adapter = new BrevoEmailAdapter(apiKey);
    const htmlBody = summaryLines.map((l) => `<p style="margin:0 0 8px">${l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`).join('');
    await adapter.sendEmail({
      to: recipients,
      subject,
      html: `<div style="font-family:Manrope,Arial,sans-serif;color:#101828;padding:20px">${htmlBody}<p style="margin-top:16px;font-size:12px;color:#475467">Source: ${META_OFFICIAL_PRICING_DOC_URL}</p></div>`,
      text: `${summaryLines.join('\n')}\n\nSource: ${META_OFFICIAL_PRICING_DOC_URL}`,
      tags: ['meta-pricing-sync'],
    });
  } catch (err) {
    emitLog('warn', 'meta_pricing_admin_alert_failed', {
      error_code: err instanceof Error ? err.message.slice(0, 80) : 'unknown',
    });
  }
}

export interface SyncMetaPricingOptions {
  triggerSource: 'manual' | 'scheduled' | 'api_cron';
  triggeredBy?: string | null;
  force?: boolean;
}

/**
 * Main shared Meta WhatsApp Pricing synchronization pipeline.
 * Safe for concurrent invocation (PostgreSQL partial-unique lock) and preserves
 * last verified DB rates if Meta is unreachable or returns unexpected schemas.
 */
export async function syncMetaWhatsAppPricing(opts: SyncMetaPricingOptions): Promise<MetaSyncResult> {
  const admin = createServiceClient();
  const startedAt = new Date();
  const nextScheduledAt = new Date(startedAt.getTime() + SYNC_CADENCE_HOURS * 60 * 60 * 1000).toISOString();

  // 1. Auto-recover stale running locks (> 10 minutes old)
  const staleCutoff = new Date(startedAt.getTime() - STALE_LOCK_MS).toISOString();
  await admin
    .from('meta_pricing_sync_runs')
    .update({
      status: 'failed',
      completed_at: startedAt.toISOString(),
      error_message: 'Sync lock recovered after exceeding 10-minute runtime window.',
    })
    .eq('status', 'running')
    .lt('started_at', staleCutoff);

  // 2. Acquire DB-enforced single-running lock
  const { data: runRow, error: lockErr } = await admin
    .from('meta_pricing_sync_runs')
    .insert({
      trigger_source: opts.triggerSource,
      status: 'running',
      started_at: startedAt.toISOString(),
      next_scheduled_at: nextScheduledAt,
      source_url: META_OFFICIAL_PRICING_DOC_URL,
      triggered_by: opts.triggeredBy ?? null,
    })
    .select('id')
    .single();

  if (lockErr || !runRow) {
    if (lockErr?.code === '23505') {
      return {
        runId: null,
        status: 'already_running',
        triggerSource: opts.triggerSource,
        effectiveDate: null,
        versionTag: null,
        currenciesSynced: 0,
        marketsSynced: 0,
        recordsInserted: 0,
        recordsUpdated: 0,
        faqsUpdated: 0,
        pendingAlerts: [],
        message: 'A Meta WhatsApp pricing sync is already running. Please wait a few seconds and refresh.',
      };
    }
    throw new Error(`Could not acquire Meta pricing sync lock: ${lockErr?.message ?? 'unknown'}`);
  }

  const runId = runRow.id as string;
  const pendingAlerts: PendingVerificationAlert[] = [];

  try {
    // Load previous completed run for change detection
    const { data: prevRuns } = await admin
      .from('meta_pricing_sync_runs')
      .select('id, version_tag, doc_fingerprint, effective_date_detected, policy_markers_json')
      .in('status', ['completed', 'unchanged', 'pending_verification'])
      .neq('id', runId)
      .order('started_at', { ascending: false })
      .limit(1);
    const prevRun = prevRuns?.[0] ?? null;

    // 3. Fetch official Meta pricing page HTML (pin English locale to avoid French/regional edge POP labels)
    const docRes = await fetchWithTimeout(`${META_OFFICIAL_PRICING_DOC_URL}?locale=en_US`);
    if (!docRes.ok) {
      throw new Error(`Official Meta pricing page returned HTTP ${docRes.status}`);
    }
    const html = await docRes.text();
    const { links, markers } = extractMetaDocLinksAndMarkers(html);

    if (links.length === 0) {
      throw new Error('Could not find any downloadable official Meta rate-card links on developers.facebook.com.');
    }

    const todayIso = startedAt.toISOString().slice(0, 10);
    const { activeLinks, effectiveDate: linkEffDate } = selectActiveLinksForToday(links, todayIso);
    if (activeLinks.length === 0) {
      const sample = links.slice(0, 6).map((l) => `${l.label}[${l.kind}/${l.effectiveDate ?? 'null'}]`).join('; ');
      throw new Error(`No active Meta rate-card links matched today’s effective date (${todayIso}; found ${links.length} links: ${sample}).`);
    }

    // 4. Download & parse each official Meta XLSX rate card (1 file/currency for combined = 16 subrequests!)
    const allParsedRows: ParsedRateCardRow[] = [];
    const currencyHashes: Record<string, string> = {};
    const syncedCurrencies = new Set<string>();
    const syncedMarkets = new Set<string>();
    let detectedEffectiveDate: string | null = linkEffDate;

    // Download in controlled parallel batches of 4 to stay fast & gentle on Worker memory.
    for (let i = 0; i < activeLinks.length; i += 4) {
      const batch = activeLinks.slice(i, i + 4);
      const settled = await Promise.allSettled(
        batch.map(async (link) => {
          const r = await fetchWithTimeout(link.url);
          if (!r.ok) throw new Error(`${link.currencyCode} rate card HTTP ${r.status}`);
          const buf = new Uint8Array(await r.arrayBuffer());
          const fileHash = await sha256Hex(buf);
          const wb = parseXlsxWorkbook(buf);
          const listSheetKey =
            wb.sheetOrder.find((n) => /list\s*rates/i.test(n)) ?? wb.sheetOrder[0];
          const volSheetKey = wb.sheetOrder.find((n) => /volume\s*tiers/i.test(n));
          if (!listSheetKey) throw new Error(`${link.currencyCode}: missing List rates sheet`);
          const listParsed = parseMetaListRatesSheet(wb.sheets[listSheetKey], link.currencyCode);
          const volParsed = volSheetKey
            ? parseMetaVolumeTiersSheet(wb.sheets[volSheetKey], link.currencyCode)
            : { rows: [], effectiveDate: null };
          return { link, fileHash, listParsed, volParsed };
        })
      );

      for (let j = 0; j < settled.length; j++) {
        const res = settled[j];
        const link = batch[j];
        if (res.status === 'rejected') {
          pendingAlerts.push({
            id: `dl-${link.currencyCode}-${Date.now().toString(36)}`,
            severity: 'error',
            code: 'rate_card_download_failed',
            message: `${link.currencyCode} rate card failed: ${res.reason instanceof Error ? res.reason.message : 'download error'}`,
            detectedAt: startedAt.toISOString(),
          });
          continue;
        }
        const { fileHash, listParsed, volParsed } = res.value;
        if (listParsed.errors.length > 0) {
          pendingAlerts.push({
            id: `schema-${link.currencyCode}-${Date.now().toString(36)}`,
            severity: 'error',
            code: 'rate_card_schema_invalid',
            message: listParsed.errors.join('; '),
            detectedAt: startedAt.toISOString(),
          });
          continue;
        }
        if (listParsed.effectiveDate && (!detectedEffectiveDate || listParsed.effectiveDate > detectedEffectiveDate)) {
          detectedEffectiveDate = listParsed.effectiveDate;
        }
        currencyHashes[link.currencyCode] = fileHash;
        syncedCurrencies.add(link.currencyCode);
        for (const row of listParsed.rows) {
          syncedMarkets.add(row.market);
          allParsedRows.push(row);
        }
        for (const row of volParsed.rows) {
          syncedMarkets.add(row.market);
          allParsedRows.push(row);
        }
      }
    }

    // Safety guard: never replace verified pricing with incomplete data!
    if (syncedCurrencies.size < 1 || allParsedRows.length < 150) {
      throw new Error(
        `Validation gate refused incomplete sync (${syncedCurrencies.size} currencies, ${allParsedRows.length} rows). Previous verified data retained.`
      );
    }

    const effectiveDate = detectedEffectiveDate ?? todayIso;
    const fingerprint = await sha256Hex(JSON.stringify({ effectiveDate, currencyHashes, markers }));
    const versionTag = `${effectiveDate}-${fingerprint.slice(0, 8)}`;

    // 5. Check policy drift against prior run
    const prevMarkers = (prevRun?.policy_markers_json ?? {}) as Partial<MetaPolicyMarkers>;
    if (prevRun) {
      if (
        prevMarkers.freeServiceMessageAllowance !== undefined &&
        prevMarkers.freeServiceMessageAllowance !== markers.freeServiceMessageAllowance
      ) {
        pendingAlerts.push({
          id: `policy-fsvc-${Date.now().toString(36)}`,
          severity: 'warn',
          code: 'free_service_allowance_changed',
          message: `Free monthly service allowance shifted (${prevMarkers.freeServiceMessageAllowance} → ${markers.freeServiceMessageAllowance}). Review FAQ copy.`,
          detectedAt: startedAt.toISOString(),
        });
      }
      if (
        prevMarkers.metaBusinessAgentRateDisplay &&
        markers.metaBusinessAgentRateDisplay &&
        prevMarkers.metaBusinessAgentRateDisplay !== markers.metaBusinessAgentRateDisplay
      ) {
        pendingAlerts.push({
          id: `policy-mba-${Date.now().toString(36)}`,
          severity: 'warn',
          code: 'business_agent_rate_changed',
          message: `Meta Business Agent token rate changed (${prevMarkers.metaBusinessAgentRateDisplay} → ${markers.metaBusinessAgentRateDisplay}).`,
          detectedAt: startedAt.toISOString(),
        });
      }
      const futureDates = markers.effectiveDatesDetected.filter((d) => d > effectiveDate);
      const prevFutureDates = (prevMarkers.effectiveDatesDetected ?? []).filter((d) => d > effectiveDate);
      const newlyAnnounced = futureDates.filter((d) => !prevFutureDates.includes(d));
      if (newlyAnnounced.length > 0) {
        pendingAlerts.push({
          id: `policy-future-${Date.now().toString(36)}`,
          severity: 'warn',
          code: 'upcoming_meta_rate_card_detected',
          message: `Meta announced upcoming rate-card effective date(s): ${newlyAnnounced.join(', ')}. Review before rollout.`,
          detectedAt: startedAt.toISOString(),
        });
      }
    }

    // 6. Short-circuit cleanly when identical verified data is already active (unless forced)
    const isUnchanged = !opts.force && prevRun?.doc_fingerprint === fingerprint && pendingAlerts.length === 0;
    let recordsInserted = 0;
    let recordsUpdated = 0;
    const nowIso = new Date().toISOString();

    if (!isUnchanged) {
      // Load existing current list_rate rows (<= 4 paged reads) to stay safely under
      // Cloudflare Workers' 50-subrequest limit while tracking market-rate changes accurately.
      const prevMap = new Map<string, { rate_decimal: number | null; rate_display: string }>();
      let existingVolumeCount = 0;
      if (prevRun) {
        for (let offset = 0; offset < 5000; offset += 1000) {
          const { data: existingRows, error: exErr } = await admin
            .from('meta_pricing_rate_cards')
            .select('currency_code, market, category, rate_type, tier_from, rate_decimal, rate_display')
            .eq('is_current', true)
            .eq('rate_type', 'list_rate')
            .range(offset, offset + 999);
          if (exErr || !existingRows || existingRows.length === 0) break;
          for (const er of existingRows) {
            prevMap.set(
              `${er.currency_code}|${er.market}|${er.category}|${er.rate_type}|${er.tier_from}`,
              {
                rate_decimal: er.rate_decimal === null ? null : Number(er.rate_decimal),
                rate_display: er.rate_display ?? '',
              }
            );
          }
          if (existingRows.length < 1000) break;
        }
        const { count: vCnt } = await admin
          .from('meta_pricing_rate_cards')
          .select('id', { count: 'exact', head: true })
          .eq('is_current', true)
          .eq('rate_type', 'volume_tier');
        existingVolumeCount = vCnt ?? 0;
      }

      // Build source URL map for attribution
      const sourceByCur = new Map(activeLinks.map((l) => [l.currencyCode, l.url]));
      let newVolumeCount = 0;
      const upsertBatch = allParsedRows.map((row) => {
        if (row.rate_type === 'volume_tier') {
          newVolumeCount++;
        } else {
          const key = `${row.currency_code}|${row.market}|${row.category}|${row.rate_type}|${row.tier_from}`;
          const prev = prevMap.get(key);
          if (!prev) {
            recordsInserted++;
          } else if (prev.rate_decimal !== row.rate_decimal || prev.rate_display !== row.rate_display) {
            recordsUpdated++;
          }
        }
        return {
          version_tag: versionTag,
          effective_date: effectiveDate,
          currency_code: row.currency_code,
          market: row.market,
          calling_codes: row.calling_codes,
          category: row.category,
          rate_type: row.rate_type,
          tier_from: row.tier_from,
          tier_to: row.tier_to,
          rate_decimal: row.rate_decimal,
          rate_display: row.rate_display,
          vs_list_rate: row.vs_list_rate,
          source_url: sourceByCur.get(row.currency_code) ?? META_OFFICIAL_PRICING_DOC_URL,
          source_doc_url: META_OFFICIAL_PRICING_DOC_URL,
          sha256_hash: currencyHashes[row.currency_code] ?? '',
          retrieved_at: nowIso,
          verified_at: nowIso,
          status: 'active',
          is_current: true,
          metadata: { trigger_source: opts.triggerSource },
          updated_at: nowIso,
        };
      });
      if (newVolumeCount > existingVolumeCount) {
        recordsInserted += newVolumeCount - existingVolumeCount;
      }

      // Upsert in chunks of 2,000 (~5 subrequests total for all 16 currencies,
      // keeping total Worker invocation subrequests well below 50).
      for (let i = 0; i < upsertBatch.length; i += 2000) {
        const slice = upsertBatch.slice(i, i + 2000);
        const { error: upErr } = await admin
          .from('meta_pricing_rate_cards')
          .upsert(slice, {
            onConflict: 'version_tag,currency_code,market,category,rate_type,tier_from',
          });
        if (upErr) {
          throw new Error(`Database upsert failed: ${upErr.message}`);
        }
      }

      // Mark older version rows for synced currencies as superseded ONLY AFTER full upsert succeeds!
      const syncedCurArray = Array.from(syncedCurrencies);
      await admin
        .from('meta_pricing_rate_cards')
        .update({ status: 'superseded', is_current: false, updated_at: nowIso })
        .in('currency_code', syncedCurArray)
        .neq('version_tag', versionTag)
        .eq('is_current', true);
    }

    // 7. Refresh dynamic WhatsApp API FAQs inside existing `public.cms_entries`
    const pickIndiaRates = (cur: string): Partial<Record<MetaMessageCategory, string>> => {
      const map: Partial<Record<MetaMessageCategory, string>> = {};
      for (const r of allParsedRows) {
        if (r.currency_code === cur && r.market === 'India' && r.rate_type === 'list_rate') {
          map[r.category] = r.rate_display;
        }
      }
      return map;
    };

    const indiaInrRates = pickIndiaRates('INR');
    const indiaUsdRates = pickIndiaRates('USD');
    const generatedFaqs = buildMetaWhatsAppPricingFaqs({
      effectiveDate,
      lastVerifiedAt: nowIso,
      verificationStatus: pendingAlerts.length > 0 ? 'pending_verification' : 'verified',
      currenciesCount: syncedCurrencies.size,
      marketsCount: syncedMarkets.size,
      indiaInrRates,
      indiaUsdRates,
      policyMarkers: markers,
    });

    // Respect any FAQ explicitly locked by Super Admin (`payload.lockedByAdmin === true`)
    const { data: existingMetaFaqs } = await admin
      .from('cms_entries')
      .select('entry_key, payload')
      .eq('namespace', 'faq')
      .eq('locale', 'en')
      .like('entry_key', 'meta-wa-%');
    const lockedKeys = new Set(
      (existingMetaFaqs ?? [])
        .filter((f) => Boolean((f.payload as Record<string, unknown> | null)?.lockedByAdmin))
        .map((f) => f.entry_key)
    );

    const faqUpserts = generatedFaqs
      .filter((f) => !lockedKeys.has(f.id))
      .map((f) => ({
        namespace: 'faq',
        entry_key: f.id,
        locale: 'en',
        payload: { ...f, source: 'meta_official_sync', effectiveDate, lastVerifiedAt: nowIso },
        is_published: true,
        updated_by: opts.triggeredBy ?? null,
        updated_at: nowIso,
      }));
    if (faqUpserts.length > 0) {
      await admin
        .from('cms_entries')
        .upsert(faqUpserts, { onConflict: 'namespace,entry_key,locale' });
    }

    // 8. Update public metadata summary inside existing `platform_settings`
    const finalStatus: MetaSyncResult['status'] =
      pendingAlerts.length > 0 ? 'pending_verification' : isUnchanged ? 'unchanged' : 'completed';

    await admin.from('platform_settings').upsert(
      {
        key: 'meta_whatsapp_pricing_meta',
        category: 'billing',
        label: 'Meta WhatsApp Pricing Sync Metadata',
        description: 'Verified sync status, effective date, and official Meta documentation source attribution.',
        is_public: true,
        updated_at: nowIso,
        updated_by: opts.triggeredBy ?? null,
        value_json: {
          sourceUrl: META_OFFICIAL_PRICING_DOC_URL,
          pricingAnalyticsUrl: 'https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/pricing_analytics/',
          officialFaqUrl: 'https://whatsappbusiness.com/resources/faq/',
          lastVerifiedAt: nowIso,
          lastCheckedAt: nowIso,
          latestEffectiveDate: effectiveDate,
          activeVersionTag: versionTag,
          verificationStatus: pendingAlerts.length > 0 ? 'pending_verification' : 'verified',
          currenciesCount: syncedCurrencies.size,
          marketsCount: syncedMarkets.size,
          totalActiveRows: allParsedRows.length,
          syncCadenceHours: SYNC_CADENCE_HOURS,
          nextScheduledAt,
          pendingAlertsCount: pendingAlerts.length,
          policyMarkers: markers,
        },
      },
      { onConflict: 'key' }
    );

    const changesSummary = {
      currenciesSynced: Array.from(syncedCurrencies).sort(),
      marketsCount: syncedMarkets.size,
      totalRowsParsed: allParsedRows.length,
      recordsInserted,
      recordsUpdated,
      faqsUpdated: faqUpserts.length,
      indiaInrSample: indiaInrRates,
    };

    await admin
      .from('meta_pricing_sync_runs')
      .update({
        status: finalStatus,
        completed_at: nowIso,
        next_scheduled_at: nextScheduledAt,
        effective_date_detected: effectiveDate,
        version_tag: versionTag,
        doc_fingerprint: fingerprint,
        rate_cards_detected: activeLinks.length,
        currencies_synced: syncedCurrencies.size,
        markets_synced: syncedMarkets.size,
        records_inserted: recordsInserted,
        records_updated: recordsUpdated,
        changes_summary_json: changesSummary,
        policy_markers_json: markers,
        pending_alerts_json: pendingAlerts,
        error_message: null,
      })
      .eq('id', runId);

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: opts.triggeredBy ?? null,
      actor_platform_role: opts.triggerSource === 'manual' ? 'super_admin' : 'system',
      action: `meta_pricing.sync_${finalStatus}`,
      target_type: 'meta_pricing_sync_run',
      target_id: runId,
      metadata: changesSummary,
    });

    emitLog('info', 'meta_pricing_sync_completed', {
      meta: {
        run_id: runId,
        trigger_source: opts.triggerSource,
        status: finalStatus,
        effective_date: effectiveDate,
        currencies: syncedCurrencies.size,
        markets: syncedMarkets.size,
        inserted: recordsInserted,
        updated: recordsUpdated,
        alerts: pendingAlerts.length,
      },
    });

    if (recordsInserted > 0 || recordsUpdated > 0 || pendingAlerts.length > 0) {
      await notifySuperAdminsOnSyncEvent(
        pendingAlerts.length > 0
          ? 'Meta WhatsApp Pricing Sync Needs Review – BizVoxa'
          : 'Meta WhatsApp Pricing Rates Updated – BizVoxa',
        [
          `Sync status: ${finalStatus}`,
          `Effective date: ${effectiveDate}`,
          `Currencies synced: ${syncedCurrencies.size} | Markets: ${syncedMarkets.size}`,
          `Records inserted: ${recordsInserted} | Updated: ${recordsUpdated} | FAQs refreshed: ${faqUpserts.length}`,
          ...pendingAlerts.map((a) => `ALERT [${a.code}]: ${a.message}`),
        ]
      );
    }

    const msg =
      finalStatus === 'unchanged'
        ? `Already up to date (${syncedCurrencies.size} currencies, ${syncedMarkets.size} markets, effective ${effectiveDate}).`
        : finalStatus === 'pending_verification'
          ? `Synced ${syncedCurrencies.size} currencies with ${pendingAlerts.length} alert(s) flagged for Super Admin review.`
          : `Synced ${syncedCurrencies.size} currencies × ${syncedMarkets.size} markets (${recordsInserted} new, ${recordsUpdated} updated, ${faqUpserts.length} FAQs refreshed). Effective ${effectiveDate}.`;

    return {
      runId,
      status: finalStatus,
      triggerSource: opts.triggerSource,
      effectiveDate,
      versionTag,
      currenciesSynced: syncedCurrencies.size,
      marketsSynced: syncedMarkets.size,
      recordsInserted,
      recordsUpdated,
      faqsUpdated: faqUpserts.length,
      pendingAlerts,
      message: msg,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unknown Meta pricing synchronization error';
    const failIso = new Date().toISOString();
    await admin
      .from('meta_pricing_sync_runs')
      .update({
        status: 'failed',
        completed_at: failIso,
        next_scheduled_at: nextScheduledAt,
        error_message: errMsg.slice(0, 800),
      })
      .eq('id', runId);

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: opts.triggeredBy ?? null,
      actor_platform_role: opts.triggerSource === 'manual' ? 'super_admin' : 'system',
      action: 'meta_pricing.sync_failed',
      target_type: 'meta_pricing_sync_run',
      target_id: runId,
      metadata: { error: errMsg.slice(0, 300), trigger_source: opts.triggerSource },
    });

    emitLog('error', 'meta_pricing_sync_failed', {
      error_code: 'meta_pricing_sync_error',
      meta: { run_id: runId, trigger_source: opts.triggerSource, message: errMsg.slice(0, 220) },
    });

    await notifySuperAdminsOnSyncEvent('Meta WhatsApp Pricing Sync Failed – BizVoxa', [
      `Trigger: ${opts.triggerSource}`,
      `Reason: ${errMsg}`,
      'Action taken: Last verified Meta pricing data has been retained safely on /pricing.',
    ]);

    return {
      runId,
      status: 'failed',
      triggerSource: opts.triggerSource,
      effectiveDate: null,
      versionTag: null,
      currenciesSynced: 0,
      marketsSynced: 0,
      recordsInserted: 0,
      recordsUpdated: 0,
      faqsUpdated: 0,
      pendingAlerts,
      message: `Sync failed safely — previous verified pricing data was retained. (${errMsg})`,
      error: errMsg,
    };
  }
}

export interface PublicMetaPricingPayload {
  sourceUrl: string;
  pricingAnalyticsUrl: string;
  officialFaqUrl: string;
  verificationStatus: 'verified' | 'pending_verification' | 'awaiting_first_sync' | 'stale';
  lastVerifiedAt: string | null;
  lastCheckedAt: string | null;
  latestEffectiveDate: string | null;
  nextScheduledAt: string | null;
  activeVersionTag: string | null;
  currencies: string[];
  markets: Array<{ market: string; callingCodes: string[] }>;
  rates: MetaRateSummaryRow[];
  policyMarkers: Partial<MetaPolicyMarkers>;
}

/** Public read helper returning ONLY verified active Meta rate cards + metadata. */
export async function getPublicMetaWhatsAppPricing(
  requestedCurrency?: string,
  requestedMarket?: string
): Promise<PublicMetaPricingPayload> {
  const emptyPayload: PublicMetaPricingPayload = {
    sourceUrl: META_OFFICIAL_PRICING_DOC_URL,
    pricingAnalyticsUrl: 'https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/pricing_analytics/',
    officialFaqUrl: 'https://whatsappbusiness.com/resources/faq/',
    verificationStatus: 'awaiting_first_sync',
    lastVerifiedAt: null,
    lastCheckedAt: null,
    latestEffectiveDate: null,
    nextScheduledAt: null,
    activeVersionTag: null,
    currencies: [...META_SUPPORTED_CURRENCIES],
    markets: [{ market: 'India', callingCodes: ['+91'] }],
    rates: [],
    policyMarkers: {},
  };

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  if (!url || !serviceKey || url.includes('placeholder.supabase.co')) return emptyPayload;

  try {
    const admin = createServiceClient();
    const [{ data: metaSetting }, { data: allRows }] = await Promise.all([
      admin
        .from('platform_settings')
        .select('value_json')
        .eq('key', 'meta_whatsapp_pricing_meta')
        .maybeSingle(),
      (async () => {
        const safeCur = requestedCurrency?.toUpperCase() || 'INR';
        let q = admin
          .from('meta_pricing_rate_cards')
          .select(
            'currency_code, market, calling_codes, category, rate_type, tier_from, tier_to, rate_decimal, rate_display, vs_list_rate, effective_date, source_url, verified_at, status'
          )
          .eq('is_current', true)
          .eq('status', 'active')
          .eq('currency_code', safeCur)
          .order('market', { ascending: true })
          .order('tier_from', { ascending: true })
          .limit(1000);
        if (requestedMarket) q = q.eq('market', requestedMarket);
        return q;
      })(),
    ]);

    const meta = (metaSetting?.value_json ?? {}) as Record<string, unknown>;
    const rates = (allRows ?? []).map((r) => ({
      currency_code: r.currency_code as string,
      market: r.market as string,
      calling_codes: Array.isArray(r.calling_codes) ? (r.calling_codes as string[]) : [],
      category: r.category as MetaMessageCategory,
      rate_type: r.rate_type as 'list_rate' | 'volume_tier',
      tier_from: Number(r.tier_from ?? 0),
      tier_to: r.tier_to === null ? null : Number(r.tier_to),
      rate_decimal: r.rate_decimal === null ? null : Number(r.rate_decimal),
      rate_display: (r.rate_display as string) ?? '',
      vs_list_rate: r.vs_list_rate === null ? null : Number(r.vs_list_rate),
      effective_date: r.effective_date as string,
      source_url: r.source_url as string,
      verified_at: (r.verified_at as string | null) ?? null,
      status: r.status as string,
    }));

    const { data: marketRows } = await admin
      .from('meta_pricing_rate_cards')
      .select('market, calling_codes')
      .eq('is_current', true)
      .eq('status', 'active')
      .eq('rate_type', 'list_rate')
      .eq('category', 'marketing')
      .eq('currency_code', requestedCurrency?.toUpperCase() || 'INR')
      .order('market', { ascending: true });

    const seenMarkets = new Set<string>();
    const markets: Array<{ market: string; callingCodes: string[] }> = [];
    for (const mr of marketRows ?? []) {
      const mName = mr.market as string;
      if (seenMarkets.has(mName)) continue;
      seenMarkets.add(mName);
      markets.push({
        market: mName,
        callingCodes: Array.isArray(mr.calling_codes) ? (mr.calling_codes as string[]) : getCallingCodesForMarket(mName),
      });
    }
    // Pin India first for India-first UX while keeping the rest alphabetically sorted
    markets.sort((a, b) => {
      if (a.market === 'India') return -1;
      if (b.market === 'India') return 1;
      return a.market.localeCompare(b.market);
    });

    const lastVerifiedAt = (meta.lastVerifiedAt as string | null) ?? null;
    const isStale =
      lastVerifiedAt !== null && Date.now() - new Date(lastVerifiedAt).getTime() > 7 * 24 * 60 * 60 * 1000;
    const rawStatus = (meta.verificationStatus as PublicMetaPricingPayload['verificationStatus']) ?? 'awaiting_first_sync';

    return {
      sourceUrl: (meta.sourceUrl as string) || META_OFFICIAL_PRICING_DOC_URL,
      pricingAnalyticsUrl: (meta.pricingAnalyticsUrl as string) || emptyPayload.pricingAnalyticsUrl,
      officialFaqUrl: (meta.officialFaqUrl as string) || emptyPayload.officialFaqUrl,
      verificationStatus: rates.length === 0 ? 'awaiting_first_sync' : isStale ? 'stale' : rawStatus,
      lastVerifiedAt,
      lastCheckedAt: (meta.lastCheckedAt as string | null) ?? null,
      latestEffectiveDate: (meta.latestEffectiveDate as string | null) ?? null,
      nextScheduledAt: (meta.nextScheduledAt as string | null) ?? null,
      activeVersionTag: (meta.activeVersionTag as string | null) ?? null,
      currencies: [...META_SUPPORTED_CURRENCIES],
      markets: markets.length > 0 ? markets : emptyPayload.markets,
      rates,
      policyMarkers: (meta.policyMarkers as Partial<MetaPolicyMarkers>) ?? {},
    };
  } catch {
    return emptyPayload;
  }
}
