// The upgrade every existing phone goes through on first open after an update.
// Data shaped like a phone that has run every version since February 2026.
//   node src/app/persistence.test.mjs
import assert from 'node:assert/strict';
import { readStored, upgradeStoredData, repairProfile, pinLockMs } from './persistence.ts';
import { billCut } from './ledger.ts';

const vendors = [
  { id: 'v1772326599107', name: 'RELAX', cutPercent: 10, color: '#C45C4A' },
  { id: 'v1772583171929', name: 'F & F DECOR', cutPercent: 12.5, color: '#D97757', notes: 'pays monthly' },
];
const legacyBills = [
  // earliest build: number only in notes
  { id: 'b1772326700000', vendorId: 'v1772326599107', customerName: 'Ramesh', amount: 48375, date: '2026-02-26', notes: 'Bill #5159', confidence: 'high' },
  // later build: dedicated billNumber, issuer in notes
  { id: 'b1772583200000', vendorId: 'v1772583171929', customerName: 'Suresh', amount: 12999, date: '2026-03-01', billNumber: '0042', notes: 'Issuer: F & F DECOR', confidence: 'medium' },
  // saved before the Sept date fix: raw non-ISO date straight from the AI
  { id: 'b1772600000000', vendorId: 'v1772326599107', customerName: 'Old', amount: 5005, date: '05/09/2026', confidence: 'low' },
  // vendor since deleted: there is no rate left to recover
  { id: 'b1772700000000', vendorId: 'v_deleted', customerName: 'Orphan', amount: 7000, date: '2026-04-10', confidence: 'high' },
  // missing name (would crash search) and an unknown extra field from Drive
  { id: 'b1772800000000', vendorId: 'v1772583171929', amount: 333, date: '2026-05-05', confidence: 'high', _savedAt: '2026-05-05T10:00:00Z' },
];
const saved = {
  user: { name: 'Papa', email: '', businessName: 'Decor Co' },
  vendors, bills: legacyBills, monthlyTarget: 120000, selectedMonth: '2026-03', theme: 'light',
  claudeApiKey: '', driveClientId: '',
  driveStatus: { connected: false, userEmail: '', lastSync: null, rootFolderId: null, billsFolderId: null },
};
const before = JSON.parse(JSON.stringify(saved));       // exactly what is on the phone now
const oldCut = (b) => {                                  // how the previous release computed it
  const v = vendors.find(x => x.id === b.vendorId);
  return v ? Math.round(b.amount * v.cutPercent / 100) : 0;
};

const { vendors: V, bills: B } = upgradeStoredData(JSON.parse(JSON.stringify(saved)));

// Rule 1: nothing dropped, nothing overwritten.
assert.equal(B.length, legacyBills.length, 'no bill dropped');
assert.deepEqual(V, before.vendors, 'vendors untouched');
B.forEach((b, i) => {
  const orig = before.bills[i];
  assert.equal(b.id, orig.id, 'order and ids preserved');
  for (const [k, v] of Object.entries(orig)) assert.deepEqual(b[k], v, `${orig.id}.${k} unchanged`);
  const added = Object.keys(b).filter(k => !(k in orig));
  assert.ok(added.every(k => ['cutPercent', 'vendorName', 'customerName'].includes(k)),
    `${orig.id}: only snapshot/repair fields added, got ${added}`);
});
assert.equal(B[2].date, '05/09/2026', 'a malformed old date is preserved as-is, not silently re-interpreted');
assert.equal(B[4]._savedAt, '2026-05-05T10:00:00Z', 'unknown fields survive');
assert.equal(B[4].customerName, '', 'missing name repaired so search cannot crash');

// Rule 2: every per-bill commission is identical to the previous release.
B.forEach((b, i) => assert.equal(billCut(b, V), oldCut(before.bills[i]), `${b.id} commission unchanged`));
assert.equal(B[0].cutPercent, 10);
assert.equal(B[1].cutPercent, 12.5);
assert.equal(B[1].vendorName, 'F & F DECOR');
assert.equal(B[3].cutPercent, undefined, 'deleted vendor: no rate invented');
assert.equal(billCut(B[3], V), 0, 'and it stays at what the old release showed (0)');

// After the snapshot, a vendor rate change no longer touches these bills.
const raised = V.map(v => ({ ...v, cutPercent: v.cutPercent + 5 }));
B.slice(0, 3).forEach((b, i) => assert.equal(billCut(b, raised), oldCut(before.bills[i]), 'history frozen'));

// Idempotent and JSON-stable: a second open changes nothing.
const again = upgradeStoredData(JSON.parse(JSON.stringify({ ...saved, vendors: V, bills: B })));
assert.deepEqual(again.bills, JSON.parse(JSON.stringify(B)));

// ── reading storage ──────────────────────────────────────────────────────────
const mem = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)) };
};
const s1 = mem({ billerpro_state: JSON.stringify(saved) });
assert.deepEqual(readStored(s1, 'billerpro_state'), saved);
assert.equal(s1.m.size, 1, 'a normal read writes nothing');

const s2 = mem();
assert.equal(readStored(s2, 'billerpro_state'), null);
assert.equal(s2.m.size, 0, 'nothing stored: nothing written');

const corrupt = '{"bills":[{"id":"b1","amount":480'; // truncated mid-write
const s3 = mem({ billerpro_state: corrupt });
assert.equal(readStored(s3, 'billerpro_state', 1234), null);
assert.equal(s3.m.get('billerpro_state_unreadable_1234'), corrupt, 'an unreadable store is copied aside before anything overwrites it');
assert.equal(s3.m.get('billerpro_state'), corrupt, 'and the original is not touched by the read');

for (const junk of ['null', '[]', '5', '"x"']) assert.equal(readStored(mem({ k: junk }), 'k'), null, `non-object ${junk}`);
const throwing = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('x'); } };
assert.equal(readStored(throwing, 'k'), null, 'blocked storage does not crash startup');

// ── profile clobbered by every PIN login ─────────────────────────────────────
assert.deepEqual(repairProfile({ name: 'user', email: '', businessName: 'pin' }, 'Papa'),
  { name: 'Papa', email: '', businessName: '' }, 'the login garbage is repaired from the setup name');
assert.deepEqual(repairProfile({ name: 'Papa', email: '', businessName: 'Decor Co' }, 'X'),
  { name: 'Papa', email: '', businessName: 'Decor Co' }, 'a real profile is never touched');
assert.deepEqual(repairProfile({ name: 'user', businessName: 'Real Biz' }, 'Papa').name, 'user',
  'only the exact garbage pair is repaired');
assert.deepEqual(repairProfile(undefined, ''), { name: '', email: '', businessName: '' });

// ── PIN backoff ──────────────────────────────────────────────────────────────
assert.deepEqual([0, 1, 4].map(pinLockMs), [0, 0, 0], 'five free tries');
assert.equal(pinLockMs(5), 30_000);
assert.equal(pinLockMs(6), 60_000);
assert.equal(pinLockMs(9), 480_000);
assert.equal(pinLockMs(50), 900_000, 'capped at 15 minutes — the owner is never locked out for long');

console.log('✓ upgrade checks pass (nothing dropped or overwritten, every commission unchanged, history frozen, corrupt store preserved)');
