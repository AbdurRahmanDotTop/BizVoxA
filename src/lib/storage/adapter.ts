/**
 * Unified private object storage adapter contract (PRD-02 §10.5, PRD-P0 §P0.5).
 * Supports Cloudflare R2 (S3-compatible) and Supabase Storage fallback.
 * All objects MUST be stored privately under `<tenantId>/<module>/<uuid>.<ext>`.
 */

export type StorageProvider = 'r2' | 'supabase';

export interface PutObjectInput {
  tenantId: string;
  module: string;
  filename: string;
  contentType: string;
  body: Uint8Array | ArrayBuffer;
  metadata?: Record<string, string>;
}

export interface StoredObjectRef {
  provider: StorageProvider;
  bucket: string;
  key: string;
  contentType: string;
  sizeBytes: number;
}

export interface StorageAdapter {
  readonly provider: StorageProvider;
  putObject(input: PutObjectInput): Promise<StoredObjectRef>;
  getObjectStream(key: string): Promise<{
    stream: ReadableStream<Uint8Array>;
    contentType: string;
    sizeBytes?: number;
  } | null>;
  createSignedDownloadUrl(key: string, ttlSeconds: number): Promise<string>;
  deleteObject(key: string): Promise<void>;
  headObject(key: string): Promise<{ contentType: string; sizeBytes: number } | null>;
}

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SAFE_EXT = /^[a-z0-9]{1,12}$/i;

/**
 * Validates and builds a canonical tenant-scoped object key:
 * `<tenantId>/<module>/<objectId>.<ext>`
 * Rejects path traversal (`..`), slashes, whitespace, or unvalidated extensions.
 */
export function buildTenantObjectKey(params: {
  tenantId: string;
  module: string;
  objectId: string;
  extension: string;
}): string {
  const { tenantId, module, objectId, extension } = params;
  if (!SAFE_SEGMENT.test(tenantId)) {
    throw new Error('Invalid tenantId for storage key');
  }
  if (!SAFE_SEGMENT.test(module)) {
    throw new Error('Invalid module for storage key');
  }
  if (!SAFE_SEGMENT.test(objectId)) {
    throw new Error('Invalid objectId for storage key');
  }
  const cleanExt = extension.replace(/^\./, '').toLowerCase();
  if (!SAFE_EXT.test(cleanExt)) {
    throw new Error('Invalid file extension for storage key');
  }
  return `${tenantId}/${module}/${objectId}.${cleanExt}`;
}

/**
 * Verifies a storage key strictly belongs to `tenantId` and contains no traversal segments.
 */
export function assertKeyOwnedByTenant(key: string, tenantId: string): void {
  if (!key || key.includes('..') || key.includes('\\') || key.startsWith('/')) {
    throw new Error('Invalid storage key format');
  }
  if (!SAFE_SEGMENT.test(tenantId)) {
    throw new Error('Invalid tenantId');
  }
  const expectedPrefix = `${tenantId}/`;
  if (!key.startsWith(expectedPrefix)) {
    throw new Error('Cross-tenant storage key access denied');
  }
}

export interface R2StorageConfig {
  bucket: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * Stub-ready factory for Cloudflare R2 when R2 credentials are configured;
 * throws explicit configuration error rather than silently failing or falling back to public URLs.
 */
export function isR2Configured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.R2_BUCKET_NAME &&
      env.R2_ENDPOINT &&
      env.R2_ACCESS_KEY_ID &&
      env.R2_SECRET_ACCESS_KEY
  );
}
