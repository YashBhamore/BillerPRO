// Backup files, using the real parser and merge from ledger.ts.
//   node src/app/backup.test.mjs
import assert from 'node:assert/strict';
import { parseBackupJSON, mergeById, mergeNewest, dateNeedsCheck, localMonthStr } from './ledger.ts';

for (const bad of ['not json', '{}', '[]', JSON.stringify({ _app: 'OtherApp', bills: [], vendors: [] }),
                   JSON.stringify({ bills: [], vendors: [] })]) {
  assert.throws(() => parseBackupJSON(bad), /backup|JSON/i, `rejects ${bad.slice(0, 30)}`);
}

const good = { id: 'b1', vendorId: 'v1', customerName: 'A', amount: 100, date: '2026-09-01', confidence: 'high' };
const file = JSON.stringify({
  _app: 'BillerPRO',
  user: { name: 'Papa', businessName: undefined },
  vendors: [{ id: 'v1', name: 'RELAX', cutPercent: 10, color: '#C45C4A' }, { id: 'vx', name: 'Bad', cutPercent: 900 }],
  bills: [good, { ...good, id: 'b2', amount: 'NaN' }, { ...good, id: 'b3', date: '2026-02-31' }, { ...good, id: 'b4', customerName: undefined }],
  monthlyTarget: 120000,
});
const parsed = parseBackupJSON(file);
assert.deepEqual(parsed.bills.map(b => b.id), ['b1', 'b4'], 'bad amounts and impossible dates dropped');
assert.equal(parsed.bills[1].customerName, '', 'missing name repaired rather than crashing search later');
assert.deepEqual(parsed.vendors.map(v => v.id), ['v1'], 'impossible commission rate dropped');
assert.equal(parsed.rejected, 3, 'the user is told how many records were skipped');
assert.equal(parsed.monthlyTarget, 120000);

// Restoring must never lose or overwrite what is already on the phone.
const current = [{ id: 'b1', amount: 999 }, { id: 'b9', amount: 5 }];
const r = mergeById(current, parsed.bills);
assert.equal(r.merged.find(b => b.id === 'b1').amount, 999, 'existing record wins');
assert.ok(r.merged.some(b => b.id === 'b9'), 'a newer bill survives restoring an older backup');
assert.deepEqual([r.added, r.skipped], [1, 1]);
assert.equal(mergeById(r.merged, parsed.bills).added, 0, 'restoring twice is a no-op');
assert.equal(mergeById([], [{ id: 'a' }, { id: 'a' }]).merged.length, 1, 'duplicates inside a file collapse');

// ── review findings: a backup must round-trip the app's own data ─────────────
const legacy = parseBackupJSON(JSON.stringify({ _app: 'BillerPRO', vendors: [],
  bills: [{ ...good, id: 'L1', date: '05/09/2026' }, { ...good, id: 'L2', date: 'N/A' }, { ...good, id: 'L3', date: '2026-02-31' }] }));
const L1 = legacy.bills.find(b => b.id === 'L1');
assert.equal(L1.date, '05/09/2026', 'a legacy date is restored exactly, not converted US-style to 9 May');
assert.equal(dateNeedsCheck(L1.date), 'ambiguous', 'so it is still flagged for the user to confirm');
assert.ok(legacy.bills.some(b => b.id === 'L2'), 'a bill the app keeps (unreadable date) is not lost on restore');
assert.ok(!legacy.bills.some(b => b.id === 'L3'), 'an impossible ISO date (a damaged file) is still rejected');

// ── review finding: edits made on another device must arrive via Drive ───────
const stamp = b => b.updatedAt || b.createdAt || '';
const local = [
  { id: 'x', amount: 4800, createdAt: '2026-11-01T00:00:00Z' },
  { id: 'y', amount: 100,  updatedAt: '2026-12-02T00:00:00Z' },
  { id: 'z', amount: 7 },
];
const fromDrive = [
  { id: 'x', amount: 48000, updatedAt: '2026-12-01T00:00:00Z' },  // edited elsewhere, later
  { id: 'y', amount: 999,   updatedAt: '2026-12-01T00:00:00Z' },  // older than this phone's edit
  { id: 'z', amount: 8 },                                          // no timestamp either side
  { id: 'n', amount: 5, createdAt: '2026-12-03T00:00:00Z' },       // only on Drive
];
const m = Object.fromEntries(mergeNewest(local, fromDrive, stamp).map(b => [b.id, b.amount]));
assert.equal(m.x, 48000, 'the newer edit from the other device wins');
assert.equal(m.y, 100, 'a newer local edit is not overwritten by an older Drive copy');
assert.equal(m.z, 7, 'no timestamps: the copy on this phone is kept');
assert.equal(m.n, 5, 'bills only on Drive are added');
assert.equal(Object.keys(m).length, 4, 'nothing on the phone is dropped');

console.log('✓ backup checks pass (rejects junk, round-trips legacy dates, merges without loss, newest Drive edit wins)');
