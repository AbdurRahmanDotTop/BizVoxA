/**
 * Detects whether a real (non-placeholder) Supabase project URL & anon key
 * are compiled into this build. Prevents firing doomed DNS requests to
 * `placeholder.supabase.co` during offline/local preview sessions.
 */
export function isSupabaseConfigured(): boolean {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
  if (!url || !anonKey) return false;
  if (
    url.includes('placeholder.supabase.co') ||
    url.includes('your-project.supabase.co') ||
    anonKey.endsWith('.placeholder')
  ) {
    return false;
  }
  return true;
}

export const SUPABASE_UNCONFIGURED_MESSAGE =
  'Supabase is not connected in this local preview build. Add your real NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to project/.env.local, then run npm.cmd run build and restart the server.';
