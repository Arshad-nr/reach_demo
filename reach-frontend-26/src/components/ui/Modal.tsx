import React, { useEffect, useId, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useMotionPause } from '../../context/MotionPauseContext';
import { cn } from './cn';

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  variant?: 'public' | 'admin';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  closeDisabled?: boolean;
  headerRight?: React.ReactNode;
  bodyClassName?: string;
  contentClassName?: string;
}

const SIZE_CLASSES: Record<NonNullable<ModalProps['size']>, string> = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
};

/**
 * Portaled accessible modal with:
 * - Guaranteed focus restoration to opener element on close (works without Dialog.Trigger)
 * - visualViewport keyboard-safe maxHeight on mobile Safari/Chrome
 * - MotionPauseContext isolation via unique useId()
 */
export const Modal: React.FC<ModalProps> = ({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  variant = 'public',
  size = 'lg',
  closeDisabled = false,
  headerRight,
  bodyClassName,
  contentClassName,
}) => {
  const { pauseMotion, resumeMotion } = useMotionPause();
  const instanceId = useId();
  const isAdmin = variant === 'admin';
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [visualMaxH, setVisualMaxH] = useState<number | null>(null);

  // Capture opener element on false -> true transition so focus always restores on close
  useEffect(() => {
    if (open && !wasOpenRef.current && typeof document !== 'undefined') {
      openerRef.current = document.activeElement as HTMLElement | null;
    }
    wasOpenRef.current = open;
  }, [open]);

  // Pause background 2D/WebGL canvases while public modals are open
  useEffect(() => {
    if (!open || isAdmin) return undefined;
    const reason = `modal-${instanceId}`;
    pauseMotion(reason);
    return () => resumeMotion(reason);
  }, [open, isAdmin, instanceId, pauseMotion, resumeMotion]);

  // Clamp modal height to visualViewport on mobile so virtual keyboards never hide inputs/footer
  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.visualViewport) return undefined;
    const vv = window.visualViewport;
    const sync = () => {
      if (window.innerWidth < 768) {
        setVisualMaxH(Math.max(280, Math.floor(vv.height - 16)));
      } else {
        setVisualMaxH(null);
      }
    };
    sync();
    vv.addEventListener('resize', sync);
    window.addEventListener('resize', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      window.removeEventListener('resize', sync);
      setVisualMaxH(null);
    };
  }, [open]);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && closeDisabled) return;
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            'fixed inset-0 z-[var(--z-modal)]',
            isAdmin ? 'bg-black/80' : 'bg-[var(--color-support)]/80',
          )}
        />
        <Dialog.Content
          aria-describedby={description ? undefined : undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (openerRef.current && openerRef.current.isConnected) {
              openerRef.current.focus({ preventScroll: true });
            }
            openerRef.current = null;
          }}
          onEscapeKeyDown={(e) => {
            if (closeDisabled) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            if (closeDisabled) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (closeDisabled) e.preventDefault();
          }}
          style={visualMaxH != null ? { maxHeight: `${visualMaxH}px` } : undefined}
          className={cn(
            'fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[var(--z-modal)]',
            'w-[calc(100vw-1.5rem)] sm:w-[calc(100vw-2rem)]',
            'max-h-[92dvh] sm:max-h-[85dvh]',
            'flex flex-col rounded-none border shadow-[var(--shadow-soft)] focus:outline-none',
            SIZE_CLASSES[size],
            isAdmin
              ? 'border-[#333333] bg-[#0a0a0a] text-white font-admin'
              : 'border-[var(--color-primary)] bg-[var(--color-base)] text-[var(--text-primary)] font-body',
            contentClassName,
          )}
        >
          {/* Header Row (pinned) */}
          <div
            className={cn(
              'shrink-0 flex items-start justify-between gap-3 px-4 py-3.5 sm:px-6 sm:py-4 border-b',
              isAdmin ? 'border-[#262626] bg-black' : 'border-[var(--border-default)] bg-[var(--color-support)]',
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <Dialog.Title
                  className={cn(
                    'min-w-0 font-bold leading-snug',
                    isAdmin
                      ? 'text-lg font-admin text-white'
                      : 'text-lg sm:text-xl font-display text-[var(--text-primary)]',
                  )}
                >
                  {title}
                </Dialog.Title>
                {headerRight && <div className="shrink-0">{headerRight}</div>}
              </div>
              {description && (
                <Dialog.Description
                  className={cn(
                    'mt-1 text-xs sm:text-sm leading-snug',
                    isAdmin ? 'text-neutral-400 font-admin' : 'text-[var(--text-secondary)] font-body',
                  )}
                >
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close
              disabled={closeDisabled}
              aria-label="Close dialog"
              className={cn(
                'shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] -mr-2 -my-1.5 rounded-none border cursor-pointer',
                'focus-visible:outline-2 focus-visible:outline-offset-2',
                'disabled:opacity-40 disabled:cursor-not-allowed',
                isAdmin
                  ? 'border-[#333333] bg-[#0a0a0a] text-neutral-300 hover:text-white hover:border-white focus-visible:outline-white'
                  : 'border-[var(--border-default)] bg-[var(--color-base)] text-[var(--text-primary)] hover:border-[var(--color-primary)] hover:text-[var(--color-accent)] focus-visible:outline-[var(--color-accent)]',
              )}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </Dialog.Close>
          </div>

          {/* Scrollable Body Row */}
          <div
            className={cn(
              'flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5',
              bodyClassName,
            )}
          >
            {children}
          </div>

          {/* Footer Row (pinned) */}
          {footer && (
            <div
              className={cn(
                'shrink-0 px-4 py-3 sm:px-6 sm:py-3.5 border-t',
                isAdmin ? 'border-[#262626] bg-black' : 'border-[var(--border-default)] bg-[var(--color-support)]',
              )}
            >
              {footer}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
