// The daily Supabase check-in (api/keepalive.js): counts the RLS refusal as
// success (it proves the database answered), reports real failures, never
// sends anything but the public key.
//
//   node src/app/keepalive.test.mjs
import assert from 'node:assert/strict';
import handler from '../../api/keepalive.js';

function mkRes() {
  const r = { statusCode: 0, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const call = async (method = 'GET') => { const res = mkRes(); await handler({ method, headers: {} }, res); return res; };
const realFetch = globalThis.fetch;
const reply = (status, body) => async (url, init) => {
  reply.last = { url, init };
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
};

// Not configured: does nothing, does not fail the cron.
delete process.env.VITE_SUPABASE_URL; delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
let r = await call();
assert.equal(r.statusCode, 200); assert.equal(r.body.ok, false);

process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';

assert.equal((await call('POST')).statusCode, 405, 'GET only');

// The expected answer: RLS refuses the signed-out read. That is success.
globalThis.fetch = reply(401, { code: '42501', message: 'permission denied for table records' });
r = await call();
assert.deepEqual([r.statusCode, r.body.ok], [200, true], 'RLS refusal means the database answered');
assert.equal(reply.last.url, 'https://example.supabase.co/rest/v1/records?select=id&limit=1');
assert.deepEqual(Object.keys(reply.last.init.headers), ['apikey'], 'only the public key is sent');
assert.equal(reply.last.init.method, undefined, 'a read, never a write');

// Real problems are reported (Vercel shows the failed cron run).
globalThis.fetch = reply(404, { code: 'PGRST205', message: 'Could not find the table' });
r = await call();
assert.deepEqual([r.statusCode, r.body.ok], [502, false], 'missing table is a failure');
globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
r = await call();
assert.deepEqual([r.statusCode, r.body.ok], [502, false], 'unreachable is a failure');

globalThis.fetch = realFetch;
console.log('✓ keepalive checks pass (RLS refusal counts as alive, failures reported, public key only, read-only)');
