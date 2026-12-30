/**
 * Shared Inbox Routing, E.164 Phone Normalization (India-first, global-safe)
 * & Formula-Injection-Safe CSV Export (PRD-P4).
 */

import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';

export interface RoutableAgent {
  userId: string;
  isAvailable: boolean;
  openCount: number;
  maxOpen: number;
}

export type RoutingStrategy = 'manual' | 'round_robin' | 'least_open';

export function selectNextAgent(params: {
  strategy: RoutingStrategy;
  agents: readonly RoutableAgent[];
  roundRobinCursor: number;
}): { agentUserId: string | null; nextCursor: number } {
  const { strategy, agents, roundRobinCursor } = params;
  if (strategy === 'manual') {
    return { agentUserId: null, nextCursor: roundRobinCursor };
  }
  const eligible = agents.filter((a) => a.isAvailable && a.openCount < a.maxOpen);
  if (eligible.length === 0) {
    return { agentUserId: null, nextCursor: roundRobinCursor };
  }
  if (strategy === 'round_robin') {
    const idx = Math.abs(roundRobinCursor) % eligible.length;
    return { agentUserId: eligible[idx].userId, nextCursor: roundRobinCursor + 1 };
  }
  const sorted = [...eligible].sort(
    (a, b) => a.openCount - b.openCount || a.userId.localeCompare(b.userId)
  );
  return { agentUserId: sorted[0].userId, nextCursor: roundRobinCursor };
}

/** Normalizes any phone string to canonical E.164 (default country IN; preserves intl codes). */
export function normalizeToE164(raw: string, defaultCountry: CountryCode = 'IN'): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parsePhoneNumberFromString(trimmed, defaultCountry);
  return parsed?.isValid() ? parsed.number : null;
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and RFC-4180 escapes CSV cells.
 */
export function safeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const neutralized = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replaceAll('"', '""')}"`;
  }
  return neutralized;
}

export function buildSafeCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [headers.map(safeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(safeCsvCell).join(','));
  }
  return lines.join('\n');
}
