// Cloud sync, end to end against the real SQL (supabase/schema.sql running in
// PGlite), with simulated phones. The questions that matter for a live app:
//   - Does signing in on a phone full of bills ever lose or change one? (No.)
//   - Does a new phone get everything? Do edits and deletes travel both ways?
//   - When two phones change the same bill, does the newest change win on both?
//   - Can a bad row from the server damage local data? (No — it is skipped.)
//
//   node src/app/cloudSync.test.mjs
import assert from 'node:assert/strict';
import { freshDb, addUser, pgBackend } from '../../supabase/testDb.mjs';
import { emptyBook, link, observe, syncOnce, readBook, fp, PAGE } from './cloudSync.ts';

const DAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const THIRD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const db = await freshDb();
await addUser(db, DAD);
await addUser(db, OTHER);
await addUser(db, THIRD);

// One clock shared by all phones, a second per tick, so "later" is unambiguous.
let tick = Date.parse('2026-12-05T10:00:00.000Z');
const now = () => new Date(tick += 1000).toISOString();

function phone(data, userId = DAD, skewMs = 0) {
  let s = { data: structuredClone(data), book: link(emptyBook(), userId, 'dad@example.com') };
  const io = { read: () => s, update: fn => { s = fn(s.data, s.book); }, now: () => new Date(Date.parse(now()) + skewMs).toISOString() };
  return {
    get data() { return s.data; },
    get book() { return s.book; },
    edit(fn) { s = { ...s, data: fn(s.data) }; },
    sync: (backend = pgBackend(db, s.book.userId)) => syncOnce(io, backend),
    relink(uid) { s = { ...s, book: link(s.book, uid, '') }; },
  };
}

const V1 = { id: 'v1', name: 'RELAX', cutPercent: 10, color: '#D97757' };
const V2 = { id: 'v_2', name: 'F & F DECOR', cutPercent: 8, color: '#5C9A6F', notes: 'pays monthly' };
const bill = (id, amount, extra = {}) =>
  ({ id, vendorId: 'v1', customerName: 'Sharma', amount, date: '2026-11-20', confidence: 'high', cutPercent: 10, vendorName: 'RELAX', ...extra });

// Shaped like dad's phone: one bill from before timestamps existed, a legacy
// "DD/MM/YYYY" date, a bill of a vendor he has since deleted, unicode.
const dadsData = {
  bills: [
    bill('1709123456789', 48000),                                                  // legacy id, no timestamps
    bill('b_1', 12500, { createdAt: '2026-11-01T09:00:00.000Z', billNumber: '5159' }),
    bill('b_2', 7300, { date: '05/09/2026', notes: 'मकान नं 4' }),
    bill('b_3', 2000, { vendorId: 'v_gone', vendorName: 'Old Vendor', cutPercent: 5, updatedAt: '2026-11-15T09:00:00.000Z' }),
  ],
  vendors: [V1, V2],
  user: { name: 'Ramesh', email: '', businessName: 'Ramesh Agencies' },
  monthlyTarget: 50000,
};
const sameRecords = (a, b) => {
  const byId = arr => [...arr].sort((x, y) => (x.id < y.id ? -1 : 1));
  assert.deepEqual(byId(a.bills), byId(b.bills));
  assert.deepEqual(byId(a.vendors), byId(b.vendors));
  assert.deepEqual({ ...a.user }, { ...b.user });
  assert.equal(a.monthlyTarget, b.monthlyTarget);
};

// ── 1. First sign-in on dad's phone: uploads, changes nothing ────────────────
const dad = phone(dadsData);
let r = await dad.sync();
assert.deepEqual(dad.data, dadsData, 'first sync must not change a single local field');
assert.equal(r.pushed, 4 + 2 + 1, 'every bill, vendor and the profile uploaded');
assert.deepEqual(dad.book.pending, {}, 'nothing left to send');
r = await dad.sync();
assert.equal(r.pushed, 0, 'a second sync sends nothing');
assert.deepEqual(dad.data, dadsData, 'and still changes nothing');

// ── 2. New phone: set up with a placeholder profile, then signs in ──────────
const fresh = phone({ bills: [], vendors: [], user: { name: 'Ramesh', email: '', businessName: "Ramesh's Business" }, monthlyTarget: 0 });
await fresh.sync();
sameRecords(fresh.data, dadsData);
assert.equal(fresh.data.user.businessName, 'Ramesh Agencies', 'the account\'s profile beats a fresh placeholder');
assert.equal(fresh.data.bills.find(b => b.id === 'b_2').date, '05/09/2026', 'legacy date kept as stored');
assert.equal(fresh.data.bills.find(b => b.id === 'b_3').vendorName, 'Old Vendor', 'deleted vendor\'s bill keeps its snapshot');
assert.equal((await fresh.sync()).pushed, 0, 'pulling does not trigger a push back');

// ── 3. Edits, adds and deletes travel both ways ─────────────────────────────
fresh.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_1' ? { ...b, amount: 13000, updatedAt: '2026-12-05T11:00:00.000Z' } : b)) }));
fresh.edit(d => ({ ...d, bills: [bill('b_new', 999, { createdAt: '2026-12-05T11:00:00.000Z' }), ...d.bills] }));
await fresh.sync();
await dad.sync();
assert.equal(dad.data.bills.find(b => b.id === 'b_1').amount, 13000, 'edit arrived');
assert.equal(dad.data.bills[0].id, 'b_new', 'new bill arrived, listed first');

dad.edit(d => ({ ...d, bills: d.bills.filter(b => b.id !== 'b_new'), vendors: d.vendors.map(v => (v.id === 'v1' ? { ...v, name: 'RELAX HOME' } : v)) }));
dad.edit(d => ({ ...d, user: { ...d.user, businessName: 'Ramesh & Sons' }, monthlyTarget: 60000 }));
await dad.sync();
await fresh.sync();
assert.equal(fresh.data.bills.some(b => b.id === 'b_new'), false, 'delete arrived');
assert.equal(fresh.data.vendors.find(v => v.id === 'v1').name, 'RELAX HOME', 'vendor rename arrived');
assert.equal(fresh.data.user.businessName, 'Ramesh & Sons');
assert.equal(fresh.data.monthlyTarget, 60000);
sameRecords(fresh.data, dad.data);

// ── 4. Same bill changed on both phones while apart: newest wins, both agree ─
dad.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_2' ? { ...b, amount: 7400 } : b)) }));
dad.edit(d => d); // (observe happens inside sync; stamp order is set by when each phone notices)
await syncOnceObserveOnly(dad);
fresh.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_2' ? { ...b, amount: 7500 } : b)) }));
await syncOnceObserveOnly(fresh);
// fresh's change is newer; dad pushes first anyway.
await dad.sync();
await fresh.sync();
await dad.sync();
assert.equal(dad.data.bills.find(b => b.id === 'b_2').amount, 7500, 'newer change wins on the phone that pushed first');
assert.equal(fresh.data.bills.find(b => b.id === 'b_2').amount, 7500);

// Reverse order: the older change pushes second and is refused, then replaced.
fresh.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_2' ? { ...b, amount: 1 } : b)) }));
await syncOnceObserveOnly(fresh);
dad.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_2' ? { ...b, amount: 7600 } : b)) }));
await syncOnceObserveOnly(dad);
await dad.sync();
await fresh.sync();
assert.equal(fresh.data.bills.find(b => b.id === 'b_2').amount, 7600, 'older change refused and replaced by the newer');
await dad.sync();
sameRecords(fresh.data, dad.data);

// ── 5. Delete on one phone vs. later edit on the other: the edit survives ───
dad.edit(d => ({ ...d, bills: d.bills.filter(b => b.id !== 'b_3') }));
await syncOnceObserveOnly(dad);
fresh.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_3' ? { ...b, customerName: 'Verma' } : b)) }));
await syncOnceObserveOnly(fresh);
await dad.sync();
await fresh.sync();
await dad.sync();
assert.equal(dad.data.bills.find(b => b.id === 'b_3')?.customerName, 'Verma', 'later edit brings the bill back on the deleting phone');
sameRecords(fresh.data, dad.data);

// And an edit older than the delete loses: the bill goes on both.
fresh.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_3' ? { ...b, customerName: 'Old edit' } : b)) }));
await syncOnceObserveOnly(fresh);
dad.edit(d => ({ ...d, bills: d.bills.filter(b => b.id !== 'b_3') }));
await syncOnceObserveOnly(dad);
await dad.sync();
await fresh.sync();
assert.equal(fresh.data.bills.some(b => b.id === 'b_3'), false, 'newer delete wins');
sameRecords(fresh.data, dad.data);

// ── 5b. A phone whose clock is 10 minutes slow still wins with a later edit ─
const slow = phone({ bills: [], vendors: [], user: { name: '', email: '', businessName: '' }, monthlyTarget: 0 }, DAD, -600_000);
await slow.sync();
dad.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_1' ? { ...b, notes: 'from dad' } : b)) }));
await dad.sync();
await slow.sync();
assert.equal(slow.data.bills.find(b => b.id === 'b_1').notes, 'from dad');
slow.edit(d => ({ ...d, bills: d.bills.map(b => (b.id === 'b_1' ? { ...b, notes: 'fixed on slow phone' } : b)) }));
await slow.sync();
await dad.sync();
assert.equal(dad.data.bills.find(b => b.id === 'b_1').notes, 'fixed on slow phone', 'an edit made after syncing is never lost to a slow clock');
sameRecords(slow.data, dad.data);

// ── 6. Both phones add bills while apart: both kept ─────────────────────────
dad.edit(d => ({ ...d, bills: [bill('b_dad', 100, { createdAt: now() }), ...d.bills] }));
fresh.edit(d => ({ ...d, bills: [bill('b_fresh', 200, { createdAt: now() }), ...d.bills] }));
await dad.sync(); await fresh.sync(); await dad.sync();
for (const p of [dad, fresh]) assert.ok(['b_dad', 'b_fresh'].every(id => p.data.bills.some(b => b.id === id)));
sameRecords(fresh.data, dad.data);

// ── 7. Undo, and add-then-delete before syncing ─────────────────────────────
const before = dad.data;
const undone = dad.data.bills.find(b => b.id === 'b_dad');
dad.edit(d => ({ ...d, bills: d.bills.filter(b => b.id !== 'b_dad') }));
await syncOnceObserveOnly(dad);
dad.edit(d => ({ ...d, bills: [undone, ...d.bills] }));   // Undo
assert.equal((await dad.sync()).pushed, 0, 'delete + undo sends nothing');
dad.edit(d => ({ ...d, bills: [bill('b_tmp', 5, { createdAt: now() }), ...d.bills] }));
await syncOnceObserveOnly(dad);
dad.edit(d => ({ ...d, bills: d.bills.filter(b => b.id !== 'b_tmp') }));
assert.equal((await dad.sync()).pushed, 0, 'added and removed before sync: nothing sent');
sameRecords(dad.data, before);

// ── 8. A stale backup restored on a new phone cannot undo newer edits ───────
// The restored copy of b_1 (amount 12500, created 1 Nov) is older than the
// account's 13000 edit; the account wins. A bill only in the backup is added.
const restored = phone({ bills: [bill('b_1', 12500, { createdAt: '2026-11-01T09:00:00.000Z' }), bill('b_only_backup', 4321)],
  vendors: [V1], user: { name: '', email: '', businessName: '' }, monthlyTarget: 0 });
await restored.sync();
assert.equal(restored.data.bills.find(b => b.id === 'b_1').amount, 13000, 'newer account copy wins over a stale backup');
assert.ok(restored.data.bills.some(b => b.id === 'b_only_backup'), 'backup-only bill kept and uploaded');
await dad.sync();
assert.ok(dad.data.bills.some(b => b.id === 'b_only_backup'), '…and reaches the other phone');
assert.equal(dad.data.bills.find(b => b.id === 'b_1').amount, 13000);

// ── 9. Bad rows from the server are skipped, never applied ──────────────────
const snapshot = structuredClone(dad.data);
const evil = {
  async push(rows) { return pgBackend(db, DAD).push(rows); },
  async pull() {
    return [
      { kind: 'bill', id: 'b_1', data: { amount: 'lots' }, updated_at: '2099-01-01T00:00:00Z', server_at: '2099-01-01T00:00:00Z' }, // no vendorId
      { kind: 'bill', id: 'b_2', data: null, updated_at: '2099-01-01T00:00:00Z', server_at: '2099-01-01T00:00:00Z' },
      { kind: 'vendor', id: 'v1', data: { name: '', cutPercent: 900 }, updated_at: '2099-01-01T00:00:00Z', server_at: '2099-01-01T00:00:00Z' },
      { kind: 'admin', id: 'x', data: {}, updated_at: '2099-01-01T00:00:00Z', server_at: '2099-01-01T00:00:00Z' },
      { kind: 'profile', id: 'main', deleted: true, data: {}, updated_at: '2099-01-01T00:00:00Z', server_at: '2099-01-01T00:00:00Z' },
    ];
  },
};
await dad.sync(evil);
assert.deepEqual(dad.data, snapshot, 'unreadable rows change nothing on the phone');

// ── 10. Paging: more rows than one page, all arrive ─────────────────────────
const many = Array.from({ length: PAGE + 203 }, (_, i) => bill(`m_${i}`, i + 1, { createdAt: '2026-10-01T00:00:00.000Z' }));
const big = phone({ ...dadsData, bills: many }, OTHER);
r = await big.sync();
assert.equal(r.pushed, many.length + 2 + 1, 'pushed in batches');
const big2 = phone({ bills: [], vendors: [], user: { name: '', email: '', businessName: '' }, monthlyTarget: 0 }, OTHER);
r = await big2.sync();
assert.equal(big2.data.bills.length, many.length, 'every bill pulled across pages');
assert.equal(new Set(big2.data.bills.map(b => b.id)).size, many.length, 'no duplicates');
assert.equal(dad.data.bills.some(b => b.id.startsWith('m_')), false, 'another account\'s bills never reach dad');

// ── 11. Oversized record stays local and does not block the rest ────────────
const huge = phone({ ...dadsData, bills: [bill('b_huge', 1, { notes: 'x'.repeat(95_000) }), bill('b_ok', 2)] }, OTHER);
r = await huge.sync();
assert.equal(r.tooBig, 1);
assert.ok(huge.data.bills.some(b => b.id === 'b_huge'), 'still on the phone');
big2.edit(d => d); await big2.sync();
assert.ok(big2.data.bills.some(b => b.id === 'b_ok') && !big2.data.bills.some(b => b.id === 'b_huge'));

// ── 11b. Same vendor typed on a new phone before signing in: merged ───────
// (Found in a real test: the new phone ended up with "F&F Decor 8%" twice.)
const empty = { bills: [], vendors: [], user: { name: '', email: '', businessName: '' }, monthlyTarget: 0 };
const ffOld = { id: 'v_ff', name: 'F & F DECOR', cutPercent: 8, color: '#5C9A6F' };
const oldPh = phone({ ...empty, vendors: [ffOld], bills: [bill('b_old', 380, { vendorId: 'v_ff', vendorName: 'F & F DECOR', cutPercent: 8 })] }, THIRD);
await oldPh.sync();
const newPh = phone({ ...empty,
  vendors: [{ id: 'v_dup', name: 'F&F Decor', cutPercent: 8, color: '#D97757' },
            { id: 'v_ff12', name: 'F & F DECOR', cutPercent: 12, color: '#D97757' }],
  bills: [bill('b_new', 1000, { vendorId: 'v_dup', vendorName: 'F&F Decor', cutPercent: 8, createdAt: now() })] }, THIRD);
await newPh.sync();
assert.deepEqual(newPh.data.vendors.map(v => v.id).sort(), ['v_ff', 'v_ff12'], 'same name + rate merged into the account\'s vendor; different rate kept');
assert.equal(newPh.data.bills.find(b => b.id === 'b_new').vendorId, 'v_ff', 'its bill moved to the surviving vendor');
assert.equal(newPh.data.bills.find(b => b.id === 'b_new').cutPercent, 8, 'and keeps the rate it was saved with');
assert.ok(newPh.data.bills.some(b => b.id === 'b_old'), 'and the account\'s bills arrived');
const serverVendors = async uid => (await pgBackend(db, uid).pull(null, 100)).filter(r => r.kind === 'vendor' && !r.deleted).map(r => r.id).sort();
assert.deepEqual(await serverVendors(THIRD), ['v_ff', 'v_ff12'], 'the duplicate never reached the server');
await oldPh.sync();
sameRecords(oldPh.data, newPh.data);

// Both phones add the same vendor while apart: one survives on both.
oldPh.edit(d => ({ ...d, vendors: [...d.vendors, { id: 'v_g1', name: 'Ganesh Traders', cutPercent: 5, color: '#000' }],
  bills: [bill('b_g1', 50, { vendorId: 'v_g1', cutPercent: 5, createdAt: now() }), ...d.bills] }));
newPh.edit(d => ({ ...d, vendors: [...d.vendors, { id: 'v_g2', name: 'GANESH TRADERS', cutPercent: 5, color: '#000' }],
  bills: [bill('b_g2', 60, { vendorId: 'v_g2', cutPercent: 5, createdAt: now() }), ...d.bills] }));
await oldPh.sync(); await newPh.sync(); await oldPh.sync();
for (const p of [oldPh, newPh]) {
  assert.equal(p.data.vendors.filter(v => /ganesh/i.test(v.name)).length, 1, 'one Ganesh Traders on each phone');
  assert.ok(p.data.bills.filter(b => ['b_g1', 'b_g2'].includes(b.id)).every(b => b.vendorId === 'v_g1'), 'both bills under it');
}
sameRecords(oldPh.data, newPh.data);

// Duplicates that both reached the server earlier (as in that real test)
// are cleaned up too: smaller id kept, bills moved, the other deleted.
await pgBackend(db, THIRD).push([
  { kind: 'vendor', id: 'v_z9', data: { id: 'v_z9', name: 'Om Sales', cutPercent: 4, color: '#000' }, updated_at: now() },
  { kind: 'vendor', id: 'v_a1', data: { id: 'v_a1', name: 'OM SALES', cutPercent: 4, color: '#000' }, updated_at: now() },
  { kind: 'bill', id: 'b_om', data: bill('b_om', 70, { vendorId: 'v_z9', cutPercent: 4 }), updated_at: now() },
]);
await newPh.sync(); await oldPh.sync();
for (const p of [oldPh, newPh]) {
  assert.deepEqual(p.data.vendors.filter(v => /om sales/i.test(v.name)).map(v => v.id), ['v_a1']);
  assert.equal(p.data.bills.find(b => b.id === 'b_om').vendorId, 'v_a1');
}
assert.ok(!(await serverVendors(THIRD)).includes('v_z9'), 'server copy of the duplicate deleted');
sameRecords(oldPh.data, newPh.data);

// Hindi-only names must not all collapse into one group.
const hindi = phone({ ...empty, vendors: [{ id: 'h1', name: 'गणेश', cutPercent: 5, color: '#000' }, { id: 'h2', name: 'महेश', cutPercent: 5, color: '#000' }] }, THIRD);
await hindi.sync();
assert.ok(['h1', 'h2'].every(id => hindi.data.vendors.some(v => v.id === id)), 'different non-Latin names stay separate');

// ── 12. Bookkeeping survives storage and rejects garbage ────────────────────
assert.deepEqual(readBook(JSON.parse(JSON.stringify(dad.book))), dad.book);
assert.deepEqual(readBook({ userId: 5 }), emptyBook());
assert.deepEqual(readBook(null), emptyBook());
assert.equal(link(dad.book, DAD, 'x').known, dad.book.known, 'same account: bookkeeping kept');
assert.deepEqual(link(dad.book, OTHER, 'x').known, {}, 'other account: starts over');
assert.equal(fp({ a: 1, b: [1, { c: 2 }] }), fp({ b: [1, { c: 2 }], a: 1, z: undefined }), 'fingerprint ignores key order');
const unlinked = emptyBook();
assert.equal(observe(dad.data, unlinked, now()), unlinked, 'not linked: nothing tracked');

await db.close();
console.log('✓ cloud sync checks pass (first sign-in changes nothing, new phone gets everything, newest change wins on both phones, bad rows ignored, paging)');

// Notice local changes now (stamping them with this moment) without syncing,
// to stage "who changed first" while phones are offline.
async function syncOnceObserveOnly(p) {
  const offline = { push: async () => { throw new Error('offline'); }, pull: async () => { throw new Error('offline'); } };
  await p.sync(offline).catch(() => {});
}
