import { motion } from 'motion/react';
import { EASE_OUT_EXPO } from './motionPresets';

/**
 * ProgressBar — CRM-styled linear progress bar.
 */
export function ProgressBar({ value = 0, max = 100, color = 'blue', height = 6, showLabel = false }) {
  const percentage = Math.min(100, Math.max(0, Math.round((value / max) * 100)));

  const colorMap = {
    blue: 'var(--primary)',
    green: 'var(--success)',
    red: 'var(--danger)',
    yellow: 'var(--warning)',
    purple: '#9b51e0',
  };

  const barColor = colorMap[color] || color;

  return (
    <div style={{ width: '100%' }}>
      {showLabel && (
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
          <span>Progress</span>
          <span>{percentage}%</span>
        </div>
      )}
      <div
        style={{
          width: '100%',
          height,
          borderRadius: height / 2,
          background: 'var(--border-subtle)',
          overflow: 'hidden',
        }}
      >
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${percentage}%` }}
          transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
          style={{
            height: '100%',
            background: barColor,
            borderRadius: height / 2,
          }}
        />
      </div>
    </div>
  );
}

export default ProgressBar;
