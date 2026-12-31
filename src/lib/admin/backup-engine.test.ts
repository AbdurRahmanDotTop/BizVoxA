import { describe, expect, it } from 'vitest';
import {
  TENANT_BACKUP_SPECS,
  computeNextRunIso,
  sha256Hex,
} from './backup-engine';

describe('backup-engine security & isolation invariants', () => {
  it('excludes encrypted secret columns from tenant backup specs', () => {
    const paySpec = TENANT_BACKUP_SPECS.find((s) => s.table === 'payment_provider_connections');
    expect(paySpec).toBeDefined();
    expect(paySpec!.columns).not.toContain('key_secret_enc');
    expect(paySpec!.columns).not.toContain('webhook_secret_enc');
    expect(paySpec!.columns).not.toContain('key_id_enc');

    const waCreds = TENANT_BACKUP_SPECS.find((s) => s.table === 'wa_credentials');
    expect(waCreds).toBeUndefined();

    const chSpec = TENANT_BACKUP_SPECS.find((s) => s.table === 'channel_connections');
    expect(chSpec!.columns).not.toContain('credentials_enc');
  });

  it('produces deterministic SHA-256 checksums and computes next scheduled run timestamps', () => {
    const hashA = sha256Hex('{"tenant":"acme"}');
    const hashB = sha256Hex('{"tenant":"acme"}');
    const hashC = sha256Hex('{"tenant":"tampered"}');
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
    expect(hashA).toHaveLength(64);

    const base = new Date('2026-12-31T01:00:00.000Z');
    expect(computeNextRunIso('daily', 2, base)).toBe('2027-01-01T02:00:00.000Z');
    expect(computeNextRunIso('weekly', 3, base)).toBe('2027-01-07T03:00:00.000Z');
  });
});
