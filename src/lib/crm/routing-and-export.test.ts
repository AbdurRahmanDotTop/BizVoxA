import { describe, expect, it } from 'vitest';
import {
  buildSafeCsv,
  normalizeToE164,
  safeCsvCell,
  selectNextAgent,
} from './routing-and-export';

describe('Phase 4: inbox routing, E.164 & CSV safety', () => {
  const agents = [
    { userId: 'a1', isAvailable: true, openCount: 4, maxOpen: 10 },
    { userId: 'a2', isAvailable: true, openCount: 1, maxOpen: 10 },
    { userId: 'a3', isAvailable: false, openCount: 0, maxOpen: 10 },
    { userId: 'a4', isAvailable: true, openCount: 10, maxOpen: 10 },
  ];

  it('rotates round-robin cleanly skipping offline/full agents', () => {
    const r1 = selectNextAgent({ strategy: 'round_robin', agents, roundRobinCursor: 0 });
    const r2 = selectNextAgent({ strategy: 'round_robin', agents, roundRobinCursor: r1.nextCursor });
    expect(r1.agentUserId).toBe('a1');
    expect(r2.agentUserId).toBe('a2');
  });

  it('picks least-open available agent', () => {
    expect(
      selectNextAgent({ strategy: 'least_open', agents, roundRobinCursor: 0 }).agentUserId
    ).toBe('a2');
  });

  it('normalizes India and international phones to E.164', () => {
    expect(normalizeToE164('75429 08913', 'IN')).toBe('+917542908913');
    expect(normalizeToE164('+1 415 555 0100', 'IN')).toBe('+14155550100');
    expect(normalizeToE164('invalid')).toBeNull();
  });

  it('neutralizes spreadsheet formula injection in CSV exports', () => {
    expect(safeCsvCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`);
    expect(safeCsvCell('+917542908913')).toBe("'+917542908913");
    const csv = buildSafeCsv(['name', 'note'], [['Aarav', '@SUM(1+1)']]);
    expect(csv).toContain("'@SUM(1+1)");
  });
});
