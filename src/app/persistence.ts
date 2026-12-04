// Reading and upgrading what is already stored on the phone.
//
// This is the path every existing user's data goes through on the first open
// after an update, so it follows two rules without exception:
//   1. nothing the user saved is ever dropped or overwritten;
//   2. no figure the user can see changes as a result of the upgrade.
// Kept free of React so it can be tested against real-shaped stored data.
import { type Bill, type Vendor, normalizeStoredBill, withSnapshots } from './ledger.ts';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// Returns the parsed object, or null if there is nothing usable. If the stored
// value is unreadable, a copy is kept under a new key first — otherwise the
// empty state written next would destroy the only copy.
export function readStored(storage: StorageLike, key: string, now = Date.now()): any | null {
  let raw: string | null;
  try { raw = storage.getItem(key); } catch { return null; }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    try { storage.setItem(`${key}_unreadable_${now}`, raw); } catch { /* storage full */ }
    return null;
  }
}

export function upgradeStoredData(saved: any): { vendors: Vendor[]; bills: Bill[] } {
  const vendors: Vendor[] = Array.isArray(saved?.vendors) ? saved.vendors : [];
  const bills = withSnapshots(
    (Array.isArray(saved?.bills) ? saved.bills : []).map(normalizeStoredBill),
    vendors,
  );
  return { vendors, bills };
}

// Every PIN login used to call login('user', 'pin'), which overwrote the saved
// profile with name "user" and business "pin". Nothing displayed the profile,
// so it went unnoticed — until statements started printing "Prepared by".
// That exact pair is never real input, so it is repaired from the name typed
// at setup (kept separately for the lock screen). The business name was
// overwritten at the same moment and cannot be recovered; it is cleared.
export function repairProfile(user: any, setupName: string) {
  const u = { name: '', email: '', businessName: '', ...(user && typeof user === 'object' ? user : {}) };
  if (u.name === 'user' && u.businessName === 'pin') return { ...u, name: setupName || '', businessName: '' };
  return u;
}

// Lock-screen backoff. A 4-digit PIN has 10,000 combinations and attempts were
// unlimited. Five free tries, then 30s, doubling per further miss, capped at
// 15 minutes so the owner is never locked out for long.
export function pinLockMs(fails: number): number {
  if (fails < 5) return 0;
  return Math.min(30_000 * 2 ** (fails - 5), 15 * 60_000);
}
