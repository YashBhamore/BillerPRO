import React, { useState, useMemo } from 'react';
import { Search, X, Receipt, AlertTriangle } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useApp, localMonthStr, formatBillDate } from '../store';
import { vendorNameFor, MONTH_NAMES, dateNeedsCheck } from '../ledger';
import { BillDetailSheet } from './BillDetailSheet';

function formatCurrency(val: number) {
  return '₹' + val.toLocaleString('en-IN');
}

function extractBillNoFromNotes(notes?: string): string {
  if (!notes) return '';
  const match = notes.match(/Bill\s*#\s*([A-Za-z0-9][A-Za-z0-9/_\-.]*)/i);
  return match?.[1]?.trim() || '';
}

function getBillNumber(bill: any): string {
  const direct = typeof bill.billNumber === 'string' ? bill.billNumber.trim() : '';
  if (direct) return direct;
  return extractBillNoFromNotes(bill.notes);
}

export function AllBills() {
  const { state, getVendor, setActiveTab, cutFor } = useApp();
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedVendor, setSelectedVendor] = useState<string | null>(null);
  const [selectedBill, setSelectedBill] = useState<string | null>(null);

  const filteredBills = useMemo(() => {
    let bills = [...state.bills];
    if (selectedVendor) bills = bills.filter(b => b.vendorId === selectedVendor);
    if (search) {
      const q = search.toLowerCase();
      bills = bills.filter(b => {
        const billNo = getBillNumber(b).toLowerCase();
        return (
          (b.customerName || '').toLowerCase().includes(q) ||
          vendorNameFor(b, state.vendors).toLowerCase().includes(q) ||
          b.amount.toString().includes(q) ||
          billNo.includes(q)
        );
      });
    }
    return bills.sort((a, b) => b.date.localeCompare(a.date));
  }, [state.bills, state.vendors, selectedVendor, search]);

  const grouped = useMemo(() => {
    const map: Record<string, typeof filteredBills> = {};
    filteredBills.forEach(b => {
      // Shared helper so grouping matches the dashboard's month filter exactly
      const key = localMonthStr(b.date);
      if (!map[key]) map[key] = [];
      map[key].push(b);
    });
    return Object.entries(map).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filteredBills]);


  return (
    <div className="min-h-full px-5 pt-6 pb-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h2 className="text-[var(--text-primary)]" style={{ fontSize: 22, fontWeight: 700 }}>All Bills</h2>
          <p className="text-[var(--text-muted)]" style={{ fontSize: 14 }}>{filteredBills.length} bills found</p>
        </div>
        <button
          onClick={() => setSearchOpen(!searchOpen)}
          className="w-10 h-10 rounded-xl flex items-center justify-center transition-all hover:bg-[var(--bg-secondary)]"
          style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}
        >
          {searchOpen ? <X className="w-5 h-5 text-[var(--text-secondary)]" /> : <Search className="w-5 h-5 text-[var(--text-secondary)]" />}
        </button>
      </div>

      {searchOpen && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} className="mb-4">
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by vendor, customer, amount..."
            className="w-full px-4 py-3.5 rounded-xl text-[var(--text-primary)] outline-none focus:border-[#D97757] focus:ring-2 focus:ring-[#D97757]/10 transition-all"
            style={{ fontSize: 16, background: 'var(--bg-card)', border: '1px solid var(--border)' }}
            autoFocus
          />
        </motion.div>
      )}

      {(() => {
        const n = state.bills.filter(b => dateNeedsCheck(b.date)).length;
        return n > 0 ? (
          <div className="flex items-start gap-2 rounded-xl px-3 py-2.5 mb-3" style={{ background: '#FBF5E8', border: '1px solid rgba(212,168,83,0.35)' }}>
            <AlertTriangle className="w-4 h-4 flex-shrink-0" style={{ color: '#B57D52', marginTop: 1 }} />
            <p style={{ fontSize: 13, color: '#8B6A3E', margin: 0 }}>
              {n} older bill{n > 1 ? 's have dates' : ' has a date'} to confirm, marked <strong>check</strong> below. Tap to review.
            </p>
          </div>
        ) : null;
      })()}

      {/* Filter chips */}
      <div className="flex gap-2 overflow-x-auto pb-4 mb-2" style={{ scrollbarWidth: 'none' }}>
        <button
          onClick={() => setSelectedVendor(null)}
          className="px-4 py-2 rounded-full flex-shrink-0 whitespace-nowrap transition-all"
          style={{
            fontSize: 14, fontWeight: 600,
            background: !selectedVendor ? 'var(--text-primary)' : 'var(--bg-card)',
            color: !selectedVendor ? 'var(--bg-card)' : 'var(--text-secondary)',
            border: !selectedVendor ? 'none' : '1px solid var(--border)',
            boxShadow: !selectedVendor ? '0 4px 12px rgba(26,24,22,0.15)' : 'none',
          }}
        >
          All ({state.bills.length})
        </button>
        {state.vendors.map(v => (
          <button
            key={v.id}
            onClick={() => setSelectedVendor(selectedVendor === v.id ? null : v.id)}
            className="px-4 py-2 rounded-full flex-shrink-0 whitespace-nowrap transition-all"
            style={{
              fontSize: 14, fontWeight: 600,
              background: selectedVendor === v.id ? v.color : 'var(--bg-card)',
              color: selectedVendor === v.id ? 'var(--bg-card)' : 'var(--text-secondary)',
              border: selectedVendor === v.id ? 'none' : '1px solid var(--border)',
              boxShadow: selectedVendor === v.id ? `0 4px 12px ${v.color}55` : 'none',
            }}
          >
            {v.name}
          </button>
        ))}
      </div>

      {/* Bills List */}
      {grouped.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4" style={{ background: 'var(--bg-secondary)' }}>
            <Receipt className="w-8 h-8 text-[#C4BFB6]" />
          </div>
          <p className="text-[var(--text-primary)] mb-1" style={{ fontSize: 18, fontWeight: 600 }}>No bills found</p>
          <p className="text-[var(--text-muted)] mb-5" style={{ fontSize: 15 }}>Upload your first bill to get started</p>
          <button
            onClick={() => setActiveTab('upload')}
            className="px-6 py-3 rounded-xl text-white"
            style={{ background: 'linear-gradient(135deg, #D97757, #C4613C)', fontSize: 16, fontWeight: 600 }}
          >
            Upload Bill
          </button>
        </div>
      ) : (
        grouped.map(([monthKey, bills]) => {
          const [y, m] = monthKey.split('-');
          const monthName = monthKey ? `${MONTH_NAMES[Number(m) - 1]} ${y}` : 'Needs a date';
          const monthTotal = bills.reduce((s, b) => s + b.amount, 0);
          return (
            <div key={monthKey} className="mb-5">
              {/* Stays pinned while scrolling through the month */}
              <div className="flex items-center justify-between mb-2.5 -mx-5 px-5 py-2"
                style={{ position: 'sticky', top: 0, zIndex: 5, background: 'var(--bg-glass, rgba(250,249,246,0.88))', backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)' }}>
                <p className="text-[var(--text-primary)]" style={{ fontSize: 16, fontWeight: 750, margin: 0 }}>{monthName}</p>
                <p className="text-[var(--text-muted)]" style={{ fontSize: 13, margin: 0, fontVariantNumeric: 'tabular-nums' }}>
                  {bills.length} bill{bills.length === 1 ? '' : 's'} · {formatCurrency(monthTotal)}
                </p>
              </div>
              <div className="space-y-2.5">
                {bills.map((b, idx) => {
                  const vendor = getVendor(b.vendorId);
                  const cut = cutFor(b);
                  const check = dateNeedsCheck(b.date);
                  const undated = check === 'unreadable';
                  const billNo = getBillNumber(b);
                  return (
                    <motion.div
                      key={b.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(idx, 10) * 0.03 }}
                      whileTap={{ scale: 0.98 }}
                      onClick={() => setSelectedBill(b.id)}
                      className="rounded-2xl px-4 py-3.5 cursor-pointer transition-shadow hover:shadow-md relative overflow-hidden"
                      style={{
                        background: 'var(--bg-card)',
                        boxShadow: '0 1px 2px rgba(26,24,22,0.04), 0 4px 14px rgba(26,24,22,0.04)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <span aria-hidden style={{ position: 'absolute', left: 0, top: 10, bottom: 10, width: 3, borderRadius: 999, background: vendor?.color || 'var(--border)' }} />
                      <div className="flex items-center justify-between gap-3 mb-1">
                        <span className="text-[var(--text-primary)] truncate" style={{ fontSize: 16, fontWeight: 650 }}>{vendorNameFor(b, state.vendors)}{vendor ? '' : ' (deleted)'}</span>
                        <span className="text-[var(--text-muted)] flex-shrink-0" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>
                          {undated
                            ? <span className="inline-flex items-center gap-1" style={{ color: '#B57D52' }}><AlertTriangle className="w-3.5 h-3.5" /> Fix date</span>
                            : <>{formatBillDate(b.date, { pad: false, year: false })}{check === 'ambiguous' && <span style={{ color: '#B57D52', fontWeight: 600 }}> · check</span>}</>}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <span className="text-[var(--text-muted)] block truncate" style={{ fontSize: 14 }}>{b.customerName}</span>
                          {billNo && (
                            <span className="block" style={{ fontSize: 11, color: '#ADA79F', marginTop: 1 }}>
                              Bill #{billNo}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-col items-end flex-shrink-0" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          <span className="text-[var(--text-primary)]" style={{ fontSize: 17, fontWeight: 750, whiteSpace: 'nowrap', letterSpacing: '-0.01em' }}>{formatCurrency(b.amount)}</span>
                          <span className="px-1.5 rounded-md" style={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', color: '#5C9A6F', background: 'rgba(92,154,111,0.12)', marginTop: 2 }}>+{formatCurrency(cut)}</span>
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}

      <BillDetailSheet billId={selectedBill} onClose={() => setSelectedBill(null)} />
    </div>
  );
}
