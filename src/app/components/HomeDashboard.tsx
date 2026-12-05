import React, { useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Plus, Pencil, X, Users, IndianRupee, Percent, TrendingUp, LogOut } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Portal } from './Portal';
import { useApp, localMonthStr } from '../store';
import { CircularProgress } from './CircularProgress';
import { CountUp } from './CountUp';
import { RateChangeOption } from './RateChangeOption';
import { vendorNameFor } from '../ledger';
import { toast } from 'sonner';

function formatFull(val: number) {
  return '₹' + val.toLocaleString('en-IN');
}

function formatShort(val: number) {
  if (val >= 100000) return '₹' + (val / 100000).toFixed(1) + 'L';
  if (val >= 1000) return '₹' + (val / 1000).toFixed(1) + 'K';
  return '₹' + val.toLocaleString('en-IN');
}

// Exact rupees wherever they fit (₹9,959 rather than ₹10.0K); only amounts of
// ten lakh and more are shortened, to two decimals.
function formatTile(val: number) {
  return val >= 1000000 ? '₹' + (val / 100000).toFixed(2) + 'L' : formatFull(val);
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function HomeDashboard() {
  const {
    state, getVendor, getBillsForMonth, getEarningsForMonth,
    getTotalBillsForMonth, setSelectedMonth, addVendor, updateVendor,
    setActiveTab, logout, cutFor,
  } = useApp();

  const [year, month] = state.selectedMonth.split('-').map(Number);
  const monthBills = useMemo(() => getBillsForMonth(state.selectedMonth), [getBillsForMonth, state.selectedMonth]);
  const totalEarnings = useMemo(() => getEarningsForMonth(state.selectedMonth), [getEarningsForMonth, state.selectedMonth]);
  const totalBills = useMemo(() => getTotalBillsForMonth(state.selectedMonth), [getTotalBillsForMonth, state.selectedMonth]);
  const avgCutPercent = useMemo(() => {
    if (totalBills === 0) return 0;
    return (totalEarnings / totalBills) * 100;
  }, [totalEarnings, totalBills]);

  const progress = state.monthlyTarget > 0 ? Math.min((totalEarnings / state.monthlyTarget) * 100, 100) : 0;

  const getMotivation = () => {
    const p = Math.round(progress);
    if (p >= 100) return { text: 'Target Achieved!', emoji: '🎉' };
    if (p >= 75) return { text: `${formatFull(Math.round(state.monthlyTarget - totalEarnings))} to go!`, emoji: '🎯' };
    if (p >= 50) return { text: 'Past halfway!', emoji: '⚡' };
    if (p >= 25) return { text: 'Building momentum!', emoji: '🔥' };
    return { text: 'Keep going!', emoji: '💪' };
  };
  const motivation = getMotivation();

  const [showVendorSheet, setShowVendorSheet] = useState(false);
  const [editingVendor, setEditingVendor] = useState<string | null>(null);
  const [vendorName, setVendorName] = useState('');
  const [vendorCut, setVendorCut] = useState('');
  const [applyExisting, setApplyExisting] = useState(false);

  const openAddVendor = () => { setEditingVendor(null); setVendorName(''); setVendorCut(''); setApplyExisting(false); setShowVendorSheet(true); };
  const openEditVendor = (id: string) => {
    const v = state.vendors.find(v => v.id === id);
    if (!v) return;
    setEditingVendor(id); setVendorName(v.name); setVendorCut(String(v.cutPercent)); setApplyExisting(false); setShowVendorSheet(true);
  };
  const saveVendor = () => {
    if (!vendorName || !vendorCut) { toast.error('Fill all fields'); return; }
    const cut = parseFloat(vendorCut);
    if (isNaN(cut) || cut <= 0 || cut > 100) { toast.error('Cut % must be between 1 and 100'); return; }
    if (editingVendor) { updateVendor(editingVendor, vendorName.trim(), cut, undefined,
        applyExisting && cut !== state.vendors.find(v => v.id === editingVendor)?.cutPercent); toast.success('Vendor updated'); }
    else { addVendor(vendorName.trim(), cut); toast.success('Vendor added'); }
    setShowVendorSheet(false);
  };

  const vendorEarnings = useMemo(() => {
    const map: Record<string, { total: number; cut: number; count: number }> = {};
    // Include bills whose vendor has been deleted: their commission is in the
    // month's total, so the rows must show it too or they won't add up.
    monthBills.forEach(b => {
      if (!map[b.vendorId]) map[b.vendorId] = { total: 0, cut: 0, count: 0 };
      map[b.vendorId].total += b.amount;
      map[b.vendorId].cut += cutFor(b);
      map[b.vendorId].count++;
    });
    return map;
  }, [monthBills, getVendor, cutFor]);

  // A zero dashboard is ambiguous: it can mean "nothing this month" or "your
  // bills are filed under a different month and you are looking at the wrong
  // one". Say which, and offer one tap to get there.
  const elsewhere = useMemo(() => {
    if (monthBills.length > 0 || state.bills.length === 0) return null;
    const latest = state.bills.reduce((a, b) =>
      (localMonthStr(b.date) > localMonthStr(a.date) ? b : a));
    const m = localMonthStr(latest.date);
    if (!m) return null;
    const [y, mo] = m.split('-').map(Number);
    return { count: state.bills.length, month: m, label: `${MONTHS[mo - 1]} ${y}` };
  }, [monthBills, state.bills]);

  const prevMonth = () => {
    const d = new Date(year, month - 2, 1);
    setSelectedMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  const nextMonth = () => {
    const d = new Date(year, month, 1);
    setSelectedMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };

  return (
    <div className="pb-5 px-5 pt-6">
      {/* Greeting, month switcher, exit */}
      <div className="flex items-start justify-between mb-4">
        <div className="min-w-0">
          <p className="text-[var(--text-muted)]" style={{ fontSize: 13, fontWeight: 500, margin: 0 }}>
            {greeting()}{state.user.name ? `, ${state.user.name.split(' ')[0]}` : ''}
          </p>
          <p className="text-[var(--text-primary)] truncate" style={{ fontSize: 22, fontWeight: 800, letterSpacing: '-0.02em', margin: '2px 0 0' }}>
            {state.user.businessName || 'BillerPRO'}
          </p>
        </div>
        <motion.button
          whileTap={{ scale: 0.9 }}
          onClick={logout}
          className="w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0"
          style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}
          title="Lock app"
          aria-label="Lock app"
        >
          <LogOut className="w-[17px] h-[17px] text-[var(--text-muted)]" />
        </motion.button>
      </div>

      <div className="flex items-center justify-between rounded-full p-1 mb-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
        <motion.button whileTap={{ scale: 0.88 }} onClick={prevMonth} aria-label="Previous month"
          className="w-9 h-9 rounded-full flex items-center justify-center active:bg-[var(--bg-muted)]">
          <ChevronLeft className="w-5 h-5 text-[var(--text-secondary)]" />
        </motion.button>
        <AnimatePresence mode="wait" initial={false}>
          <motion.h2
            key={state.selectedMonth}
            initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16 }}
            className="text-[var(--text-primary)]" style={{ fontSize: 16, fontWeight: 700, margin: 0 }}
          >
            {MONTHS[month - 1]} {year}
          </motion.h2>
        </AnimatePresence>
        <motion.button whileTap={{ scale: 0.88 }} onClick={nextMonth} aria-label="Next month"
          className="w-9 h-9 rounded-full flex items-center justify-center active:bg-[var(--bg-muted)]">
          <ChevronRight className="w-5 h-5 text-[var(--text-secondary)]" />
        </motion.button>
      </div>

      {/* No bills in this month, but there are bills elsewhere */}
      {elsewhere && (
        <button
          onClick={() => setSelectedMonth(elsewhere.month)}
          className="w-full rounded-xl px-4 py-3 mb-4 flex items-center justify-between text-left"
          style={{ background: '#FDF5F0', border: '1px solid rgba(217,119,87,0.25)' }}
        >
          <div>
            <p className="text-[#D97757]" style={{ fontSize: 14, fontWeight: 600, margin: 0 }}>
              No bills in {MONTHS[month - 1]} {year}
            </p>
            <p className="text-[var(--text-muted)]" style={{ fontSize: 12, margin: '2px 0 0' }}>
              You have {elsewhere.count} bill{elsewhere.count > 1 ? 's' : ''} saved. The latest is in {elsewhere.label}
            </p>
          </div>
          <span className="text-[#D97757] flex-shrink-0" style={{ fontSize: 13, fontWeight: 700 }}>
            Go →
          </span>
        </button>
      )}

      {/* Monthly Target */}
      <motion.div
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
        className="rounded-3xl p-5 mb-5 flex flex-col items-center relative overflow-hidden"
        style={{
          background: 'radial-gradient(120% 80% at 50% 0%, var(--hero-glow, rgba(217,119,87,0.10)) 0%, transparent 60%), var(--bg-card)',
          boxShadow: '0 1px 2px rgba(26,24,22,0.04), 0 10px 30px rgba(26,24,22,0.06)',
          border: '1px solid var(--border)',
        }}
      >
        <div className="flex items-center justify-between w-full mb-3">
          <span className="text-[var(--text-primary)]" style={{ fontSize: 16, fontWeight: 600 }}>Monthly Target</span>
          <button onClick={() => setActiveTab('settings')} className="text-[#D97757]" style={{ fontSize: 14, fontWeight: 600 }}>Edit</button>
        </div>
        <CircularProgress
          progress={progress}
          size={168}
          strokeWidth={12}
          earned={Math.round(totalEarnings)}
          target={state.monthlyTarget}
          format={formatFull}
        />
        <div className="flex items-center gap-2 mt-3 px-4 py-1.5 rounded-full" style={{ background: 'var(--bg-secondary)' }}>
          <span style={{ fontSize: 15 }}>{motivation.emoji}</span>
          <span className="text-[var(--text-secondary)]" style={{ fontSize: 14, fontWeight: 500 }}>{motivation.text}</span>
        </div>
      </motion.div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 gap-3 mb-5">
        {[
          { icon: IndianRupee, label: 'Total Bills', num: Math.round(totalBills), fmt: formatTile, color: '#D97757', bg: 'rgba(217,119,87,0.12)', tab: 'bills' },
          { icon: TrendingUp, label: 'Earnings', num: Math.round(totalEarnings), fmt: formatTile, color: '#5C9A6F', bg: 'rgba(92,154,111,0.13)', tab: 'analytics' },
          { icon: Users, label: 'Vendors', num: state.vendors.length, fmt: (n: number) => String(n), color: '#D4A853', bg: 'rgba(212,168,83,0.15)', tab: 'settings' },
          { icon: Percent, label: 'Avg Cut', num: Math.round(avgCutPercent * 10), fmt: (n: number) => (n / 10).toFixed(1) + '%', color: '#9B7E6B', bg: 'rgba(155,126,107,0.14)', tab: 'analytics' },
        ].map((stat, i) => (
          <motion.button
            key={stat.label}
            onClick={() => setActiveTab(stat.tab)}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05 }}
            whileTap={{ scale: 0.97 }}
            className="rounded-2xl p-3.5 flex flex-col items-start gap-2.5 text-left"
            style={{ background: 'var(--bg-card)', boxShadow: '0 1px 2px rgba(26,24,22,0.04), 0 6px 18px rgba(26,24,22,0.04)', border: '1px solid var(--border)' }}
          >
            <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: stat.bg }}>
              <stat.icon className="w-[17px] h-[17px]" style={{ color: stat.color }} />
            </div>
            <div className="min-w-0 w-full">
              <p className="text-[var(--text-muted)]" style={{ fontSize: 12, fontWeight: 500 }}>{stat.label}</p>
              <p className="text-[var(--text-primary)]" style={{ fontSize: 18, fontWeight: 750, letterSpacing: '-0.02em', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                <CountUp value={stat.num} format={stat.fmt} />
              </p>
            </div>
          </motion.button>
        ))}
      </div>

      {/* Vendors & Commission */}
      <div className="mb-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-[var(--text-primary)]" style={{ fontSize: 18, fontWeight: 700 }}>Vendors & Commission</h3>
          <button
            onClick={openAddVendor}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[#D97757] active:opacity-70"
            style={{ fontSize: 14, fontWeight: 600, background: '#FDF5F0' }}
          >
            <Plus className="w-4 h-4" /> Add
          </button>
        </div>
        <div className="space-y-2.5">
          {state.vendors.map((vendor, i) => {
            const ve = vendorEarnings[vendor.id];
            return (
              <motion.div
                key={vendor.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.03 }}
                className="rounded-2xl px-4 py-3 flex items-center gap-3"
                style={{ background: 'var(--bg-card)', boxShadow: '0 1px 2px rgba(26,24,22,0.04)', border: '1px solid var(--border)' }}
              >
                <div
                  className="w-10 h-10 rounded-full flex items-center justify-center text-white flex-shrink-0"
                  style={{ background: `linear-gradient(135deg, ${vendor.color}cc, ${vendor.color})`, fontSize: 14, fontWeight: 700, boxShadow: `0 4px 10px ${vendor.color}44` }}
                >
                  {vendor.name.split(/\s+/).filter(w => /^[\p{L}\p{N}]/u.test(w)).map(w => [...w][0]).join('').substring(0, 2).toUpperCase() || '?'}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[var(--text-primary)] truncate" style={{ fontSize: 15, fontWeight: 650, margin: 0 }}>{vendor.name}</p>
                    {ve && (
                      <span className="text-[#5C9A6F] flex-shrink-0" style={{ fontSize: 14, fontWeight: 750, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                        +{formatTile(Math.round(ve.cut))}
                      </span>
                    )}
                  </div>
                  <p className="text-[var(--text-muted)] truncate" style={{ fontSize: 12, margin: '1px 0 0' }}>
                    <span style={{ color: vendor.color, fontWeight: 700 }}>{vendor.cutPercent}%</span>
                    {' · '}
                    {ve ? `${ve.count} bill${ve.count === 1 ? '' : 's'} · ${formatTile(Math.round(ve.total))}` : 'No bills this month'}
                  </p>
                  {ve && totalEarnings > 0 && (
                    <div className="mt-1.5 h-1 rounded-full overflow-hidden" style={{ background: 'var(--bg-muted)' }}>
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${Math.max(4, (ve.cut / totalEarnings) * 100)}%` }}
                        transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1], delay: 0.1 + i * 0.04 }}
                        style={{ height: '100%', borderRadius: 999, background: vendor.color }}
                      />
                    </div>
                  )}
                </div>
                <button onClick={() => openEditVendor(vendor.id)} className="p-1.5 rounded-md active:bg-[var(--bg-secondary)]">
                  <Pencil className="w-4 h-4 text-[#C4BFB6]" />
                </button>

              </motion.div>
            );
          })}
          {Object.entries(vendorEarnings)
            .filter(([id]) => !state.vendors.some(v => v.id === id))
            .map(([id, ve]) => {
              const sample = monthBills.find(b => b.vendorId === id)!;
              return (
                <div key={id} className="rounded-2xl px-4 py-3 flex items-center gap-3"
                  style={{ background: 'var(--bg-card)', border: '1px dashed var(--border)', opacity: 0.85 }}>
                  <div className="w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0"
                    style={{ background: 'var(--bg-secondary)', color: 'var(--text-muted)', fontSize: 14, fontWeight: 700 }}>×</div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[var(--text-primary)] truncate" style={{ fontSize: 15, fontWeight: 600 }}>
                      {vendorNameFor(sample, state.vendors)} <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>(deleted)</span>
                    </p>
                    <p className="text-[var(--text-muted)] truncate" style={{ fontSize: 12 }}>{ve.count} bill{ve.count === 1 ? '' : 's'} · {formatShort(ve.total)}</p>
                  </div>
                  <span className="text-[#5C9A6F] flex-shrink-0" style={{ fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' }}>+{formatTile(Math.round(ve.cut))}</span>
                </div>
              );
            })}
        </div>
      </div>

      {/* Vendor Add/Edit Bottom Sheet */}
      <Portal><AnimatePresence>
        {showVendorSheet && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/30 backdrop-blur-sm z-50"
              onClick={() => setShowVendorSheet(false)}
            />
            {/* Centering wrapper — separate from animated element so transforms don't conflict */}
            <div style={{ position: 'fixed', bottom: 'var(--kb, 0px)', left: 0, right: 0, zIndex: 50, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 300 }}
              style={{
                width: '100%',
                maxWidth: 430,
                borderRadius: '20px 20px 0 0',
                background: 'var(--bg-card)',
                boxShadow: '0 -4px 20px rgba(26,24,22,0.08)',
                pointerEvents: 'all',
                maxHeight: 'calc(88vh - var(--kb, 0px))', overflowY: 'auto',
              }}
            >
              <div className="flex justify-center pt-3 pb-1">
                <div className="w-10 h-1 rounded-full bg-[var(--border)]" />
              </div>
              <div className="px-6" style={{ paddingBottom: 'max(28px, calc(20px + env(safe-area-inset-bottom)))' }}>
                <div className="flex items-center justify-between mb-5">
                  <h3 className="text-[var(--text-primary)]" style={{ fontSize: 20, fontWeight: 700 }}>
                    {editingVendor ? 'Edit Vendor' : 'Add Vendor'}
                  </h3>
                  <button onClick={() => setShowVendorSheet(false)} className="p-1.5">
                    <X className="w-5 h-5 text-[var(--text-muted)]" />
                  </button>
                </div>
                <div className="space-y-4">
                  <div>
                    <label className="text-[var(--text-secondary)] mb-1.5 block" style={{ fontSize: 14, fontWeight: 500 }}>Vendor Name</label>
                    <input
                      value={vendorName}
                      onChange={e => setVendorName(e.target.value)}
                      placeholder="e.g. Sharma Traders"
                      className="w-full px-4 py-3.5 rounded-xl text-[var(--text-primary)] outline-none focus:border-[#D97757] focus:ring-2 focus:ring-[#D97757]/10"
                      style={{ fontSize: 16, background: 'var(--bg-secondary)', border: '1px solid var(--border)' }}
                      inputMode="text"
                    />
                  </div>
                  <div>
                    <label className="text-[var(--text-secondary)] mb-1.5 block" style={{ fontSize: 14, fontWeight: 500 }}>Commission Cut (%)</label>
                    <div className="relative">
                      <input
                        type="number"
                        value={vendorCut}
                        onChange={e => setVendorCut(e.target.value)}
                        placeholder="10"
                        className="w-full px-4 py-3.5 rounded-xl text-[var(--text-primary)] outline-none focus:border-[#D97757] focus:ring-2 focus:ring-[#D97757]/10 pr-10"
                        style={{ fontSize: 16, background: 'var(--bg-secondary)', border: '1px solid var(--border)' }}
                      />
                      <span className="absolute right-4 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" style={{ fontSize: 15 }}>%</span>
                    </div>
                  </div>
                  <RateChangeOption vendorId={editingVendor} newRate={vendorCut} checked={applyExisting} onChange={setApplyExisting} />
                </div>
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  onClick={saveVendor}
                  className="w-full mt-6 py-4 rounded-xl text-white"
                  style={{
                    background: 'linear-gradient(135deg, #D97757, #C4613C)',
                    fontSize: 16,
                    fontWeight: 600,
                    boxShadow: '0 4px 14px rgba(217,119,87,0.3)',
                  }}
                >
                  {editingVendor ? 'Update Vendor' : 'Save Vendor'}
                </motion.button>
              </div>
            </motion.div>
            </div>
          </>
        )}
      </AnimatePresence></Portal>
    </div>
  );
}
