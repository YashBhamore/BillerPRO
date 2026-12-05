import React, { createContext, useContext, useState, useCallback, useEffect, useRef, ReactNode } from 'react';
import { toast } from 'sonner';
import {
  saveBillToDrive, deleteBillFromDrive,
  saveVendorsToDrive, saveSettingsToDrive,
  loadAllFromDrive, initDrive, signOutDrive,
} from './googleDrive';
import {
  type Bill, type Vendor, type BackupData,
  localMonthStr, billCut, sumAmount, sumCut, withSnapshots, normalizeStoredBill,
  mergeById, mergeNewest, newId, BACKUP_MARKER,
} from './ledger';
import { readStored, upgradeStoredData, repairProfile } from './persistence';
import { type CloudBook, emptyBook, readBook } from './cloudSync';
import { useCloudSync } from './useCloudSync';

// Re-exported so existing component imports keep working.
export type { Bill, Vendor, BackupData } from './ledger';
export { localDateStr, localMonthStr, formatBillDate, parseBackupJSON, BACKUP_MARKER } from './ledger';

export interface UserProfile {
  name: string;
  email: string;
  businessName: string;
}

export interface DriveStatus {
  connected: boolean;
  userEmail: string;
  lastSync: string | null;
  rootFolderId: string | null;
  billsFolderId: string | null;
  syncing: boolean;   // true while a Drive write is in progress
  syncError: string | null;
}

export interface AppState {
  isLoggedIn: boolean;
  user: UserProfile;
  vendors: Vendor[];
  bills: Bill[];
  monthlyTarget: number;
  selectedMonth: string;
  theme: 'light' | 'dark' | 'system';
  activeTab: string;
  claudeApiKey: string;
  driveClientId: string;
  driveStatus: DriveStatus;
  cloud: CloudBook;   // cloud-sync bookkeeping (see cloudSync.ts); empty until signed in
}

const VENDOR_COLORS = ['#D97757','#5C9A6F','#D4A853','#C45C4A','#9B7E6B','#7BA5B5','#B57D52','#6B8F71'];
export const STORAGE_KEY = 'billerpro_state';
const STORAGE_VERSION = 'v3';

// Data is never deleted on a version change. This used to remove
// billerpro_state whenever the marker differed, so a single bump of
// STORAGE_VERSION would have erased every bill on every phone. New fields are
// added backwards-compatibly and older data is upgraded as it loads.
try {
  if (localStorage.getItem('billerpro_version') !== STORAGE_VERSION) {
    localStorage.setItem('billerpro_version', STORAGE_VERSION);
  }
} catch { /* storage unavailable — loadState falls back to defaults */ }

function getVendorColor(index: number) { return VENDOR_COLORS[index % VENDOR_COLORS.length]; }
function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}

const defaultState: AppState = {
  isLoggedIn: false,
  user: { name: '', email: '', businessName: '' },
  vendors: [],
  bills: [],
  monthlyTarget: 0,
  selectedMonth: currentMonth(),
  theme: 'light',
  activeTab: 'home',
  claudeApiKey: '',
  driveClientId: '',
  driveStatus: {
    connected: false,
    userEmail: '',
    lastSync: null,
    rootFolderId: null,
    billsFolderId: null,
    syncing: false,
    syncError: null,
  },
  cloud: emptyBook(),
};

function loadState(): AppState {
  const saved = readStored(localStorage, STORAGE_KEY);
  if (!saved) return defaultState;
  // Repair (never drop) stored bills, then freeze each at the rate it is being
  // charged today so future vendor edits stop rewriting history. Neither step
  // changes any figure the user currently sees — see persistence.test.mjs.
  const { vendors, bills } = upgradeStoredData(saved);
  let setupName = '';
  try { setupName = localStorage.getItem('billerpro_username') || ''; } catch { /* blocked */ }

  return {
    ...defaultState,
    ...saved,
    vendors,
    bills,
    user: repairProfile(saved.user, setupName),
    // Until 3 Mar 2026 the Upload screen took a Claude API key and it was
    // persisted here in plain text. Nothing uses it now; clear it so the next
    // save removes it from the phone.
    claudeApiKey: '',
    isLoggedIn: false,
    activeTab: 'home',
    // Always open on the current month; saving a bill moves the view to that
    // bill's month, and an empty month points at where the bills are.
    selectedMonth: currentMonth(),
    driveStatus: {
      ...defaultState.driveStatus,
      ...(saved.driveStatus || {}),
      syncing: false,
      syncError: null,
    },
    cloud: readBook(saved.cloud),
  };
}

export function pickPersistable(state: AppState) {
  return {
    user: state.user,
    vendors: state.vendors,
    bills: state.bills,
    monthlyTarget: state.monthlyTarget,
    selectedMonth: state.selectedMonth,
    theme: state.theme,
    driveClientId: state.driveClientId,
    driveStatus: {
      connected: state.driveStatus.connected,
      userEmail: state.driveStatus.userEmail,
      lastSync: state.driveStatus.lastSync,
      rootFolderId: state.driveStatus.rootFolderId,
      billsFolderId: state.driveStatus.billsFolderId,
    },
    cloud: state.cloud,
  };
}

// ── Full backup (JSON) ───────────────────────────────────────────────────────
// The safety net for anyone not using cloud sync. One file, restorable on any
// device, no account required.

export function exportBackupJSON(state: AppState) {
  const payload = {
    _app: BACKUP_MARKER,
    _version: STORAGE_VERSION,
    _exportedAt: new Date().toISOString(),
    user: state.user,
    vendors: state.vendors,
    bills: state.bills,
    monthlyTarget: state.monthlyTarget,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `BillerPRO-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking synchronously after click() can cancel the download on Safari
  // and Firefox.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return state.bills.length;
}

// ── Helper selectors ─────────────────────────────────────────────────────────
function getBillsForMonthFn(bills: Bill[], month: string): Bill[] {
  return bills.filter(b => localMonthStr(b.date) === month);
}

const definedOnly = <T extends object>(o: T | undefined) =>
  Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== '')) as Partial<T>;

// ── Context ───────────────────────────────────────────────────────────────────
interface AppContextType {
  state: AppState;
  login: () => void;
  logout: () => void;
  setActiveTab: (tab: string) => void;
  addVendor: (name: string, cutPercent: number, notes?: string) => void;
  updateVendor: (id: string, name: string, cutPercent: number, notes?: string, applyToExisting?: boolean) => void;
  deleteVendor: (id: string) => void;
  addBill: (bill: Omit<Bill, 'id'>) => Bill;
  updateBill: (id: string, patch: Partial<Omit<Bill, 'id' | 'createdAt'>>) => Bill | null;
  deleteBill: (id: string) => Bill | null;
  restoreBill: (bill: Bill) => void;
  setMonthlyTarget: (val: number) => void;
  setSelectedMonth: (val: string) => void;
  setUserProfile: (profile: Partial<UserProfile>) => void;
  setTheme: (theme: 'light' | 'dark' | 'system') => void;
  setClaudeApiKey: (key: string) => void;
  connectDrive: (clientId: string) => Promise<void>;
  disconnectDrive: () => void;
  loadFromDrive: () => Promise<boolean>;
  getVendor: (id: string) => Vendor | undefined;
  cutFor: (bill: Bill) => number;
  getBillsForMonth: (month: string) => Bill[];
  getEarningsForMonth: (month: string) => number;
  getTotalBillsForMonth: (month: string) => number;
  setDriveClientId: (id: string) => void;
  restoreBackup: (data: BackupData) => { added: number; skipped: number; rejected: number };
  cloud: ReturnType<typeof useCloudSync>;
}

const AppContext = createContext<AppContextType | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(loadState);

  // Latest state for event handlers. Side effects (Drive writes, return
  // values) are computed from this rather than inside setState updaters,
  // which React may run more than once or later than expected.
  const stateRef = useRef(state);
  stateRef.current = state;

  // Off (and never loaded) unless Supabase is configured for this build.
  const cloud = useCloudSync(state, setState, stateRef);

  // Persist on every change. A failed write (storage full, private mode) used
  // to throw out of this effect and blank the whole app; now it warns once.
  const warnedStorage = useRef(false);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(pickPersistable(state)));
    } catch (err) {
      console.error('Could not save to this device:', err);
      if (!warnedStorage.current) {
        warnedStorage.current = true;
        toast.error('Could not save on this phone (storage full or blocked). Download a backup from Settings now.', { duration: 12000 });
      }
    }
  }, [state]);

  // ── Helper: fire-and-forget Drive sync with error tracking ────────────────
  const driveSync = useCallback(async (fn: () => Promise<void>) => {
    setState(s => ({ ...s, driveStatus: { ...s.driveStatus, syncing: true, syncError: null } }));
    try {
      await fn();
      setState(s => ({ ...s, driveStatus: { ...s.driveStatus, syncing: false, lastSync: new Date().toISOString() } }));
    } catch (err: any) {
      console.error('Drive sync error:', err);
      setState(s => ({ ...s, driveStatus: { ...s.driveStatus, syncing: false, syncError: err.message } }));
    }
  }, []);

  const drive = () => (stateRef.current.driveStatus.connected ? stateRef.current.driveStatus : null);

  // Drive operations for the same bill must not overlap: an Undo straight
  // after a delete could otherwise write the file and then have the delete
  // remove it, leaving the bill on this phone only.
  const billQueue = useRef(new Map<string, Promise<void>>());
  const queueBillOp = (id: string, op: () => Promise<void>) => {
    const prev = billQueue.current.get(id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(op);
    billQueue.current.set(id, next);
    next.finally(() => { if (billQueue.current.get(id) === next) billQueue.current.delete(id); });
    return next;
  };

  // ── Auth ──────────────────────────────────────────────────────────────────
  // Unlocks the app. Deliberately does not touch the profile — it used to be
  // called as login('user', 'pin') and overwrote the saved name every time.
  const login = useCallback(() => {
    setState(s => ({ ...s, isLoggedIn: true }));
  }, []);

  const logout = useCallback(() => {
    setState(s => ({ ...s, isLoggedIn: false, activeTab: 'home' }));
  }, []);

  const setActiveTab = useCallback((tab: string) => {
    setState(s => ({ ...s, activeTab: tab }));
  }, []);

  // ── Vendors ───────────────────────────────────────────────────────────────
  const syncVendors = (vendors: Vendor[]) => {
    const ds = drive();
    if (ds?.rootFolderId) driveSync(() => saveVendorsToDrive(vendors, ds.rootFolderId!));
  };

  const addVendor = useCallback((name: string, cutPercent: number, notes?: string) => {
    const s = stateRef.current;
    const vendor: Vendor = { id: newId('v'), name, cutPercent, color: getVendorColor(s.vendors.length), notes };
    setState(prev => ({ ...prev, vendors: [...prev.vendors, vendor] }));
    syncVendors([...s.vendors, vendor]);
  }, [driveSync]);

  // A rate change applies to new bills only, unless the user explicitly asks
  // to re-price the bills already saved for this vendor.
  const updateVendor = useCallback((id: string, name: string, cutPercent: number, notes?: string, applyToExisting = false) => {
    const s = stateRef.current;
    const vendors = s.vendors.map(v => (v.id === id ? { ...v, name, cutPercent, notes } : v));
    const repriced = applyToExisting
      ? s.bills.filter(b => b.vendorId === id).map(b => ({ ...b, cutPercent, vendorName: name }))
      : [];
    setState(prev => ({
      ...prev,
      vendors: prev.vendors.map(v => (v.id === id ? { ...v, name, cutPercent, notes } : v)),
      bills: applyToExisting
        ? prev.bills.map(b => (b.vendorId === id ? { ...b, cutPercent, vendorName: name } : b))
        : prev.bills,
    }));
    syncVendors(vendors);
    const ds = drive();
    if (repriced.length && ds?.billsFolderId) {
      driveSync(async () => { for (const b of repriced) await saveBillToDrive(b, ds.billsFolderId!); });
    }
  }, [driveSync]);

  // Bills keep their saved rate and vendor name, so deleting a vendor no
  // longer zeroes its history or hides its bills.
  const deleteVendor = useCallback((id: string) => {
    const s = stateRef.current;
    const vendors = s.vendors.filter(v => v.id !== id);
    setState(prev => ({
      ...prev,
      bills: withSnapshots(prev.bills, prev.vendors),
      vendors: prev.vendors.filter(v => v.id !== id),
    }));
    syncVendors(vendors);
  }, [driveSync]);

  // ── Bills ─────────────────────────────────────────────────────────────────
  const syncBill = (bill: Bill) => {
    const ds = drive();
    if (ds?.billsFolderId) driveSync(() => queueBillOp(bill.id, () => saveBillToDrive(bill, ds.billsFolderId!)));
  };

  const addBill = useCallback((input: Omit<Bill, 'id'>): Bill => {
    const v = stateRef.current.vendors.find(x => x.id === input.vendorId);
    const bill: Bill = {
      ...input,
      id: newId('b'),
      // Freeze the rate and vendor name at the moment of saving.
      cutPercent: typeof input.cutPercent === 'number' ? input.cutPercent : v?.cutPercent,
      vendorName: input.vendorName || v?.name,
      createdAt: new Date().toISOString(),
    };
    setState(prev => ({ ...prev, bills: [bill, ...prev.bills] }));
    syncBill(bill);
    return bill;
  }, [driveSync]);

  const updateBill = useCallback((id: string, patch: Partial<Omit<Bill, 'id' | 'createdAt'>>): Bill | null => {
    const s = stateRef.current;
    const current = s.bills.find(b => b.id === id);
    if (!current) return null;
    let next: Bill = { ...current, ...patch, updatedAt: new Date().toISOString() };
    if (patch.vendorId && patch.vendorId !== current.vendorId) {
      // Moving a bill to another vendor takes that vendor's rate, unless the
      // edit set a rate explicitly.
      const v = s.vendors.find(x => x.id === patch.vendorId);
      next = { ...next, vendorName: v?.name ?? next.vendorName, cutPercent: patch.cutPercent ?? v?.cutPercent ?? next.cutPercent };
    }
    setState(prev => ({ ...prev, bills: prev.bills.map(b => (b.id === id ? next : b)) }));
    syncBill(next);
    return next;
  }, [driveSync]);

  const deleteBill = useCallback((id: string): Bill | null => {
    const removed = stateRef.current.bills.find(b => b.id === id) ?? null;
    setState(prev => ({ ...prev, bills: prev.bills.filter(b => b.id !== id) }));
    const ds = drive();
    if (ds?.billsFolderId) driveSync(() => queueBillOp(id, () => deleteBillFromDrive(id, ds.billsFolderId!)));
    return removed;
  }, [driveSync]);

  // Undo for a delete.
  const restoreBill = useCallback((bill: Bill) => {
    setState(prev => (prev.bills.some(b => b.id === bill.id) ? prev : { ...prev, bills: [bill, ...prev.bills] }));
    syncBill(bill);
  }, [driveSync]);

  // ── Settings ──────────────────────────────────────────────────────────────
  const setMonthlyTarget = useCallback((val: number) => {
    setState(s => ({ ...s, monthlyTarget: val }));
    const ds = drive();
    if (ds?.rootFolderId) driveSync(() => saveSettingsToDrive({ monthlyTarget: val, user: stateRef.current.user }, ds.rootFolderId!));
  }, [driveSync]);

  const setUserProfile = useCallback((profile: Partial<UserProfile>) => {
    const newUser = { ...stateRef.current.user, ...profile };
    setState(s => ({ ...s, user: { ...s.user, ...profile } }));
    const ds = drive();
    if (ds?.rootFolderId) driveSync(() => saveSettingsToDrive({ monthlyTarget: stateRef.current.monthlyTarget, user: newUser }, ds.rootFolderId!));
  }, [driveSync]);

  const setSelectedMonth = useCallback((val: string) => {
    setState(s => ({ ...s, selectedMonth: val }));
  }, []);

  const setTheme = useCallback((theme: 'light' | 'dark' | 'system') => {
    setState(s => ({ ...s, theme }));
  }, []);

  const setClaudeApiKey = useCallback((key: string) => {
    setState(s => ({ ...s, claudeApiKey: key }));
  }, []);

  const setDriveClientId = useCallback((id: string) => {
    setState(s => ({ ...s, driveClientId: id }));
  }, []);

  // ── Connect Google Drive ──────────────────────────────────────────────────
  const connectDrive = useCallback(async (clientId: string) => {
    const info = await initDrive(clientId);
    setState(s => ({
      ...s,
      driveClientId: clientId,
      driveStatus: {
        connected: true,
        userEmail: info.userEmail,
        lastSync: info.lastSync,
        rootFolderId: info.rootFolderId,
        billsFolderId: info.billsFolderId,
        syncing: false,
        syncError: null,
      },
    }));
  }, []);

  const disconnectDrive = useCallback(() => {
    signOutDrive();
    setState(s => ({ ...s, driveStatus: { ...defaultState.driveStatus } }));
  }, []);

  // ── Load from Drive ───────────────────────────────────────────────────────
  // MERGES. This used to *replace* every local bill with Drive's copy whenever
  // Drive held at least one — connecting a Drive with 3 bills to a phone with
  // 50 would have discarded 47.
  const loadFromDrive = useCallback(async (): Promise<boolean> => {
    const s = stateRef.current;
    if (!s.driveStatus.connected || !s.driveClientId) return false;

    setState(prev => ({ ...prev, driveStatus: { ...prev.driveStatus, syncing: true, syncError: null } }));
    try {
      const data = await loadAllFromDrive(s.driveClientId, s.driveStatus);
      if (!data) throw new Error('No data found on Drive');
      const driveBills = (data.bills as any[]).map(({ _savedAt, ...b }) =>
        normalizeStoredBill({ ...b, updatedAt: b.updatedAt || _savedAt }));
      const stamp = (b: Bill) => b.updatedAt || b.createdAt || '';

      setState(prev => {
        const vendors = mergeById(prev.vendors, data.vendors as Vendor[]).merged;
        return {
          ...prev,
          vendors,
          // Newest copy wins for bills on both sides, so an edit made on
          // another device arrives here. Deletes do not propagate through
          // Drive (there is no record of them); cloud sync handles that.
          bills: withSnapshots(mergeNewest(prev.bills, driveBills, stamp), vendors),
          monthlyTarget: prev.monthlyTarget || data.settings?.monthlyTarget || 0,
          user: data.settings?.user ? { ...prev.user, ...definedOnly(data.settings.user) } : prev.user,
          driveStatus: { ...prev.driveStatus, syncing: false, lastSync: new Date().toISOString() },
        };
      });
      return true;
    } catch (err: any) {
      setState(prev => ({ ...prev, driveStatus: { ...prev.driveStatus, syncing: false, syncError: err.message } }));
      return false;
    }
  }, []);

  // ── Restore from a backup file ────────────────────────────────────────────
  // MERGES: restoring an older backup can add what is missing but never
  // overwrites or deletes a bill already on the phone. Counts are computed
  // here, not inside the updater, so the toast reports what really happened.
  const restoreBackup = useCallback((data: BackupData) => {
    const s = stateRef.current;
    const { added, skipped } = mergeById(s.bills, data.bills);
    setState(prev => {
      const vendors = mergeById(prev.vendors, data.vendors).merged;
      return {
        ...prev,
        vendors,
        bills: withSnapshots(mergeById(prev.bills, data.bills).merged, vendors),
        monthlyTarget: prev.monthlyTarget || data.monthlyTarget || 0,
        user: { ...prev.user, ...definedOnly(data.user) },
      };
    });
    return { added, skipped, rejected: data.rejected };
  }, []);

  const getVendor = useCallback((id: string) => state.vendors.find(v => v.id === id), [state.vendors]);
  const cutFor = useCallback((b: Bill) => billCut(b, state.vendors), [state.vendors]);
  const getBillsForMonth = useCallback((month: string) => getBillsForMonthFn(state.bills, month), [state.bills]);
  const getEarningsForMonth = useCallback(
    (month: string) => sumCut(getBillsForMonthFn(state.bills, month), state.vendors), [state.bills, state.vendors]);
  const getTotalBillsForMonth = useCallback(
    (month: string) => sumAmount(getBillsForMonthFn(state.bills, month)), [state.bills]);

  return (
    <AppContext.Provider value={{
      state, login, logout, setActiveTab,
      addVendor, updateVendor, deleteVendor,
      addBill, updateBill, deleteBill, restoreBill,
      setMonthlyTarget, setSelectedMonth,
      setUserProfile, setTheme, setClaudeApiKey,
      connectDrive, disconnectDrive, loadFromDrive,
      getVendor, cutFor, getBillsForMonth, getEarningsForMonth, getTotalBillsForMonth, setDriveClientId,
      restoreBackup, cloud,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
