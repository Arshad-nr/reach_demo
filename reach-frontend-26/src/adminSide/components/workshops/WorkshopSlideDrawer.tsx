import React, { useEffect, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { AlertBanner } from '../../../components/ui/AlertBanner';
import { cn } from '../../../components/ui/cn';

export interface DrawerFeedback {
  tone: 'success' | 'danger' | 'warning';
  text: string;
}

export interface WorkshopSlideDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  feedback?: DrawerFeedback | null;
  onDismissFeedback?: () => void;
  children: React.ReactNode;
  size?: 'md' | 'lg' | 'xl';
  closeDisabled?: boolean;
}

const SIZE_CLASSES: Record<NonNullable<WorkshopSlideDrawerProps['size']>, string> = {
  md: 'max-w-xl',
  lg: 'max-w-3xl',
  xl: 'max-w-4xl',
};

/**
 * Portaled monochrome right-anchored slide-over drawer for /admin/workshops.
 * Zero animations, sharp corners, Esc close, focus trap, 3-row flex layout (header / scroll body / pinned footer).
 */
export const WorkshopSlideDrawer: React.FC<WorkshopSlideDrawerProps> = ({
  open,
  onOpenChange,
  title,
  description,
  headerActions,
  footer,
  feedback,
  onDismissFeedback,
  children,
  size = 'lg',
  closeDisabled = false,
}) => {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current && typeof document !== 'undefined') {
      openerRef.current = document.activeElement as HTMLElement | null;
    }
    wasOpenRef.current = open;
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
        <Dialog.Overlay className="fixed inset-0 z-[var(--z-modal)] bg-black/80" />
        <Dialog.Content
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (openerRef.current && openerRef.current.isConnected) {
              openerRef.current.focus({ preventScroll: true });
            }
            openerRef.current = null;
          }}
          onEscapeKeyDown={(event) => {
            if (closeDisabled) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (closeDisabled) event.preventDefault();
          }}
          className={cn(
            'fixed inset-y-0 right-0 z-[var(--z-modal)] flex flex-col w-full h-dvh',
            'rounded-none sm:border-l border-[#404040] bg-[#0a0a0a] text-white font-admin',
            'focus:outline-none',
            SIZE_CLASSES[size],
          )}
        >
          {/* Row 1: Fixed Header (2-row stack on mobile so title & description never crush) */}
          <div className="shrink-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-[#262626] bg-black">
            <div className="flex items-start justify-between gap-3 min-w-0 sm:flex-1">
              <div className="min-w-0 flex-1 self-center sm:self-auto">
                <Dialog.Title className="text-base sm:text-lg font-bold uppercase tracking-tight text-white leading-snug break-words">
                  {title}
                </Dialog.Title>
                {description ? (
                  <Dialog.Description className="hidden sm:block mt-1 text-sm text-neutral-400 leading-snug break-words">
                    {description}
                  </Dialog.Description>
                ) : (
                  <Dialog.Description className="sr-only">{title}</Dialog.Description>
                )}
              </div>

              {/* Mobile-only top-right close button */}
              <Dialog.Close asChild>
                <button
                  type="button"
                  disabled={closeDisabled}
                  aria-label="Close drawer"
                  className="sm:hidden shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-none border border-[#404040] bg-[#141414] text-neutral-200 hover:border-white hover:text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <X className="w-5 h-5" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>

            <div
              className={cn(
                'flex items-center gap-2 shrink-0 sm:justify-end',
                headerActions ? 'w-full sm:w-auto' : 'hidden sm:flex',
              )}
            >
              {headerActions}
              <Dialog.Close asChild>
                <button
                  type="button"
                  disabled={closeDisabled}
                  aria-label="Close drawer"
                  className="hidden sm:inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-none border border-[#404040] bg-[#141414] text-neutral-200 hover:border-white hover:text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <X className="w-5 h-5" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {/* Row 2: Scrollable Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-clip px-4 py-4 sm:px-6 sm:py-5">
            {feedback && (
              <div className="mb-4">
                <AlertBanner
                  variant="admin"
                  tone={feedback.tone}
                  action={
                    onDismissFeedback ? (
                      <button
                        type="button"
                        onClick={onDismissFeedback}
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center border border-[#666666] text-neutral-200 hover:border-white cursor-pointer"
                        aria-label="Dismiss message"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                      </button>
                    ) : undefined
                  }
                >
                  {feedback.text}
                </AlertBanner>
              </div>
            )}
            {children}
          </div>

          {/* Row 3: Optional Pinned Footer */}
          {footer && (
            <div className="shrink-0 px-4 py-3 sm:px-6 sm:py-4 border-t border-[#262626] bg-black">
              {footer}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
