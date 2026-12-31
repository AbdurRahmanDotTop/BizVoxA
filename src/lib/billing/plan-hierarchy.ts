/**
 * Dynamic Subscription Plan Hierarchy Helper (Client & Server Safe).
 * Single source of truth for selecting the default next-higher upgrade plan
 * strictly from Admin Panel `sort_order` — ZERO hardcoded plan names.
 */

export interface PlanHierarchyItem {
  id: string;
  name: string;
  sort_order?: number | null;
  is_active?: boolean | null;
  is_custom_quote?: boolean | null;
}

export function sortPlansByHierarchy<T extends PlanHierarchyItem>(plans: readonly T[]): T[] {
  return [...plans].sort((a, b) => {
    const orderA = typeof a.sort_order === 'number' ? a.sort_order : Number.MAX_SAFE_INTEGER;
    const orderB = typeof b.sort_order === 'number' ? b.sort_order : Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return a.name.localeCompare(b.name);
  });
}

export interface NextHigherPlanResult<T extends PlanHierarchyItem> {
  eligiblePlans: T[];
  nextPlan: T | null;
  hasHigherPlan: boolean;
  isOnHighestPlan: boolean;
}

/**
 * Resolves the next higher active self-serve plan above `currentPlanId`.
 * - Starter (sort 1) -> Growth (sort 2)
 * - Growth (sort 2) -> Business (sort 3)
 * - Business (sort 3) -> Agency (sort 4)
 * - Agency (sort 4) -> nextPlan: null, isOnHighestPlan: true (never auto-selects a downgrade!)
 * - No active plan -> first eligible plan.
 */
export function resolveNextHigherPlan<T extends PlanHierarchyItem>(
  plans: readonly T[],
  currentPlanId: string | null | undefined,
  currentPlanSortOrder?: number | null
): NextHigherPlanResult<T> {
  const orderedAll = sortPlansByHierarchy(plans).filter((p) => p.is_active !== false);
  const eligiblePlans = orderedAll.filter((p) => !p.is_custom_quote);

  if (!currentPlanId) {
    const first = eligiblePlans[0] ?? null;
    return {
      eligiblePlans,
      nextPlan: first,
      hasHigherPlan: Boolean(first),
      isOnHighestPlan: false,
    };
  }

  const currentIdx = eligiblePlans.findIndex((p) => p.id === currentPlanId);
  const currentSort =
    currentIdx >= 0
      ? (eligiblePlans[currentIdx].sort_order ?? currentIdx)
      : (typeof currentPlanSortOrder === 'number'
          ? currentPlanSortOrder
          : (orderedAll.find((p) => p.id === currentPlanId)?.sort_order ?? null));

  let nextPlan: T | null = null;
  if (currentIdx >= 0) {
    // Strictly prefer the next plan with a higher sort_order, or next position when sort orders tie
    const targetSort = typeof eligiblePlans[currentIdx].sort_order === 'number'
      ? eligiblePlans[currentIdx].sort_order!
      : null;
    nextPlan =
      targetSort !== null
        ? (eligiblePlans.slice(currentIdx + 1).find((p) => (p.sort_order ?? targetSort) > targetSort) ??
            eligiblePlans[currentIdx + 1] ??
            null)
        : (eligiblePlans[currentIdx + 1] ?? null);
  } else if (currentSort !== null) {
    nextPlan = eligiblePlans.find((p) => (p.sort_order ?? -1) > currentSort) ?? null;
  } else {
    nextPlan = eligiblePlans[0] ?? null;
  }

  return {
    eligiblePlans,
    nextPlan,
    hasHigherPlan: Boolean(nextPlan),
    isOnHighestPlan: currentIdx >= 0 && !nextPlan,
  };
}
