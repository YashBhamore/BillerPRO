// Runs cloud sync inside the app: notices changes, syncs a couple of seconds
// after each one, every minute while the app is open, and when the phone comes
// back online. All merging is in cloudSync.ts; this file only wires it to
// React state and to Supabase sign-in.
import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { type CloudBook, type SyncData, type SyncIO, link, observe, syncOnce } from './cloudSync';
import { cloudConfigured, getSupabase, returningFromSignIn, supabaseBackend } from './supabase';

interface SyncedState extends SyncData { cloud: CloudBook; isLoggedIn?: boolean }

export interface CloudStatus {
  available: boolean;     // configured in this build
  signedIn: boolean;
  email: string;
  syncing: boolean;
  error: string | null;
  tooBig: number;         // records too large to upload (kept on the phone)
}

const dataOf = (s: SyncedState): SyncData =>
  ({ bills: s.bills, vendors: s.vendors, user: s.user, monthlyTarget: s.monthlyTarget });

const SYNC_DELAY_MS = 2000;
const POLL_MS = 60_000;

export function useCloudSync<S extends SyncedState>(
  state: S, setState: Dispatch<SetStateAction<S>>, stateRef: MutableRefObject<S>,
) {
  const [status, setStatus] = useState<CloudStatus>({
    available: cloudConfigured, signedIn: false, email: state.cloud.email, syncing: false, error: null, tooBig: 0,
  });
  const session = useRef<{ userId: string } | null>(null);

  // Apply a pure transform to the latest state. Also applied to stateRef at
  // once, so the next read inside the same sync sees it before React renders.
  const apply = useCallback((fn: (d: SyncData, b: CloudBook) => { data: SyncData; book: CloudBook }) => {
    const step = (prev: S): S => {
      const d = dataOf(prev);
      const r = fn(d, prev.cloud);
      if (r.data === d && r.book === prev.cloud) return prev;
      return { ...prev, ...r.data, cloud: r.book };
    };
    stateRef.current = step(stateRef.current);
    setState(step);
  }, [setState, stateRef]);

  // ── One sync at a time; a request during a sync runs once more after it ──
  const running = useRef(false);
  const again = useRef(false);
  const runSync = useCallback(async (manual = false) => {
    if (!cloudConfigured || !session.current) return;
    if (running.current) { again.current = true; return; }
    running.current = true;
    setStatus(s => ({ ...s, syncing: true }));
    try {
      do {
        again.current = false;
        const sb = await getSupabase();
        const io: SyncIO = {
          read: () => ({ data: dataOf(stateRef.current), book: stateRef.current.cloud }),
          update: apply,
          now: () => new Date().toISOString(),
        };
        const firstTime = !stateRef.current.cloud.lastSyncAt;
        const before = stateRef.current.bills.length;
        const r = await syncOnce(io, supabaseBackend(sb));
        setStatus(s => ({ ...s, error: null, tooBig: r.tooBig }));
        const n = stateRef.current.bills.length;
        const plural = `${n} bill${n === 1 ? '' : 's'}`;
        // The login screen shows its own restore message.
        if (firstTime && stateRef.current.isLoggedIn !== false) {
          toast.success(before === 0 && n > 0 ? `Welcome back. ${plural} restored` : `Cloud backup is on. ${plural} saved to your account`);
        } else if (manual) toast.success('Synced');
      } while (again.current);
    } catch (err: any) {
      console.error('Cloud sync failed:', err);
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setStatus(s => ({ ...s, error: offline ? 'No internet. Will sync when back online' : 'Could not reach the cloud. Will retry' }));
      if (manual) toast.error(offline ? 'No internet connection' : 'Sync failed. Your bills are safe on this phone');
    } finally {
      running.current = false;
      setStatus(s => ({ ...s, syncing: false }));
    }
  }, [apply, stateRef]);

  // ── Sign-in state ──────────────────────────────────────────────────────────
  const onSession = useCallback((user: { id: string; email?: string } | null) => {
    if (!user) {
      session.current = null;
      setStatus(s => ({ ...s, signedIn: false }));
      return;
    }
    const email = user.email || '';
    const book = stateRef.current.cloud;
    if (book.userId && book.userId !== user.id && session.current?.userId !== user.id) {
      // ponytail: native confirm, same as "Switch account" — rare and important.
      const ok = window.confirm(
        `This phone was last synced with ${book.email || 'another account'}.\n\n` +
        `Copy this phone's bills into ${email || 'the account you just signed in with'} too?`);
      if (!ok) { getSupabase().then(sb => sb.auth.signOut({ scope: 'local' })); return; }
    }
    session.current = { userId: user.id };
    apply((d, b) => ({ data: d, book: link(b, user.id, email) }));
    setStatus(s => ({ ...s, signedIn: true, email }));
    runSync();
  }, [apply, runSync, stateRef]);

  useEffect(() => {
    if (!cloudConfigured) return;
    // Back from Google with an error (e.g. the user tapped Cancel).
    const params = new URLSearchParams(window.location.search);
    if (params.has('error_description') && !params.has('code')) {
      toast.error('Google sign-in did not finish. Your bills are untouched. Please try again.');
      window.history.replaceState({}, '', window.location.pathname);
      return;
    }
    // Only load the library for phones that use cloud sync.
    if (!stateRef.current.cloud.userId && !returningFromSignIn()) return;
    let unsub: (() => void) | undefined;
    let cancelled = false;
    getSupabase().then(sb => {
      if (cancelled) return;
      const { data } = sb.auth.onAuthStateChange((event, sess) => {
        // Callbacks must not await Supabase calls (library deadlock); defer.
        setTimeout(() => {
          if (event === 'SIGNED_OUT') onSession(null);
          else if (sess?.user && (event === 'INITIAL_SESSION' || event === 'SIGNED_IN')) onSession(sess.user);
        }, 0);
      });
      unsub = () => data.subscription.unsubscribe();
    }).catch(err => {
      console.error('Cloud sign-in unavailable:', err);
      setStatus(s => ({ ...s, error: 'Could not load cloud sign-in' }));
    }).finally(() => {
      // The library removes ?code=…; make sure nothing of it stays visible.
      if (returningFromSignIn()) window.history.replaceState({}, '', window.location.pathname);
    });
    return () => { cancelled = true; unsub?.(); };
  }, [onSession, stateRef]);

  // ── Triggers ───────────────────────────────────────────────────────────────
  // Stamp each change soon after it happens (even offline), then sync.
  useEffect(() => {
    if (!state.cloud.userId) return;
    const t = setTimeout(() => {
      apply((d, b) => ({ data: d, book: observe(d, b, new Date().toISOString()) }));
      // Data that just arrived from the cloud leaves nothing pending: no echo sync.
      if (Object.keys(stateRef.current.cloud.pending).length) runSync();
    }, SYNC_DELAY_MS);
    return () => clearTimeout(t);
  }, [state.bills, state.vendors, state.user, state.monthlyTarget, state.cloud.userId, apply, runSync, stateRef]);

  useEffect(() => {
    if (!cloudConfigured) return;
    const kick = () => { if (document.visibilityState === 'visible') runSync(); };
    const timer = setInterval(kick, POLL_MS);
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', kick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', kick);
      document.removeEventListener('visibilitychange', kick);
    };
  }, [runSync]);

  // ── Actions for the Settings card ──────────────────────────────────────────
  const signIn = useCallback(async () => {
    const sb = await getSupabase();
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + '/' },
    });
    if (error) throw error;
  }, []);

  // Signs out on this phone only. Bills stay on the phone, and signing in
  // again with the same account carries on where it left off.
  const signOut = useCallback(async () => {
    const sb = await getSupabase();
    await sb.auth.signOut({ scope: 'local' });
    onSession(null);
  }, [onSession]);

  const syncNow = useCallback(() => runSync(true), [runSync]);

  return { status, signIn, signOut, syncNow, lastSyncAt: state.cloud.lastSyncAt };
}
