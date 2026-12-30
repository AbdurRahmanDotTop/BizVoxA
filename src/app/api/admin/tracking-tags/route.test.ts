import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { ForbiddenError } from '@/lib/auth/account';

const TAG_ID = '11111111-1111-4111-8111-111111111111';
let allowSuperAdmin = true;
let mockExisting: Record<string, unknown> | null = null;
let mockInsertError: { code?: string } | null = null;
let auditActions: string[] = [];

vi.mock('@/lib/auth/platform', () => ({
  requirePlatformRole: vi.fn(async () => {
    if (!allowSuperAdmin) throw new ForbiddenError('Platform operator access required');
    return { userId: '99999999-9999-4999-8999-999999999999', email: 'admin@bizvoxa.top', roles: ['super_admin'] };
  }),
}));

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => ({
    from: (table: string) => {
      if (table === 'tracking_tags') {
        return {
          insert: (row: Record<string, unknown>) => ({
            select: () => ({
              single: async () =>
                mockInsertError
                  ? { data: null, error: mockInsertError }
                  : { data: { id: TAG_ID, ...row }, error: null },
            }),
          }),
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: mockExisting, error: null }),
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: () => ({
              select: () => ({
                single: async () => ({ data: { ...mockExisting, ...patch }, error: null }),
              }),
            }),
          }),
          delete: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({ data: mockExisting, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'audit_logs') {
        return {
          insert: async (row: { action: string }) => {
            auditActions.push(row.action);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  })),
}));

const { POST } = await import('./route');
const { PATCH, DELETE } = await import('./[id]/route');

describe('Super Admin tracking tags CRUD APIs', () => {
  beforeEach(() => {
    allowSuperAdmin = true;
    mockInsertError = null;
    auditActions = [];
    mockExisting = {
      id: TAG_ID,
      provider: 'gtm',
      container_id: 'GTM-583K2T7V',
      enabled: true,
      scope: 'all',
    };
  });

  it('forbids non-super-admin callers with 403', async () => {
    allowSuperAdmin = false;
    const res = await POST(
      new NextRequest('https://app.test/api/admin/tracking-tags', {
        method: 'POST',
        body: JSON.stringify({ name: 'Test', provider: 'gtm', containerId: 'GTM-583K2T7V' }),
      })
    );
    expect(res.status).toBe(403);
  });

  it('creates GTM tag with audit log and rejects duplicate or invalid IDs', async () => {
    const created = await POST(
      new NextRequest('https://app.test/api/admin/tracking-tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Global GTM', provider: 'gtm', containerId: 'GTM-583K2T7V', scope: 'all' }),
      })
    );
    expect(created.status).toBe(201);
    expect(auditActions).toContain('tracking_tag.created');

    mockInsertError = { code: '23505' };
    const dup = await POST(
      new NextRequest('https://app.test/api/admin/tracking-tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Dup GTM', provider: 'gtm', containerId: 'GTM-583K2T7V' }),
      })
    );
    expect(dup.status).toBe(409);

    const xss = await POST(
      new NextRequest('https://app.test/api/admin/tracking-tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'XSS', provider: 'gtm', containerId: 'GTM-1<script>' }),
      })
    );
    expect(xss.status).toBe(400);
  });

  it('validates partial PATCH containerId against existing provider and logs PATCH/DELETE audits', async () => {
    const badPatch = await PATCH(
      new NextRequest(`https://app.test/api/admin/tracking-tags/${TAG_ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ containerId: 'G-INVALID-FOR-GTM' }),
      }),
      { params: Promise.resolve({ id: TAG_ID }) }
    );
    expect(badPatch.status).toBe(400);

    const okPatch = await PATCH(
      new NextRequest(`https://app.test/api/admin/tracking-tags/${TAG_ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false, scope: 'public' }),
      }),
      { params: Promise.resolve({ id: TAG_ID }) }
    );
    expect(okPatch.status).toBe(200);
    expect(auditActions).toContain('tracking_tag.updated');

    const okDel = await DELETE(
      new NextRequest(`https://app.test/api/admin/tracking-tags/${TAG_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: TAG_ID }) }
    );
    expect(okDel.status).toBe(200);
    expect(auditActions).toContain('tracking_tag.deleted');
  });
});
