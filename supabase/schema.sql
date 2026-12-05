-- ─────────────────────────────────────────────────────────────────────────────
-- BillerPRO cloud sync — run once in Supabase → SQL Editor → New query → Run.
-- Safe to run again: everything is "if not exists" / "or replace".
--
-- One table holds every synced record (bills, vendors, profile) as JSON, keyed
-- by the signed-in user. Row Level Security makes it impossible for one
-- account to read, change or delete another account's rows — that rule lives
-- in the database, so it holds even if the app had a bug.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.records (
  user_id    uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  kind       text        not null check (kind in ('bill', 'vendor', 'profile')),
  id         text        not null check (char_length(id) between 1 and 80),
  data       jsonb       not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) < 100000),
  updated_at timestamptz not null,               -- when the user made the change; newest wins
  deleted    boolean     not null default false, -- a delete marker, so deletes reach other phones
  server_at  timestamptz not null default clock_timestamp(), -- when the server stored it; the sync cursor
  primary key (user_id, kind, id)
);

create index if not exists records_user_server_at on public.records (user_id, server_at);

-- server_at always comes from the server's clock, whatever a client sends,
-- so a phone with a wrong clock cannot make others miss its changes.
create or replace function public.records_touch_server_at() returns trigger
language plpgsql as $$
begin
  new.server_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists records_touch on public.records;
create trigger records_touch before insert or update on public.records
  for each row execute function public.records_touch_server_at();

-- ── Row Level Security ───────────────────────────────────────────────────────
alter table public.records enable row level security;

drop policy if exists records_own_rows on public.records;
create policy records_own_rows on public.records
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Signed-out visitors get nothing at all, not even an empty policy check.
revoke all on public.records from anon;
grant select, insert, update, delete on public.records to authenticated;

-- ── Sync: push a batch, newest change wins ───────────────────────────────────
-- A plain upsert would let an older copy from a phone that was offline
-- overwrite a newer edit. This only replaces a row when the incoming change
-- is newer than the stored one (a tie keeps what is there, so two phones
-- signing in with undated records cannot overwrite each other), and hands back the stored version of
-- every row it refused, so the phone can take the newer copy straight away.
-- A delete keeps the last data on the server (a recycle bin, recoverable by
-- SQL); only the marker changes. Runs with the caller's rights (security
-- invoker), so Row Level Security still applies to every row.
create or replace function public.push_records(p_rows jsonb) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  uid uuid := auth.uid();
  refused jsonb;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception 'push_records expects an array of at most 500 rows' using errcode = '22023';
  end if;

  with incoming as (
    select r->>'kind' as kind,
           r->>'id' as id,
           coalesce(r->'data', '{}'::jsonb) as data,
           (r->>'updated_at')::timestamptz as updated_at,
           coalesce((r->>'deleted')::boolean, false) as deleted
    from jsonb_array_elements(p_rows) as r
  ), written as (
    insert into public.records as t (user_id, kind, id, data, updated_at, deleted)
    select uid, kind, id, data, updated_at, deleted from incoming
    on conflict (user_id, kind, id) do update
      set data = case when excluded.deleted then t.data else excluded.data end,
          updated_at = excluded.updated_at,
          deleted = excluded.deleted
      where excluded.updated_at > t.updated_at
    returning t.kind, t.id
  )
  -- This scan sees the table as it was before the insert; for refused rows
  -- that is also how it is now.
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', t.kind, 'id', t.id, 'data', t.data, 'updated_at', t.updated_at,
           'deleted', t.deleted, 'server_at', t.server_at)), '[]'::jsonb)
    into refused
  from public.records t
  join incoming i on i.kind = t.kind and i.id = t.id
  where t.user_id = uid
    and not exists (select 1 from written w where w.kind = i.kind and w.id = i.id);

  return refused;
end $$;

revoke all on function public.push_records(jsonb) from public, anon;
grant execute on function public.push_records(jsonb) to authenticated;
