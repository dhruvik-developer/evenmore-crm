import { Inbox } from 'lucide-react';
import { motion } from 'motion/react';
import { cardVariants } from './motionPresets';

/**
 * EmptyState — CRM-styled empty placeholder with icon, title, description, and action.
 */
export function EmptyState({
  icon: Icon = Inbox,
  title = 'No records found',
  description = 'There are no items matching your criteria or currently available.',
  action,
  className = '',
}) {
  return (
    <motion.div
      className={`empty-state ${className}`}
      variants={cardVariants}
      initial="hidden"
      animate="visible"
      style={{
        padding: '40px 20px',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          width: 52,
          height: 52,
          borderRadius: 12,
          background: 'var(--soft)',
          color: 'var(--muted)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 14,
        }}
        aria-hidden="true"
      >
        <Icon size={26} strokeWidth={1.75} />
      </div>
      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{title}</h3>
      {description && (
        <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--muted)', maxWidth: 380 }}>
          {description}
        </p>
      )}
      {action && <div style={{ marginTop: 18 }}>{action}</div>}
    </motion.div>
  );
}

export default EmptyState;
