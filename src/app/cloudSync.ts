// ─────────────────────────────────────────────────────────────────────────────
// Cloud sync engine — pure logic, no React, no network library.
//
// Every bill, vendor and the profile is one record on the server, keyed by
// kind + id. The phone remembers a fingerprint of the version the server is
// known to hold ("known"); any record whose fingerprint differs has changed
// here and is queued ("pending") with the time the change was first seen.
// Both sides keep the newest change of each record (last writer wins), and a
// delete travels as a marker so it reaches the other phone.
//
// What this never does: delete or overwrite a record on this phone unless the
// server holds a NEWER change to that same record. First sign-in on a phone
// full of bills uploads them; it does not replace them.
//
// The tests in cloudSync.test.mjs run this against the real SQL in
// supabase/schema.sql (Postgres in WASM), with two simulated phones.
// ─────────────────────────────────────────────────────────────────────────────
import { type Bill, type Vendor, normalizeStoredBill, normalizeName, sanitizeImportedVendor } from './ledger.ts';

export interface SyncData {
  bills: Bill[];
  vendors: Vendor[];
  user: { name: string; email: string; businessName: string };
  monthlyTarget: number;
}

export interface Pending {
  at: string;            // when this change was first seen here (ISO)
  fp: string | null;     // fingerprint of the changed record; null = deleted here
}

export interface CloudBook {
  userId: string | null; // the account this phone's records were last synced with
  email: string;
  cursor: string | null; // server_at of the newest row pulled
  known: Record<string, string>;   // key -> "fingerprint|server's updated_at"
  pending: Record<string, Pending>;
  lastSyncAt: string | null;
}

export type Kind = 'bill' | 'vendor' | 'profile';

export interface Row {
  kind: Kind;
  id: string;
  data: any;
  updated_at: string;
  deleted?: boolean;
  server_at?: string;
}

export interface Backend {
  push(rows: Row[]): Promise<Row[]>;                          // returns the server's copy of every row it refused
  pull(since: string | null, limit: number): Promise<Row[]>;  // server_at >= since, oldest first
}

export const emptyBook = (): CloudBook =>
  ({ userId: null, email: '', cursor: null, known: {}, pending: {}, lastSyncAt: null });

// Accepts whatever was stored; anything malformed restarts bookkeeping, which
// is safe: every record then counts as "first seen" and merges by timestamp.
export function readBook(raw: any): CloudBook {
  const b = raw && typeof raw === 'object' ? raw : {};
  const obj = (v: any) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  if (typeof b.userId !== 'string' || !obj(b.known) || !obj(b.pending)) return emptyBook();
  return {
    userId: b.userId,
    email: typeof b.email === 'string' ? b.email : '',
    cursor: typeof b.cursor === 'string' ? b.cursor : null,
    known: b.known,
    pending: b.pending,
    lastSyncAt: typeof b.lastSyncAt === 'string' ? b.lastSyncAt : null,
  };
}

// Signing in. Same account: carry on where it left off. Another account:
// start over, so this phone's records merge into that account by timestamp.
export function link(book: CloudBook, userId: string, email: string): CloudBook {
  return book.userId === userId ? { ...book, email } : { ...emptyBook(), userId, email };
}

// ── Fingerprints ─────────────────────────────────────────────────────────────

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// Key order independent (Postgres jsonb reorders keys), undefined skipped.
function canon(v: any): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
}

// cyrb53: 53-bit hash. Only compares versions of the same record, so a
// collision (≈1 in 9e15) would at worst delay one push until the next edit.
function hash(str: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// Records are immutable in the app (every edit makes a new object), so a
// record's fingerprint can be cached by identity.
const fpCache = new WeakMap<object, string>();
export function fp(rec: object): string {
  let f = fpCache.get(rec);
  if (f === undefined) { f = hash(canon(rec)); fpCache.set(rec, f); }
  return f;
}

// ── Time ─────────────────────────────────────────────────────────────────────

const EPOCH = '1970-01-01T00:00:00.000Z';

// Postgres returns microseconds ("…:00.123456+00:00"); not every browser
// parses more than three fractional digits.
export function toMs(s: unknown): number {
  if (typeof s !== 'string') return 0;
  const n = Date.parse(s.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(n) ? n : 0;
}
const iso = (ms: number) => new Date(ms).toISOString();

// What the server is known to hold for a record: its fingerprint and stamp.
const kFp = (book: CloudBook, k: string) => (has(book.known, k) ? book.known[k].split('|')[0] : null);
const kMs = (book: CloudBook, k: string) => (has(book.known, k) ? toMs(book.known[k].split('|')[1]) : 0);
const kVal = (f: string, at: string) => `${f}|${at}`;

// Stamp for a change to a record the server already has. Always later than
// the server's copy, so an edit made after syncing wins even if this phone's
// clock runs behind the phone that made the previous change.
const after = (now: string, book: CloudBook, k: string) => iso(Math.max(toMs(now), kMs(book, k) + 1));

// Stamp for a record the server has never confirmed (first sign-in, or new).
// A bill carries its own edit/creation time; anything without one loses to
// any copy the server already has (ties go to the server), so a fresh
// phone's placeholder profile or a stale backup never overwrites the account.
function ownStamp(k: string, rec: any, now: string): string {
  if (!k.startsWith('bill:')) return EPOCH;
  const ms = Math.max(toMs(rec.updatedAt), toMs(rec.createdAt));
  return ms ? iso(Math.min(ms, toMs(now))) : EPOCH;
}

// ── Records ──────────────────────────────────────────────────────────────────

const PROFILE = 'profile:main';
const keyOf = (kind: string, id: string) => `${kind}:${id}`;

const profileOf = (d: SyncData) => ({
  name: d.user?.name || '',
  businessName: d.user?.businessName || '',
  email: d.user?.email || '',
  monthlyTarget: d.monthlyTarget || 0,
});

function localRecords(d: SyncData): Map<string, any> {
  const m = new Map<string, any>();
  for (const b of d.bills) m.set(keyOf('bill', b.id), b);
  for (const v of d.vendors) m.set(keyOf('vendor', v.id), v);
  m.set(PROFILE, profileOf(d));
  return m;
}

// Rows come from this account's own phones, so this is lenient like
// normalizeStoredBill (a bill is a financial record: keep it), but enforces
// the types the UI relies on. Unreadable rows are skipped, never applied.
export function fromRow(kind: string, id: string, data: any): any | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (kind === 'bill') {
    if (typeof data.vendorId !== 'string') return null;
    const b: any = normalizeStoredBill({ ...data, id });
    b.amount = typeof data.amount === 'number' && Number.isFinite(data.amount) ? data.amount : 0;
    b.date = typeof data.date === 'string' ? data.date : '';
    for (const f of ['notes', 'billNumber', 'vendorName', 'createdAt', 'updatedAt']) {
      if (b[f] !== undefined && typeof b[f] !== 'string') delete b[f];
    }
    if (b.cutPercent !== undefined && !(typeof b.cutPercent === 'number' && Number.isFinite(b.cutPercent))) delete b.cutPercent;
    return b;
  }
  if (kind === 'vendor') return sanitizeImportedVendor({ ...data, id });
  if (kind === 'profile') {
    const s = (v: any) => (typeof v === 'string' ? v.slice(0, 200) : '');
    const t = data.monthlyTarget;
    return {
      name: s(data.name), businessName: s(data.businessName), email: s(data.email),
      monthlyTarget: typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : 0,
    };
  }
  return null;
}

// ── Step 1: notice local changes ─────────────────────────────────────────────
// Run soon after every change (and before each sync). Returns the same book
// object when nothing changed.
export function observe(d: SyncData, book: CloudBook, now: string): CloudBook {
  if (!book.userId) return book;
  const local = localRecords(d);
  let pending: Record<string, Pending> | null = null;
  const put = (k: string, p?: Pending) => {
    pending ??= { ...book.pending };
    if (p) pending[k] = p; else delete pending[k];
  };

  for (const [k, rec] of local) {
    const f = fp(rec);
    const p = book.pending[k];
    if (kFp(book, k) === f) { if (p) put(k); continue; }    // matches the server again
    if (p && p.fp === f) continue;                           // already queued
    put(k, { fp: f, at: has(book.known, k) ? after(now, book, k) : ownStamp(k, rec, now) });
  }
  for (const k of Object.keys(book.known)) {
    if (!local.has(k) && book.pending[k]?.fp !== null) put(k, { fp: null, at: after(now, book, k) });
  }
  // Added and removed again before it ever reached the server: nothing to send.
  for (const k of Object.keys(book.pending)) {
    if (!local.has(k) && !has(book.known, k) && book.pending[k].fp !== null) put(k);
  }
  return pending ? { ...book, pending } : book;
}

// ── Step 2: what to upload ───────────────────────────────────────────────────

export interface Sent { k: string; fp: string | null; at: string }

const MAX_BYTES = 90_000;   // the server refuses rows over 100 kB
const bytes = (s: string) => new TextEncoder().encode(s).length;

export function outbox(d: SyncData, book: CloudBook, limit = 500, exclude?: Set<string>) {
  const local = localRecords(d);
  const rows: Row[] = [];
  const sent: Sent[] = [];
  let tooBig = 0;
  for (const [k, p] of Object.entries(book.pending)) {
    if (rows.length >= limit) break;
    if (exclude?.has(k)) continue;
    const i = k.indexOf(':');
    const kind = k.slice(0, i) as Kind, id = k.slice(i + 1);
    const rec = local.get(k);
    if (p.fp === null) {
      if (rec) continue;             // came back (Undo); the next observe sorts it out
      rows.push({ kind, id, data: {}, updated_at: p.at, deleted: true });
      sent.push({ k, fp: null, at: p.at });
    } else {
      if (!rec) continue;
      // ponytail: an oversized record (pasted essay in notes) stays on this
      // phone and in backups rather than blocking every other record.
      if (id.length > 80 || bytes(JSON.stringify(rec)) > MAX_BYTES) { tooBig++; continue; }
      rows.push({ kind, id, data: rec, updated_at: p.at, deleted: false });
      sent.push({ k, fp: fp(rec), at: p.at });
    }
  }
  return { rows, sent, tooBig };
}

// After a push succeeded: the server now holds what was sent (or something
// newer, which comes back as a refused row and is applied next).
export function markPushed(book: CloudBook, sent: Sent[]): CloudBook {
  const known = { ...book.known }, pending = { ...book.pending };
  for (const s of sent) {
    if (s.fp === null) delete known[s.k]; else known[s.k] = kVal(s.fp, s.at);
    if (pending[s.k] && pending[s.k].fp === s.fp) delete pending[s.k];
  }
  return { ...book, known, pending };
}

// ── Step 3: apply rows from the server ───────────────────────────────────────

export function applyRows(d: SyncData, book: CloudBook, rows: Row[], now: string): { data: SyncData; book: CloudBook } {
  const known = { ...book.known }, pending = { ...book.pending };
  const bills = new Map(d.bills.map(b => [b.id, b]));
  const vendors = new Map(d.vendors.map(v => [v.id, v]));
  let profile = profileOf(d);
  let profileChanged = false;
  const hadBill = new Set(d.bills.map(b => b.id));
  const freshIds: string[] = [];
  let dataChanged = false;
  let sawVendor = false;

  const current = (kind: Kind, id: string): any =>
    kind === 'bill' ? bills.get(id) : kind === 'vendor' ? vendors.get(id) : profile;

  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !['bill', 'vendor', 'profile'].includes(row.kind)) continue;
    if (row.kind === 'profile' && row.id !== 'main') continue;
    const k = keyOf(row.kind, row.id);
    const rec = row.deleted ? null : fromRow(row.kind, row.id, row.data);
    if (!row.deleted && !rec) continue;                       // unreadable: leave this phone's copy alone
    if (row.deleted && row.kind === 'profile') continue;      // the profile is never deleted

    if (row.kind === 'vendor' && rec) sawVendor = true;
    const local = current(row.kind, row.id);
    const localFp = local ? fp(local) : null;
    const rowFp = rec ? fp(rec) : null;
    const setKnown = () => { if (rowFp === null) delete known[k]; else known[k] = kVal(rowFp, row.updated_at); };

    if (localFp === rowFp) {                                  // already identical
      setKnown();
      if (pending[k] && pending[k].fp === localFp) delete pending[k];
      continue;
    }

    const was = { ...book, known };
    let remoteWins = localFp === kFp(was, k);                 // unchanged here since last sync
    if (!remoteWins) {
      const p = pending[k];
      const localAt = p && p.fp === localFp ? p.at : (local && !has(known, k) ? ownStamp(k, local, now) : after(now, was, k));
      remoteWins = toMs(row.updated_at) >= toMs(localAt);     // ties go to the server, as in push_records
      // Keep this phone's newer change queued with the stamp it won with.
      if (!remoteWins) pending[k] = { fp: localFp, at: localAt };
    }
    setKnown();
    if (!remoteWins) continue;

    delete pending[k];
    dataChanged = true;
    if (row.kind === 'bill') {
      if (!rec) bills.delete(row.id);
      else { if (!hadBill.has(row.id)) freshIds.push(row.id); bills.set(row.id, rec); }
    } else if (row.kind === 'vendor') {
      if (!rec) vendors.delete(row.id); else vendors.set(row.id, rec);
    } else {
      profile = rec;
      profileChanged = true;
    }
  }

  // Same vendor added on two phones (typically: vendors typed on a new phone
  // before signing in) arrives as two vendors with different ids. Same name
  // and same rate means same vendor: keep one, move the other's bills to it.
  // Keep the one the server already had, so old bills stay where they are;
  // between two the server has, the smaller id, so every phone picks the same.
  // A different rate is never merged: that could change how new bills are
  // charged without anyone deciding it.
  if (sawVendor) {
    const groups = new Map<string, Vendor[]>();
    for (const v of vendors.values()) {
      const g = `${normalizeName(v.name) || v.name.trim().toLowerCase()}|${v.cutPercent}`;
      groups.set(g, [...(groups.get(g) || []), v]);
    }
    const moveTo = new Map<string, string>();
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const serverHas = (v: Vendor) => (has(known, keyOf('vendor', v.id)) ? 0 : 1);
      g.sort((a, b) => serverHas(a) - serverHas(b) || (a.id < b.id ? -1 : 1));
      for (const v of g.slice(1)) { vendors.delete(v.id); moveTo.set(v.id, g[0].id); }
    }
    if (moveTo.size) {
      for (const [id, b] of bills) if (moveTo.has(b.vendorId)) bills.set(id, { ...b, vendorId: moveTo.get(b.vendorId)! });
      dataChanged = true;
    }
  }

  const nextBook = { ...book, known, pending };
  if (!dataChanged) return { data: d, book: nextBook };
  const hadVendor = new Set(d.vendors.map(v => v.id));
  return {
    data: {
      ...d,
      // New bills first (the app lists newest first); existing order kept.
      bills: [...[...new Set(freshIds)].filter(id => bills.has(id)).map(id => bills.get(id)!),
              ...d.bills.filter(b => bills.has(b.id)).map(b => bills.get(b.id)!)],
      vendors: [...d.vendors.filter(v => vendors.has(v.id)).map(v => vendors.get(v.id)!),
                ...[...vendors.values()].filter(v => !hadVendor.has(v.id))],
      ...(profileChanged ? {
        user: { ...d.user, name: profile.name, businessName: profile.businessName, email: profile.email },
        monthlyTarget: profile.monthlyTarget,
      } : {}),
    },
    book: nextBook,
  };
}

// ── One full sync: push what changed here, then pull what changed elsewhere ──

export interface SyncIO {
  read(): { data: SyncData; book: CloudBook };
  // Must apply fn to the LATEST state (React: setState(prev => …)), since the
  // user can keep editing while a request is in flight.
  update(fn: (data: SyncData, book: CloudBook) => { data: SyncData; book: CloudBook }): void;
  now(): string;
}

export const PAGE = 1000;
const OVERLAP_MS = 120_000;   // re-read the last 2 minutes: a write can commit after a later-stamped one

export async function syncOnce(io: SyncIO, backend: Backend) {
  io.update((d, b) => ({ data: d, book: observe(d, b, io.now()) }));
  if (!io.read().book.userId) throw new Error('Not linked to an account');

  // Pull first, oldest first, page by page. On a new phone this brings the
  // account's vendors in before this phone uploads its own (see the merge in
  // applyRows), so a vendor typed before signing in is not uploaded twice.
  const start = io.read().book.cursor;
  let since = start ? iso(Math.max(0, toMs(start) - OVERLAP_MS)) : null;
  let cursor = start;
  let pulled = 0;
  const seen = new Set<string>();
  for (;;) {
    const rows = await backend.pull(since, PAGE);
    const fresh = rows.filter(r => {
      const s = `${r.kind}:${r.id}@${r.server_at}`;
      return seen.has(s) ? false : (seen.add(s), true);
    });
    if (fresh.length) {
      const now = io.now();
      io.update((d, b) => applyRows(d, b, fresh, now));
      pulled += fresh.length;
    }
    const last = rows[rows.length - 1]?.server_at;
    if (last && toMs(last) >= toMs(cursor)) cursor = last;
    // ponytail: paging by server_at assumes fewer than PAGE rows share one
    // microsecond timestamp — always true for one person's bills.
    if (rows.length < PAGE || !fresh.length) break;
    since = last!;
  }

  io.update((d, b) => ({ data: d, book: { ...b, cursor } }));

  // Then push (noticing first anything the pull changed, e.g. merged vendors).
  // `done` makes this safe even if read() lags behind update() (React
  // applies state on its next render).
  io.update((d, b) => ({ data: d, book: observe(d, b, io.now()) }));
  let pushed = 0, tooBig = 0;
  const done = new Set<string>();
  for (;;) {
    const { data, book } = io.read();
    const out = outbox(data, book, 500, done);
    tooBig = out.tooBig;
    if (!out.rows.length) break;
    const refused = await backend.push(out.rows);
    const now = io.now();
    io.update((d, b) => applyRows(d, markPushed(b, out.sent), Array.isArray(refused) ? refused : [], now));
    out.sent.forEach(s => done.add(s.k));
    pushed += out.rows.length;
  }

  const at = io.now();
  io.update((d, b) => ({ data: d, book: { ...b, lastSyncAt: at } }));
  return { pushed, pulled, tooBig };
}
