// A real Postgres (PGlite, Postgres compiled to WASM) with just enough of
// Supabase stubbed in — the `anon`/`authenticated` roles, auth.users,
// auth.uid() reading the JWT claims, and Supabase's default grants — to run
// supabase/schema.sql unchanged and test it as different signed-in users.
// Test-only: nothing in the app imports this.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

export async function freshDb() {
  const db = await PGlite.create();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key);
    -- Supabase's own definition.
    create function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
    $$;
    grant usage on schema public, auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    -- Supabase grants everything on new public tables/functions to both roles;
    -- the schema has to take that away itself, so the test starts from there.
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
  `);
  await db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  return db;
}

export async function addUser(db, id) {
  await db.query('insert into auth.users (id) values ($1)', [id]);
}

// Run fn(tx) as a signed-in user (or as a signed-out visitor when userId is
// null), the way PostgREST does: switch role, set the JWT claims.
export async function as(db, userId, fn) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${userId ? 'authenticated' : 'anon'}`);
    await tx.query(`select set_config('request.jwt.claims', $1, true)`,
      [userId ? JSON.stringify({ sub: userId, role: 'authenticated' }) : '']);
    return fn(tx);
  });
}

// The two calls the app makes, over the real SQL. Timestamps come back as
// ISO strings, the same shape PostgREST returns.
export function pgBackend(db, userId) {
  return {
    async push(rows) {
      return as(db, userId, async (tx) =>
        (await tx.query('select public.push_records($1::jsonb) as r', [JSON.stringify(rows)])).rows[0].r);
    },
    async pull(since, limit) {
      return as(db, userId, async (tx) => (await tx.query(
        `select kind, id, data, deleted,
                to_json(updated_at) #>> '{}' as updated_at,
                to_json(server_at)  #>> '{}' as server_at
           from public.records
          where ($1::timestamptz is null or server_at >= $1::timestamptz)
          order by server_at, kind, id
          limit $2`, [since, limit])).rows);
    },
  };
}
