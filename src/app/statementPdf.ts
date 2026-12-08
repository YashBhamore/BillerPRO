// The same statement as statementXlsx.ts, as a PDF: opens in any phone's
// viewer (Android has no built-in Excel viewer), goes straight to WhatsApp,
// and cannot be retyped the way a spreadsheet can.
//
// Loaded on demand by ExportSheet, so phones that never make a PDF never
// download jsPDF.
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { formatBillDate, todayISO, type Statement, type StatementLine, type VendorTotal } from './ledger.ts';
import { pct, rateLine, statementFileName } from './statementXlsx.ts';

// ponytail: jsPDF's built-in Helvetica covers Latin-1 only (no ₹, no Devanagari),
// so anything else prints as "?". Embedding a font would cover ₹ but still not
// shape Hindi/Gujarati; if those names show up, the Excel file keeps them intact.
const safe = (s: string) => Array.from(String(s ?? ''), ch => {
  const c = ch.codePointAt(0)!;
  if (c === 0x2018 || c === 0x2019) return "'";   // curly quotes
  if (c === 0x201C || c === 0x201D) return '"';
  if (c === 0x2013 || c === 0x2014) return '-';     // en/em dash
  return (c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF) ? ch : '?';
}).join('');

// Indian grouping (1,00,000). Paise shown only when a bill has them.
export const rs = (n: number) => Number.isInteger(n)
  ? n.toLocaleString('en-IN')
  : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const INK: [number, number, number] = [26, 24, 22];
const MUTED: [number, number, number] = [107, 101, 96];
const GREEN: [number, number, number] = [74, 138, 93];
const ZEBRA: [number, number, number] = [247, 244, 239];
const M = 40;                      // page margin, pt (A4 = 595 x 842)
const plural = (n: number) => `${n} bill${n === 1 ? '' : 's'}`;

type Opts = { generatedOn: string; preparedBy?: string };

// Title block; returns the y where the next thing starts.
function heading(doc: jsPDF, title: string, lines: string[], o: Opts, y = M): number {
  if (o.preparedBy) {
    doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(...MUTED);
    doc.text(safe(o.preparedBy).toUpperCase(), M, y);
    y += 18;
  }
  doc.setFont('helvetica', 'bold').setFontSize(17).setTextColor(...INK);
  const wrapped = doc.splitTextToSize(safe(title), 595 - 2 * M) as string[];
  doc.text(wrapped, M, y + 4);
  y += 4 + wrapped.length * 20;
  doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(...MUTED);
  for (const l of [...lines, `Generated ${formatBillDate(o.generatedOn)}`]) {
    doc.text(safe(l), M, y);
    y += 14;
  }
  return y + 6;
}

// Green band with the one number the vendor is asked to pay.
function dueBox(doc: jsPDF, label: string, sub: string, amount: number, y: number): number {
  doc.setFillColor(238, 245, 240).setDrawColor(201, 224, 208).roundedRect(M, y, 595 - 2 * M, 50, 6, 6, 'FD');
  doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(...GREEN);
  doc.text(safe(label), M + 14, y + 21);
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...MUTED);
  doc.text(safe(sub), M + 14, y + 36);
  doc.setFont('helvetica', 'bold').setFontSize(18).setTextColor(...GREEN);
  doc.text(`Rs ${rs(amount)}`, 595 - M - 14, y + 31, { align: 'right' });
  return y + 66;
}

const tableStyle = {
  theme: 'plain' as const,
  margin: { left: M, right: M, top: M, bottom: 50 },
  styles: { font: 'helvetica', fontSize: 9.5, textColor: INK, cellPadding: { top: 6, bottom: 6, left: 5, right: 5 } },
  headStyles: { fillColor: INK, textColor: [255, 255, 255] as [number, number, number], fontStyle: 'bold' as const },
  footStyles: { fillColor: [240, 235, 227] as [number, number, number], textColor: INK, fontStyle: 'bold' as const },
  alternateRowStyles: { fillColor: ZEBRA },
  showFoot: 'lastPage' as const,
};

function vendorSection(doc: jsPDF, g: VendorTotal, lines: StatementLine[], stmt: Statement, o: Opts) {
  let y = heading(doc, `${g.vendorName} Commission Statement`, [`Period: ${stmt.periodLabel}`, rateLine(g.rates)], o);
  y = dueBox(doc, `Commission due from ${g.vendorName}`, `${plural(g.count)}, Rs ${rs(g.amount)} billed`, g.cut, y);
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    head: [['Date', 'Bill No.', 'Customer', 'Bill Amount (Rs)', 'Cut %', 'Commission (Rs)']],
    body: lines.map(l => [formatBillDate(l.date), safe(l.billNumber), safe(l.customer), rs(l.amount), pct(l.cutPercent), rs(l.cut)]),
    foot: [['', '', `TOTAL (${plural(g.count)})`, rs(g.amount), '', rs(g.cut)]],
    columnStyles: {
      0: { cellWidth: 64 }, 1: { cellWidth: 54 }, 2: { cellWidth: 'auto' },
      3: { cellWidth: 90, halign: 'right' }, 4: { cellWidth: 42, halign: 'right' }, 5: { cellWidth: 94, halign: 'right' },
    },
    // Keep the money columns right-aligned in the header and total row too.
    didParseCell: d => { if (d.column.index >= 3) d.cell.styles.halign = 'right'; },
  });
}

function summarySection(doc: jsPDF, stmt: Statement, o: Opts) {
  const y0 = heading(doc, 'Commission Summary, All Vendors', [`Period: ${stmt.periodLabel}`], o);
  const y = dueBox(doc, 'Total commission due', `${plural(stmt.totals.count)}, Rs ${rs(stmt.totals.amount)} billed, ${stmt.byVendor.length} vendor${stmt.byVendor.length === 1 ? '' : 's'}`, stmt.totals.cut, y0);
  autoTable(doc, {
    ...tableStyle,
    startY: y,
    head: [['Vendor', 'Bills', 'Bill Amount (Rs)', 'Commission (Rs)', 'Rate']],
    body: stmt.byVendor.map(g => [safe(g.vendorName), String(g.count), rs(g.amount), rs(g.cut), g.rates.length > 1 ? 'varies' : pct(g.rates[0] ?? 0)]),
    foot: [['TOTAL', String(stmt.totals.count), rs(stmt.totals.amount), rs(stmt.totals.cut), '']],
    columnStyles: { 1: { cellWidth: 44 }, 2: { cellWidth: 100 }, 3: { cellWidth: 100 }, 4: { cellWidth: 56 } },
    didParseCell: d => { if (d.column.index >= 1) d.cell.styles.halign = 'right'; },
  });
}

export function statementPdfDoc(stmt: Statement, opts: { generatedOn?: string; preparedBy?: string } = {}): jsPDF {
  const o: Opts = { generatedOn: opts.generatedOn || todayISO(), preparedBy: opts.preparedBy };
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  doc.setProperties({ title: statementFileName(stmt, 'pdf').replace(/\.pdf$/, ''), creator: 'BillerPRO' });

  if (stmt.vendorId !== 'all') {
    const g = stmt.byVendor[0] ?? { vendorId: stmt.vendorId, vendorName: stmt.vendorName, count: 0, amount: 0, cut: 0, rates: [] };
    vendorSection(doc, g, stmt.lines, stmt, o);
  } else {
    // Summary first, then each vendor on its own page so a page can be
    // screenshotted or printed for that vendor alone.
    summarySection(doc, stmt, o);
    for (const g of stmt.byVendor) {
      doc.addPage();
      vendorSection(doc, g, stmt.lines.filter(l => l.vendorId === g.vendorId), stmt, o);
    }
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...MUTED);
    doc.text(`BillerPRO statement, generated ${formatBillDate(o.generatedOn)}`, M, 842 - 24);
    doc.text(`Page ${i} of ${pages}`, 595 - M, 842 - 24, { align: 'right' });
  }
  return doc;
}

export function statementPdfFile(stmt: Statement, opts: { generatedOn?: string; preparedBy?: string } = {}): File {
  const bytes = statementPdfDoc(stmt, opts).output('arraybuffer');
  return new File([bytes], statementFileName(stmt, 'pdf'), { type: 'application/pdf' });
}
