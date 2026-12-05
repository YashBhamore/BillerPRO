import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Portal } from './Portal';
import { Pencil, Trash2, X, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { useApp } from '../store';
import {
  formatBillDate, isValidISODate, localDateStr, parseAmount, findDuplicate,
  cutPercentFor, vendorNameFor, billCut, dateNeedsCheck, toISODate, type DuplicateMatch,
} from '../ledger';

const inr = (n: number) => '₹' + n.toLocaleString('en-IN');

// View, edit and delete one bill.
//  - Edit used to be a button with no handler: fixing a typo meant deleting
//    the bill and rescanning it, which also cost an AI credit.
//  - Delete used to be a single tap with no way back. It now needs a second
//    tap, and is followed by an Undo.
//  - A bill whose vendor was deleted used to be impossible to open at all.
export function BillDetailSheet({ billId, onClose }: { billId: string | null; onClose: () => void }) {
  const { state, getVendor, updateBill, deleteBill, restoreBill } = useApp();
  const bill = billId ? state.bills.find(b => b.id === billId) ?? null : null;

  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [armedDelete, setArmedDelete] = useState(false);
  const disarm = useRef<ReturnType<typeof setTimeout>>();
  const [date, setDate] = useState('');
  const [billNo, setBillNo] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [customer, setCustomer] = useState('');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('');
  const [dup, setDup] = useState<DuplicateMatch | null>(null);

  useEffect(() => {
    setMode('view'); setArmedDelete(false); setDup(null);
    if (!bill) return;
    const iso = dateNeedsCheck(bill.date) ? toISODate(bill.date) : localDateStr(bill.date);
    setDate(isValidISODate(iso) ? iso : '');
    setBillNo(bill.billNumber || '');
    setVendorId(bill.vendorId);
    setCustomer(bill.customerName || '');
    setAmount(String(bill.amount));
    setRate(String(cutPercentFor(bill, state.vendors)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billId]);
  useEffect(() => () => clearTimeout(disarm.current), []);

  if (!bill) return <AnimatePresence />;

  const liveVendor = getVendor(bill.vendorId);
  const vendorLabel = vendorNameFor(bill, state.vendors) + (liveVendor ? '' : ' (deleted)');
  const check = dateNeedsCheck(bill.date);
  const dateOk = check !== 'unreadable';
  const suggested = check === 'ambiguous' ? toISODate(bill.date) : '';
  const vendorOptions = [
    ...state.vendors.map(v => ({ id: v.id, name: v.name })),
    ...(liveVendor ? [] : [{ id: bill.vendorId, name: vendorLabel }]),
  ];

  function onDelete() {
    if (!armedDelete) {
      setArmedDelete(true);
      clearTimeout(disarm.current);
      disarm.current = setTimeout(() => setArmedDelete(false), 4000);
      return;
    }
    const removed = deleteBill(bill!.id);
    onClose();
    if (removed) {
      toast('Bill deleted', {
        description: `${inr(removed.amount)} · ${removed.customerName || 'no name'}`,
        action: { label: 'Undo', onClick: () => { restoreBill(removed); toast.success('Bill restored'); } },
        duration: 8000,
      });
    }
  }

  function onSave(force = false) {
    const amt = parseAmount(amount);
    const r = Number(rate);
    if (!isValidISODate(date)) return toast.error('Pick a valid bill date');
    if (!vendorId) return toast.error('Choose a vendor');
    if (!customer.trim()) return toast.error('Customer name is required');
    if (!amt) return toast.error('Enter a valid amount');
    if (rate.trim() === '' || !Number.isFinite(r) || r < 0 || r > 100) return toast.error('Commission must be between 0 and 100%');

    const match = findDuplicate({ vendorId, billNumber: billNo.trim(), amount: amt, date }, state.bills, bill!.id);
    if (match?.kind === 'exact') {
      return toast.error(`Bill #${billNo.trim()} is already saved for this vendor (${formatBillDate(match.bill.date)})`);
    }
    if (match && !force) { setDup(match); return; }

    const v = getVendor(vendorId);
    updateBill(bill!.id, {
      date,
      billNumber: billNo.trim() || undefined,
      vendorId,
      vendorName: v?.name ?? bill!.vendorName,
      customerName: customer.trim(),
      amount: amt,
      cutPercent: r,
      confidence: 'high', // checked by a person now
    });
    setDup(null);
    setMode('view');
    toast.success('Bill updated');
  }

  const field: React.CSSProperties = {
    width: '100%', padding: '11px 12px', borderRadius: 11, fontSize: 16, boxSizing: 'border-box',
    background: 'var(--bg-secondary)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none',
  };
  const lbl: React.CSSProperties = { display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', margin: '0 0 5px' };

  return (
    <Portal><AnimatePresence>
      <motion.div key="bd-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        className="fixed inset-0 bg-black/30 backdrop-blur-sm z-50" onClick={onClose} />
      <motion.div key="bd-sheet" role="dialog" aria-modal="true" aria-label="Bill details"
        initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 30, stiffness: 300 }}
        className="fixed bottom-0 left-0 right-0 rounded-t-3xl z-50 overflow-y-auto"
        style={{ background: 'var(--bg-card)', boxShadow: '0 -8px 30px rgba(26,24,22,0.1)', maxHeight: 'calc(88vh - var(--kb, 0px))', maxWidth: 430, margin: '0 auto', bottom: 'var(--kb, 0px)' }}>
        <div className="flex justify-center pt-3 pb-1"><div className="w-10 h-1 rounded-full bg-[var(--border)]" /></div>
        <div className="px-6" style={{ paddingBottom: 'max(28px, calc(20px + env(safe-area-inset-bottom)))' }}>
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-[var(--text-primary)]" style={{ fontSize: 21, fontWeight: 700, margin: 0 }}>
              {mode === 'edit' ? 'Edit bill' : 'Bill details'}
            </h3>
            <button onClick={onClose} aria-label="Close" className="p-1.5"><X className="w-5 h-5 text-[var(--text-muted)]" /></button>
          </div>

          {mode === 'view' ? (
            <>
              {check === 'ambiguous' && (
                <div className="flex items-start gap-2 rounded-xl p-3 mb-3" style={{ background: '#FBF5E8', border: '1px solid rgba(212,168,83,0.35)' }}>
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" style={{ color: '#B57D52', marginTop: 2 }} />
                  <p style={{ fontSize: 13, color: '#8B6A3E', margin: 0 }}>
                    This date was saved as "{bill.date}", which can mean two different days. It is filed under <strong>{formatBillDate(bill.date)}</strong>.
                    {suggested && <> On an Indian invoice it means <strong>{formatBillDate(suggested)}</strong>.</>} Tap Edit to confirm the right date.
                  </p>
                </div>
              )}
              {!dateOk && (
                <div className="flex items-start gap-2 rounded-xl p-3 mb-3" style={{ background: '#FBF5E8', border: '1px solid rgba(212,168,83,0.35)' }}>
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" style={{ color: '#B57D52', marginTop: 2 }} />
                  <p style={{ fontSize: 13, color: '#8B6A3E', margin: 0 }}>
                    This bill's date ("{bill.date}") couldn't be read, so it doesn't appear in any month. Tap Edit to set it.
                  </p>
                </div>
              )}
              <div className="mb-4">
                {[
                  { label: 'Date', value: dateOk ? formatBillDate(bill.date) : 'Not set' },
                  ...(bill.billNumber ? [{ label: 'Bill No.', value: `#${bill.billNumber}` }] : []),
                  { label: 'Vendor', value: vendorLabel },
                  { label: 'Customer', value: bill.customerName || 'Not given' },
                  { label: 'Amount', value: inr(bill.amount) },
                  { label: 'Commission rate', value: `${cutPercentFor(bill, state.vendors)}%` },
                ].map(row => (
                  <div key={row.label} className="flex items-center justify-between py-3" style={{ borderBottom: '1px solid var(--border)' }}>
                    <span className="text-[var(--text-muted)]" style={{ fontSize: 15 }}>{row.label}</span>
                    <span className="text-[var(--text-primary)] text-right" style={{ fontSize: 16, fontWeight: 600, marginLeft: 12 }}>{row.value}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-xl p-4 mb-5" style={{ background: '#EEF5F0', border: '1px solid rgba(92,154,111,0.15)' }}>
                <p className="text-[#5C9A6F]" style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
                  Your earning: {inr(billCut(bill, state.vendors))}
                </p>
              </div>
              <div className="flex gap-3">
                <button onClick={() => setMode('edit')}
                  className="flex-1 py-3.5 rounded-xl flex items-center justify-center gap-2 text-[var(--text-secondary)]"
                  style={{ fontSize: 16, fontWeight: 500, background: 'var(--bg-secondary)', border: '1px solid var(--border)' }}>
                  <Pencil className="w-4 h-4" /> Edit
                </button>
                <button onClick={onDelete}
                  className="flex-1 py-3.5 rounded-xl flex items-center justify-center gap-2"
                  style={{
                    fontSize: armedDelete ? 14 : 16, fontWeight: armedDelete ? 700 : 500,
                    background: armedDelete ? '#C45C4A' : '#FBF0EE', color: armedDelete ? '#fff' : '#C45C4A',
                    border: '1px solid rgba(196,92,74,0.15)',
                  }}>
                  <Trash2 className="w-4 h-4" /> {armedDelete ? 'Tap again to delete' : 'Delete'}
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div>
                <label style={lbl}>Bill date</label>
                <input type="date" value={date} onChange={e => { setDate(e.target.value); setDup(null); }} style={field} />
              </div>
              <div>
                <label style={lbl}>Bill / invoice no.</label>
                <input value={billNo} onChange={e => { setBillNo(e.target.value); setDup(null); }} placeholder="Optional" style={field} />
              </div>
              <div>
                <label style={lbl}>Vendor</label>
                <select value={vendorId} style={field}
                  onChange={e => {
                    setVendorId(e.target.value); setDup(null);
                    const v = getVendor(e.target.value);
                    if (v) setRate(String(v.cutPercent)); // moving vendor: take their rate (still editable)
                  }}>
                  <option value="">Select vendor</option>
                  {vendorOptions.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
              </div>
              <div>
                <label style={lbl}>Customer</label>
                <input value={customer} onChange={e => setCustomer(e.target.value)} style={field} />
              </div>
              <div className="grid gap-3" style={{ gridTemplateColumns: '1.6fr 1fr' }}>
                <div>
                  <label style={lbl}>Amount (₹)</label>
                  <input inputMode="decimal" value={amount} onChange={e => { setAmount(e.target.value); setDup(null); }} style={field} />
                </div>
                <div>
                  <label style={lbl}>Commission %</label>
                  <input inputMode="decimal" value={rate} onChange={e => setRate(e.target.value)} style={field} />
                </div>
              </div>
              {(() => {
                const a = parseAmount(amount), r = Number(rate);
                return a && Number.isFinite(r) && r >= 0 && r <= 100 ? (
                  <p style={{ fontSize: 13, color: '#5C9A6F', margin: 0 }}>
                    Earning: {inr(billCut({ ...bill, amount: a, cutPercent: r }, state.vendors))}
                  </p>
                ) : null;
              })()}

              {dup && (
                <div className="rounded-xl p-3" style={{ background: '#FBF5E8', border: '1px solid rgba(212,168,83,0.35)' }}>
                  <p style={{ fontSize: 13, color: '#8B6A3E', margin: 0 }}>
                    {dup.kind === 'other_vendor'
                      ? `The same bill number and amount is already saved under ${vendorNameFor(dup.bill, state.vendors)}.`
                      : `A bill for ${inr(dup.bill.amount)} on ${formatBillDate(dup.bill.date)} is already saved for this vendor.`}
                    {' '}Save anyway?
                  </p>
                </div>
              )}

              <div className="flex gap-3 pt-1">
                <button onClick={() => { setMode('view'); setDup(null); }}
                  className="flex-1 py-3.5 rounded-xl text-[var(--text-secondary)]"
                  style={{ fontSize: 15, fontWeight: 600, background: 'var(--bg-secondary)', border: '1px solid var(--border)' }}>
                  Cancel
                </button>
                <button onClick={() => onSave(!!dup)}
                  className="flex-1 py-3.5 rounded-xl text-white"
                  style={{ fontSize: 15, fontWeight: 700, background: dup ? '#B57D52' : 'linear-gradient(135deg, #5C9A6F, #4A8A5D)', border: 'none' }}>
                  {dup ? 'Save anyway' : 'Save changes'}
                </button>
              </div>
            </div>
          )}
        </div>
      </motion.div>
    </AnimatePresence></Portal>
  );
}
