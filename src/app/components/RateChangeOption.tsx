import React from 'react';
import { useApp } from '../store';

// Shown in the vendor edit sheet only when the rate has actually changed and
// the vendor already has bills. Each bill keeps the rate it was saved with, so
// a rate change affects new bills unless this is ticked. Unticked by default:
// the safe choice is never to rewrite money already recorded.
export function RateChangeOption({ vendorId, newRate, checked, onChange }: {
  vendorId: string | null;
  newRate: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const { state } = useApp();
  if (!vendorId) return null;
  const vendor = state.vendors.find(v => v.id === vendorId);
  const count = state.bills.filter(b => b.vendorId === vendorId).length;
  const rate = parseFloat(newRate);
  if (!vendor || count === 0 || !Number.isFinite(rate) || rate === vendor.cutPercent) return null;

  return (
    <label style={{
      display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 12px', borderRadius: 12, cursor: 'pointer',
      background: '#FBF5E8', border: '1px solid rgba(212,168,83,0.35)',
    }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)}
        style={{ width: 18, height: 18, marginTop: 1, flexShrink: 0, accentColor: '#D97757' }} />
      <span style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
        <strong style={{ color: 'var(--text-primary)' }}>
          Also change the {count} saved bill{count === 1 ? '' : 's'} to {rate}%
        </strong>
        <br />
        {checked
          ? `Their commission will be recalculated at ${rate}%.`
          : `Left unticked, those bills keep ${vendor.cutPercent}%; ${rate}% applies to new bills only.`}
      </span>
    </label>
  );
}
