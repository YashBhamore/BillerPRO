// The statement a vendor is paid against. Built from the real ledger.ts and
// statementXlsx.ts, written to real .xlsx bytes, and read back the way any
// spreadsheet app would.
//   node src/app/statement.test.mjs
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { buildStatement, resolveRange } from './ledger.ts';
import { statementWorkbook, statementFileName, statementFile } from './statementXlsx.ts';

const relax = { id: 'v1', name: 'RELAX', cutPercent: 10, color: '#C45C4A' };
const ff    = { id: 'v2', name: 'F & F / Decor', cutPercent: 12.5, color: '#D97757' };
const vendors = [relax, ff];
const b = (o) => ({ confidence: 'high', customerName: 'X', ...o });
const bills = [
  b({ id: '1', vendorId: 'v1', billNumber: '101', customerName: 'Ramesh', amount: 48000, date: '2026-10-01', cutPercent: 10 }),
  b({ id: '2', vendorId: 'v1', billNumber: '102', customerName: 'Suresh', amount: 12500, date: '2026-11-30', cutPercent: 10 }),
  b({ id: '3', vendorId: 'v1', billNumber: '103', customerName: 'Raised', amount: 1000,  date: '2026-12-01', cutPercent: 12 }),
  b({ id: '4', vendorId: 'v2', billNumber: '9',   customerName: 'Mahesh', amount: 20000, date: '2026-10-15' }),
  b({ id: '5', vendorId: 'gone', vendorName: 'Closed Shop', cutPercent: 5, billNumber: 'X1', amount: 2000, date: '2026-10-20' }),
  b({ id: '6', vendorId: 'v1', billNumber: '100', customerName: 'Before', amount: 99999, date: '2026-09-30', cutPercent: 10 }),
];
const q4 = resolveRange('last_3_months', '2026-12-04');
const opts = { generatedOn: '2026-12-04', preparedBy: 'Decor Co' };
const rowsOf = (wb, name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, blankrows: true });
const roundTrip = (wb) => XLSX.read(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }), { type: 'array' });

// ── one vendor ───────────────────────────────────────────────────────────────
const one = buildStatement(bills, vendors, { vendorId: 'v1', ...q4 });
const wb1 = roundTrip(statementWorkbook(one, opts));
assert.deepEqual(wb1.SheetNames, ['RELAX'], 'one vendor, one sheet — nobody else in the file');
const r1 = rowsOf(wb1, 'RELAX');
const flat1 = JSON.stringify(r1);
assert.ok(flat1.includes('Period: Oct to Dec 2026'));
assert.ok(flat1.includes('Prepared by: Decor Co'));
assert.ok(flat1.includes('Commission rate: varies by bill (10%, 12%)'), 'a mid-period rate change is disclosed, not hidden');
for (const gone of ['Mahesh', 'Closed Shop', 'Before', '99999']) assert.ok(!flat1.includes(gone), `must not contain ${gone}`);

const head = r1.findIndex(r => r[0] === 'Date');
assert.deepEqual(r1[head], ['Date', 'Bill No.', 'Customer', 'Bill Amount (₹)', 'Commission (₹)'], 'no Cut % column: vendors know their rate');
assert.deepEqual(r1[head + 1], ['01 Oct 2026', '101', 'Ramesh', 48000, 4800], 'every column the vendor needs, in order');
assert.deepEqual(r1[head + 3], ['01 Dec 2026', '103', 'Raised', 1000, 120], 'each bill at its own saved rate');
assert.ok(!flat1.includes('Cut %') && !flat1.includes('"10%"'), 'no per-bill percentage anywhere in the sheet');

const total = r1.find(r => typeof r[2] === 'string' && r[2].startsWith('TOTAL'));
assert.deepEqual([total[2], total[3], total[4]], ['TOTAL (3 bills)', 61500, 6170]);
const due = r1.find(r => typeof r[2] === 'string' && r[2].startsWith('Commission due from'));
assert.equal(due[4], 6170, 'the payable line equals the total commission');
assert.equal(due[4], one.totals.cut, 'and equals what the app shows');
assert.equal(typeof total[3], 'number', 'money survives as a real number, so SUM works');

// ── all vendors ──────────────────────────────────────────────────────────────
const all = buildStatement(bills, vendors, { vendorId: 'all', ...q4 });
const wbA = roundTrip(statementWorkbook(all, opts));
assert.deepEqual(wbA.SheetNames, ['Summary', 'All Bills', 'RELAX', 'F & F - Decor', 'Closed Shop'],
  'summary, every bill, then one forwardable page per vendor (illegal "/" replaced)');
const sum = rowsOf(wbA, 'Summary');
const sTotal = sum.find(r => r[0] === 'TOTAL');
assert.deepEqual(sTotal, ['TOTAL', 5, 83500, 6170 + 2500 + 100]);
assert.deepEqual(sum.find(r => r[0] === 'Vendor'), ['Vendor', 'Bills', 'Bill Amount (₹)', 'Commission (₹)'], 'no Rate column');
assert.deepEqual(rowsOf(wbA, 'All Bills').find(r => r[0] === 'Date'), ['Date', 'Bill No.', 'Customer', 'Vendor', 'Bill Amount (₹)', 'Commission (₹)']);
const vendorRows = sum.filter(r => ['RELAX', 'F & F / Decor', 'Closed Shop'].includes(r[0]));
assert.equal(vendorRows.reduce((s, r) => s + r[3], 0), sTotal[3], 'vendor subtotals add up to the total');
assert.ok(JSON.stringify(rowsOf(wbA, 'Closed Shop')).includes('Commission due from Closed Shop'),
  'a deleted vendor still gets a statement, by name');

// ── names that would crash or collide ────────────────────────────────────────
const clash = [
  { id: 'a', name: 'Relax', cutPercent: 5, color: '#000' },
  { id: 'c', name: 'RELAX', cutPercent: 5, color: '#000' },
  { id: 'd', name: 'Summary', cutPercent: 5, color: '#000' },
  { id: 'e', name: 'A very long vendor name that goes on - one', cutPercent: 5, color: '#000' },
  { id: 'f', name: 'A very long vendor name that goes on - two', cutPercent: 5, color: '#000' },
  { id: 'g', name: '[]:*?/\\', cutPercent: 5, color: '#000' },
];
const clashBills = clash.map((v, i) => b({ id: 'k' + i, vendorId: v.id, amount: 100 * (i + 1), date: '2026-11-01' }));
const wbC = roundTrip(statementWorkbook(buildStatement(clashBills, clash, { vendorId: 'all', ...q4 }), opts));
const lower = wbC.SheetNames.map(n => n.toLowerCase());
assert.equal(new Set(lower).size, lower.length, 'every sheet name unique (Excel compares case-insensitively)');
assert.ok(wbC.SheetNames.every(n => n.length <= 31 && !/[:\\/?*[\]]/.test(n)), 'every sheet name Excel-legal');
assert.equal(wbC.SheetNames.length, 2 + clash.length, 'no vendor silently dropped by a name clash');

// ── portability ──────────────────────────────────────────────────────────────
for (const name of wbA.SheetNames) {
  const ws = statementWorkbook(all, opts).Sheets[name];
  assert.equal(ws['!merges'], undefined, `${name}: no merged cells`);
  for (const [addr, cell] of Object.entries(ws)) {
    if (addr.startsWith('!')) continue;
    assert.ok(!cell.f, `${name}!${addr}: no formulas`);
    if (cell.t === 'n') assert.equal(cell.z, '#,##0', `${name}!${addr}: grouped number format`);
  }
}

// ── file names ───────────────────────────────────────────────────────────────
assert.equal(statementFileName(one), 'Statement_RELAX_2026-10-01_to_2026-12-31.xlsx');
assert.equal(statementFileName(buildStatement(bills, vendors, { vendorId: 'v2', ...q4 })), 'Statement_F_F_Decor_2026-10-01_to_2026-12-31.xlsx');
assert.equal(statementFileName(buildStatement(bills, vendors, { vendorId: 'all', ...resolveRange('all', '2026-12-04') })),
  'Statement_All_vendors_2026-09-30_to_2026-12-01.xlsx', '"All time" names the real span, not 2000–2100');
const hindi = buildStatement([b({ id: 'h', vendorId: 'h', amount: 5, date: '2026-11-01' })],
  [{ id: 'h', name: 'शर्मा', cutPercent: 5, color: '#000' }], { vendorId: 'h', ...q4 });
assert.match(statementFileName(hindi), /^Statement_Vendor_/, 'a non-Latin name still gives a valid ASCII filename');

const file = statementFile(one, opts);
assert.equal(file.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
assert.ok(file.size > 2000, 'a real workbook, not an empty shell');

// An empty period still produces a valid file (the UI blocks sharing it, but it must not throw).
const empty = buildStatement(bills, vendors, { vendorId: 'v2', ...resolveRange('this_month', '2026-12-04') });
assert.doesNotThrow(() => statementWorkbook(empty, opts));

console.log('✓ statement checks pass (exact columns, per-bill rates, totals reconcile, no leakage, safe sheet & file names, portable cells)');
