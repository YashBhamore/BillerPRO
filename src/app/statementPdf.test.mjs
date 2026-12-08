// The PDF statement. Built from the real ledger.ts and statementPdf.ts, then
// read back with pdf.js (the engine behind most phone and browser viewers),
// so these checks see what a vendor sees.
//   node src/app/statementPdf.test.mjs
import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildStatement, resolveRange } from './ledger.ts';
import { statementPdfDoc, statementPdfFile, rs } from './statementPdf.ts';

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
const opts = { now: new Date(2026, 11, 4, 12, 5), preparedBy: 'Decor Co' };

// Text of each page, as a viewer extracts it.
async function pagesOf(doc) {
  const pdf = await getDocument({
    data: new Uint8Array(doc.output('arraybuffer')), isEvalSupported: false,
    standardFontDataUrl: new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname,
  }).promise;
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const tc = await (await pdf.getPage(i)).getTextContent();
    out.push(tc.items.map(it => it.str.trim()).filter(Boolean));
  }
  return out;
}
const has = (items, s) => items.includes(s);
const rowIn = (items, cells) => items.some((_, i) => cells.every((c, k) => items[i + k] === c));

// ── one vendor ───────────────────────────────────────────────────────────────
const one = buildStatement(bills, vendors, { vendorId: 'v1', ...q4 });
const file = statementPdfFile(one, opts);
assert.equal(file.type, 'application/pdf');
assert.match(file.name, /^Statement_RELAX_\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.pdf$/);
assert.equal(new TextDecoder().decode((await file.arrayBuffer()).slice(0, 5)), '%PDF-', 'a real PDF, not a renamed file');

const [p1, ...rest1] = await pagesOf(statementPdfDoc(one, opts));
assert.equal(rest1.length, 0, 'three bills fit on one page');
for (const s of ['Decor Co', 'Commission Statement', 'Vendor: RELAX', 'Duration: From 01 Oct 2026 to 31 Dec 2026',
  'Commission rate: varies by bill (10%, 12%)', 'Generated on 04 Dec 2026 at 12:05 pm',
  'Commission due from RELAX: Rs 6,170.00']) assert.ok(has(p1, s), `page shows "${s}"`);
assert.ok(!p1.some(s => s.startsWith('Page ')), 'no "Page 1 of 1" on a one-page statement');

// Every row in order, every column the vendor needs.
assert.ok(rowIn(p1, ['Sl No.', 'Date', 'Bill No.', 'Customer', 'Bill Amount', 'Commission']), 'header row, no Cut % column');
assert.ok(rowIn(p1, ['1', '01 Oct 2026', '101', 'Ramesh', 'Rs 48,000.00', 'Rs 4,800.00']), 'first bill');
assert.ok(rowIn(p1, ['2', '30 Nov 2026', '102', 'Suresh', 'Rs 12,500.00', 'Rs 1,250.00']), 'second bill');
assert.ok(rowIn(p1, ['3', '01 Dec 2026', '103', 'Raised', 'Rs 1,000.00', 'Rs 120.00']), 'each bill at its own saved rate');
assert.ok(!p1.some(s => /^\d+(\.\d+)?%$/.test(s) || s === 'Cut %'), 'no per-bill percentage cells');
assert.ok(rowIn(p1, ['Total (3 bills)', 'Rs 61,500.00', 'Rs 6,170.00']), 'total row equals the app');
for (const gone of ['Mahesh', 'Closed Shop', 'Before', '99,999']) assert.ok(!p1.some(s => s.includes(gone)), `must not contain ${gone}`);

// ── all vendors: summary, then one page per vendor ──────────────────────────
const all = buildStatement(bills, vendors, { vendorId: 'all', ...q4 });
const pages = await pagesOf(statementPdfDoc(all, opts));
assert.equal(pages.length, 1 + all.byVendor.length, 'summary page + a page per vendor');
const [sum, ...vendorPages] = pages;
assert.ok(has(sum, 'Commission Summary, All Vendors') && has(sum, `Total commission due: Rs ${rs(all.totals.cut)}`));
assert.ok(rowIn(sum, ['Sl No.', 'Vendor', 'Bills', 'Bill Amount', 'Commission']));
assert.ok(!has(sum, 'Rate') && !has(sum, 'varies'), 'no Rate column in the summary');
all.byVendor.forEach((g, i) => assert.ok(rowIn(sum, [String(i + 1), g.vendorName, String(g.count), `Rs ${rs(g.amount)}`, `Rs ${rs(g.cut)}`]),
  `summary row ${i + 1}: ${g.vendorName}`));
assert.ok(rowIn(sum, ['Total', String(all.totals.count), `Rs ${rs(all.totals.amount)}`, `Rs ${rs(all.totals.cut)}`]));
vendorPages.forEach((p, i) => {
  const g = all.byVendor[i];
  assert.ok(has(p, `Vendor: ${g.vendorName}`) && has(p, `Commission due from ${g.vendorName}: Rs ${rs(g.cut)}`));
  assert.ok(has(p, `Page ${i + 2} of ${pages.length}`));
  for (const other of all.byVendor.filter(o => o !== g)) assert.ok(!has(p, `Vendor: ${other.vendorName}`), 'a vendor page never shows another vendor');
});
assert.ok(has(vendorPages[all.byVendor.findIndex(g => g.vendorId === 'v2')], 'Mahesh'));
assert.ok(!has(vendorPages[all.byVendor.findIndex(g => g.vendorId === 'v1')], 'Mahesh'));
assert.ok(has(vendorPages[all.byVendor.findIndex(g => g.vendorId === 'gone')], 'Vendor: Closed Shop'),
  'a deleted vendor with bills still gets its statement');

// "All time" names the real first and last bill, not the year 2000.
const ever = buildStatement(bills, vendors, { vendorId: 'v1', ...resolveRange('all', '2026-12-04') });
assert.ok(has((await pagesOf(statementPdfDoc(ever, opts)))[0], 'Duration: All time (30 Sep 2026 to 01 Dec 2026)'));

// ── a busy year: pages break, nothing lost or doubled ────────────────────────
const many = Array.from({ length: 1203 }, (_, i) => b({
  id: `m${i}`, vendorId: 'v1', billNumber: `B${i}`, customerName: `Customer ${i}`,
  amount: 1000 + i, date: `2026-${String(4 + (i % 9)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, cutPercent: 10,
}));
const big = buildStatement(many, vendors, { vendorId: 'v1', ...resolveRange('this_fy', '2026-12-04') });
const bigPages = await pagesOf(statementPdfDoc(big, opts));
assert.ok(bigPages.length > 20, `long statements span pages (${bigPages.length})`);
const allText = bigPages.flat();
const billNos = allText.filter(s => /^B\d+$/.test(s));
assert.equal(billNos.length, 1203, 'every bill printed exactly once');
assert.equal(new Set(billNos).size, 1203);
assert.ok(has(bigPages.at(-1), '1203'), 'Sl No. runs to the last bill');
bigPages.forEach((p, i) => {
  assert.ok(has(p, `Page ${i + 1} of ${bigPages.length}`), `page ${i + 1} numbered`);
  assert.ok(has(p, 'Generated on 04 Dec 2026 at 12:05 pm'), `page ${i + 1} dated`);
  if (i > 0) assert.ok(has(p, 'Commission'), 'column headings repeat on every page');
});
assert.ok(has(bigPages.at(-1), 'Total (1203 bills)') && has(bigPages.at(-1), `Rs ${rs(big.totals.cut)}`), 'total on the last page');
assert.equal(allText.filter(s => s.startsWith('Total')).length, 1, 'total printed once, not per page');

// ── money and text the built-in font cannot draw ─────────────────────────────
assert.equal(rs(100000), '1,00,000.00', 'Indian grouping, two decimals');
assert.equal(rs(1234.5), '1,234.50');
const odd = buildStatement([b({ id: 'o', vendorId: 'v1', billNumber: '7', customerName: 'Shah – ₹ Traders राम', amount: 1234.5, date: '2026-11-02', cutPercent: 10 })],
  vendors, { vendorId: 'v1', ...q4 });
const [oddPage] = await pagesOf(statementPdfDoc(odd, opts));
assert.ok(has(oddPage, "Shah - ? Traders ???"), 'unsupported characters become "?", never garbage glyphs');
assert.ok(has(oddPage, 'Rs 1,234.50') && has(oddPage, 'Rs 123.00'), 'bill with paise; commission rounded as in the app');

// ── no business name set: title still leads; empty period still a valid file ──
const [bare] = await pagesOf(statementPdfDoc(one, { now: opts.now }));
assert.equal(bare[0], 'Commission Statement');
const none = buildStatement([], vendors, { vendorId: 'v1', ...q4 });
assert.equal((await pagesOf(statementPdfDoc(none, opts))).length, 1);

console.log(`✓ PDF statements: one vendor, all vendors (${pages.length} pages), 1,203 bills over ${bigPages.length} pages, fonts, paise`);
