import React, { useId } from 'react';
import { motion } from 'motion/react';
import { CountUp } from './CountUp';

interface CircularProgressProps {
  progress: number;
  size?: number;
  strokeWidth?: number;
  earned: number;
  target: number;
  format: (n: number) => string;
}

// Colours come from the theme variables so the ring reads in dark mode too
// (it used to hard-code dark text on what is a dark card there).
export function CircularProgress({ progress, size = 150, strokeWidth = 10, earned, target, format }: CircularProgressProps) {
  const gid = useId().replace(/:/g, '');
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(progress, 100) / 100) * circumference;
  const done = progress >= 100;
  const [c1, c2] = done ? ['#5C9A6F', '#7DB88E'] : ['#C4613C', '#E8A06A'];

  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      {/* soft glow behind the ring */}
      <div style={{ position: 'absolute', inset: strokeWidth * 1.5, borderRadius: '50%', background: `radial-gradient(circle, ${c2}22 0%, transparent 70%)` }} />
      <svg width={size} height={size} className="-rotate-90" style={{ overflow: 'visible' }}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={c1} />
            <stop offset="100%" stopColor={c2} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--bg-muted, #F0EBE3)" strokeWidth={strokeWidth} />
        <motion.circle
          cx={size / 2} cy={size / 2} r={radius} fill="none"
          stroke={`url(#${gid})`} strokeWidth={strokeWidth} strokeLinecap="round"
          strokeDasharray={circumference}
          initial={{ strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: offset }}
          transition={{ duration: 1.2, ease: [0.16, 1, 0.3, 1] }}
          style={{ filter: `drop-shadow(0 2px 6px ${c1}55)` }}
        />
        {[25, 50, 75, 100].map(m => {
          const rad = (((m / 100) * 360 - 90) * Math.PI) / 180;
          const reached = progress >= m;
          return (
            <circle key={m} cx={size / 2 + radius * Math.cos(rad)} cy={size / 2 + radius * Math.sin(rad)} r={3.5}
              fill={reached ? c2 : 'var(--border, #E8E2D9)'} stroke="var(--bg-card, #fff)" strokeWidth={2} />
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <p style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-0.03em', lineHeight: 1, color: 'var(--text-primary)', margin: 0 }}>
          <CountUp value={Math.round(progress)} format={n => `${n}%`} />
        </p>
        <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', margin: '6px 0 0' }}>
          <CountUp value={Math.round(earned)} format={format} />
        </p>
        <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '1px 0 0' }}>of {format(target)}</p>
      </div>
    </div>
  );
}
