// ─────────────────────────────────────────────────────────────────────────────
// Ledger — every rule that decides what a bill is worth.
//
// Pure functions, no React, no browser APIs. The app imports this, and so do
// the tests in this folder (Node runs TypeScript directly), which means the
// tests exercise the code that actually ships rather than a copy of it.
//
// If a number on screen, in a statement, or in a total disagrees with another,
// the bug is here or in a caller that bypassed it.
// ─────────────────────────────────────────────────────────────────────────────

export interface Vendor {
  id: string;
  name: string;
  cutPercent: number;
  color: string;
  notes?: string;
}

export interface Bill {
  id: string;
  vendorId: string;
  customerName: string;
  amount: number;
  date: string;          // "YYYY-MM-DD", the date printed on the bill
  notes?: string;
  billNumber?: string;   // used for duplicate detection
  confidence: 'high' | 'medium' | 'low';
  // Snapshots taken when the bill is saved. Without these, editing a vendor's
  // rate silently re-priced every bill already on record, and deleting a
  // vendor wiped its history to zero. Optional because bills saved before
  // snapshots existed are backfilled on load (see withSnapshots).
  cutPercent?: number;
  vendorName?: string;
  createdAt?: string;    // ISO timestamp
  updatedAt?: string;    // ISO timestamp of the last edit
}

// ── Dates ────────────────────────────────────────────────────────────────────

export const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

const pad2 = (n: number) => String(n).padStart(2, '0');

export function daysInMonth(year: number, month1: number): number {
  return new Date(year, month1, 0).getDate();
}

export function isValidISODate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  return y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

// Bills are stored as "YYYY-MM-DD". Never round-trip that through new Date():
// a date-only ISO string parses as UTC midnight and reads back in local time,
// so in any timezone behind UTC "2026-06-01" became 31 May. Slice it instead.
export function localDateStr(dateStr: string): string {
  if (typeof dateStr !== 'string') return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return dateStr.slice(0, 10);
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function localMonthStr(dateStr: string): string {
  return localDateStr(dateStr).slice(0, 7);
}

export function todayISO(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

// Hand-rolled on purpose. toLocaleDateString renders "01 Sept 2026" on one ICU
// build and "01 Sep 2026" on another, so an exported statement changed shape
// depending on which phone produced it. Day-month-year with a spelled month is
// also unambiguous, unlike 05/09/2026 (5 Sep in India, 9 May in the US).
export function formatBillDate(dateStr: string, opts: { pad?: boolean; year?: boolean } = {}): string {
  const { pad = true, year = true } = opts;
  const iso = localDateStr(dateStr);
  if (!iso) return 'No date';
  const [y, m, d] = iso.split('-').map(Number);
  const day = pad ? pad2(d) : String(d);
  const mon = MONTH_ABBR[m - 1] ?? '???';
  return year ? `${day} ${mon} ${y}` : `${day} ${mon}`;
}

// Bills saved before the September date fix can hold a raw string such as
// "05/09/2026". The browser reads that US-style (9 May), an Indian invoice
// means 5 September, so the bill may be filed under the wrong month. These
// are flagged for the user to confirm — never moved automatically, because
// an update must not change what the user sees without them deciding.
export function dateNeedsCheck(stored: string): 'unreadable' | 'ambiguous' | null {
  if (typeof stored === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stored)) return null;
  return localDateStr(stored) ? 'ambiguous' : 'unreadable';
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1] ?? '?'} ${y}`;
}

// The AI is asked for YYYY-MM-DD but OCR and models both produce other shapes.
// Anything not understood returns '' — the caller must make the user pick a
// date rather than quietly filing the bill under today.
export function toISODate(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';

  const year4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const build = (y: number, m: number, d: number) => {
    const iso = `${y}-${pad2(m)}-${pad2(d)}`;
    return isValidISODate(iso) ? iso : '';
  };

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return build(+m[1], +m[2], +m[3]);

  // Indian invoices are day-first. JS would read 05/09/2026 as 9 May.
  m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/.exec(s);
  if (m) return build(year4(m[3]), +m[2], +m[1]);

  // 15-Sep-2026, 15 Sep 2026, 15 September 26
  m = /^(\d{1,2})[\s\-.\/]+([A-Za-z]{3,9})[\s\-.\/,]+(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const mi = MONTH_ABBR.findIndex(a => m![2].toLowerCase().startsWith(a.toLowerCase()));
    if (mi >= 0) return build(year4(m[3]), mi + 1, +m[1]);
  }
  return '';
}

// ── Money ────────────────────────────────────────────────────────────────────

// "48,000.00" used to become ₹48: parseFloat stops at the first comma.
// Accepts Indian grouping, a rupee prefix and the "/-" suffix. Anything else
// returns null so the user types the amount rather than trusting a guess.
export function parseAmount(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : null;
  if (typeof raw !== 'string') return null;
  const s = raw.trim()
    .replace(/^(rs\.?|inr|₹)\s*/i, '')
    .replace(/\s*\/-\s*$/, '')
    .replace(/[\s,]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && Number.isFinite(n) ? n : null;
}

export function cutPercentFor(bill: Bill, vendors: Vendor[]): number {
  if (typeof bill.cutPercent === 'number' && Number.isFinite(bill.cutPercent)) return bill.cutPercent;
  return vendors.find(v => v.id === bill.vendorId)?.cutPercent ?? 0;
}

// The one place a commission is computed. Whole rupees per bill, and every
// total is the sum of these lines — so the dashboard, analytics and every
// statement agree to the rupee. (They used to disagree: some summed unrounded
// values and rounded once, others rounded each bill.)
// Rounds through integer paise first so 1005 × 10% is exactly 100.5 → 101,
// never 100.49999… → 100.
export function billCut(bill: Bill, vendors: Vendor[]): number {
  const pct = cutPercentFor(bill, vendors);
  if (!(bill.amount > 0) || !(pct > 0)) return 0;
  return Math.round(Math.round(bill.amount * pct) / 100);
}

export function vendorNameFor(bill: Bill, vendors: Vendor[]): string {
  return vendors.find(v => v.id === bill.vendorId)?.name || bill.vendorName || 'Unknown vendor';
}

export function sumAmount(bills: Bill[]): number {
  return Math.round(bills.reduce((s, b) => s + (b.amount > 0 ? b.amount : 0), 0) * 100) / 100;
}

export function sumCut(bills: Bill[], vendors: Vendor[]): number {
  return bills.reduce((s, b) => s + billCut(b, vendors), 0);
}

// Freeze each existing bill at the rate it is being charged at today, so that
// later vendor edits stop rewriting history. Idempotent: only fills what is
// missing, never changes a value already there, and returns the same array if
// there was nothing to do. A bill whose vendor is already gone is left alone —
// there is no rate to recover.
export function withSnapshots(bills: Bill[], vendors: Vendor[]): Bill[] {
  let changed = false;
  const out = bills.map(b => {
    const hasRate = typeof b.cutPercent === 'number' && Number.isFinite(b.cutPercent);
    if (hasRate && b.vendorName) return b;
    const v = vendors.find(x => x.id === b.vendorId);
    if (!v) return b;
    changed = true;
    return {
      ...b,
      cutPercent: hasRate ? b.cutPercent : v.cutPercent,
      vendorName: b.vendorName || v.name,
    };
  });
  return changed ? out : bills;
}

// ── Vendors ──────────────────────────────────────────────────────────────────

export const normalizeName = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Matches the issuer printed on the bill to a saved vendor. It used to match on
// the first *word* of the hint — for "F & F DECOR" that word is "f", which
// matched any vendor containing an f — and fell back to the first vendor when
// nothing matched, so bills were silently charged at the wrong vendor's rate.
// Now: exact or containment on the normalised name only, and when it is not
// unambiguous it returns '' so the user has to choose.
export function matchVendor(hint: string, vendors: Vendor[]): string {
  const h = normalizeName(hint);
  if (!h) return '';
  const exact = vendors.filter(v => normalizeName(v.name) === h);
  if (exact.length === 1) return exact[0].id;

  // The issuer line contains a vendor's name ("F&F DECOR PVT LTD" contains
  // "F&F Decor"). If it contains several, the longest is the most specific —
  // "F&F Decor" beats a vendor called just "Decor".
  const inHint = vendors
    .map(v => ({ v, n: normalizeName(v.name) }))
    .filter(x => x.n.length >= 4 && h.includes(x.n))
    .sort((a, b) => b.n.length - a.n.length);
  if (inHint.length === 1 || (inHint.length > 1 && inHint[0].n.length > inHint[1].n.length)) return inHint[0].v.id;
  if (inHint.length > 1) return '';

  // The hint is only a fragment of a vendor's name. Fine if exactly one vendor
  // fits; a fragment of several ("Decor" in "F&F Decor" and "Decor Hub") is a
  // guess, and guessing here mis-attributes money.
  if (h.length >= 4) {
    const fragmentOf = vendors.filter(v => normalizeName(v.name).includes(h));
    if (fragmentOf.length === 1) return fragmentOf[0].id;
  }
  return '';
}

// ── Duplicates ───────────────────────────────────────────────────────────────

export function normalizeBillNo(n: string): string {
  return (n || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^0+/, '');
}

function billNoOf(b: Bill): string {
  if (b.billNumber) return normalizeBillNo(b.billNumber);
  // Bills from an early version kept the number in notes as "Bill #123".
  const legacy = b.notes?.match(/Bill\s*#\s*([A-Za-z0-9/\-]+)/i)?.[1];
  return legacy ? normalizeBillNo(legacy) : '';
}

export type DuplicateMatch =
  | { kind: 'exact'; bill: Bill }          // same vendor, same bill number — block
  | { kind: 'likely'; bill: Bill }         // same vendor, date and amount — confirm
  | { kind: 'other_vendor'; bill: Bill };  // same number and amount, other vendor — confirm

// Bill numbers are only unique *per vendor*: each vendor runs its own invoice
// series, so F&F #5159 and RELAX #5159 are different bills. Matching across all
// vendors used to block the second one from ever being saved.
export function findDuplicate(
  candidate: Pick<Bill, 'vendorId' | 'amount' | 'date'> & { billNumber?: string },
  bills: Bill[],
  ignoreId?: string,
): DuplicateMatch | null {
  const nb = normalizeBillNo(candidate.billNumber || '');
  const date = localDateStr(candidate.date);
  const sameMoney = (b: Bill) => Math.abs(b.amount - candidate.amount) < 0.005;
  const others = bills.filter(b => b.id !== ignoreId);

  if (nb) {
    const exact = others.find(b => b.vendorId === candidate.vendorId && billNoOf(b) === nb);
    if (exact) return { kind: 'exact', bill: exact };
  }

  const likely = others.find(b => {
    if (b.vendorId !== candidate.vendorId || localDateStr(b.date) !== date || !sameMoney(b)) return false;
    const bn = billNoOf(b);
    return !(nb && bn && nb !== bn); // two different numbers are two different bills
  });
  if (likely) return { kind: 'likely', bill: likely };

  if (nb) {
    // Same number *and* same amount under another vendor is almost certainly
    // the same paper bill filed under the wrong vendor.
    const other = others.find(b => b.vendorId !== candidate.vendorId && billNoOf(b) === nb && sameMoney(b));
    if (other) return { kind: 'other_vendor', bill: other };
  }
  return null;
}

export function quickExtractBillNumber(rawText: string): string | null {
  const patterns = [
    /Invoice\s*No\.?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Invoice\s*Number\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Bill\s*No\.?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Bill\s*Number\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Inv\.?\s*No\.?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Receipt\s*No\.?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Voucher\s*No\.?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Tax\s*Invoice\s*No\.?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /\bNo\.?\s*[:#]\s*([A-Z0-9][A-Z0-9/\-]{1,24})\b/i,
    // Two-column layouts print the labels first, then the values:
    // "Invoice No Invoice Date : : 5158 26/02/2026" (F & F DECOR's software).
    /Invoice\s*No\.?(?:\s+[A-Za-z.]+){1,3}?\s*(?::\s*){1,3}([A-Z0-9][A-Z0-9/\-]{1,24})/i,
    /Bill\s*No\.?(?:\s+[A-Za-z.]+){1,3}?\s*(?::\s*){1,3}([A-Z0-9][A-Z0-9/\-]{1,24})/i,
  ];
  for (const p of patterns) {
    const num = rawText.match(p)?.[1]?.trim().replace(/[),.;:]+$/, '');
    const isDate = /^\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}$/.test(num || '');
    if (num && !isDate && num.length >= 2 && num.length <= 25 && /\d/.test(num)) return num;
  }
  return null;
}

// Runs on the raw PDF text before the paid AI call, purely to save a credit.
// Only fires when the existing bill's vendor is also named in this document —
// a bare number match across vendors is not evidence of a duplicate.
export function preCheckDuplicate(rawText: string, bills: Bill[], vendors: Vendor[]): { billNo: string; bill: Bill } | null {
  const billNo = quickExtractBillNumber(rawText);
  if (!billNo) return null;
  const nb = normalizeBillNo(billNo);
  const text = normalizeName(rawText);
  const hit = bills.find(b => {
    if (billNoOf(b) !== nb) return false;
    const vn = normalizeName(vendorNameFor(b, vendors));
    return vn.length >= 3 && text.includes(vn);
  });
  return hit ? { billNo, bill: hit } : null;
}

// ── Periods ──────────────────────────────────────────────────────────────────

export type RangePreset = 'this_month' | 'last_month' | 'last_3_months' | 'this_fy' | 'all' | 'custom';

export interface DateRange { from: string; to: string; label: string }

function shiftMonth(y: number, m: number, delta: number): [number, number] {
  const idx = y * 12 + (m - 1) + delta;
  return [Math.floor(idx / 12), (idx % 12) + 1];
}

const monthStart = (y: number, m: number) => `${y}-${pad2(m)}-01`;
const monthEnd = (y: number, m: number) => `${y}-${pad2(m)}-${pad2(daysInMonth(y, m))}`;

// Every preset resolves to explicit dates, and the UI always shows them, so
// "last 3 months" can never mean one thing to the app and another to a vendor.
export function resolveRange(
  preset: RangePreset, today: string, custom?: { from?: string; to?: string },
): DateRange | { error: string } {
  const [y, m] = today.split('-').map(Number);
  switch (preset) {
    case 'this_month':
      return { from: monthStart(y, m), to: monthEnd(y, m), label: `${MONTH_NAMES[m - 1]} ${y}` };
    case 'last_month': {
      const [py, pm] = shiftMonth(y, m, -1);
      return { from: monthStart(py, pm), to: monthEnd(py, pm), label: `${MONTH_NAMES[pm - 1]} ${py}` };
    }
    case 'last_3_months': {
      const [sy, sm] = shiftMonth(y, m, -2);
      const label = sy === y
        ? `${MONTH_ABBR[sm - 1]} to ${MONTH_ABBR[m - 1]} ${y}`
        : `${MONTH_ABBR[sm - 1]} ${sy} to ${MONTH_ABBR[m - 1]} ${y}`;
      return { from: monthStart(sy, sm), to: monthEnd(y, m), label };
    }
    case 'this_fy': {
      // Indian financial year: 1 April – 31 March.
      const start = m >= 4 ? y : y - 1;
      return {
        from: `${start}-04-01`, to: `${start + 1}-03-31`,
        label: `FY ${start}-${String(start + 1).slice(2)}`,
      };
    }
    case 'all':
      return { from: '2000-01-01', to: '2100-12-31', label: 'All time' };
    case 'custom': {
      const from = custom?.from || '', to = custom?.to || '';
      if (!isValidISODate(from) || !isValidISODate(to)) return { error: 'Pick both a start and an end date' };
      if (from > to) return { error: 'The start date is after the end date' };
      return { from, to, label: `${formatBillDate(from)} to ${formatBillDate(to)}` };
    }
  }
}

// ── Statements ───────────────────────────────────────────────────────────────

export interface StatementLine {
  id: string;
  date: string;
  billNumber: string;
  customer: string;
  vendorId: string;
  vendorName: string;
  amount: number;
  cutPercent: number;
  cut: number;
}

export interface VendorTotal { vendorId: string; vendorName: string; count: number; amount: number; cut: number; rates: number[] }

export interface Statement {
  vendorId: string;            // a vendor id, or 'all'
  vendorName: string;          // 'All vendors' when vendorId === 'all'
  from: string;
  to: string;
  periodLabel: string;
  lines: StatementLine[];
  byVendor: VendorTotal[];
  totals: { count: number; amount: number; cut: number };
}

export function buildStatement(
  bills: Bill[], vendors: Vendor[],
  opts: { vendorId: string; from: string; to: string; label?: string },
): Statement {
  const { vendorId, from, to } = opts;
  const picked = bills.filter(b => {
    const d = localDateStr(b.date);
    return d >= from && d <= to && (vendorId === 'all' || b.vendorId === vendorId);
  });

  const lines: StatementLine[] = picked
    .map(b => ({
      id: b.id,
      date: localDateStr(b.date),
      billNumber: b.billNumber || '',
      customer: b.customerName || '',
      vendorId: b.vendorId,
      vendorName: vendorNameFor(b, vendors),
      amount: b.amount,
      cutPercent: cutPercentFor(b, vendors),
      cut: billCut(b, vendors),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.billNumber.localeCompare(b.billNumber, undefined, { numeric: true }));

  const groups = new Map<string, VendorTotal>();
  for (const l of lines) {
    const g = groups.get(l.vendorId) ?? { vendorId: l.vendorId, vendorName: l.vendorName, count: 0, amount: 0, cut: 0, rates: [] };
    g.count += 1;
    g.amount = Math.round((g.amount + l.amount) * 100) / 100;
    g.cut += l.cut;
    if (!g.rates.includes(l.cutPercent)) g.rates.push(l.cutPercent);
    groups.set(l.vendorId, g);
  }
  const byVendor = [...groups.values()].sort((a, b) => b.cut - a.cut || a.vendorName.localeCompare(b.vendorName));

  // For "All time", say which dates the statement actually covers.
  let periodLabel = opts.label || `${formatBillDate(from)} to ${formatBillDate(to)}`;
  if (periodLabel === 'All time' && lines.length) {
    periodLabel = `All time (${formatBillDate(lines[0].date)} to ${formatBillDate(lines[lines.length - 1].date)})`;
  }

  return {
    vendorId,
    vendorName: vendorId === 'all' ? 'All vendors' : (vendors.find(v => v.id === vendorId)?.name || lines[0]?.vendorName || 'Unknown vendor'),
    from, to, periodLabel,
    lines,
    byVendor,
    totals: {
      count: lines.length,
      amount: Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100,
      cut: lines.reduce((s, l) => s + l.cut, 0),
    },
  };
}

// ── Imported data ────────────────────────────────────────────────────────────

// Strict: for files from outside (backup restore). Anything that would later
// crash the UI or poison a total is dropped, not repaired.
export function sanitizeImportedBill(raw: any): Bill | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.vendorId !== 'string' || !raw.vendorId) return null;
  if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount) || raw.amount <= 0) return null;
  // Keep the date exactly as stored. Converting a legacy "05/09/2026" here
  // would run it through new Date() (US order: 9 May) and erase the "check"
  // flag; dropping an unreadable one would lose a bill the app itself keeps.
  // Only an ISO-shaped date that is not a real day (2026-02-31) is rejected —
  // the app can never produce one, so it means a damaged file.
  if (typeof raw.date !== 'string' || !raw.date.trim() || raw.date.length > 40) return null;
  const date = raw.date.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && !isValidISODate(date)) return null;
  const str = (v: any, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const pct = typeof raw.cutPercent === 'number' && Number.isFinite(raw.cutPercent) && raw.cutPercent >= 0 && raw.cutPercent <= 100
    ? raw.cutPercent : undefined;
  return {
    id: raw.id.slice(0, 64),
    vendorId: raw.vendorId.slice(0, 64),
    customerName: str(raw.customerName, 200) ?? '',
    amount: raw.amount,
    date,
    notes: str(raw.notes, 500),
    billNumber: str(raw.billNumber, 40),
    confidence: ['high', 'medium', 'low'].includes(raw.confidence) ? raw.confidence : 'medium',
    ...(pct !== undefined ? { cutPercent: pct } : {}),
    ...(str(raw.vendorName, 200) ? { vendorName: str(raw.vendorName, 200) } : {}),
    ...(str(raw.createdAt, 40) ? { createdAt: str(raw.createdAt, 40) } : {}),
  };
}

// Lenient: for data already on the phone. Never drops a bill — that is the
// user's financial record — only fills fields whose absence would crash the UI.
export function normalizeStoredBill(b: any): Bill {
  return {
    ...b,
    customerName: typeof b?.customerName === 'string' ? b.customerName : '',
    confidence: ['high', 'medium', 'low'].includes(b?.confidence) ? b.confidence : 'medium',
  };
}

export function newId(prefix: string): string {
  const uuid = (globalThis.crypto as any)?.randomUUID?.();
  return uuid ? `${prefix}_${uuid}` : `${prefix}${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeImportedVendor(raw: any): Vendor | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  if (typeof raw.cutPercent !== 'number' || !Number.isFinite(raw.cutPercent) || raw.cutPercent < 0 || raw.cutPercent > 100) return null;
  return {
    id: raw.id.slice(0, 64),
    name: raw.name.trim().slice(0, 120),
    cutPercent: raw.cutPercent,
    color: typeof raw.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw.color) ? raw.color : '#9B7E6B',
    ...(typeof raw.notes === 'string' ? { notes: raw.notes.slice(0, 500) } : {}),
  };
}

// ── Backup files ─────────────────────────────────────────────────────────────

export const BACKUP_MARKER = 'BillerPRO';

export interface BackupData {
  user?: { name?: string; email?: string; businessName?: string };
  vendors: Vendor[];
  bills: Bill[];
  monthlyTarget?: number;
  rejected: number;   // records in the file that failed validation
}

// Throws on anything that is not recognisably a BillerPRO backup, so a
// mis-picked file can never touch real data. Individual bad records inside a
// genuine backup are dropped and counted rather than failing the whole file.
export function parseBackupJSON(text: string): BackupData {
  let raw: any;
  try { raw = JSON.parse(text); } catch { throw new Error('That file is not readable JSON.'); }
  if (!raw || typeof raw !== 'object') throw new Error('That file is not a BillerPRO backup.');
  if (raw._app && raw._app !== BACKUP_MARKER) throw new Error('That backup is from a different app.');
  if (!Array.isArray(raw.bills) || !Array.isArray(raw.vendors)) throw new Error('That file is not a BillerPRO backup.');

  const bills = raw.bills.map(sanitizeImportedBill).filter(Boolean) as Bill[];
  const vendors = raw.vendors.map(sanitizeImportedVendor).filter(Boolean) as Vendor[];
  if (bills.length === 0 && vendors.length === 0) throw new Error('That backup is empty.');

  const s = (v: any) => (typeof v === 'string' ? v.slice(0, 120) : undefined);
  const u = raw.user && typeof raw.user === 'object' ? raw.user : {};
  return {
    user: { name: s(u.name), email: s(u.email), businessName: s(u.businessName) },
    vendors, bills,
    monthlyTarget: typeof raw.monthlyTarget === 'number' && Number.isFinite(raw.monthlyTarget) && raw.monthlyTarget >= 0
      ? raw.monthlyTarget : undefined,
    rejected: (raw.bills.length - bills.length) + (raw.vendors.length - vendors.length),
  };
}

// Bills present on both sides: keep whichever was changed most recently, so
// an edit made on another device reaches this one. Local timestamps are
// updatedAt/createdAt; Drive files carry _savedAt from when they were written.
// A record with no timestamp at all never overrides one that has one.
export function mergeNewest<T extends { id: string }>(current: T[], incoming: T[], stamp: (r: T) => string): T[] {
  const byId = new Map(current.map(r => [r.id, r]));
  for (const r of incoming) {
    const have = byId.get(r.id);
    if (!have || (stamp(r) && stamp(r) > stamp(have))) byId.set(r.id, have ? { ...have, ...r } : r);
  }
  return [...byId.values()];
}

// Merge by id. Records already on the phone always win: restoring an older
// backup, or pulling from a second device, can add what is missing but never
// overwrite or delete what is here.
export function mergeById<T extends { id: string }>(current: T[], incoming: T[]): { merged: T[]; added: number; skipped: number } {
  const have = new Set(current.map(r => r.id));
  const fresh: T[] = [];
  let skipped = 0;
  for (const r of incoming) {
    if (have.has(r.id)) { skipped++; continue; }
    have.add(r.id);
    fresh.push(r);
  }
  return { merged: [...current, ...fresh], added: fresh.length, skipped };
}
