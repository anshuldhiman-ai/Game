import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export function createGameBackend(): SupabaseClient | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!url || !key || url.includes('your-project-id') || key.includes('your-anon-key')) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: true, persistSession: true },
  });
}

export async function ensureGameSession(client: SupabaseClient): Promise<void> {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (data.session) return;
  const { error: signInError } = await client.auth.signInAnonymously();
  if (signInError) throw signInError;
}
