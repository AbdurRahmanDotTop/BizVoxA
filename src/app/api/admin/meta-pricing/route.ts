import { NextResponse, type NextRequest } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { META_OFFICIAL_PRICING_DOC_URL, META_SUPPORTED_CURRENCIES } from '@/lib/whatsapp/meta-pricing-catalog';

export const dynamic = 'force-dynamic';

/**
 * Super Admin status, sync history, pending alerts, and verified rate-card preview
 * for Meta WhatsApp Business Platform pricing inside `/admin?tab=plans`.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const currency = (request.nextUrl.searchParams.get('currency') ?? 'INR').toUpperCase();
    const safeCurrency = META_SUPPORTED_CURRENCIES.includes(currency as (typeof META_SUPPORTED_CURRENCIES)[number])
      ? currency
      : 'INR';
    const search = (request.nextUrl.searchParams.get('search') ?? '').trim().toLowerCase();

    const [settingRes, runsRes, countRes, ratesRes, lastSuccessRes] = await Promise.all([
      admin.from('platform_settings').select('value_json, updated_at').eq('key', 'meta_whatsapp_pricing_meta').maybeSingle(),
      admin
        .from('meta_pricing_sync_runs')
        .select('*')
        .order('started_at', { ascending: false })
        .limit(20),
      admin
        .from('meta_pricing_rate_cards')
        .select('id', { count: 'exact', head: true })
        .eq('is_current', true)
        .eq('status', 'active'),
      admin
        .from('meta_pricing_rate_cards')
        .select('currency_code, market, calling_codes, category, rate_type, tier_from, tier_to, rate_decimal, rate_display, vs_list_rate, effective_date, source_url, verified_at, status')
        .eq('is_current', true)
        .eq('status', 'active')
        .eq('currency_code', safeCurrency)
        .order('market', { ascending: true })
        .order('tier_from', { ascending: true })
        .limit(1200),
      admin
        .from('meta_pricing_sync_runs')
        .select('completed_at, effective_date_detected, version_tag, records_inserted, records_updated, currencies_synced, markets_synced, next_scheduled_at')
        .in('status', ['completed', 'unchanged', 'pending_verification'])
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const runs = runsRes.data ?? [];
    const latestRun = runs[0] ?? null;
    const meta = (settingRes.data?.value_json ?? {}) as Record<string, unknown>;
    const rawAlerts: unknown[] = Array.isArray(latestRun?.pending_alerts_json) ? latestRun.pending_alerts_json : [];
    const pendingAlerts = rawAlerts.filter((a: unknown) => !((a as { resolved?: boolean } | null)?.resolved));

    const filteredRates = (ratesRes.data ?? []).filter((r) => {
      if (!search) return true;
      const mkt = String(r.market ?? '').toLowerCase();
      const codes = Array.isArray(r.calling_codes) ? r.calling_codes.join(' ').toLowerCase() : '';
      return mkt.includes(search) || codes.includes(search);
    });

    return NextResponse.json({
      sourceUrl: (meta.sourceUrl as string) || META_OFFICIAL_PRICING_DOC_URL,
      verificationStatus: (meta.verificationStatus as string) || 'awaiting_first_sync',
      currentStatus: latestRun?.status ?? 'never_run',
      lastSuccessAt: lastSuccessRes.data?.completed_at ?? (meta.lastVerifiedAt as string | null) ?? null,
      lastCheckedAt: (meta.lastCheckedAt as string | null) ?? latestRun?.completed_at ?? null,
      nextScheduledAt: latestRun?.next_scheduled_at ?? (meta.nextScheduledAt as string | null) ?? null,
      latestEffectiveDate:
        lastSuccessRes.data?.effective_date_detected ?? (meta.latestEffectiveDate as string | null) ?? null,
      activeVersionTag: lastSuccessRes.data?.version_tag ?? (meta.activeVersionTag as string | null) ?? null,
      totalActiveRecords: countRes.count ?? 0,
      currenciesSynced: lastSuccessRes.data?.currencies_synced ?? Number(meta.currenciesCount ?? 0),
      marketsSynced: lastSuccessRes.data?.markets_synced ?? Number(meta.marketsCount ?? 0),
      lastRecordsUpdated:
        (lastSuccessRes.data?.records_inserted ?? 0) + (lastSuccessRes.data?.records_updated ?? 0),
      policyMarkers: latestRun?.policy_markers_json ?? meta.policyMarkers ?? {},
      pendingAlerts,
      selectedCurrency: safeCurrency,
      supportedCurrencies: [...META_SUPPORTED_CURRENCIES],
      rates: filteredRates,
      history: runs,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
