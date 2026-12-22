import { motion } from 'motion/react';
import { useCollectionsHydrating } from '../../context/ERPContext';
import { cardVariants } from './motionPresets';
import { TrendingUp, TrendingDown, Users, Filter, Clock, BarChart3, IndianRupee, Package, ShoppingCart, FileText, ReceiptIndianRupee } from 'lucide-react';

const ICONS = {
  users: Users,
  filter: Filter,
  clock: Clock,
  chart: BarChart3,
  bars: BarChart3,
  dollar: IndianRupee, rupee: IndianRupee, receipt: ReceiptIndianRupee,
  package: Package,
  cart: ShoppingCart,
  file: FileText,
};

const TONES = {
  blue: { bg: 'var(--primary-subtle)', fg: 'var(--primary)' },
  green: { bg: 'rgba(27, 184, 120, 0.12)', fg: 'var(--success)' },
  pink: { bg: 'rgba(255, 79, 143, 0.12)', fg: '#ff4f8f' },
  amber: { bg: 'rgba(239, 155, 6, 0.12)', fg: 'var(--warning)' },
  purple: { bg: 'rgba(155, 81, 224, 0.12)', fg: '#9b51e0' },
  teal: { bg: 'rgba(12, 177, 172, 0.12)', fg: '#0cb1ac' },
};

function isEmptyish(v) {
  if (v == null || v === '') return true;
  const digits = String(v).replace(/[^0-9.]/g, '');
  return digits === '' || Number(digits) === 0;
}

/**
 * StatCard — CRM-styled stat card with icon, value, label, trend.
 * Supports:
 *   1) <StatCard stat={{ icon, value, label, trend, trendDirection, note, tone }} />
 *   2) <StatCard title="Total" value="₹500" icon={IconComponent} change="+5%" isPositive={true} />
 */
export function StatCard(props) {
  // `loading` (or `stat.loading`) shows a placeholder for the value; unset, the
  // card follows the ERP collections this screen is still loading (BUG-022).
  const hydrating = useCollectionsHydrating();
  const rawStat = props.stat || {};
  const label = rawStat.label || props.label || props.title || '';
  const value = rawStat.value ?? props.value ?? '';
  // Unset, only an empty-looking value waits on the ERP collections.
  const isLoading = props.loading ?? rawStat.loading ?? (hydrating && isEmptyish(value));
  const icon = rawStat.icon || props.icon;
  const tone = rawStat.tone || props.tone || props.color || 'blue';
  const rawTrend = rawStat.trend ?? props.trend ?? rawStat.change ?? props.change;
  const note = rawStat.note || props.note || props.subtitle || props.period || props.subtext || '';

  let trendText = null;
  let isUp = true;

  if (typeof rawTrend === 'string' || typeof rawTrend === 'number') {
    trendText = String(rawTrend);
  } else if (rawTrend && typeof rawTrend === 'object') {
    trendText = rawTrend.text || rawTrend.value || rawTrend.label || '';
    if (rawTrend.positive !== undefined) {
      isUp = Boolean(rawTrend.positive);
    } else if (rawTrend.isPositive !== undefined) {
      isUp = Boolean(rawTrend.isPositive);
    }
  }

  if (props.isPositive !== undefined) {
    isUp = Boolean(props.isPositive);
  } else if (rawStat.isPositive !== undefined) {
    isUp = Boolean(rawStat.isPositive);
  } else if (props.trendDirection) {
    isUp = props.trendDirection !== 'down';
  } else if (rawStat.trendDirection) {
    isUp = rawStat.trendDirection !== 'down';
  }

  const Icon = (icon && (typeof icon === 'function' || typeof icon === 'object'))
    ? icon
    : (typeof icon === 'string' && ICONS[icon.toLowerCase()] ? ICONS[icon.toLowerCase()] : Users);
  const toneStyle = tone && TONES[tone] ? TONES[tone] : TONES.blue;
  const bg = rawStat.badgeBg || props.badgeBg || toneStyle.bg;
  const fg = rawStat.iconColor || props.iconColor || toneStyle.fg;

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
      <span className="stat-badge" style={{ background: bg, color: fg }}>
        <Icon size={20} strokeWidth={2} />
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
        {!isLoading && trendText && (
          <p className={`stat-trend ${isUp ? 'up' : 'down'}`}>
            {isUp ? <TrendingUp size={13} className="shrink-0" /> : <TrendingDown size={13} className="shrink-0" />}
            <b className={note ? 'shrink-0' : 'min-w-0 truncate'} title={String(trendText)}>{trendText}</b>
            {note && <em className="truncate">{note}</em>}
          </p>
        )}
      </div>
      </div>
    </motion.article>
  );
}

export function MetricChip({ icon: Icon, label, value, colorScheme = 'blue', onClick }) {
  const schemeColors = {
    rose: { bg: 'rgba(255, 79, 143, 0.08)', border: 'rgba(255, 79, 143, 0.25)', text: '#d92569', iconBg: 'rgba(255, 79, 143, 0.15)', iconFg: '#d92569' },
    emerald: { bg: 'rgba(27, 184, 120, 0.08)', border: 'rgba(27, 184, 120, 0.25)', text: 'var(--success)', iconBg: 'rgba(27, 184, 120, 0.15)', iconFg: 'var(--success)' },
    purple: { bg: 'rgba(155, 81, 224, 0.08)', border: 'rgba(155, 81, 224, 0.25)', text: '#732ebd', iconBg: 'rgba(155, 81, 224, 0.15)', iconFg: '#732ebd' },
    amber: { bg: 'rgba(239, 155, 6, 0.08)', border: 'rgba(239, 155, 6, 0.25)', text: 'var(--warning)', iconBg: 'rgba(239, 155, 6, 0.15)', iconFg: 'var(--warning)' },
    blue: { bg: 'var(--primary-subtle)', border: 'rgba(31, 107, 255, 0.25)', text: 'var(--primary)', iconBg: 'rgba(31, 107, 255, 0.15)', iconFg: 'var(--primary)' },
    teal: { bg: 'rgba(12, 177, 172, 0.08)', border: 'rgba(12, 177, 172, 0.25)', text: '#097a76', iconBg: 'rgba(12, 177, 172, 0.15)', iconFg: '#097a76' },
    yellow: { bg: 'rgba(239, 155, 6, 0.08)', border: 'rgba(239, 155, 6, 0.25)', text: '#b87200', iconBg: 'rgba(239, 155, 6, 0.15)', iconFg: '#b87200' },
  };

  const s = schemeColors[colorScheme] || schemeColors.blue;

  return (
    <div
      onClick={onClick}
      style={{
        background: s.bg,
        border: `1px solid ${s.border}`,
        borderRadius: 10,
        padding: '8px 14px',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        cursor: onClick ? 'pointer' : 'default',
        transition: 'all 0.15s ease',
      }}
    >
      {Icon && (
        <div
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            background: s.iconBg,
            color: s.iconFg,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon size={16} />
        </div>
      )}
      <div style={{ minWidth: 0 }}>
        <p style={{ margin: 0, fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</p>
        <p style={{ margin: 0, fontSize: 16, fontWeight: 800, color: s.text, lineHeight: 1.2 }}>{value}</p>
      </div>
    </div>
  );
}

export default StatCard;

