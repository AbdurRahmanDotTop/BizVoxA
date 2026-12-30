/**
 * Server-only Supabase Service-Role client helper.
 * NEVER import this module from Client Components or expose SUPABASE_SERVICE_ROLE_KEY
 * to the browser. Always enforce tenant scoping & RBAC before invoking queries.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedClient: SupabaseClient | null = null;

export function createServiceClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('Supabase service role credentials are not configured on this environment.');
  }
  if (!cachedClient) {
    cachedClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedClient;
}
