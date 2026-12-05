import React, { useState, useEffect } from 'react';
import { useApp } from '../store';
import {
  Plus, Download, Moon, Sun, Monitor,
  ChevronRight, X, LogOut, RefreshCw, Loader2,
  CheckCircle2, AlertCircle, FolderOpen, Pencil, Trash2,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import { exportBackupJSON, parseBackupJSON } from '../store';
import { ExportSheet } from './ExportSheet';
import { RateChangeOption } from './RateChangeOption';

function formatCurrency(val: number) {
  return '₹' + val.toLocaleString('en-IN');
}

function timeAgo(iso: string | null): string {
  if (!iso) return 'Never';
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function SettingsScreen() {
  const {
    state, setUserProfile, setMonthlyTarget,
    addVendor, updateVendor, deleteVendor, logout, setTheme,
    connectDrive, disconnectDrive, loadFromDrive, setDriveClientId,
    restoreBackup, cloud,
  } = useApp();
  const [cloudBusy, setCloudBusy] = useState(false);

  const restoreInputRef = React.useRef<HTMLInputElement>(null);
  const [showExport, setShowExport] = useState(false);
  const [profileName, setProfileName] = useState(state.user.name || '');
  const [profileBiz, setProfileBiz] = useState(state.user.businessName || '');
  const profileDirty = profileName.trim() !== (state.user.name || '') || profileBiz.trim() !== (state.user.businessName || '');

  // ── Vendor sheet (add/edit) ──────────────────────────────────────────────
  const [showVendorSheet, setShowVendorSheet] = useState(false);
  const [editingVendor, setEditingVendor] = useState<string | null>(null);
  const [vendorName, setVendorName] = useState('');
  const [vendorCut, setVendorCut] = useState('');
  const [applyExisting, setApplyExisting] = useState(false);

  // ── Vendor manage mode (select + delete) ────────────────────────────────
  const [manageMode, setManageMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // ── Target edit ──────────────────────────────────────────────────────────
  const [editingTarget, setEditingTarget] = useState(false);
  const [targetValue, setTargetValue] = useState(String(state.monthlyTarget));

  // ── Drive sheet ──────────────────────────────────────────────────────────
  const [showDriveSheet, setShowDriveSheet] = useState(false);
  const [driveClientIdInput, setDriveClientIdInput] = useState('');
  const [driveConnecting, setDriveConnecting] = useState(false);
  const [driveLoading, setDriveLoading] = useState(false);

  // Auto-load from Drive on mount
  useEffect(() => {
    if (state.driveStatus.connected && !state.driveStatus.syncing) {
      loadFromDrive().catch(() => {});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Exit manage mode when vendors become empty
  useEffect(() => {
    if (state.vendors.length === 0) {
      setManageMode(false);
      setSelectedIds(new Set());
    }
  }, [state.vendors.length]);

  // ── Vendor add/edit ──────────────────────────────────────────────────────
  function openAddVendor() {
    setEditingVendor(null); setVendorName(''); setVendorCut(''); setApplyExisting(false);
    setShowVendorSheet(true);
  }

  function openEditVendor(v: { id: string; name: string; cutPercent: number }) {
    setEditingVendor(v.id);
    setVendorName(v.name);
    setVendorCut(String(v.cutPercent));
    setApplyExisting(false);
    setShowVendorSheet(true);
  }

  function saveVendor() {
    if (!vendorName.trim() || !vendorCut) { toast.error('Fill all fields'); return; }
    const cut = parseFloat(vendorCut);
    if (isNaN(cut) || cut <= 0 || cut > 100) { toast.error('Cut % must be 1–100'); return; }
    if (editingVendor) {
      updateVendor(editingVendor, vendorName.trim(), cut, undefined,
        applyExisting && cut !== state.vendors.find(v => v.id === editingVendor)?.cutPercent);
      toast.success('Vendor updated!');
    } else {
      addVendor(vendorName.trim(), cut);
      toast.success('Vendor added!');
    }
    setShowVendorSheet(false);
    setVendorName(''); setVendorCut(''); setEditingVendor(null);
  }

  // ── Vendor delete (2-step) ───────────────────────────────────────────────
  function toggleSelect(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function confirmDelete() {
    const count = selectedIds.size;
    selectedIds.forEach(id => deleteVendor(id));
    setSelectedIds(new Set());
    setManageMode(false);
    setShowDeleteConfirm(false);
    toast.success(`${count} vendor${count > 1 ? 's' : ''} deleted`);
  }

  const ds = state.driveStatus;
  const selectedNames = state.vendors.filter(v => selectedIds.has(v.id)).map(v => v.name);

  return (
    <div style={{ padding: '24px 20px 100px' }}>
      <h2 style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 20px' }}>Settings</h2>

      {/* ── CLOUD BACKUP & SYNC (only in builds configured for it) ─────────── */}
      {cloud.status.available && (
        <div style={{ borderRadius: 18, padding: '18px 16px', marginBottom: 16, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.08)' }}>
          <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: '0 0 4px' }}>CLOUD BACKUP & SYNC</p>
          {cloud.status.signedIn ? (
            <>
              <p style={{ fontSize: 13, color: '#5C9A6F', margin: '0 0 12px', fontWeight: 500, overflowWrap: 'anywhere' }}>● {cloud.status.email}</p>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '10px 12px', borderRadius: 12, background: 'var(--bg-secondary)', marginBottom: 10 }}>
                <p style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', margin: 0 }}>{state.bills.length} bill{state.bills.length === 1 ? '' : 's'} · {state.vendors.length} vendor{state.vendors.length === 1 ? '' : 's'}</p>
                {cloud.status.syncing
                  ? <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#D97757', fontSize: 11 }}>
                      <Loader2 style={{ width: 13, height: 13, animation: 'spin 1s linear infinite' }} /> Syncing…
                    </span>
                  : cloud.status.error
                    ? <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#C45C4A', fontSize: 11, textAlign: 'right' }}>
                        <AlertCircle style={{ width: 13, height: 13, flexShrink: 0 }} /> {cloud.status.error}
                      </span>
                    : <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#5C9A6F', fontSize: 11 }}>
                        <CheckCircle2 style={{ width: 13, height: 13 }} /> Synced {timeAgo(cloud.lastSyncAt).toLowerCase()}
                      </span>}
              </div>
              <p style={{ fontSize: 11, color: '#ADA79F', margin: '0 0 10px', lineHeight: 1.5, padding: '0 4px' }}>
                Every change is saved to your account. On a new phone, open BillerPRO and sign in with this same Google account to get all your bills back.
                {cloud.status.tooBig > 0 && ` ${cloud.status.tooBig} very large record${cloud.status.tooBig > 1 ? 's are' : ' is'} kept on this phone only.`}
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <button disabled={cloud.status.syncing} onClick={() => cloud.syncNow()}
                  style={{ flex: 1, padding: '11px 0', borderRadius: 12, border: 'none', cursor: 'pointer', background: 'var(--bg-secondary)', color: 'var(--text-secondary)', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  <RefreshCw style={{ width: 14, height: 14 }} /> Sync now
                </button>
                <button onClick={async () => {
                    if (!window.confirm('Sign out of cloud sync on this phone?\n\nYour bills stay on this phone. Changes made while signed out are uploaded when you sign in again.')) return;
                    await cloud.signOut().catch(() => {});
                    toast.success('Signed out — bills kept on this phone');
                  }}
                  style={{ padding: '11px 14px', borderRadius: 12, border: 'none', cursor: 'pointer', background: '#FBF0EE', color: '#C45C4A', fontSize: 13, fontWeight: 600 }}>
                  Sign out
                </button>
              </div>
            </>
          ) : (
            <>
              <p style={{ fontSize: 13, color: '#ADA79F', margin: '0 0 12px', lineHeight: 1.5 }}>
                Keep your bills safe if this phone is lost or changed. Sign in with Google, and every bill is saved to your account and appears on any phone you sign in on.
              </p>
              <button disabled={cloudBusy}
                onClick={async () => {
                  setCloudBusy(true);
                  try { await cloud.signIn(); }   // leaves the page for Google
                  catch (err) {
                    console.error(err);
                    toast.error('Could not open Google sign-in. Check your internet and try again.');
                    setCloudBusy(false);
                  }
                }}
                style={{ width: '100%', padding: '12px 0', borderRadius: 12, border: 'none', cursor: 'pointer', background: '#4285F4', color: '#fff', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: cloudBusy ? 0.7 : 1 }}>
                {cloudBusy
                  ? <><Loader2 style={{ width: 15, height: 15, animation: 'spin 1s linear infinite' }} /> Opening Google…</>
                  : <><svg width="15" height="15" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57C21.36 18.52 22.56 15.59 22.56 12.25z" fill="#fff"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#fff"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#fff"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#fff"/></svg> Sign in with Google</>}
              </button>
              {state.cloud.userId && state.cloud.email && (
                <p style={{ fontSize: 11, color: '#ADA79F', margin: '8px 0 0', textAlign: 'center' }}>Last synced as {state.cloud.email}</p>
              )}
            </>
          )}
        </div>
      )}

      {/* ── GOOGLE DRIVE ──────────────────────────────────────────────────── */}
      <div style={{ borderRadius: 18, padding: '18px 16px', marginBottom: 16, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.08)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: ds.connected ? 14 : 0 }}>
          <div>
            <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: '0 0 4px' }}>GOOGLE DRIVE</p>
            {ds.connected
              ? <p style={{ fontSize: 13, color: '#5C9A6F', margin: 0, fontWeight: 500 }}>● {ds.userEmail}</p>
              : <p style={{ fontSize: 13, color: '#ADA79F', margin: 0 }}>Back up all bills & vendors automatically</p>}
          </div>
          {ds.connected ? (
            <button onClick={() => { disconnectDrive(); toast.success('Disconnected'); }}
              style={{ fontSize: 12, fontWeight: 600, color: '#C45C4A', background: '#FBF0EE', padding: '5px 10px', borderRadius: 8, border: 'none', cursor: 'pointer' }}>
              Disconnect
            </button>
          ) : (
            <button onClick={() => setShowDriveSheet(true)}
              style={{ fontSize: 13, fontWeight: 700, color: '#fff', background: '#4285F4', padding: '7px 14px', borderRadius: 10, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
              <svg width="14" height="14" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57C21.36 18.52 22.56 15.59 22.56 12.25z" fill="#fff"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#fff"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#fff"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#fff"/></svg>
              Connect
            </button>
          )}
        </div>

        {ds.connected && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 12, background: 'var(--bg-secondary)', marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <FolderOpen style={{ width: 15, height: 15, color: '#D97757' }} />
                <div>
                  <p style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', margin: 0 }}>BillerPRO Data/</p>
                  <p style={{ fontSize: 11, color: '#ADA79F', margin: 0 }}>{state.bills.length} bills · {state.vendors.length} vendors</p>
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                {ds.syncing
                  ? <div style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#D97757' }}>
                      <Loader2 style={{ width: 13, height: 13, animation: 'spin 1s linear infinite' }} />
                      <span style={{ fontSize: 11 }}>Syncing...</span>
                    </div>
                  : ds.syncError
                    ? <div style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#C45C4A' }}>
                        <AlertCircle style={{ width: 13, height: 13 }} />
                        <span style={{ fontSize: 11 }}>Sync failed</span>
                      </div>
                    : <div style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#5C9A6F' }}>
                        <CheckCircle2 style={{ width: 13, height: 13 }} />
                        <span style={{ fontSize: 11 }}>{timeAgo(ds.lastSync)}</span>
                      </div>}
              </div>
            </div>
            <p style={{ fontSize: 11, color: '#ADA79F', margin: '0 0 10px', lineHeight: 1.5, padding: '0 4px' }}>
              Every bill scan, vendor change & target update saves automatically to your Google Drive.
            </p>
            <button disabled={driveLoading || ds.syncing}
              onClick={async () => {
                setDriveLoading(true);
                const ok = await loadFromDrive();
                setDriveLoading(false);
                if (ok) toast.success('Loaded from Drive!');
                else toast.error(ds.syncError || 'Could not load from Drive');
              }}
              style={{ width: '100%', padding: '11px 0', borderRadius: 12, border: 'none', cursor: 'pointer', background: driveLoading ? 'var(--border)' : 'var(--bg-secondary)', color: 'var(--text-secondary)', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              {driveLoading
                ? <><Loader2 style={{ width: 14, height: 14, animation: 'spin 1s linear infinite' }} /> Loading...</>
                : <><RefreshCw style={{ width: 14, height: 14 }} /> Load latest from Drive</>}
            </button>
          </div>
        )}
      </div>

      {/* ── PROFILE (printed on statements) ─────────────────────────────── */}
      <div style={{ borderRadius: 18, padding: '18px 16px', marginBottom: 16, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.08)' }}>
        <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: '0 0 4px' }}>YOUR DETAILS</p>
        <p style={{ fontSize: 12, color: '#ADA79F', margin: '0 0 12px' }}>Shown as "Prepared by" on statements you send to vendors</p>
        {[
          { label: 'Your name', value: profileName, set: setProfileName, ph: 'e.g. Ramesh Mehta' },
          { label: 'Business name', value: profileBiz, set: setProfileBiz, ph: 'e.g. Mehta Trading Co.' },
        ].map(f => (
          <label key={f.label} style={{ display: 'block', marginBottom: 10 }}>
            <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>{f.label}</span>
            <input value={f.value} placeholder={f.ph} maxLength={80} onChange={e => f.set(e.target.value)}
              style={{ width: '100%', padding: '11px 13px', borderRadius: 11, fontSize: 16, boxSizing: 'border-box', background: 'var(--bg-secondary)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none' }} />
          </label>
        ))}
        {profileDirty && (
          <button onClick={() => { setUserProfile({ name: profileName.trim(), businessName: profileBiz.trim() }); toast.success('Details saved'); }}
            style={{ width: '100%', padding: '11px 0', borderRadius: 12, border: 'none', cursor: 'pointer', background: '#D97757', color: '#fff', fontSize: 14, fontWeight: 600 }}>
            Save details
          </button>
        )}
      </div>

      {/* ── VENDORS ───────────────────────────────────────────────────────── */}
      <div style={{ borderRadius: 18, padding: '18px 16px', marginBottom: 16, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.08)' }}>

        {/* Header row */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: 0 }}>VENDORS</p>
            {/* Live count badge */}
            {state.vendors.length > 0 && (
              <span style={{ fontSize: 11, fontWeight: 700, color: '#D97757', background: '#FDF5F0', padding: '2px 7px', borderRadius: 99, border: '1px solid rgba(217,119,87,0.2)' }}>
                {state.vendors.length}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {state.vendors.length > 0 && (
              <button
                onClick={() => { setManageMode(m => !m); setSelectedIds(new Set()); }}
                style={{ fontSize: 13, fontWeight: 600, color: manageMode ? '#C45C4A' : 'var(--text-muted)', background: manageMode ? '#FBF0EE' : 'var(--bg-secondary)', padding: '6px 12px', borderRadius: 9, border: 'none', cursor: 'pointer' }}>
                {manageMode ? 'Cancel' : 'Manage'}
              </button>
            )}
            {!manageMode && (
              <button onClick={openAddVendor}
                style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 600, color: '#D97757', background: '#FDF5F0', padding: '6px 12px', borderRadius: 9, border: 'none', cursor: 'pointer' }}>
                <Plus style={{ width: 14, height: 14 }} /> Add
              </button>
            )}
          </div>
        </div>

        {/* Manage mode hint */}
        {manageMode && (
          <div style={{ padding: '8px 12px', borderRadius: 10, background: '#FDF5F0', marginBottom: 12 }}>
            <p style={{ fontSize: 12, color: '#D97757', margin: 0, fontWeight: 500 }}>
              Tap vendors to select them, then tap Delete
            </p>
          </div>
        )}

        {/* Vendor list */}
        {state.vendors.length === 0
          ? <p style={{ fontSize: 14, color: '#ADA79F', textAlign: 'center', padding: '16px 0', margin: 0 }}>No vendors yet — tap Add to get started</p>
          : state.vendors.map((v, i) => {
            const isSelected = selectedIds.has(v.id);
            return (
              <motion.div key={v.id} layout
                onClick={() => manageMode && toggleSelect(v.id)}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '12px 10px', marginBottom: 4, borderRadius: 12,
                  background: isSelected ? '#FDF5F0' : 'transparent',
                  border: isSelected ? '1.5px solid rgba(217,119,87,0.3)' : '1.5px solid transparent',
                  cursor: manageMode ? 'pointer' : 'default',
                  transition: 'background 0.15s, border 0.15s',
                }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {/* Checkbox in manage mode */}
                  {manageMode && (
                    <div style={{
                      width: 22, height: 22, borderRadius: 6, border: `2px solid ${isSelected ? '#D97757' : '#C4BFB6'}`,
                      background: isSelected ? '#D97757' : 'transparent',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                    }}>
                      {isSelected && <span style={{ color: '#fff', fontSize: 13, fontWeight: 700 }}>✓</span>}
                    </div>
                  )}
                  <div style={{ width: 36, height: 36, borderRadius: 10, background: v.color + '20', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <span style={{ fontSize: 16, fontWeight: 700, color: v.color }}>{v.name.charAt(0).toUpperCase()}</span>
                  </div>
                  <div>
                    <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)', margin: '0 0 2px' }}>{v.name}</p>
                    <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>{v.cutPercent}% commission cut</p>
                  </div>
                </div>
                {/* Edit button — only in normal mode */}
                {!manageMode && (
                  <button onClick={() => openEditVendor(v)}
                    style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--bg-secondary)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Pencil style={{ width: 14, height: 14, color: 'var(--text-secondary)' }} />
                  </button>
                )}
              </motion.div>
            );
          })}

        {/* Delete button — only visible in manage mode when something selected */}
        <AnimatePresence>
          {manageMode && selectedIds.size > 0 && (
            <motion.button
              initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}
              onClick={() => setShowDeleteConfirm(true)}
              style={{ width: '100%', marginTop: 12, padding: '13px 0', borderRadius: 13, background: '#C45C4A', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              <Trash2 style={{ width: 15, height: 15 }} />
              Delete {selectedIds.size} vendor{selectedIds.size > 1 ? 's' : ''}
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* ── MONTHLY TARGET ────────────────────────────────────────────────── */}
      <div style={{ borderRadius: 18, padding: '18px 16px', marginBottom: 16, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.08)' }}>
        <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: '0 0 12px' }}>MONTHLY TARGET</p>
        {editingTarget ? (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <span style={{ fontSize: 22, color: 'var(--text-muted)' }}>₹</span>
              <input type="number" value={targetValue} onChange={e => setTargetValue(e.target.value)} autoFocus
                style={{ flex: 1, fontSize: 28, fontWeight: 700, color: 'var(--text-primary)', background: 'transparent', border: 'none', outline: 'none' }} />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => { const v = parseFloat(targetValue); if (v > 0) { setMonthlyTarget(v); setEditingTarget(false); toast.success('Target updated!'); } }}
                style={{ flex: 1, padding: '11px 0', borderRadius: 12, background: '#D97757', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>
                Save
              </button>
              <button onClick={() => setEditingTarget(false)}
                style={{ flex: 1, padding: '11px 0', borderRadius: 12, background: 'var(--bg-muted)', color: 'var(--text-secondary)', border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <p style={{ fontSize: 26, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 2px' }}>
                {state.monthlyTarget > 0 ? formatCurrency(state.monthlyTarget) : 'Not set'}
              </p>
              <p style={{ fontSize: 12, color: '#ADA79F', margin: 0 }}>earnings target per month</p>
            </div>
            <button onClick={() => { setTargetValue(String(state.monthlyTarget)); setEditingTarget(true); }}
              style={{ fontSize: 14, fontWeight: 600, color: '#D97757', background: '#FDF5F0', padding: '8px 14px', borderRadius: 10, border: 'none', cursor: 'pointer' }}>
              Edit
            </button>
          </div>
        )}
      </div>

      {/* ── EXPORT ────────────────────────────────────────────────────────── */}
      <div style={{ borderRadius: 18, padding: '18px 16px', marginBottom: 16, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.08)' }}>
        <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: '0 0 12px' }}>EXPORT DATA</p>

        {/* Hidden picker for "Restore from backup" */}
        <input
          ref={restoreInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={async e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            try {
              const data = parseBackupJSON(await file.text());
              const { added, skipped, rejected } = restoreBackup(data);
              toast.success(
                added > 0
                  ? `Restored ${added} bill${added > 1 ? 's' : ''}${skipped ? ` · ${skipped} already here` : ''}`
                  : 'Everything in that backup was already saved',
              );
              if (rejected) toast.warning(`${rejected} damaged record${rejected > 1 ? 's' : ''} in that file ${rejected > 1 ? 'were' : 'was'} skipped`);
            } catch (err: any) {
              toast.error(err?.message || 'Could not read that backup file');
            }
          }}
        />
        {[
          { label: 'Create statement', sub: 'By vendor and period — share on WhatsApp', action: () => {
            if (!state.bills.length) { toast.error('No bills yet'); return; }
            setShowExport(true);
          }},
          { label: 'Download backup file', sub: 'Save this to restore your data later', action: () => {
            if (!state.bills.length && !state.vendors.length) { toast.error('Nothing to back up yet'); return; }
            const n = exportBackupJSON(state);
            toast.success(`Backup saved — ${n} bills. Keep this file safe.`);
          }},
          { label: 'Restore from backup', sub: 'Add bills back from a backup file', action: () => {
            restoreInputRef.current?.click();
          }},
        ].map((item, i, arr) => (
          <button key={item.label} onClick={item.action}
            style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 4px', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', background: 'transparent', border: 'none', cursor: 'pointer' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Download style={{ width: 17, height: 17, color: '#5C9A6F' }} />
              <div style={{ textAlign: 'left' }}>
                <p style={{ fontSize: 15, color: 'var(--text-primary)', margin: '0 0 1px' }}>{item.label}</p>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>{item.sub}</p>
              </div>
            </div>
            <ChevronRight style={{ width: 17, height: 17, color: '#C4BFB6' }} />
          </button>
        ))}
      </div>

      {/* ── THEME ─────────────────────────────────────────────────────────── */}
      <div style={{ borderRadius: 18, padding: '18px 16px', marginBottom: 16, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.08)' }}>
        <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', margin: '0 0 12px' }}>THEME</p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
          {[
            { key: 'light' as const, label: 'Light', icon: Sun },
            { key: 'dark' as const, label: 'Dark', icon: Moon },
            { key: 'system' as const, label: 'System', icon: Monitor },
          ].map(t => (
            <button key={t.key} onClick={() => setTheme(t.key)}
              style={{ padding: '12px 0', borderRadius: 12, border: 'none', cursor: 'pointer', background: state.theme === t.key ? '#D97757' : 'var(--bg-secondary)', color: state.theme === t.key ? '#fff' : 'var(--text-secondary)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5, fontSize: 13, fontWeight: 600 }}>
              <t.icon style={{ width: 17, height: 17 }} />
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── SIGN OUT ──────────────────────────────────────────────────────── */}
      <button onClick={logout}
        style={{ width: '100%', padding: '14px 0', borderRadius: 14, background: '#FBF0EE', border: 'none', cursor: 'pointer', fontSize: 15, fontWeight: 600, color: '#C45C4A', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
        <LogOut style={{ width: 17, height: 17 }} /> Sign Out
      </button>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* SHEETS — all with zIndex: 100 to always sit above nav bar          */}
      {/* ════════════════════════════════════════════════════════════════════ */}

      {/* ── DELETE CONFIRM MODAL ──────────────────────────────────────────── */}
      <AnimatePresence>
        {showDeleteConfirm && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              style={{ position: 'fixed', inset: 0, background: 'rgba(26,24,22,0.5)', backdropFilter: 'blur(4px)', zIndex: 100 }} />
            <div style={{ position: 'fixed', inset: 0, zIndex: 101, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 24px' }}>
              <motion.div
                initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.92 }}
                transition={{ type: 'spring', damping: 24, stiffness: 300 }}
                style={{ width: '100%', maxWidth: 340, borderRadius: 22, background: 'var(--bg-card)', padding: '28px 24px', boxShadow: '0 20px 60px rgba(26,24,22,0.2)' }}>

                {/* Warning icon */}
                <div style={{ width: 56, height: 56, borderRadius: 16, background: '#FBF0EE', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                  <Trash2 style={{ width: 24, height: 24, color: '#C45C4A' }} />
                </div>

                <h3 style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', textAlign: 'center', margin: '0 0 8px' }}>
                  Delete {selectedIds.size > 1 ? `${selectedIds.size} Vendors` : 'Vendor'}?
                </h3>
                <p style={{ fontSize: 14, color: 'var(--text-muted)', textAlign: 'center', margin: '0 0 6px', lineHeight: 1.5 }}>
                  You are about to permanently delete:
                </p>
                {/* List selected vendor names */}
                <div style={{ background: 'var(--bg-secondary)', borderRadius: 10, padding: '10px 14px', margin: '0 0 16px' }}>
                  {selectedNames.map(name => (
                    <p key={name} style={{ fontSize: 14, fontWeight: 600, color: '#C45C4A', margin: '2px 0' }}>· {name}</p>
                  ))}
                </div>
                <p style={{ fontSize: 12, color: '#ADA79F', textAlign: 'center', margin: '0 0 20px', lineHeight: 1.5 }}>
                  Bills linked to {selectedIds.size > 1 ? 'these vendors' : 'this vendor'} will lose their earnings calculation. This cannot be undone.
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <button onClick={confirmDelete}
                    style={{ width: '100%', padding: '14px 0', borderRadius: 13, background: '#C45C4A', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 15, fontWeight: 700 }}>
                    Yes, Delete {selectedIds.size > 1 ? 'All' : 'It'}
                  </button>
                  <button onClick={() => setShowDeleteConfirm(false)}
                    style={{ width: '100%', padding: '13px 0', borderRadius: 13, background: 'var(--bg-secondary)', color: 'var(--text-secondary)', border: 'none', cursor: 'pointer', fontSize: 15, fontWeight: 600 }}>
                    Cancel, Keep {selectedIds.size > 1 ? 'Them' : 'It'}
                  </button>
                </div>
              </motion.div>
            </div>
          </>
        )}
      </AnimatePresence>

      <ExportSheet open={showExport} onClose={() => setShowExport(false)} />

      {/* ── ADD / EDIT VENDOR SHEET ───────────────────────────────────────── */}
      <AnimatePresence>
        {showVendorSheet && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={() => setShowVendorSheet(false)}
              style={{ position: 'fixed', inset: 0, background: 'rgba(26,24,22,0.4)', backdropFilter: 'blur(2px)', zIndex: 100 }} />
            {/* Two-layer: outer centers, inner animates — same fix as HomeDashboard */}
            <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 101, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
              <motion.div
                initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
                transition={{ type: 'spring', damping: 28, stiffness: 300 }}
                style={{
                  width: '100%', maxWidth: 430,
                  borderRadius: '22px 22px 0 0',
                  background: 'var(--bg-card)',
                  boxShadow: '0 -8px 30px rgba(26,24,22,0.12)',
                  // Extra bottom padding to clear the nav bar + device home indicator
                  padding: '20px 24px 48px',
                  paddingBottom: 'max(88px, calc(80px + env(safe-area-inset-bottom)))',
                  pointerEvents: 'all',
                }}>
                <div style={{ width: 40, height: 4, borderRadius: 9999, background: 'var(--border)', margin: '0 auto 18px' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
                  <h3 style={{ fontSize: 19, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
                    {editingVendor ? 'Edit Vendor' : 'Add Vendor'}
                  </h3>
                  <button onClick={() => setShowVendorSheet(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                    <X style={{ width: 19, height: 19, color: 'var(--text-muted)' }} />
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 6 }}>Vendor Name</label>
                    <input
                      value={vendorName}
                      onChange={e => setVendorName(e.target.value)}
                      placeholder="e.g. F & F Decor"
                      autoFocus
                      style={{ width: '100%', padding: '13px 15px', borderRadius: 12, fontSize: 16, background: 'var(--bg-secondary)', border: '1px solid var(--border)', outline: 'none', color: 'var(--text-primary)', boxSizing: 'border-box' }}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 6 }}>Your Commission Cut (%)</label>
                    <input
                      type="number"
                      value={vendorCut}
                      onChange={e => setVendorCut(e.target.value)}
                      placeholder="e.g. 10"
                      style={{ width: '100%', padding: '13px 15px', borderRadius: 12, fontSize: 16, background: 'var(--bg-secondary)', border: '1px solid var(--border)', outline: 'none', color: 'var(--text-primary)', boxSizing: 'border-box' }}
                    />
                  </div>
                  <RateChangeOption vendorId={editingVendor} newRate={vendorCut} checked={applyExisting} onChange={setApplyExisting} />
                  <motion.button whileTap={{ scale: 0.97 }} onClick={saveVendor}
                    style={{ padding: '15px 0', borderRadius: 14, color: '#fff', border: 'none', cursor: 'pointer', background: 'linear-gradient(135deg, #D97757, #C4613C)', fontSize: 16, fontWeight: 700, marginTop: 4 }}>
                    {editingVendor ? 'Save Changes' : 'Add Vendor'}
                  </motion.button>
                </div>
              </motion.div>
            </div>
          </>
        )}
      </AnimatePresence>

      {/* ── GOOGLE DRIVE CONNECT SHEET ────────────────────────────────────── */}
      <AnimatePresence>
        {showDriveSheet && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={() => setShowDriveSheet(false)}
              style={{ position: 'fixed', inset: 0, background: 'rgba(26,24,22,0.4)', backdropFilter: 'blur(2px)', zIndex: 100 }} />
            <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 101, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
              <motion.div initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
                transition={{ type: 'spring', damping: 28, stiffness: 300 }}
                style={{
                  width: '100%', maxWidth: 430,
                  borderRadius: '22px 22px 0 0', background: 'var(--bg-card)',
                  boxShadow: '0 -8px 30px rgba(26,24,22,0.12)',
                  padding: '20px 24px 48px',
                  paddingBottom: 'max(88px, calc(80px + env(safe-area-inset-bottom)))',
                  pointerEvents: 'all',
                  overflowY: 'auto', maxHeight: '85vh',
                }}>
                <div style={{ width: 40, height: 4, borderRadius: 9999, background: 'var(--border)', margin: '0 auto 18px' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <h3 style={{ fontSize: 19, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>Connect Google Drive</h3>
                  <button onClick={() => setShowDriveSheet(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                    <X style={{ width: 19, height: 19, color: 'var(--text-muted)' }} />
                  </button>
                </div>
                <p style={{ fontSize: 14, color: 'var(--text-muted)', margin: '0 0 20px', lineHeight: 1.6, textAlign: 'center' }}>
                  Your bills & vendors will be saved automatically to a <strong style={{ color: 'var(--text-primary)' }}>"BillerPRO Data"</strong> folder in your own Google Drive.
                </p>
                <div style={{ background: '#EEF5F0', borderRadius: 12, padding: '12px 14px', marginBottom: 20 }}>
                  {['Every bill scan saves instantly', 'All vendors & settings backed up', 'You fully own the data — delete anytime', 'Works across all your devices'].map((s, i) => (
                    <p key={i} style={{ fontSize: 13, color: '#5C9A6F', margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 700 }}>✓</span> {s}
                    </p>
                  ))}
                </div>
                <motion.button whileTap={{ scale: 0.97 }} disabled={driveConnecting}
                  onClick={async () => {
                    const id = '942319788668-b27a9b61f6ob52cs4d27ludi99s9ou2l.apps.googleusercontent.com';
                    setDriveConnecting(true);
                    try {
                      await connectDrive(id);
                      setDriveClientIdInput('');
                      setShowDriveSheet(false);
                      toast.success('Google Drive connected! Auto-syncing from now.');
                      const ok = await loadFromDrive();
                      if (ok) toast.success('Loaded existing data from your Drive!');
                    } catch (e: any) {
                      toast.error(e.message || 'Connection failed — check Client ID');
                    } finally {
                      setDriveConnecting(false);
                    }
                  }}
                  style={{ width: '100%', padding: '14px 0', borderRadius: 14, color: '#fff', border: 'none', cursor: driveConnecting ? 'not-allowed' : 'pointer', background: driveConnecting ? '#9BB8F5' : 'linear-gradient(135deg, #4285F4, #2563EB)', fontSize: 15, fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                  {driveConnecting
                    ? <><Loader2 style={{ width: 16, height: 16, animation: 'spin 1s linear infinite' }} /> Connecting...</>
                    : <>
                        <svg width="16" height="16" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57C21.36 18.52 22.56 15.59 22.56 12.25z" fill="#fff"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#fff"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#fff"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#fff"/></svg>
                        Sign in with Google
                      </>}
                </motion.button>
              </motion.div>
            </div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
