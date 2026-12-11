import React from 'react';
import { motion } from 'motion/react';

/**
 * Button — the shared button. It renders the global button-system classes
 * (globals.css "1. Buttons: one system"), so it always matches the
 * `btn-*` class buttons used across the app:
 *   size: sm 32px / md 36px (default) / lg 40px
 *   variant: primary | secondary | outline | ghost | danger
 * Icon-only buttons should pass `aria-label` (and usually `title`).
 */
const VARIANT_CLASS = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  outline: 'btn-outline',
  danger: 'btn-danger',
  ghost: 'btn-ghost',
};

const SIZE_CLASS = {
  sm: 'btn-sm',
  md: '',
  lg: 'btn-lg',
};

export const Button = ({
  variant = 'primary',
  size = 'md',
  icon: Icon,
  children,
  className = '',
  ...props
}) => {
  const classes = [VARIANT_CLASS[variant] || VARIANT_CLASS.primary, SIZE_CLASS[size] || '', className]
    .filter(Boolean)
    .join(' ');

  return (
    // `type` is passed through untouched (no default), so a Button inside a
    // form keeps the browser's submit behaviour it always had.
    <motion.button
      className={classes}
      whileTap={props.disabled ? undefined : { scale: 0.98 }}
      transition={{ duration: 0.08 }}
      {...props}
    >
      {Icon && <Icon size={size === 'sm' ? 14 : 16} className="shrink-0" aria-hidden="true" />}
      {children != null && children !== false && (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap leading-none">{children}</span>
      )}
    </motion.button>
  );
};

export default Button;
