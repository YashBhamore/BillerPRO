import React from 'react';

// Without this, any rendering error showed a blank white screen — which to a
// user looks exactly like "all my bills are gone". This says plainly that the
// data is safe, and offers a reload and a backup that read straight from
// storage, so they work even when the app itself cannot render.
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('BillerPRO crashed:', error, info.componentStack);
  }

  private downloadRawBackup = () => {
    try {
      const raw = localStorage.getItem('billerpro_state') || '{}';
      const blob = new Blob([raw], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BillerPRO-emergency-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { /* nothing more we can do */ }
  };

  render() {
    if (!this.state.error) return this.props.children;
    const btn: React.CSSProperties = {
      width: '100%', padding: '14px 0', borderRadius: 14, fontSize: 15, fontWeight: 600, cursor: 'pointer',
    };
    return (
      <div role="alert" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 28px', background: '#FAF9F6', fontFamily: "'Inter', -apple-system, sans-serif" }}>
        <h2 style={{ fontSize: 22, fontWeight: 700, color: '#1A1816', margin: '0 0 8px' }}>Something went wrong</h2>
        <p style={{ fontSize: 15, color: '#6B6560', lineHeight: 1.5, margin: '0 0 24px' }}>
          Your bills are still saved on this phone. Reloading usually fixes this.
        </p>
        <button onClick={() => window.location.reload()} style={{ ...btn, border: 'none', color: '#fff', background: 'linear-gradient(135deg, #D97757, #C4613C)', marginBottom: 10 }}>
          Reload BillerPRO
        </button>
        <button onClick={this.downloadRawBackup} style={{ ...btn, background: 'transparent', border: '1px solid #E8E2D9', color: '#6B6560' }}>
          Download a backup first
        </button>
      </div>
    );
  }
}
