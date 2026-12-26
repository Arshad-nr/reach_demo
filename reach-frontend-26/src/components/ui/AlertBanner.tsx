import React from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { cn } from './cn';

export type AlertTone = 'info' | 'warning' | 'danger' | 'success';

export interface AlertBannerProps {
  tone?: AlertTone;
  title?: string;
  children: React.ReactNode;
  variant?: 'public' | 'admin';
  className?: string;
  role?: 'alert' | 'status';
  action?: React.ReactNode;
}

const ICONS: Record<AlertTone, React.ComponentType<{ className?: string }>> = {
  info: Info,
  warning: AlertTriangle,
  danger: XCircle,
  success: CheckCircle2,
};

export const AlertBanner: React.FC<AlertBannerProps> = ({
  tone = 'info',
  title,
  children,
  variant = 'public',
  className,
  role,
  action,
}) => {
  const Icon = ICONS[tone];
  const computedRole = role ?? (tone === 'danger' || tone === 'warning' ? 'alert' : 'status');

  const publicTone =
    tone === 'danger'
      ? 'border-[var(--color-danger)] border-l-[var(--color-danger)] bg-[var(--color-support)] text-[var(--text-primary)]'
      : tone === 'warning'
        ? 'border-[var(--color-warning)] border-l-[var(--color-warning)] bg-[var(--color-support)] text-[var(--text-primary)]'
        : tone === 'success'
          ? 'border-[var(--color-success)] border-l-[var(--color-success)] bg-[var(--color-support)] text-[var(--text-primary)]'
          : 'border-[var(--color-primary)] border-l-[var(--color-primary)] bg-[var(--color-support)] text-[var(--text-primary)]';

  const iconColor =
    variant === 'admin'
      ? tone === 'danger'
        ? 'text-red-400'
        : tone === 'success'
          ? 'text-emerald-400'
          : 'text-white'
      : tone === 'danger'
        ? 'text-[var(--color-danger)]'
        : tone === 'warning'
          ? 'text-[var(--color-warning)]'
          : tone === 'success'
            ? 'text-[var(--color-success)]'
            : 'text-[var(--color-accent)]';

  const adminTone =
    tone === 'danger'
      ? 'border-red-500/50 border-l-red-500 bg-red-950/30 text-red-100'
      : tone === 'success'
        ? 'border-emerald-500/50 border-l-emerald-400 bg-emerald-950/30 text-emerald-100'
        : tone === 'warning'
          ? 'border-white/50 border-l-white bg-[#141414] text-neutral-100'
          : 'border-[#404040] border-l-neutral-300 bg-[#0a0a0a] text-neutral-200';

  return (
    <div
      role={computedRole}
      className={cn(
        'rounded-none border border-l-4 px-4 py-3 text-sm leading-relaxed flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between',
        variant === 'admin' ? adminTone : publicTone,
        variant === 'admin' ? 'font-admin' : 'font-body',
        className,
      )}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className={cn('w-4 h-4 shrink-0 mt-0.5', iconColor)} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          {title && <p className="font-bold text-sm leading-snug mb-0.5">{title}</p>}
          <div className="text-sm">{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0 sm:ml-4">{action}</div>}
    </div>
  );
};
