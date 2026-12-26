import React from 'react';
import { cn } from './cn';

export type BadgeTone =
  | 'default'
  | 'primary'
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'light'
  | 'adminNeutral'
  | 'adminSuccess'
  | 'adminWarning'
  | 'adminDanger';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  wrap?: boolean;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  default:
    'border-[var(--border-default)] bg-[var(--color-support)] text-[var(--text-primary)]',
  primary:
    'border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)]',
  accent:
    'border-[var(--color-accent)] bg-[var(--color-support)] text-[var(--color-accent)]',
  success:
    'border-[var(--color-success)] bg-[var(--color-support)] text-[var(--color-light)]',
  warning:
    'border-[var(--color-warning)] bg-[var(--color-support)] text-[var(--color-warning)]',
  danger:
    'border-[var(--color-danger)] bg-[var(--color-support)] text-[var(--color-light)]',
  light:
    'border-[var(--border-default)] bg-[var(--color-light)] text-[var(--text-on-light)]',
  adminNeutral: 'border-[#525252] bg-[#141414] text-neutral-200',
  adminSuccess: 'border-emerald-500/60 bg-emerald-950/40 text-emerald-200',
  adminWarning: 'border-amber-400/60 bg-amber-950/40 text-amber-200',
  adminDanger: 'border-red-500/60 bg-red-950/40 text-red-200',
};

export const Badge: React.FC<BadgeProps> = ({
  tone = 'default',
  wrap = false,
  className,
  children,
  ...props
}) => {
  const isAdmin = tone.startsWith('admin');
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-none border px-2 py-1 text-xs uppercase tracking-wider leading-tight',
        wrap ? 'whitespace-normal break-words max-w-full' : 'whitespace-nowrap',
        isAdmin ? 'font-admin font-semibold' : 'font-body font-semibold',
        TONE_CLASSES[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
};
