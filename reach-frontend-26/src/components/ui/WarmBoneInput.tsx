import React from 'react';
import { AlertCircle } from 'lucide-react';
import { cn } from './cn';

export interface WarmBoneInputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  helperText?: string;
  labelClassName?: string;
  wrapperClassName?: string;
}

/**
 * Accessible Warm Bone input (AGENTS.md Rules 5, 12, 16, 17).
 * Enforces >= 16px (`text-base`) font-size to prevent iOS Safari zoom on focus,
 * sharp corners, and explicit `cursor-text`.
 */
export const WarmBoneInput = React.forwardRef<HTMLInputElement, WarmBoneInputProps>(
  (
    {
      id,
      label,
      error,
      helperText,
      labelClassName,
      wrapperClassName,
      className,
      required,
      ...props
    },
    ref,
  ) => {
    const describedById = error ? `${id}-error` : helperText ? `${id}-helper` : undefined;
    return (
      <div className={cn('flex flex-col gap-1.5', wrapperClassName)}>
        <label
          htmlFor={id}
          className={cn(
            'font-body text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]',
            labelClassName,
          )}
        >
          {label}
          {required && (
            <span className="ml-1 text-[var(--color-accent)]" aria-hidden="true">
              *
            </span>
          )}
        </label>
        <input
          ref={ref}
          id={id}
          required={required}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={describedById}
          className={cn(
            'w-full min-h-[44px] rounded-none border px-3.5 py-2.5 text-base font-body cursor-text',
            'bg-[var(--color-light)] text-[var(--text-on-light)] placeholder:text-[#7D5748]',
            error
              ? 'border-2 border-[var(--color-danger)] bg-[#FFF3F3] focus:border-[var(--color-danger)]'
              : 'border-[var(--border-strong)] focus:border-[var(--border-hover)]',
            'focus:outline-2 focus:outline-offset-0 focus:outline-[var(--color-accent)] disabled:opacity-60 disabled:cursor-not-allowed',
            className,
          )}
          {...props}
        />
        {error ? (
          <p
            id={`${id}-error`}
            role="alert"
            className="flex items-start gap-1.5 text-xs sm:text-[13px] font-body font-medium text-[#FFB4A2] leading-snug"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--color-warning)]" aria-hidden="true" />
            <span>{error}</span>
          </p>
        ) : helperText ? (
          <p id={`${id}-helper`} className="text-xs font-body text-[var(--text-secondary)] leading-snug">
            {helperText}
          </p>
        ) : null}
      </div>
    );
  },
);
WarmBoneInput.displayName = 'WarmBoneInput';

export interface WarmBoneSelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  error?: string;
  helperText?: string;
  wrapperClassName?: string;
}

export const WarmBoneSelect: React.FC<WarmBoneSelectProps> = ({
  id,
  label,
  error,
  helperText,
  wrapperClassName,
  className,
  required,
  children,
  ...props
}) => {
  const describedById = error ? `${id}-error` : helperText ? `${id}-helper` : undefined;
  return (
    <div className={cn('flex flex-col gap-1.5', wrapperClassName)}>
      <label
        htmlFor={id}
        className="font-body text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]"
      >
        {label}
        {required && (
          <span className="ml-1 text-[var(--color-accent)]" aria-hidden="true">
            *
          </span>
        )}
      </label>
      <select
        id={id}
        required={required}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={describedById}
        className={cn(
          'w-full min-h-[44px] rounded-none border px-3.5 py-2.5 text-base font-body cursor-pointer',
          'bg-[var(--color-light)] text-[var(--text-on-light)]',
          error
            ? 'border-2 border-[var(--color-danger)] bg-[#FFF3F3]'
            : 'border-[var(--border-strong)] focus:border-[var(--border-hover)]',
          'focus:outline-2 focus:outline-offset-0 focus:outline-[var(--color-accent)]',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      {error ? (
        <p
          id={`${id}-error`}
          role="alert"
          className="flex items-start gap-1.5 text-xs sm:text-[13px] font-body font-medium text-[#FFB4A2] leading-snug"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--color-warning)]" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : helperText ? (
        <p id={`${id}-helper`} className="text-xs font-body text-[var(--text-secondary)] leading-snug">
          {helperText}
        </p>
      ) : null}
    </div>
  );
};
