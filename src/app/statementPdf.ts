// The same statement as statementXlsx.ts, as a PDF: opens in any phone's
// viewer (Android has no built-in Excel viewer), goes straight to WhatsApp,
// and cannot be retyped the way a spreadsheet can.
//
// Styled after the party reports payers already send (plain black and white,
// grey header row, Sl No., Rs amounts to two decimals, "Generated on ... at"),
// so the two can be checked side by side.
//
// Loaded on demand by ExportSheet, so phones that never make a PDF never
// download jsPDF.
import { jsPDF } from 'jspdf';
import { autoTable, type CellHookData } from 'jspdf-autotable';
import { formatBillDate, todayISO, type Statement, type StatementLine, type VendorTotal } from './ledger.ts';
import { pct, rateLine, statementFileName } from './statementXlsx.ts';

// ponytail: jsPDF's built-in Helvetica covers Latin-1 only (no rupee sign, no
// Devanagari), so anything else prints as "?". Embedding a font would cover the
// rupee sign but still not shape Hindi/Gujarati; the Excel file keeps those intact.
const safe = (s: string) => Array.from(String(s ?? ''), ch => {
  const c = ch.codePointAt(0)!;
  if (c === 0x2018 || c === 0x2019) return "'";   // curly quotes
  if (c === 0x201C || c === 0x201D) return '"';
  if (c === 0x2013 || c === 0x2014) return '-';     // en/em dash
  return (c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF) ? ch : '?';
}).join('');

// Indian grouping, always two decimals (1,00,000.00), as accounting reports print it.
export const rs = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const pad2 = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${d.getHours() % 12 || 12}:${pad2(d.getMinutes())} ${d.getHours() < 12 ? 'am' : 'pm'}`;
const plural = (n: number) => `${n} bill${n === 1 ? '' : 's'}`;

// "All time" has no real bounds; its label already names the first and last bill.
const duration = (s: Statement) => s.from <= '2000-01-01' || s.to >= '2100-12-31'
  ? s.periodLabel : `From ${formatBillDate(s.from)} to ${formatBillDate(s.to)}`;

const W = 595, H = 842, M = 36;    // A4 in pt, page margin
const GREY: [number, number, number] = [217, 217, 217];
const RULE: [number, number, number] = [190, 190, 190];
const FAINT: [number, number, number] = [150, 150, 150];

type Opts = { now: Date; preparedBy?: string };

// Centred business name and underlined title, then bold left-aligned facts.
// Returns the y where the table starts.
function heading(doc: jsPDF, title: string, facts: string[], o: Opts): number {
  let y = M + 10;
  doc.setTextColor(0, 0, 0);
  if (o.preparedBy) {
    doc.setFont('helvetica', 'bold').setFontSize(15);
    doc.text(safe(o.preparedBy), W / 2, y, { align: 'center', maxWidth: W - 2 * M });
    y += 24;
  }
  doc.setFont('helvetica', 'bold').setFontSize(13);
  const t = safe(title);
  doc.text(t, W / 2, y, { align: 'center' });
  const tw = doc.getTextWidth(t);
  doc.setLineWidth(0.8).setDrawColor(0, 0, 0).line(W / 2 - tw / 2, y + 2.5, W / 2 + tw / 2, y + 2.5);
  y += 28;
  doc.setFontSize(10);
  for (const f of facts) {
    const lines = doc.splitTextToSize(safe(f), W - 2 * M) as string[];
    doc.text(lines, M, y);
    y += 16 * lines.length;
  }
  return y + 2;
}

const table = {
  theme: 'plain' as const,
  margin: { left: M, right: M, top: M, bottom: 44 },
  styles: { font: 'helvetica', fontSize: 9, textColor: 0, cellPadding: { top: 5, bottom: 5, left: 4, right: 4 },
    lineColor: RULE, lineWidth: { bottom: 0.5 } },
  headStyles: { fillColor: GREY, fontStyle: 'bold' as const, lineColor: [0, 0, 0] as [number, number, number], lineWidth: { bottom: 0.8 } },
  footStyles: { fontStyle: 'bold' as const, lineWidth: 0 },
  showFoot: 'lastPage' as const,
};
const rightFrom = (col: number) => (d: CellHookData) => { if (d.column.index >= col) d.cell.styles.halign = 'right'; };

// The one line the vendor is asked to pay, right under the table.
function dueLine(doc: jsPDF, text: string) {
  let y = (doc as any).lastAutoTable.finalY + 22;
  if (y > H - 60) { doc.addPage(); y = M + 10; }
  doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(0, 0, 0);
  doc.text(safe(text), M, y);
}

function vendorSection(doc: jsPDF, g: VendorTotal, lines: StatementLine[], stmt: Statement, o: Opts) {
  const y = heading(doc, 'Commission Statement', [`Vendor: ${g.vendorName}`, `Duration: ${duration(stmt)}`, rateLine(g.rates)], o);
  autoTable(doc, {
    ...table,
    startY: y,
    head: [['Sl No.', 'Date', 'Bill No.', 'Customer', 'Bill Amount', 'Cut %', 'Commission']],
    body: lines.map((l, i) => [String(i + 1), formatBillDate(l.date), safe(l.billNumber), safe(l.customer),
      `Rs ${rs(l.amount)}`, pct(l.cutPercent), `Rs ${rs(l.cut)}`]),
    foot: [['', '', '', `Total (${plural(g.count)})`, `Rs ${rs(g.amount)}`, '', `Rs ${rs(g.cut)}`]],
    columnStyles: { 0: { cellWidth: 34 }, 1: { cellWidth: 62 }, 2: { cellWidth: 50 }, 4: { cellWidth: 84 }, 5: { cellWidth: 38 }, 6: { cellWidth: 76 } },
    didParseCell: rightFrom(4),
  });
  dueLine(doc, `Commission due from ${g.vendorName}: Rs ${rs(g.cut)}`);
}

function summarySection(doc: jsPDF, stmt: Statement, o: Opts) {
  const y = heading(doc, 'Commission Summary, All Vendors', [`Duration: ${duration(stmt)}`], o);
  autoTable(doc, {
    ...table,
    startY: y,
    head: [['Sl No.', 'Vendor', 'Bills', 'Bill Amount', 'Commission', 'Rate']],
    body: stmt.byVendor.map((g, i) => [String(i + 1), safe(g.vendorName), String(g.count), `Rs ${rs(g.amount)}`, `Rs ${rs(g.cut)}`,
      g.rates.length > 1 ? 'varies' : pct(g.rates[0] ?? 0)]),
    foot: [['', 'Total', String(stmt.totals.count), `Rs ${rs(stmt.totals.amount)}`, `Rs ${rs(stmt.totals.cut)}`, '']],
    columnStyles: { 0: { cellWidth: 34 }, 2: { cellWidth: 40 }, 3: { cellWidth: 96 }, 4: { cellWidth: 90 }, 5: { cellWidth: 50 } },
    didParseCell: rightFrom(2),
  });
  dueLine(doc, `Total commission due: Rs ${rs(stmt.totals.cut)}`);
}

export function statementPdfDoc(stmt: Statement, opts: { now?: Date; preparedBy?: string } = {}): jsPDF {
  const o: Opts = { now: opts.now || new Date(), preparedBy: opts.preparedBy };
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  doc.setProperties({ title: statementFileName(stmt, 'pdf').replace(/\.pdf$/, ''), creator: 'BillerPRO' });

  if (stmt.vendorId !== 'all') {
    const g = stmt.byVendor[0] ?? { vendorId: stmt.vendorId, vendorName: stmt.vendorName, count: 0, amount: 0, cut: 0, rates: [] };
    vendorSection(doc, g, stmt.lines, stmt, o);
  } else {
    // Summary first (compare it with the payer's report), then each vendor's
    // bills on their own page, for when a total does not match.
    summarySection(doc, stmt, o);
    for (const g of stmt.byVendor) {
      doc.addPage();
      vendorSection(doc, g, stmt.lines.filter(l => l.vendorId === g.vendorId), stmt, o);
    }
  }

  const pages = doc.getNumberOfPages();
  const stamp = `Generated on ${formatBillDate(todayISO(o.now))} at ${clock(o.now)}`;
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...FAINT);
    doc.text(stamp, M, H - 22);
    if (pages > 1) doc.text(`Page ${i} of ${pages}`, W - M, H - 22, { align: 'right' });
  }
  return doc;
}

export function statementPdfFile(stmt: Statement, opts: { now?: Date; preparedBy?: string } = {}): File {
  const bytes = statementPdfDoc(stmt, opts).output('arraybuffer');
  return new File([bytes], statementFileName(stmt, 'pdf'), { type: 'application/pdf' });
}
