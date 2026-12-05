// supabase/schema.sql against a real Postgres: one account can never see or
// touch another's rows, signed-out visitors get nothing, and an older copy
// can never overwrite a newer one.
//
//   node supabase/schema.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, addUser, as, pgBackend } from './testDb.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const db = await freshDb();
await addUser(db, A);
await addUser(db, B);

// Running the schema a second time must not fail (setup docs say it is safe).
await db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

const row = (id, updated_at, data = {}, extra = {}) => ({ kind: 'bill', id, data: { id, ...data }, updated_at, ...extra });
const a = pgBackend(db, A);
const b = pgBackend(db, B);

// ── LWW push ────────────────────────────────────────────────────────────────
assert.deepEqual(await a.push([row('b1', '2026-12-01T10:00:00.000Z', { amount: 100 })]), [], 'new row accepted');
let refused = await a.push([row('b1', '2026-12-01T09:00:00.000Z', { amount: 1 })]);
assert.equal(refused.length, 1, 'older copy refused');
assert.equal(refused[0].data.amount, 100, 'refusal hands back the stored (newer) copy');
assert.equal(refused[0].id, 'b1');
refused = await a.push([row('b1', '2026-12-01T10:00:00.000Z', { amount: 150 })]);
assert.equal(refused[0]?.data.amount, 100, 'same stamp refused: a tie keeps what the server has');
assert.deepEqual(await a.push([row('b1', '2026-12-01T11:00:00.000Z', { amount: 200 })]), [], 'newer copy accepted');
let rows = await a.pull(null, 100);
assert.equal(rows.length, 1);
assert.equal(rows[0].data.amount, 200);
assert.match(rows[0].server_at, /^\d{4}-\d{2}-\d{2}T/, 'ISO timestamps');

// Mixed batch: one accepted, one refused, one new.
refused = await a.push([
  row('b1', '2026-12-01T12:00:00.000Z', { amount: 300 }),
  row('b2', '2026-12-01T12:00:00.000Z', { amount: 5 }),
]);
assert.deepEqual(refused, []);
refused = await a.push([
  row('b1', '2026-01-01T00:00:00.000Z', { amount: -1 }),
  row('b3', '2026-12-01T12:00:00.000Z', { amount: 7 }),
]);
assert.deepEqual(refused.map(r => r.id), ['b1'], 'only the stale row comes back');

// Delete marker keeps the last data server-side (recoverable), and wins only if newer.
assert.deepEqual(await a.push([row('b2', '2026-12-02T00:00:00.000Z', {}, { deleted: true, data: {} })]), []);
rows = await a.pull(null, 100);
const b2 = rows.find(r => r.id === 'b2');
assert.equal(b2.deleted, true);
assert.equal(b2.data.amount, 5, 'tombstone keeps the last data');
refused = await a.push([row('b2', '2026-12-01T23:00:00.000Z', { amount: 6 })]);
assert.equal(refused.length, 1, 'an older edit cannot resurrect a newer delete');
assert.deepEqual(await a.push([row('b2', '2026-12-03T00:00:00.000Z', { amount: 8 })]), [], 'a newer edit can');

// server_at is the server's clock and moves forward on every write.
// PGlite's clock (WASM) can be millisecond-coarse, so two back-to-back writes
// may share a timestamp here; pause so this checks ordering, not clock
// precision. (Real Postgres is microsecond; the sync engine also re-reads
// equal timestamps and drops duplicates, so ties are harmless.)
const tick = () => new Promise(r => setTimeout(r, 15));
await tick();
const before = (await a.pull(null, 100)).find(r => r.id === 'b3').server_at;
await tick();
await a.push([row('b3', '2026-12-05T00:00:00.000Z', { amount: 9 })]);
const after = (await a.pull(null, 100)).find(r => r.id === 'b3').server_at;
assert.ok(after > before, 'server_at advances on update');
const since = await a.pull(after, 100);
assert.deepEqual(since.map(r => r.id), ['b3'], 'pull since a cursor returns only newer rows');

// A client cannot forge server_at.
await as(db, A, tx => tx.query(`update public.records set server_at = '2000-01-01' where id = 'b3'`));
const forged = (await a.pull(null, 100)).find(r => r.id === 'b3').server_at;
assert.ok(forged >= after, 'server_at cannot be set by the client');

// ── Isolation between accounts ──────────────────────────────────────────────
assert.deepEqual(await b.pull(null, 100), [], 'B sees none of A\'s rows');
assert.deepEqual(await b.push([row('b1', '2030-01-01T00:00:00.000Z', { amount: 666 })]), [], 'B\'s b1 is B\'s own row');
assert.equal((await a.pull(null, 100)).find(r => r.id === 'b1').data.amount, 300, 'A\'s b1 untouched by B');
assert.equal((await b.pull(null, 100)).length, 1);

const asB = (sql, params) => as(db, B, tx => tx.query(sql, params));
assert.equal((await asB(`update public.records set data = '{"x":1}' where user_id = $1`, [A])).affectedRows, 0, 'B cannot update A\'s rows');
assert.equal((await asB(`delete from public.records where user_id = $1`, [A])).affectedRows, 0, 'B cannot delete A\'s rows');
await assert.rejects(
  asB(`insert into public.records (user_id, kind, id, data, updated_at) values ($1, 'bill', 'evil', '{}', now())`, [A]),
  /row-level security/, 'B cannot write a row into A\'s account');
await assert.rejects(
  asB(`update public.records set user_id = $1 where user_id = $2`, [A, B]),
  /row-level security/, 'B cannot move a row into A\'s account');
assert.equal((await a.pull(null, 100)).length, 3, 'A still has exactly its own 3 rows');

// ── Signed-out visitors ─────────────────────────────────────────────────────
await assert.rejects(as(db, null, tx => tx.query('select * from public.records')), /permission denied/, 'anon cannot read');
await assert.rejects(as(db, null, tx => tx.query(`select public.push_records('[]')`)), /permission denied/, 'anon cannot push');

// ── Input limits ────────────────────────────────────────────────────────────
await assert.rejects(a.push(Array.from({ length: 501 }, (_, i) => row('x' + i, '2026-12-01T00:00:00Z'))), /at most 500/);
await assert.rejects(a.push([{ ...row('k', '2026-12-01T00:00:00Z'), kind: 'admin' }]), /check constraint/);
await assert.rejects(a.push([row('x'.repeat(81), '2026-12-01T00:00:00Z')]), /check constraint/);
await assert.rejects(as(db, A, tx => tx.query(`select public.push_records('{"not":"an array"}')`)), /at most 500/);
assert.deepEqual(await a.push(Array.from({ length: 500 }, (_, i) => row('ok' + i, '2026-12-01T00:00:00Z'))), [], '500 rows fit in one push');

// Deleting the account removes its rows.
await db.query('delete from auth.users where id = $1', [B]);
assert.equal((await db.query(`select count(*)::int as n from public.records where user_id = $1`, [B])).rows[0].n, 0);

await db.close();
console.log('✓ schema checks pass (accounts isolated, anon locked out, newest copy wins, deletes recoverable)');
