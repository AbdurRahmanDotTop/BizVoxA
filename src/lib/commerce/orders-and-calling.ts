/**
 * Commerce Server-Side Price Recomputation, Paid-Stock Conflict Handling &
 * Capability-Gated WhatsApp Business Calling Eligibility (PRD-P9).
 */

export interface OrderCartLine {
  sku: string;
  quantity: number;
  clientClaimedPriceMinor?: number;
}

export interface LiveCatalogVariant {
  sku: string;
  name: string;
  unitPriceMinor: number;
  trackInventory: boolean;
  stockQty: number;
  isActive: boolean;
}

export interface RecomputedOrderResult {
  ok: boolean;
  priceChanged: boolean;
  issues: string[];
  subtotalMinor: number;
  items: Array<{ sku: string; name: string; unitPriceMinor: number; quantity: number; lineTotalMinor: number }>;
}

/**
 * Recomputes order totals strictly from live DB catalog variants.
 * Flags spoofed/stale cart prices instead of blindly charging client-supplied amounts!
 */
export function recomputeOrderFromCatalog(
  cartLines: readonly OrderCartLine[],
  catalog: readonly LiveCatalogVariant[]
): RecomputedOrderResult {
  const bySku = new Map(catalog.map((v) => [v.sku, v]));
  const issues: string[] = [];
  const items: RecomputedOrderResult['items'] = [];
  let subtotalMinor = 0;
  let priceChanged = false;

  for (const line of cartLines) {
    const variant = bySku.get(line.sku);
    if (!variant || !variant.isActive) {
      issues.push(`SKU unavailable: ${line.sku}`);
      continue;
    }
    if (line.quantity < 1) {
      issues.push(`Invalid quantity for ${line.sku}`);
      continue;
    }
    if (variant.trackInventory && variant.stockQty < line.quantity) {
      issues.push(`Insufficient stock for ${line.sku} (available: ${variant.stockQty})`);
      continue;
    }
    if (
      line.clientClaimedPriceMinor !== undefined &&
      line.clientClaimedPriceMinor !== variant.unitPriceMinor
    ) {
      priceChanged = true;
    }
    const lineTotalMinor = variant.unitPriceMinor * line.quantity;
    subtotalMinor += lineTotalMinor;
    items.push({
      sku: variant.sku,
      name: variant.name,
      unitPriceMinor: variant.unitPriceMinor,
      quantity: line.quantity,
      lineTotalMinor,
    });
  }

  return {
    ok: issues.length === 0,
    priceChanged,
    issues,
    subtotalMinor,
    items,
  };
}

/**
 * Strictly capability-gated WhatsApp Business Calling check.
 * Fails closed unless flag + Meta API access + country eligibility + user consent all pass.
 */
export function evaluateCallingEligibility(input: {
  callingFeatureFlag: boolean;
  metaCallingApproved: boolean;
  countryEligible: boolean;
  userCallConsentGranted: boolean;
}): { allowed: boolean; missingRequirements: string[] } {
  const missing: string[] = [];
  if (!input.callingFeatureFlag) missing.push('calling_feature_flag');
  if (!input.metaCallingApproved) missing.push('meta_calling_permission');
  if (!input.countryEligible) missing.push('country_eligibility');
  if (!input.userCallConsentGranted) missing.push('user_call_consent');
  return { allowed: missing.length === 0, missingRequirements: missing };
}
