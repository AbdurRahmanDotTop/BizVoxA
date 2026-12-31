'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowUpRight, Lock, ShieldCheck } from 'lucide-react';

export interface EligiblePlanRef {
  id: string;
  code: string;
  name: string;
}

export interface FeatureState {
  enabled: boolean;
  limitValue: number | null;
  source: string;
}

export interface EntitlementsContextValue {
  loading: boolean;
  currentPlan: EligiblePlanRef | null;
  subscriptionStatus: string | null;
  features: Record<string, FeatureState>;
  eligiblePlansByFeature: Record<string, EligiblePlanRef[]>;
  moduleMeta: Record<string, { key: string; label: string; route: string; description: string }>;
  isEnabled: (featureKey: string) => boolean;
  refresh: () => Promise<void>;
}

const DEFAULT_CTX: EntitlementsContextValue = {
  loading: true,
  currentPlan: null,
  subscriptionStatus: null,
  features: {},
  eligiblePlansByFeature: {},
  moduleMeta: {},
  isEnabled: () => true,
  refresh: async () => {},
};

const EntitlementsContext = createContext<EntitlementsContextValue>(DEFAULT_CTX);

export const ROUTE_FEATURE_MAP: ReadonlyArray<{ prefix: string; featureKey: string }> = [
  { prefix: '/broadcasts', featureKey: 'marketing_broadcasts' },
  { prefix: '/automations', featureKey: 'chatbot_automation' },
  { prefix: '/flows', featureKey: 'whatsapp_flows' },
  { prefix: '/agents', featureKey: 'ai_agents_rag' },
  { prefix: '/bookings', featureKey: 'whatsapp_booking' },
  { prefix: '/payments', featureKey: 'payment_links_qr' },
  { prefix: '/commerce', featureKey: 'commerce_catalog' },
  { prefix: '/agency', featureKey: 'agency_workspaces' },
];

export function EntitlementsProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<Omit<EntitlementsContextValue, 'isEnabled' | 'refresh'>>({
    loading: true,
    currentPlan: null,
    subscriptionStatus: null,
    features: {},
    eligiblePlansByFeature: {},
    moduleMeta: {},
  });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/billing/entitlements', { cache: 'no-store' });
      if (!res.ok) {
        setState((prev) => ({ ...prev, loading: false }));
        return;
      }
      const body = (await res.json()) as Partial<EntitlementsContextValue>;
      setState({
        loading: false,
        currentPlan: body.currentPlan ?? null,
        subscriptionStatus: body.subscriptionStatus ?? null,
        features: body.features ?? {},
        eligiblePlansByFeature: body.eligiblePlansByFeature ?? {},
        moduleMeta: body.moduleMeta ?? {},
      });
    } catch {
      setState((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/v1/billing/entitlements', { cache: 'no-store' });
        if (!cancelled && res.ok) {
          const body = (await res.json()) as Partial<EntitlementsContextValue>;
          setState({
            loading: false,
            currentPlan: body.currentPlan ?? null,
            subscriptionStatus: body.subscriptionStatus ?? null,
            features: body.features ?? {},
            eligiblePlansByFeature: body.eligiblePlansByFeature ?? {},
            moduleMeta: body.moduleMeta ?? {},
          });
          return;
        }
      } catch {
        /* ignore */
      }
      if (!cancelled) setState((prev) => ({ ...prev, loading: false }));
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  const isEnabled = useCallback(
    (featureKey: string) => {
      if (state.loading) return true;
      const entry = state.features[featureKey];
      if (!entry) return true;
      return Boolean(entry.enabled);
    },
    [state.features, state.loading]
  );

  return (
    <EntitlementsContext.Provider value={{ ...state, isEnabled, refresh }}>
      {children}
    </EntitlementsContext.Provider>
  );
}

export function useFeatureEntitlements() {
  return useContext(EntitlementsContext);
}

export function FeatureUpgradeGate({
  featureKey,
  children,
}: {
  featureKey: string;
  children: React.ReactNode;
}) {
  const { loading, currentPlan, features, eligiblePlansByFeature, moduleMeta } = useFeatureEntitlements();
  if (loading) return <>{children}</>;

  const entry = features[featureKey];
  if (!entry || entry.enabled) return <>{children}</>;

  const meta = moduleMeta[featureKey];
  const label = meta?.label ?? featureKey.replace(/_/g, ' ');
  const description = meta?.description ?? 'Upgrade your BizVoxa subscription plan to unlock this capability.';
  const eligible = eligiblePlansByFeature[featureKey] ?? [];

  return (
    <section
      aria-labelledby="upgrade-gate-heading"
      className="mx-auto my-8 max-w-2xl rounded-2xl border border-border bg-card p-8 text-center shadow-xs"
    >
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-800 dark:text-amber-300">
        <Lock className="h-6 w-6" aria-hidden="true" />
      </div>
      <p className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-3 py-1 text-xs font-semibold text-foreground">
        Current Plan: {currentPlan?.name ?? 'No active plan'}
      </p>
      <h1 id="upgrade-gate-heading" className="mt-3 text-2xl font-extrabold tracking-tight text-foreground">
        {label} requires a plan upgrade
      </h1>
      <p className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">
        This feature is not included in your current plan. {description}
      </p>

      {eligible.length > 0 && (
        <div className="mt-5 rounded-xl border border-border bg-background p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Available on these plans
          </p>
          <div className="mt-2.5 flex flex-wrap justify-center gap-2">
            {eligible.map((p) => (
              <span
                key={p.id}
                className="inline-flex items-center gap-1 rounded-full bg-[#E6F4EE] px-3 py-1 text-xs font-bold text-[#00473D]"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {p.name}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Link
          href={`/settings/billing?highlight=${encodeURIComponent(featureKey)}`}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B]"
        >
          Upgrade Plan <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </Link>
        <Link
          href="/dashboard"
          className="inline-flex items-center rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-foreground hover:bg-muted"
        >
          Back to Dashboard
        </Link>
      </div>
    </section>
  );
}

/**
 * Automatically protects ALL plan-gated dashboard routes AND nested sub-routes
 * (e.g. `/flows/[id]`, `/broadcasts/new`, `/automations/new`, `/agents`, etc.)
 * without duplicating wrapper code across individual pages.
 */
export function EntitlementRouteGuard({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const match = ROUTE_FEATURE_MAP.find(
    (item) => pathname === item.prefix || pathname.startsWith(`${item.prefix}/`)
  );
  if (!match) return <>{children}</>;
  return <FeatureUpgradeGate featureKey={match.featureKey}>{children}</FeatureUpgradeGate>;
}
