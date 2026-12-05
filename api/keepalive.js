// Daily check-in so the free Supabase project is never paused for
// inactivity (it pauses after 7 days without requests). Called once a day by
// the Vercel cron in vercel.json; harmless if anyone else calls it.
//
// It asks the database for one row as a signed-out visitor. Row Level
// Security refuses that by design (code 42501), and the refusal is produced
// by Postgres itself, so the request reaches the database and counts as
// activity. Nothing is read or written. Uses only the public key.
// ponytail: if Supabase ever stops counting refused requests as activity,
// add `create function public.ping() returns int language sql as 'select 1'`
// (granted to anon) and call /rest/v1/rpc/ping instead.

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ ok: false });
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return res.status(200).json({ ok: false, skipped: 'cloud sync not configured' });

  try {
    const r = await fetch(`${url}/rest/v1/records?select=id&limit=1`, {
      headers: { apikey: key },
      signal: AbortSignal.timeout(10000),
    });
    const body = await r.json().catch(() => ({}));
    const reachedDatabase = r.ok || body?.code === '42501';
    if (!reachedDatabase) console.error('keepalive: unexpected Supabase reply', r.status, body?.code);
    return res.status(reachedDatabase ? 200 : 502).json({ ok: reachedDatabase, status: r.status });
  } catch (err) {
    console.error('keepalive: Supabase unreachable', err?.name);
    return res.status(502).json({ ok: false, status: 0 });
  }
}
