import { describe, expect, it } from 'vitest';
import {
  assertKeyOwnedByTenant,
  buildTenantObjectKey,
  isR2Configured,
} from './adapter';

describe('storage adapter key safety', () => {
  it('builds canonical tenant-scoped keys', () => {
    expect(
      buildTenantObjectKey({
        tenantId: 't_abc123',
        module: 'chat-media',
        objectId: 'obj_001',
        extension: '.PDF',
      })
    ).toBe('t_abc123/chat-media/obj_001.pdf');
  });

  it('rejects path traversal and bad segments', () => {
    expect(() =>
      buildTenantObjectKey({
        tenantId: '../other',
        module: 'chat-media',
        objectId: 'obj_001',
        extension: 'png',
      })
    ).toThrow(/tenantId/);
    expect(() =>
      buildTenantObjectKey({
        tenantId: 't_1',
        module: 'a/b',
        objectId: 'obj_001',
        extension: 'png',
      })
    ).toThrow(/module/);
    expect(() =>
      buildTenantObjectKey({
        tenantId: 't_1',
        module: 'media',
        objectId: 'obj_001',
        extension: 'php.exe',
      })
    ).toThrow(/extension/);
  });

  it('enforces tenant ownership and blocks cross-tenant/traversal keys', () => {
    expect(() =>
      assertKeyOwnedByTenant('t_a/invoices/inv_1.pdf', 't_a')
    ).not.toThrow();
    expect(() =>
      assertKeyOwnedByTenant('t_b/invoices/inv_1.pdf', 't_a')
    ).toThrow(/Cross-tenant/);
    expect(() =>
      assertKeyOwnedByTenant('t_a/../t_b/inv_1.pdf', 't_a')
    ).toThrow(/Invalid storage key/);
  });

  it('detects R2 configuration state honestly', () => {
    expect(isR2Configured({} as NodeJS.ProcessEnv)).toBe(false);
    expect(
      isR2Configured({
        R2_BUCKET_NAME: 'bvx-dev',
        R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        R2_ACCESS_KEY_ID: 'key',
        R2_SECRET_ACCESS_KEY: 'secret',
      } as unknown as NodeJS.ProcessEnv)
    ).toBe(true);
  });
});
