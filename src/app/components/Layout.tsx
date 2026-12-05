import React from 'react';
import { Home, Upload, ScanLine, BarChart3, Settings } from 'lucide-react';
import { useApp } from '../store';
import { HomeDashboard } from './HomeDashboard';
import { UploadBill } from './UploadBill';
import { AllBills } from './AllBills';
import { Analytics } from './Analytics';
import { SettingsScreen } from './SettingsScreen';
import { motion, AnimatePresence } from 'motion/react';

const tabs = [
  { id: 'home', icon: Home, label: 'Home' },
  { id: 'upload', icon: Upload, label: 'Upload' },
  { id: 'bills', icon: ScanLine, label: 'Bills' },
  { id: 'analytics', icon: BarChart3, label: 'Analytics' },
  { id: 'settings', icon: Settings, label: 'Settings' },
];

export function Layout() {
  const { state, setActiveTab } = useApp();

  // Auto-switch to Upload tab when opened from WhatsApp share
  React.useEffect(() => {
    if (window.location.search.includes('tab=upload')) {
      setActiveTab('upload');
      // Clean URL without reloading
      window.history.replaceState({}, '', '/');
    }
  }, []);

  const renderContent = () => {
    switch (state.activeTab) {
      case 'home': return <HomeDashboard />;
      case 'upload': return <UploadBill />;
      case 'bills': return <AllBills />;
      case 'analytics': return <Analytics />;
      case 'settings': return <SettingsScreen />;
      default: return <HomeDashboard />;
    }
  };

  return (
    <div style={{
      height: '100dvh',
      width: '100%',
      display: 'flex',
      flexDirection: 'column',
      background: 'var(--bg, #FAF9F6)',
      overflow: 'hidden',
    }}>
      {/* Scrollable content */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        overflowX: 'hidden',
        WebkitOverflowScrolling: 'touch',
        minHeight: 0,
      }}>
        <AnimatePresence mode="wait">
          <motion.div
            key={state.activeTab}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.15 }}
          >
            {renderContent()}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Bottom tab bar: frosted, with a pill that glides to the active tab. */}
      <nav style={{
        flexShrink: 0,
        height: 'calc(66px + env(safe-area-inset-bottom, 0px))',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        background: 'var(--nav-glass, rgba(255,255,255,0.86))',
        backdropFilter: 'blur(18px) saturate(1.4)',
        WebkitBackdropFilter: 'blur(18px) saturate(1.4)',
        borderTop: '1px solid var(--nav-border, #F0EBE3)',
        boxShadow: '0 -6px 24px rgba(26,24,22,0.05)',
        display: 'flex',
        alignItems: 'stretch',
        position: 'relative',
        zIndex: 10,
      }}>
        {tabs.map(tab => {
          const isActive = state.activeTab === tab.id;
          const Icon = tab.icon;
          return (
            <motion.button
              key={tab.id}
              whileTap={{ scale: 0.9 }}
              onClick={() => {
                if (!isActive) { try { navigator.vibrate?.(8); } catch { /* not supported */ } }
                setActiveTab(tab.id);
              }}
              aria-current={isActive ? 'page' : undefined}
              style={{
                flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                gap: 4, background: 'none', border: 'none', cursor: 'pointer', padding: '6px 0',
              }}
            >
              <span style={{ position: 'relative', width: 52, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {isActive && (
                  <motion.span
                    layoutId="nav-pill"
                    transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                    style={{ position: 'absolute', inset: 0, borderRadius: 999, background: 'rgba(217,119,87,0.14)' }}
                  />
                )}
                <motion.span
                  animate={{ y: isActive ? -1 : 0, scale: isActive ? 1.06 : 1 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                  style={{ position: 'relative', display: 'flex' }}
                >
                  <Icon style={{
                    width: 21, height: 21,
                    color: isActive ? '#D97757' : 'var(--text-muted, #ADA79F)',
                    strokeWidth: isActive ? 2.3 : 1.7,
                  }} />
                </motion.span>
              </span>
              <span style={{
                fontSize: 11, lineHeight: 1,
                fontWeight: isActive ? 650 : 450,
                color: isActive ? '#D97757' : 'var(--text-muted, #ADA79F)',
              }}>
                {tab.label}
              </span>
            </motion.button>
          );
        })}
      </nav>
    </div>
  );
}
