import React from 'react';
import { cn } from './cn';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'workshop' | 'event' | 'team';
  surface?: 'dark' | 'light' | 'support';
  interactive?: boolean;
}

/**
 * Shared sharp-cornered Card primitive (AGENTS.md Rules 3, 4, 5, 11, 14).
 * Explicitly pairs surface polarity with contrasting foreground text to avoid
 * light-on-light contrast bugs.
 */
export const Card: React.FC<CardProps> = ({
  variant = 'workshop',
  surface = 'dark',
  interactive = false,
  className,
  children,
  ...props
}) => {
  const surfaceClasses =
    surface === 'light'
      ? 'bg-[var(--bg-surface)] text-[var(--text-on-light)]'
      : surface === 'support'
        ? 'bg-[var(--color-support)] text-[var(--text-primary)]'
        : 'bg-[var(--color-base)] text-[var(--text-primary)]';

  const variantClasses =
    variant === 'workshop'
      ? 'border-[var(--border-default)]'
      : variant === 'event'
        ? 'border-[var(--border-strong)]'
        : 'border-[var(--border-default)]';

  return (
    <div
      data-card-variant={variant}
      className={cn(
        'rounded-none border shadow-[var(--shadow-soft)]',
        surfaceClasses,
        variantClasses,
        interactive &&
          'transition-[border-color,box-shadow] duration-[var(--duration-base)] motion-reduce:transition-none focus-within:border-[var(--border-hover)] active:border-[var(--border-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[var(--shadow-ember)]',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
};
