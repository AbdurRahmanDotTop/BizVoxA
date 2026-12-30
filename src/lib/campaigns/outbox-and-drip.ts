/**
 * Transactional Outbox Helpers, Exponential Backoff + Jitter, Drip Quiet Hours
 * & Safe Declarative Automation Condition Evaluator (ZERO eval / new Function!)
 * (PRD-P5).
 */

import { z } from 'zod';

export const JOB_PRIORITIES = {
  inbox_reply: 1,
  booking_or_payment: 2,
  reminder_or_drip: 3,
  broadcast: 4,
  sync: 5,
} as const;

export function buildJobIdempotencyKey(
  jobType: string,
  tenantId: string,
  entityId: string,
  stepOrAttempt = '0'
): string {
  return `${jobType}:${tenantId}:${entityId}:${stepOrAttempt}`;
}

export function computeBackoffDelayMs(attempt: number, baseMs = 2000, maxMs = 300_000): number {
  const safeAttempt = Math.max(1, attempt);
  const exp = Math.min(maxMs, baseMs * 2 ** (safeAttempt - 1));
  const jitter = Math.floor(Math.random() * Math.min(1000, exp * 0.25));
  return Math.min(maxMs, exp + jitter);
}

/**
 * Checks whether a local HH:mm clock time falls inside quiet hours
 * (supports overnight windows like 21:00 -> 09:00!).
 */
export function isInQuietHours(
  localHourMinute: string,
  startHHMM: string | null,
  endHHMM: string | null
): boolean {
  if (!startHHMM || !endHHMM) return false;
  const toMin = (v: string) => {
    const [h, m] = v.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  const now = toMin(localHourMinute);
  const start = toMin(startHHMM);
  const end = toMin(endHHMM);
  if (start === end) return false;
  if (start < end) return now >= start && now < end;
  return now >= start || now < end;
}

/**
 * Strict declarative expression AST for workflow Condition nodes.
 * Zero dynamic code execution (`eval` / `new Function` strictly forbidden!).
 */
export const ConditionExprSchema = z.object({
  field: z.string().regex(/^[a-zA-Z0-9_.]{1,64}$/),
  op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'starts_with', 'exists']),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
});
export type ConditionExpr = z.infer<typeof ConditionExprSchema>;

function readFieldSafe(context: Record<string, unknown>, path: string): unknown {
  const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
  let cur: unknown = context;
  for (const part of path.split('.')) {
    if (forbidden.has(part)) return undefined;
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function evaluateConditionSafe(
  expr: ConditionExpr,
  context: Record<string, unknown>
): boolean {
  const actual = readFieldSafe(context, expr.field);
  const target = expr.value;
  switch (expr.op) {
    case 'exists':
      return actual !== undefined && actual !== null && actual !== '';
    case 'eq':
      return actual === target;
    case 'neq':
      return actual !== target;
    case 'gt':
      return typeof actual === 'number' && typeof target === 'number' && actual > target;
    case 'gte':
      return typeof actual === 'number' && typeof target === 'number' && actual >= target;
    case 'lt':
      return typeof actual === 'number' && typeof target === 'number' && actual < target;
    case 'lte':
      return typeof actual === 'number' && typeof target === 'number' && actual <= target;
    case 'contains':
      return (
        typeof actual === 'string' &&
        typeof target === 'string' &&
        actual.toLowerCase().includes(target.toLowerCase())
      );
    case 'starts_with':
      return (
        typeof actual === 'string' &&
        typeof target === 'string' &&
        actual.toLowerCase().startsWith(target.toLowerCase())
      );
  }
}
