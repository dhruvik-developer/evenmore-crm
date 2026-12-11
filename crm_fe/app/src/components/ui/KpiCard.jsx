import { motion } from 'motion/react';
import { useCollectionsHydrating } from '../../context/ERPContext';
import { cardVariants } from './motionPresets';

const tones = {
  blue: { bg: 'rgba(31, 107, 255, 0.12)', fg: '#1f6bff' },
  emerald: { bg: 'rgba(27, 184, 120, 0.12)', fg: '#1bb878' },
  green: { bg: 'rgba(27, 184, 120, 0.12)', fg: '#1bb878' },
  rose: { bg: 'rgba(255, 79, 143, 0.12)', fg: '#ff4f8f' },
  pink: { bg: 'rgba(255, 79, 143, 0.12)', fg: '#ff4f8f' },
  purple: { bg: 'rgba(155, 81, 224, 0.12)', fg: '#9b51e0' },
  amber: { bg: 'rgba(239, 155, 6, 0.12)', fg: '#ef9b06' },
  orange: { bg: 'rgba(239, 155, 6, 0.12)', fg: '#ef9b06' },
  sky: { bg: 'rgba(31, 107, 255, 0.12)', fg: '#1f6bff' },
  teal: { bg: 'rgba(12, 177, 172, 0.12)', fg: '#0cb1ac' },
};

function isEmptyish(v) {
  if (v == null || v === '') return true;
  const digits = String(v).replace(/[^0-9.]/g, '');
  return digits === '' || Number(digits) === 0;
}

/**
 * `loading` shows a placeholder instead of the value. Left unset, the card
 * follows the ERP collections this screen is still loading, so a direct load
 * never flashes a 0 that is about to change (BUG-022).
 */
export default function KpiCard({ label, value, icon: Icon, symbol, tone = 'blue', loading, children }) {
  const hydrating = useCollectionsHydrating();
  // Unset `loading` only waits on the ERP collections while the value still
  // looks empty (the 0 that is about to change); a real value shows at once,
  // so a card fed from elsewhere never sticks on the placeholder.
  const isLoading = loading ?? (hydrating && isEmptyish(value));
  const toneStyle = tones[tone] || tones.blue;
  const valStr = String(value ?? '');
  let valClass = '';
  if (valStr.length >= 15) {
    valClass = ' is-tight';
  } else if (valStr.length >= 11) {
    valClass = ' is-compact';
  }

  return (
    <motion.article
      className="stat-card stat-card-cq"
      variants={cardVariants}
      initial="hidden"
      animate="visible"
      whileHover={{ y: -2, transition: { duration: 0.16 } }}
    >
      <div className="stat-card-inner">
      <span className="stat-badge" style={{ background: toneStyle.bg, color: toneStyle.fg }}>
        {Icon ? <Icon size={20} strokeWidth={2} aria-hidden="true" /> : <span className="font-bold text-base">{symbol}</span>}
      </span>
      <div className="stat-body">
        {isLoading ? (
          <strong className="stat-num" aria-busy="true" aria-label={`${label} loading`}>
            <span className="inline-block h-6 w-16 rounded-md bg-border animate-pulse align-middle" />
          </strong>
        ) : (
          <strong className={`stat-num${valClass}`} title={valStr}>{value}</strong>
        )}
        <span className="stat-label" title={label}>{label}</span>
        {!isLoading && children}
      </div>
      </div>
    </motion.article>
  );
}
