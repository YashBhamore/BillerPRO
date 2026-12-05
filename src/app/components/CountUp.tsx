import { useEffect, useRef, useState } from 'react';
import { animate } from 'motion/react';

// Rolls a number from its previous value to the new one, so totals feel
// alive when the month changes. Always lands exactly on the real value.
export function CountUp({ value, format, duration = 0.8 }: { value: number; format: (n: number) => string; duration?: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  useEffect(() => {
    const controls = animate(from.current, value, {
      duration, ease: [0.16, 1, 0.3, 1],
      onUpdate: v => setShown(v),
      onComplete: () => setShown(value),
    });
    from.current = value;
    return () => controls.stop();
  }, [value, duration]);
  return <>{format(Math.round(shown))}</>;
}
