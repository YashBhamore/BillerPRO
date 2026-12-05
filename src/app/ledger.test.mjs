// Tests the money rules in ledger.ts — imported directly, so this is the code
// that ships, not a copy of it.
//   node src/app/ledger.test.mjs
import assert from 'node:assert/strict';
import {
  billCut, cutPercentFor, withSnapshots, vendorNameFor, sumCut,
  parseAmount, toISODate, isValidISODate, formatBillDate,
  matchVendor, findDuplicate, preCheckDuplicate, normalizeBillNo, quickExtractBillNumber,
  resolveRange, buildStatement, sanitizeImportedBill, normalizeStoredBill, newId, dateNeedsCheck,
} from './ledger.ts';

const relax = { id: 'v1', name: 'RELAX', cutPercent: 10, color: '#C45C4A' };
const ff    = { id: 'v2', name: 'F&F Decor', cutPercent: 12.5, color: '#D97757' };
const fab   = { id: 'v3', name: 'Fabric World', cutPercent: 8, color: '#5C9A6F' };
const vendors = [relax, ff, fab];
const bill = (o) => ({ id: 'b' + Math.random(), vendorId: 'v1', customerName: 'X', amount: 1000, date: '2026-09-15', confidence: 'high', ...o });

// ── commission maths ─────────────────────────────────────────────────────────
assert.equal(billCut(bill({ amount: 48000 }), vendors), 4800);
assert.equal(billCut(bill({ amount: 1005 }), vendors), 101, 'exact half rounds up, not down via float error');
assert.equal(billCut(bill({ vendorId: 'v2', amount: 20000 }), vendors), 2500, 'fractional rate');
assert.equal(billCut(bill({ vendorId: 'v2', amount: 48000.5 }), vendors), 6000);
assert.equal(billCut(bill({ amount: 0 }), vendors), 0);
assert.equal(billCut(bill({ vendorId: 'gone' }), vendors), 0, 'no vendor, no snapshot: no invented commission');

// The rate a bill was saved at is the rate it keeps.
const saved = bill({ amount: 48000, cutPercent: 10 });
const raised = [{ ...relax, cutPercent: 12 }, ff, fab];
assert.equal(billCut(saved, raised), 4800, 'raising the vendor rate must NOT re-price an existing bill');
assert.equal(billCut(bill({ amount: 48000 }), raised), 5760, 'a bill with no snapshot follows the vendor');

// Deleting a vendor must not erase what they owed.
const orphan = bill({ vendorId: 'deleted', cutPercent: 10, vendorName: 'Old Vendor', amount: 5000 });
assert.equal(billCut(orphan, vendors), 500);
assert.equal(vendorNameFor(orphan, vendors), 'Old Vendor');
assert.equal(vendorNameFor(bill({ vendorId: 'gone' }), vendors), 'Unknown vendor');

// Backfill: fills what is missing, never overwrites, idempotent.
const legacy = [bill({ id: 'a' }), bill({ id: 'b', vendorId: 'v2', cutPercent: 15 }), bill({ id: 'c', vendorId: 'gone' })];
const snap = withSnapshots(legacy, vendors);
assert.equal(snap[0].cutPercent, 10);
assert.equal(snap[0].vendorName, 'RELAX');
assert.equal(snap[1].cutPercent, 15, 'an existing snapshot is never overwritten');
assert.equal(snap[1].vendorName, 'F&F Decor');
assert.equal(snap[2].cutPercent, undefined, 'no vendor: nothing invented');
assert.equal(withSnapshots(snap, vendors), snap, 'second pass is a no-op returning the same array');
assert.equal(snap.length, legacy.length, 'backfill never drops a bill');
// What dad sees must not change at the moment the snapshot is taken.
for (let i = 0; i < legacy.length; i++) assert.equal(billCut(snap[i], vendors), billCut(legacy[i], vendors));

// ── parsing what the AI returns ──────────────────────────────────────────────
for (const [raw, want] of [
  ['48,000.00', 48000], ['₹ 48,000/-', 48000], ['Rs. 1,23,456.78', 123456.78], ['4,80,000', 480000],
  [48000, 48000], ['48000.5', 48000.5], ['INR 900', 900],
  ['48.000,00', null], ['abc', null], ['', null], ['-500', null], [0, null], [NaN, null], [null, null], ['12.345', null],
]) assert.equal(parseAmount(raw), want, `parseAmount(${JSON.stringify(raw)})`);

for (const [raw, want] of [
  ['2026-09-15', '2026-09-15'], ['15/09/2026', '2026-09-15'], ['5/9/2026', '2026-09-05'],
  ['05-09-26', '2026-09-05'], ['15-Sep-2026', '2026-09-15'], ['15 September 2026', '2026-09-15'],
  ['31/02/2026', ''], ['2026-02-30', ''], ['13/13/2026', ''], ['garbage', ''], ['', ''], [null, ''],
  ['1999-01-01', ''],
]) assert.equal(toISODate(raw), want, `toISODate(${JSON.stringify(raw)})`);
assert.ok(isValidISODate('2028-02-29') && !isValidISODate('2026-02-29'), 'leap years');
assert.equal(formatBillDate('2026-09-01'), '01 Sep 2026');

// ── vendor matching ──────────────────────────────────────────────────────────
assert.equal(matchVendor('F & F DECOR', vendors), 'v2');
assert.equal(matchVendor('RELAX FURNISHINGS PVT LTD', vendors), 'v1');
assert.equal(matchVendor('f', vendors), '', 'one letter must not match every vendor containing it');
assert.equal(matchVendor('Totally Unknown Traders', vendors), '', 'no match means ask — never default to the first vendor');
assert.equal(matchVendor('', vendors), '');
assert.equal(matchVendor('Decor', [{ ...ff }, { id: 'v9', name: 'Decor Hub', cutPercent: 5, color: '' }]), '',
  'a fragment of two vendor names is ambiguous and left for the user');
assert.equal(matchVendor('F & F DECOR PVT LTD', [{ id: 'g', name: 'Decor', cutPercent: 5, color: '' }, ff]), 'v2',
  'when the issuer contains two vendor names, the more specific one wins');
assert.equal(matchVendor('RELAX', [relax, { id: 'r2', name: 'Relax', cutPercent: 1, color: '' }]), '',
  'two vendors with the same name: refuse to guess');
assert.equal(matchVendor('fabric', vendors), 'v3', 'a fragment matching exactly one vendor is fine');

// ── duplicates ───────────────────────────────────────────────────────────────
const existing = [
  bill({ id: 'e1', vendorId: 'v1', billNumber: '5159', amount: 48000, date: '2026-09-01' }),
  bill({ id: 'e2', vendorId: 'v1', amount: 7000, date: '2026-09-02' }),
  bill({ id: 'e3', vendorId: 'v1', notes: 'Bill #00777', amount: 300, date: '2026-08-01' }),
];
assert.equal(findDuplicate({ vendorId: 'v2', billNumber: '5159', amount: 12000, date: '2026-09-01' }, existing), null,
  'another vendor\'s invoice #5159 is a different bill and must be saveable');
assert.equal(findDuplicate({ vendorId: 'v1', billNumber: '05159', amount: 1, date: '2026-01-01' }, existing)?.kind, 'exact');
assert.equal(findDuplicate({ vendorId: 'v1', billNumber: '777', amount: 1, date: '2026-01-01' }, existing)?.kind, 'exact', 'legacy note number');
assert.equal(findDuplicate({ vendorId: 'v1', amount: 7000, date: '2026-09-02' }, existing)?.kind, 'likely',
  'no bill number: same vendor, day and amount is flagged');
assert.equal(findDuplicate({ vendorId: 'v1', billNumber: '9999', amount: 48000, date: '2026-09-01' }, existing), null,
  'two different invoice numbers are two different bills, even on the same day for the same amount');
assert.equal(findDuplicate({ vendorId: 'v2', billNumber: '5159', amount: 48000, date: '2026-09-01' }, existing)?.kind, 'other_vendor',
  'same number AND same amount under another vendor is probably mis-filed');
assert.equal(findDuplicate({ vendorId: 'v1', billNumber: '5159', amount: 48000, date: '2026-09-01' }, existing, 'e1'), null,
  'editing a bill must not report it as a duplicate of itself');
assert.equal(normalizeBillNo('INV-0042'), 'inv0042');
assert.equal(normalizeBillNo('0042'), '42');

const pdf = 'TAX INVOICE  RELAX FURNISHINGS  Invoice No : 5159  Billed To : Ramesh';
assert.equal(preCheckDuplicate(pdf, existing, vendors)?.bill.id, 'e1');
assert.equal(preCheckDuplicate('TAX INVOICE  F & F DECOR  Invoice No : 5159', existing, vendors), null,
  'number matches but this is another vendor\'s document: spend the credit, do not block');
assert.equal(preCheckDuplicate('no invoice number here', existing, vendors), null);

// ── periods ──────────────────────────────────────────────────────────────────
const R = (p, t, c) => resolveRange(p, t, c);
assert.deepEqual(R('this_month', '2026-12-04'), { from: '2026-12-01', to: '2026-12-31', label: 'December 2026' });
assert.deepEqual(R('last_month', '2027-01-10'), { from: '2026-12-01', to: '2026-12-31', label: 'December 2026' }, 'crosses the year');
assert.deepEqual(R('last_month', '2026-03-31'), { from: '2026-02-01', to: '2026-02-28', label: 'February 2026' }, 'Feb length');
assert.deepEqual(R('last_3_months', '2026-12-04'), { from: '2026-10-01', to: '2026-12-31', label: 'Oct to Dec 2026' });
assert.deepEqual(R('last_3_months', '2027-01-04'), { from: '2026-11-01', to: '2027-01-31', label: 'Nov 2026 to Jan 2027' });
assert.deepEqual(R('this_fy', '2026-12-04'), { from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' });
assert.deepEqual(R('this_fy', '2027-02-10'), { from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' }, 'Feb is still last April\'s FY');
assert.deepEqual(R('this_fy', '2027-04-01'), { from: '2027-04-01', to: '2028-03-31', label: 'FY 2027-28' });
assert.ok('error' in R('custom', '2026-12-04', { from: '2026-12-10', to: '2026-12-01' }), 'start after end');
assert.ok('error' in R('custom', '2026-12-04', { from: '', to: '2026-12-01' }));
assert.equal(R('custom', '2026-12-04', { from: '2026-10-05', to: '2026-11-20' }).label, '05 Oct 2026 to 20 Nov 2026');

// ── statements ───────────────────────────────────────────────────────────────
const book = [
  bill({ id: 's1', vendorId: 'v1', billNumber: '101', customerName: 'Ramesh', amount: 48000, date: '2026-10-01', cutPercent: 10 }),
  bill({ id: 's2', vendorId: 'v1', billNumber: '102', customerName: 'Suresh', amount: 12500, date: '2026-11-30', cutPercent: 10 }),
  bill({ id: 's3', vendorId: 'v2', billNumber: '9',   customerName: 'Mahesh', amount: 20000, date: '2026-10-15' }),
  bill({ id: 's4', vendorId: 'v1', billNumber: '100', customerName: 'Before', amount: 99999, date: '2026-09-30', cutPercent: 10 }),
  bill({ id: 's5', vendorId: 'v1', billNumber: '103', customerName: 'Raised', amount: 1000,  date: '2026-12-01', cutPercent: 12 }),
  bill({ id: 's6', vendorId: 'dead', vendorName: 'Closed Shop', cutPercent: 5, billNumber: 'X1', customerName: 'Z', amount: 2000, date: '2026-10-20' }),
];
const q4 = resolveRange('last_3_months', '2026-12-04');

const one = buildStatement(book, vendors, { vendorId: 'v1', ...q4 });
assert.deepEqual(one.lines.map(l => l.id), ['s1', 's2', 's5'], 'only RELAX, only Oct–Dec, in date order');
assert.equal(one.totals.amount, 61500);
assert.equal(one.totals.cut, 4800 + 1250 + 120, 'each bill at the rate it was saved at');
assert.deepEqual(one.byVendor[0].rates.sort(), [10, 12], 'mixed rates are reported, not hidden');
assert.equal(one.vendorName, 'RELAX');
assert.equal(one.periodLabel, 'Oct to Dec 2026');

const all = buildStatement(book, vendors, { vendorId: 'all', ...q4 });
assert.equal(all.totals.count, 5, 'everything in range, including the deleted vendor');
assert.equal(all.totals.cut, all.lines.reduce((s, l) => s + l.cut, 0), 'total is exactly the sum of the lines');
assert.equal(all.totals.cut, all.byVendor.reduce((s, g) => s + g.cut, 0), 'and the sum of the vendor subtotals');
assert.ok(all.byVendor.some(g => g.vendorName === 'Closed Shop' && g.cut === 100), 'deleted vendor kept, by name, with its cut');
assert.ok(!all.lines.some(l => l.id === 's4'), '30 Sep is outside Oct–Dec');

// The dashboard and the statement compute commission the same way.
assert.equal(sumCut(book.filter(b => b.date >= q4.from && b.date <= q4.to), vendors), all.totals.cut);

const everything = buildStatement(book, vendors, { vendorId: 'all', ...resolveRange('all', '2026-12-04') });
assert.equal(everything.periodLabel, 'All time (30 Sep 2026 to 01 Dec 2026)', '"All time" says what it covers');
assert.equal(buildStatement(book, vendors, { vendorId: 'v3', ...q4 }).totals.count, 0, 'empty is empty, not an error');

// ── imported and stored data ─────────────────────────────────────────────────
const ok = { id: 'x', vendorId: 'v1', amount: 10, date: '2026-01-01', customerName: 'A' };
assert.ok(sanitizeImportedBill(ok));
for (const bad of [null, {}, { ...ok, amount: NaN }, { ...ok, amount: -1 }, { ...ok, amount: '10' },
  { ...ok, date: '2026-02-31' }, { ...ok, id: '' }, { ...ok, vendorId: 5 }])
  assert.equal(sanitizeImportedBill(bad), null, `rejects ${JSON.stringify(bad)}`);
assert.equal(sanitizeImportedBill({ ...ok, customerName: undefined }).customerName, '', 'missing name cannot crash search later');
assert.equal(sanitizeImportedBill({ ...ok, customerName: 'x'.repeat(5000) }).customerName.length, 200);
assert.equal(sanitizeImportedBill({ ...ok, cutPercent: 400 }).cutPercent, undefined, 'impossible rate dropped');
assert.equal(normalizeStoredBill({ id: 'q', amount: 5 }).customerName, '', 'stored bills are repaired, never dropped');
assert.notEqual(newId('b'), newId('b'));

// ── legacy dates that need a person to confirm ───────────────────────────────
assert.equal(dateNeedsCheck('2026-09-05'), null, 'clean ISO dates are fine');
assert.equal(dateNeedsCheck('05/09/2026'), 'ambiguous', 'readable, but possibly the wrong month');
assert.equal(dateNeedsCheck('garbage'), 'unreadable');
assert.equal(dateNeedsCheck(''), 'unreadable');
assert.equal(toISODate('05/09/2026'), '2026-09-05', 'the suggestion offered is the day-first (Indian) reading');

// Two-column layout from F & F DECOR's billing software (real bill 5158):
// labels first, values after. The pre-check used to find nothing here, so
// every repeat of this vendor's bills cost an AI call and, if the AI missed
// the number, had no exact-duplicate guard.
{
  const ff = 'GSTIN : 24CAIPP8738A1ZN F & F DECOR Original Rate HSN SR TAX INVOICE Item Name Pcs Invoice No Invoice Date : : 5158 26/02/2026 SURAT ASHVIN BHAI Transport : Bale No : L.R.No : L.R.Date : 26/02/2026';
  assert.equal(quickExtractBillNumber(ff), '5158');
  assert.equal(quickExtractBillNumber('Invoice No Invoice Date : : 26/02/2026'), null, 'a date is never taken as the bill number');
  assert.equal(quickExtractBillNumber('Invoice No: INV-204 Date: 01/02/2026'), 'INV-204', 'ordinary layout unchanged');
  const ffBills = [{ id: 'x', vendorId: 'v_ff', customerName: 'RILEX', amount: 380, date: '2026-02-26', billNumber: '5158', confidence: 'high' }];
  const ffVendors = [{ id: 'v_ff', name: 'F & F DECOR', cutPercent: 8, color: '#000' }];
  assert.equal(preCheckDuplicate(ff, ffBills, ffVendors)?.billNo, '5158', 'pre-check now catches a re-upload before the paid scan');
}

console.log('✓ ledger checks pass (commission, rate snapshots, parsing, vendor match, duplicates, periods, statements, imports)');
