// Turns a Statement (ledger.ts) into an .xlsx file a vendor can open anywhere.
//
// Portability rules, because these files land on other people's phones and PCs:
//  - plain values only: no formulas, merged cells or styling (the parts mobile
//    and third-party viewers render least consistently)
//  - money stays numeric with "#,##0", so SUM works for whoever receives it
//  - dates and percentages are pre-formatted text, identical on every device
import * as XLSX from 'xlsx';
import { formatBillDate, todayISO, type Statement, type StatementLine, type VendorTotal } from './ledger.ts';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function applyNumberFormats(ws: XLSX.WorkSheet) {
  for (const addr of Object.keys(ws)) {
    if (addr.startsWith('!')) continue;
    const cell = ws[addr];
    if (cell && cell.t === 'n') cell.z = '#,##0';
  }
  return ws;
}

export const pct = (n: number) => `${Number.isInteger(n) ? n : Number(n.toFixed(2))}%`;
export const rateLine = (rates: number[]) =>
  rates.length <= 1 ? `Commission rate: ${pct(rates[0] ?? 0)}`
    : `Commission rate: varies by bill (${[...rates].sort((a, b) => a - b).map(pct).join(', ')})`;

// Excel rejects : \ / ? * [ ] in sheet names, caps them at 31 characters, and
// refuses two sheets with the same name — the export would throw. Two vendors
// whose names sanitise or truncate to the same string must still both export.
function uniqueSheetName(name: string, taken: Set<string>): string {
  const base = (name.replace(/[:\\/?*[\]]/g, '-').trim() || 'Vendor').slice(0, 31);
  let candidate = base, i = 2;
  while (taken.has(candidate.toLowerCase())) {
    const suffix = ` (${i++})`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

function sheet(rows: any[][], widths: number[]) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = widths.map(wch => ({ wch }));
  return applyNumberFormats(ws);
}

function header(title: string, stmt: Statement, generatedOn: string, preparedBy?: string, extra: string[] = []) {
  return [
    [title],
    [`Period: ${stmt.periodLabel}`],
    ...extra.map(e => [e]),
    ...(preparedBy ? [[`Prepared by: ${preparedBy}`]] : []),
    [`Generated: ${formatBillDate(generatedOn)} · BillerPRO`],
    [],
  ];
}

function vendorSheet(group: VendorTotal, lines: StatementLine[], stmt: Statement, generatedOn: string, preparedBy?: string) {
  const rows: any[][] = [
    ...header(`${group.vendorName} Commission Statement`, stmt, generatedOn, preparedBy, [rateLine(group.rates)]),
    ['Date', 'Bill No.', 'Customer', 'Bill Amount (₹)', 'Cut %', 'Commission (₹)'],
    ...lines.map(l => [formatBillDate(l.date), l.billNumber || '', l.customer || '', l.amount, pct(l.cutPercent), l.cut]),
    [],
    ['', '', `TOTAL (${group.count} bill${group.count === 1 ? '' : 's'})`, group.amount, '', group.cut],
    [],
    ['', '', `Commission due from ${group.vendorName}`, '', '', group.cut],
  ];
  return sheet(rows, [13, 12, 28, 16, 8, 16]);
}

export function statementWorkbook(stmt: Statement, opts: { generatedOn?: string; preparedBy?: string } = {}): XLSX.WorkBook {
  const generatedOn = opts.generatedOn || todayISO();
  const wb = XLSX.utils.book_new();
  const taken = new Set<string>();

  if (stmt.vendorId !== 'all') {
    const group = stmt.byVendor[0] ?? { vendorId: stmt.vendorId, vendorName: stmt.vendorName, count: 0, amount: 0, cut: 0, rates: [] };
    XLSX.utils.book_append_sheet(wb, vendorSheet(group, stmt.lines, stmt, generatedOn, opts.preparedBy),
      uniqueSheetName(stmt.vendorName, taken));
    return wb;
  }

  // All vendors: a summary first, then every bill, then one sheet per vendor
  // so any single vendor's page can be forwarded on its own.
  const summary: any[][] = [
    ...header('Commission Summary, All Vendors', stmt, generatedOn, opts.preparedBy),
    ['Vendor', 'Bills', 'Bill Amount (₹)', 'Commission (₹)', 'Rate'],
    ...stmt.byVendor.map(g => [g.vendorName, g.count, g.amount, g.cut, g.rates.length > 1 ? 'varies' : pct(g.rates[0] ?? 0)]),
    [],
    ['TOTAL', stmt.totals.count, stmt.totals.amount, stmt.totals.cut, ''],
  ];
  XLSX.utils.book_append_sheet(wb, sheet(summary, [28, 8, 16, 16, 10]), uniqueSheetName('Summary', taken));

  const every: any[][] = [
    ...header('All Bills', stmt, generatedOn, opts.preparedBy),
    ['Date', 'Bill No.', 'Customer', 'Vendor', 'Bill Amount (₹)', 'Cut %', 'Commission (₹)'],
    ...stmt.lines.map(l => [formatBillDate(l.date), l.billNumber || '', l.customer || '', l.vendorName, l.amount, pct(l.cutPercent), l.cut]),
    [],
    ['', '', '', `TOTAL (${stmt.totals.count})`, stmt.totals.amount, '', stmt.totals.cut],
  ];
  XLSX.utils.book_append_sheet(wb, sheet(every, [13, 12, 26, 20, 16, 8, 16]), uniqueSheetName('All Bills', taken));

  for (const g of stmt.byVendor) {
    const lines = stmt.lines.filter(l => l.vendorId === g.vendorId);
    XLSX.utils.book_append_sheet(wb, vendorSheet(g, lines, stmt, generatedOn, opts.preparedBy), uniqueSheetName(g.vendorName, taken));
  }
  return wb;
}

// ASCII only, no spaces, dates sortable — safe for every filesystem and for
// WhatsApp, which shows the name to the person receiving it.
export function statementFileName(stmt: Statement, ext: 'xlsx' | 'pdf' = 'xlsx'): string {
  const who = stmt.vendorId === 'all' ? 'All_vendors'
    : (stmt.vendorName.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Vendor');
  const from = stmt.lines.length && stmt.from === '2000-01-01' ? stmt.lines[0].date : stmt.from;
  const to = stmt.lines.length && stmt.to === '2100-12-31' ? stmt.lines[stmt.lines.length - 1].date : stmt.to;
  return `Statement_${who}_${from}_to_${to}.${ext}`;
}

export function statementFile(stmt: Statement, opts: { generatedOn?: string; preparedBy?: string } = {}): File {
  const buf = XLSX.write(statementWorkbook(stmt, opts), { bookType: 'xlsx', type: 'array' });
  return new File([buf], statementFileName(stmt), { type: XLSX_MIME });
}

// Hand the file to the OS share sheet (WhatsApp, Gmail, Drive…) when the device
// can share files; otherwise download it. Must be reached synchronously from
// the user's tap — Android drops the gesture if anything is awaited first, and
// the share sheet then silently never opens.
export async function shareOrDownload(file: File, text?: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const nav = navigator as any;
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: file.name, text });
      return 'shared';
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'cancelled'; // backed out: no surprise download
    }
  }
  downloadFile(file);
  return 'downloaded';
}

export function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
