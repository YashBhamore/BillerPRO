// Supabase connection for cloud sync. Off unless both env vars are set at
// build time (Vercel → Settings → Environment Variables), so a build without
// them behaves exactly like the app before cloud sync existed.
//
// The publishable key is meant to be public — it ships in the page. What
// keeps one account out of another's bills is Row Level Security in
// supabase/schema.sql, enforced by the database.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Backend, Row } from './cloudSync.ts';

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const cloudConfigured = Boolean(URL_ && KEY);

// Loaded on demand: phones that never sign in never download the library.
let client: Promise<SupabaseClient> | null = null;
export function getSupabase(): Promise<SupabaseClient> {
  client ??= import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(URL_!, KEY!, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    }));
  return client;
}

// Back from Google sign-in: the URL carries ?code=… for the library to exchange.
export const returningFromSignIn = () =>
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('code');

export function supabaseBackend(sb: SupabaseClient): Backend {
  return {
    async push(rows: Row[]) {
      const { data, error } = await sb.rpc('push_records', { p_rows: rows });
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    },
    async pull(since: string | null, limit: number) {
      let q = sb.from('records')
        .select('kind,id,data,updated_at,deleted,server_at')
        .order('server_at').order('kind').order('id')
        .limit(limit);
      if (since) q = q.gte('server_at', since);
      const { data, error } = await q;
      if (error) throw error;
      return (data || []) as Row[];
    },
  };
}
