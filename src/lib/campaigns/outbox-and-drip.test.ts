import { describe, expect, it } from 'vitest';
import {
  buildJobIdempotencyKey,
  computeBackoffDelayMs,
  evaluateConditionSafe,
  isInQuietHours,
} from './outbox-and-drip';

describe('Phase 5: outbox, quiet hours & safe condition AST', () => {
  it('builds deterministic idempotency keys and bounded backoff', () => {
    expect(buildJobIdempotencyKey('broadcast_send', 't1', 'rec1')).toBe('broadcast_send:t1:rec1:0');
    const delay = computeBackoffDelayMs(10, 1000, 60_000);
    expect(delay).toBeGreaterThanOrEqual(60_000 - 1000);
    expect(delay).toBeLessThanOrEqual(60_000);
  });

  it('handles overnight quiet hours correctly', () => {
    expect(isInQuietHours('22:30', '21:00', '09:00')).toBe(true);
    expect(isInQuietHours('08:15', '21:00', '09:00')).toBe(true);
    expect(isInQuietHours('14:00', '21:00', '09:00')).toBe(false);
    expect(isInQuietHours('10:00', null, null)).toBe(false);
  });

  it('evaluates declarative AST safely and blocks prototype traversal', () => {
    const ctx = { contact: { tag: 'VIP', score: 85 }, message: 'Want to Book seat' };
    expect(evaluateConditionSafe({ field: 'contact.score', op: 'gte', value: 80 }, ctx)).toBe(true);
    expect(evaluateConditionSafe({ field: 'message', op: 'contains', value: 'book' }, ctx)).toBe(true);
    expect(
      evaluateConditionSafe({ field: '__proto__.polluted', op: 'exists' }, ctx)
    ).toBe(false);
  });
});
