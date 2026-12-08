import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Portal } from './Portal';
import { X, Share2, Download, CalendarDays, FileSpreadsheet, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { useApp } from '../store';
import {
  buildStatement, resolveRange, todayISO, formatBillDate,
  type RangePreset,
} from '../ledger';
import { statementFile, shareOrDownload, downloadFile } from '../statementXlsx';

const PRESETS: { key: RangePreset; label: string }[] = [
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'last_3_months', label: 'Last 3 months' },
  { key: 'this_fy', label: 'This FY' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom' },
];

const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');

// jsPDF is ~400 KB, so it is fetched when the sheet opens, not with the app.
// By the time a period is picked it has arrived, and the file can still be
// built synchronously inside the tap (see makeFile).
type PdfModule = typeof import('../statementPdf');
let pdfLoad: Promise<PdfModule> | null = null;
const loadPdf = () => (pdfLoad ??= import('../statementPdf').catch(err => { pdfLoad = null; throw err; }));

export interface ExportSheetProps {
  open: boolean;
  onClose: () => void;
  initialVendorId?: string;           // vendor id or 'all'
  initialPreset?: RangePreset;
  initialFrom?: string;
  initialTo?: string;
}

// One place to build a commission statement: pick a vendor (or all), pick a
// period, see exactly what will be sent, then share it to WhatsApp or download.
export function ExportSheet({ open, onClose, initialVendorId, initialPreset, initialFrom, initialTo }: ExportSheetProps) {
  const { state } = useApp();
  const [vendorId, setVendorId] = useState(initialVendorId || 'all');
  const [preset, setPreset] = useState<RangePreset>(initialPreset || 'this_month');
  const [from, setFrom] = useState(initialFrom || '');
  const [to, setTo] = useState(initialTo || '');
  const [format, setFormat] = useState<'pdf' | 'xlsx'>('pdf');
  const [pdf, setPdf] = useState<PdfModule | 'loading' | 'failed'>('loading');

  const fetchPdf = () => { setPdf('loading'); loadPdf().then(setPdf, () => setPdf('failed')); };
  useEffect(() => { if (open && typeof pdf !== 'object') fetchPdf(); }, [open]);

  // Re-seed whenever the sheet is opened from a different place (e.g. with
  // the filters currently applied in Analytics).
  useEffect(() => {
    if (!open) return;
    setVendorId(initialVendorId || 'all');
    setPreset(initialPreset || 'this_month');
    setFrom(initialFrom || '');
    setTo(initialTo || '');
  }, [open, initialVendorId, initialPreset, initialFrom, initialTo]);

  // Vendors that still exist, plus any that were deleted but still have bills —
  // their history is still owed and still needs a statement.
  const vendorOptions = useMemo(() => {
    const live = state.vendors.map(v => ({ id: v.id, name: v.name, color: v.color, deleted: false }));
    const known = new Set(live.map(v => v.id));
    const gone = new Map<string, string>();
    for (const b of state.bills) {
      if (!known.has(b.vendorId) && !gone.has(b.vendorId)) gone.set(b.vendorId, b.vendorName || 'Unknown vendor');
    }
    return [...live, ...[...gone].map(([id, name]) => ({ id, name, color: '#9B7E6B', deleted: true }))];
  }, [state.vendors, state.bills]);

  const range = useMemo(() => resolveRange(preset, todayISO(), { from, to }), [preset, from, to]);
  const rangeError = 'error' in range ? range.error : null;

  const stmt = useMemo(() => {
    if ('error' in range) return null;
    return buildStatement(state.bills, state.vendors, { vendorId, ...range });
  }, [state.bills, state.vendors, vendorId, range]);

  const empty = !stmt || stmt.totals.count === 0;
  const pdfReady = typeof pdf === 'object';
  const blocked = empty || (format === 'pdf' && !pdfReady);
  const kind = format === 'pdf' ? 'PDF' : 'Excel file';
  const scopeName = vendorId === 'all' ? 'all vendors' : (vendorOptions.find(v => v.id === vendorId)?.name || 'this vendor');

  // Built synchronously inside the tap: Android drops the share gesture if
  // anything is awaited before navigator.share.
  function makeFile() {
    if (!stmt || blocked) return null;
    const opts = { preparedBy: state.user.businessName || state.user.name || undefined };
    try {
      return format === 'pdf' && typeof pdf === 'object' ? pdf.statementPdfFile(stmt, opts) : statementFile(stmt, opts);
    } catch {
      toast.error('Could not create the statement');
      return null;
    }
  }

  function share() {
    const file = makeFile();
    if (!file || !stmt) return;
    const text = `${stmt.vendorName} commission statement, ${stmt.periodLabel}: `
      + `${stmt.totals.count} bill${stmt.totals.count === 1 ? '' : 's'}, ${inr(stmt.totals.amount)} billed, commission ${inr(stmt.totals.cut)}.`;
    shareOrDownload(file, text)
      .then(r => { if (r !== 'cancelled') toast.success(r === 'shared' ? 'Statement shared' : `Downloaded ${file.name}`); })
      .catch(() => toast.error('Could not create the statement'));
  }

  function download() {
    const file = makeFile();
    if (!file) return;
    downloadFile(file);
    toast.success(`Downloaded ${file.name}`);
  }

  const chip = (active: boolean): React.CSSProperties => ({
    padding: '8px 13px', borderRadius: 10, fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0,
    cursor: 'pointer', border: active ? 'none' : '1px solid var(--border)',
    background: active ? 'var(--text-primary)' : 'var(--bg-card)',
    color: active ? 'var(--bg-card)' : 'var(--text-secondary)',
  });
  const label: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: '0 0 8px' };
  const dateInput: React.CSSProperties = {
    width: '100%', padding: '11px 12px', borderRadius: 11, fontSize: 16, boxSizing: 'border-box',
    background: 'var(--bg-secondary)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none',
  };

  return (
    <Portal><AnimatePresence>
      {open && (
        <>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}
            style={{ position: 'fixed', inset: 0, background: 'rgba(26,24,22,0.4)', backdropFilter: 'blur(2px)', zIndex: 100 }} />
          <div style={{ position: 'fixed', bottom: 'var(--kb, 0px)', left: 0, right: 0, zIndex: 101, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
            <motion.div
              role="dialog" aria-modal="true" aria-label="Create statement"
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 300 }}
              style={{
                width: '100%', maxWidth: 430, borderRadius: '22px 22px 0 0', background: 'var(--bg-card)',
                boxShadow: '0 -8px 30px rgba(26,24,22,0.12)', pointerEvents: 'all', overflowY: 'auto', maxHeight: 'calc(90vh - var(--kb, 0px))',
                padding: '18px 20px', paddingBottom: 'max(28px, calc(20px + env(safe-area-inset-bottom)))',
              }}>
              <div style={{ width: 40, height: 4, borderRadius: 9999, background: 'var(--border)', margin: '0 auto 16px' }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <FileText style={{ width: 20, height: 20, color: '#5C9A6F' }} />
                  <h3 style={{ fontSize: 19, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>Create statement</h3>
                </div>
                <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                  <X style={{ width: 19, height: 19, color: 'var(--text-muted)' }} />
                </button>
              </div>

              {/* Vendor */}
              <p style={label}>VENDOR</p>
              <div style={{ display: 'flex', gap: 7, overflowX: 'auto', paddingBottom: 4, marginBottom: 16, scrollbarWidth: 'none' }}>
                <button style={chip(vendorId === 'all')} onClick={() => setVendorId('all')}>All vendors</button>
                {vendorOptions.map(v => (
                  <button key={v.id} style={chip(vendorId === v.id)} onClick={() => setVendorId(v.id)}>
                    {v.name}{v.deleted ? ' (deleted)' : ''}
                  </button>
                ))}
              </div>

              {/* Period */}
              <p style={label}>PERIOD</p>
              <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginBottom: 10 }}>
                {PRESETS.map(p => (
                  <button key={p.key} style={chip(preset === p.key)} onClick={() => setPreset(p.key)}>{p.label}</button>
                ))}
              </div>
              {preset === 'custom' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                  <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>From
                    <input type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} style={{ ...dateInput, marginTop: 4 }} />
                  </label>
                  <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>To
                    <input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} style={{ ...dateInput, marginTop: 4 }} />
                  </label>
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: rangeError ? '#C45C4A' : 'var(--text-secondary)', marginBottom: 16 }}>
                <CalendarDays style={{ width: 15, height: 15, flexShrink: 0 }} />
                {rangeError
                  ? rangeError
                  : preset === 'all' ? (stmt?.periodLabel || 'All time')
                  : `${formatBillDate(stmt!.from)} to ${formatBillDate(stmt!.to)}`}
              </div>

              {/* Preview — exactly what the vendor will receive */}
              {stmt && (
                <div style={{ borderRadius: 14, padding: 14, marginBottom: 16, background: empty ? 'var(--bg-secondary)' : '#EEF5F0', border: empty ? '1px solid var(--border)' : '1px solid rgba(92,154,111,0.2)' }}>
                  {empty ? (
                    <p style={{ fontSize: 14, color: 'var(--text-muted)', margin: 0, textAlign: 'center' }}>
                      No bills for {scopeName} in this period.
                    </p>
                  ) : (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                        <div>
                          <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '0 0 2px' }}>
                            {stmt.totals.count} bill{stmt.totals.count === 1 ? '' : 's'} · {inr(stmt.totals.amount)} billed
                          </p>
                          <p style={{ fontSize: 13, color: '#5C9A6F', fontWeight: 600, margin: 0 }}>Commission due</p>
                        </div>
                        <p style={{ fontSize: 26, fontWeight: 700, color: '#5C9A6F', margin: 0, letterSpacing: '-0.01em' }}>{inr(stmt.totals.cut)}</p>
                      </div>
                      {vendorId === 'all' && stmt.byVendor.length > 0 && (
                        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid rgba(92,154,111,0.2)' }}>
                          {stmt.byVendor.map(g => (
                            <div key={g.vendorId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '3px 0', color: 'var(--text-secondary)' }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginRight: 8 }}>
                                {g.vendorName} <span style={{ color: 'var(--text-muted)' }}>· {g.count}</span>
                              </span>
                              <span style={{ fontWeight: 600, flexShrink: 0 }}>{inr(g.cut)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {vendorId !== 'all' && stmt.byVendor[0]?.rates.length > 1 && (
                        <p style={{ fontSize: 12, color: '#B57D52', margin: '8px 0 0' }}>
                          Rate changed during this period. Each bill uses the rate it was saved with.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Format: PDF for sending (opens on any phone, can't be edited), Excel for working with the numbers */}
              <p style={label}>FORMAT</p>
              <div role="radiogroup" aria-label="File format"
                style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, padding: 4, borderRadius: 13, background: 'var(--bg-secondary)', marginBottom: 6 }}>
                {([['pdf', 'PDF', FileText], ['xlsx', 'Excel', FileSpreadsheet]] as const).map(([key, name, Icon]) => {
                  const on = format === key;
                  return (
                    <button key={key} role="radio" aria-checked={on} onClick={() => setFormat(key)}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '9px 0',
                        borderRadius: 10, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 650,
                        background: on ? 'var(--bg-card)' : 'transparent', color: on ? 'var(--text-primary)' : 'var(--text-muted)',
                        boxShadow: on ? '0 1px 3px rgba(26,24,22,0.10)' : 'none',
                      }}>
                      <Icon style={{ width: 15, height: 15, color: on ? (key === 'pdf' ? '#C45C4A' : '#5C9A6F') : 'currentColor' }} /> {name}
                    </button>
                  );
                })}
              </div>
              <p style={{ fontSize: 12, color: format === 'pdf' && pdf === 'failed' ? '#C45C4A' : 'var(--text-muted)', margin: '0 0 14px', minHeight: 16 }}>
                {format === 'xlsx' ? 'For working with the numbers in Excel or Sheets.'
                  : pdf === 'failed' ? <>PDF needs internet the first time. <button onClick={fetchPdf} style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', fontSize: 12, fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}>Try again</button></>
                  : pdf === 'loading' ? 'Getting PDF ready…'
                  : 'Opens on any phone. Not editable like Excel.'}
              </p>

              <button onClick={share} disabled={blocked}
                style={{
                  width: '100%', padding: '15px 0', borderRadius: 14, border: 'none', fontSize: 16, fontWeight: 700,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                  cursor: blocked ? 'not-allowed' : 'pointer', color: '#fff',
                  background: blocked ? '#C4BFB6' : 'linear-gradient(135deg, #5C9A6F, #4A8A5D)',
                }}>
                <Share2 style={{ width: 17, height: 17 }} /> Share {format === 'pdf' ? 'PDF' : 'Excel'}
              </button>
              <button onClick={download} disabled={blocked}
                style={{
                  width: '100%', marginTop: 8, padding: '12px 0', borderRadius: 13, fontSize: 14, fontWeight: 600,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                  background: 'transparent', border: '1px solid var(--border)',
                  color: blocked ? '#C4BFB6' : 'var(--text-secondary)', cursor: blocked ? 'not-allowed' : 'pointer',
                }}>
                <Download style={{ width: 15, height: 15 }} /> Download {kind}
              </button>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence></Portal>
  );
}
