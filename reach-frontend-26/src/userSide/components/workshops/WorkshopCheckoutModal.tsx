import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  MapPin,
  MessageCircle,
  Minus,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useMotionPause } from '../../../context/MotionPauseContext';
import { CurrencyAmount } from './CurrencyAmount';
import { WorkshopParchmentShell } from './WorkshopParchmentShell';
import {
  attendeeFieldDomId,
  focusElementById,
  formatUtrDisplay,
  isSafeQrImageUrl,
  mapCheckoutServerError,
  validateAllAttendees,
  validateBuyerField,
  validateUtrInput,
  validateVpa,
  type AttendeeField,
  type BuyerFieldErrors,
} from './workshopValidation';
import {
  WorkshopApiError,
  createPaymentIntentApi,
  formatTime12h,
  formatWorkshopDate,
  getPaymentIntentApi,
  isAbortError,
  submitWorkshopOrderApi,
  switchPaymentIntentQrApi,
  type AttendeeDraft,
  type DiscountRule,
  type PaymentIntentResponse,
  type PublicWorkshop,
  type SubmittedOrderResult,
  type WorkshopOverlapPair,
} from '../../../services/workshopsApi';
import {
  buildLoginRedirectUrl,
  clearActiveIntentId,
  clearPendingWorkshopSelection,
  saveActiveIntentId,
  savePendingWorkshopSelection,
} from '../../../utils/redirect';
import './workshops.css';

interface WorkshopCheckoutModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workshops: PublicWorkshop[];
  discountRules: DiscountRule[];
  initialWorkshopIds: number[];
  resumeIntentId?: string | null;
  onOrderSubmitted?: () => void;
  onViewMyRegistrations?: () => void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

type CheckoutStep = 'details' | 'payment' | 'utr' | 'confirmed';

interface EditableAttendee extends AttendeeDraft {
  localId: string;
}

const MAX_BULK_SEATS = 25;

function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Strips internal debug suffixes such as "(Dev)", "(Backup)", "(Test)", "(QA)" from public QR labels. */
function cleanCoordinatorLabel(raw: string | null | undefined): string {
  const cleaned = String(raw || '')
    .replace(/\s*\((?:dev|test|qa|staging|backup)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || "REACH'27 Coordinator";
}

function toWaHref(rawPhone: string): string | null {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return null;
  const waNum = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${waNum}`;
}

function computeGroupOfferPreview(
  workshop: PublicWorkshop | null,
  seatCount: number,
  rules: DiscountRule[],
): {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  bestRule: DiscountRule | null;
  nextRule: DiscountRule | null;
  seatsNeeded: number;
  potentialSavingsPaise: number;
} {
  const unitFee = workshop?.fee_paise ?? 0;
  const subtotalPaise = unitFee * seatCount;
  if (!workshop) {
    return {
      subtotalPaise: 0,
      discountPaise: 0,
      totalPaise: 0,
      bestRule: null,
      nextRule: null,
      seatsNeeded: 0,
      potentialSavingsPaise: 0,
    };
  }

  const eligibleRules = rules
    .filter(
      (r) =>
        r.is_active &&
        r.rule_type === 'GROUP_SEATS' &&
        (r.applicable_workshop_ids.length === 0 ||
          r.applicable_workshop_ids.includes(workshop.id)),
    )
    .sort((a, b) => a.min_qty - b.min_qty);

  let bestDiscount = 0;
  let bestRule: DiscountRule | null = null;
  let nextRule: DiscountRule | null = null;

  for (const rule of eligibleRules) {
    const bundleSavings =
      rule.fixed_bundle_price_paise != null
        ? Math.max(0, unitFee * rule.min_qty - rule.fixed_bundle_price_paise)
        : Math.max(0, rule.discount_paise ?? 0);
    if (bundleSavings <= 0) continue;

    if (seatCount >= rule.min_qty) {
      const bundles = Math.floor(seatCount / rule.min_qty);
      const totalRuleDiscount = Math.min(subtotalPaise, bundles * bundleSavings);
      if (totalRuleDiscount > bestDiscount) {
        bestDiscount = totalRuleDiscount;
        bestRule = rule;
      }
    } else if (!nextRule) {
      nextRule = rule;
    }
  }

  const potentialSavingsPaise = nextRule
    ? nextRule.fixed_bundle_price_paise != null
      ? Math.max(0, unitFee * nextRule.min_qty - nextRule.fixed_bundle_price_paise)
      : Math.max(0, nextRule.discount_paise ?? 0)
    : 0;

  return {
    subtotalPaise,
    discountPaise: bestDiscount,
    totalPaise: Math.max(0, subtotalPaise - bestDiscount),
    bestRule,
    nextRule,
    seatsNeeded: nextRule ? Math.max(0, nextRule.min_qty - seatCount) : 0,
    potentialSavingsPaise,
  };
}

/* -------------------------------------------------------------------------- */
/* Parchment-Native Primitives (sharp rounded-none, WCAG AA verified ink)     */
/* -------------------------------------------------------------------------- */

const PARCHMENT_INPUT_CLS =
  'w-full min-h-[44px] rounded-none border border-[#4C2325]/55 bg-[#4C2325]/[0.07] px-3 py-2 font-body text-base text-[#261012] placeholder:text-[#5C362D] cursor-text focus:border-[#261012] focus:bg-[#4C2325]/[0.02] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#261012] disabled:opacity-60 disabled:cursor-not-allowed';

const PARCHMENT_INPUT_ERR_CLS =
  'w-full min-h-[44px] rounded-none border-2 border-[#9B1D0A] bg-[#9B1D0A]/[0.09] px-3 py-2 font-body text-base text-[#261012] placeholder:text-[#7F1D1D] cursor-text focus:border-[#7F1D1D] focus:bg-[#9B1D0A]/[0.05] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#9B1D0A]';

interface ParchmentInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  id: string;
  label: string;
  error?: string;
  helperText?: string;
}

const ParchmentInput: React.FC<ParchmentInputProps> = ({
  id,
  label,
  error,
  helperText,
  required,
  className = '',
  ...props
}) => {
  const errId = `${id}-err`;
  const helpId = `${id}-help`;
  const describedBy = [error ? errId : null, helperText && !error ? helpId : null]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="space-y-1 min-w-0">
      <label
        htmlFor={id}
        className="block font-body text-xs font-bold uppercase tracking-wider text-[#261012] leading-snug"
      >
        {label}
        {required && (
          <span className="ml-1 text-[#B91C1C]" aria-hidden="true">
            *
          </span>
        )}
      </label>
      <input
        id={id}
        required={required}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={describedBy || undefined}
        className={`${error ? PARCHMENT_INPUT_ERR_CLS : PARCHMENT_INPUT_CLS} ${className}`}
        {...props}
      />
      {error ? (
        <p
          id={errId}
          role="alert"
          className="flex items-start gap-1.5 font-body text-xs font-semibold text-[#991B1B] leading-snug"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-[2px]" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : helperText ? (
        <p id={helpId} className="font-body text-xs text-[#5A2C26] leading-snug">
          {helperText}
        </p>
      ) : null}
    </div>
  );
};

interface ParchmentAlertProps {
  tone: 'warning' | 'danger' | 'success' | 'info';
  title?: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

const ParchmentAlert: React.FC<ParchmentAlertProps> = ({
  tone,
  title,
  children,
  action,
  className = '',
}) => {
  const styles =
    tone === 'danger'
      ? 'border-[#9B1D0A] bg-[#9B1D0A]/[0.09] text-[#6E1208]'
      : tone === 'success'
        ? 'border-[#1F3814] bg-[#2B501D]/[0.11] text-[#182E10]'
        : tone === 'info'
          ? 'border-[#4C2325]/55 bg-[#4C2325]/[0.07] text-[#261012]'
          : 'border-[#8A3B12]/70 border-l-[#7D1708] bg-[#9C5214]/[0.10] text-[#261012]';
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'danger'
        ? AlertCircle
        : AlertTriangle;
  const iconColor =
    tone === 'danger'
      ? 'text-[#B91C1C]'
      : tone === 'success'
        ? 'text-[#1F3814]'
        : 'text-[#7D1708]';

  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`border-l-4 border ${styles} px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 font-body text-xs sm:text-sm leading-relaxed min-w-0 ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className={`w-4 h-4 shrink-0 mt-[3px] ${iconColor}`} aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          {title && <p className="font-bold text-[#261012] leading-snug">{title}</p>}
          <div className="break-words">{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};

interface ParchmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  sheetKey: string;
  seed: number;
  size?: 'md' | 'lg';
  closeDisabled?: boolean;
  headerRight?: React.ReactNode;
  headerExtra?: React.ReactNode;
  footer?: React.ReactNode;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}

const ParchmentDialog: React.FC<ParchmentDialogProps> = ({
  open,
  onOpenChange,
  title,
  description,
  sheetKey,
  seed,
  size = 'lg',
  closeDisabled = false,
  headerRight,
  headerExtra,
  footer,
  returnFocusRef,
  children,
}) => {
  const { pauseMotion, resumeMotion } = useMotionPause();
  const instanceId = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const prevOpenRef = useRef(false);
  const [visualMaxH, setVisualMaxH] = useState<number | null>(null);

  // Capture activeElement synchronously before Radix FocusScope runs on mount/open
  if (open && !prevOpenRef.current && typeof document !== 'undefined') {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body) {
      openerRef.current = active;
    }
  }
  prevOpenRef.current = open;

  useEffect(() => {
    if (!open) return undefined;
    const reason = `ws-modal-${instanceId}`;
    pauseMotion(reason);
    return () => resumeMotion(reason);
  }, [open, instanceId, pauseMotion, resumeMotion]);

  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.visualViewport) return undefined;
    const vv = window.visualViewport;
    const sync = () => {
      if (window.innerWidth < 768) {
        setVisualMaxH(Math.max(300, Math.floor(vv.height - 16)));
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
        <Dialog.Overlay className="fixed inset-0 z-[var(--z-modal)] bg-[#0F0806]/78 backdrop-blur-[2px]" />
        <Dialog.Content
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const target = returnFocusRef?.current ?? openerRef.current;
            if (target && target.isConnected) {
              target.focus({ preventScroll: true });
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
          className={`ws-parchment-modal-shell fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[var(--z-modal)] w-[calc(100vw-0.75rem)] sm:w-[calc(100vw-2rem)] ${
            size === 'md' ? 'max-w-xl' : 'max-w-3xl'
          } max-h-[92dvh] sm:max-h-[88dvh] flex flex-col rounded-none focus:outline-none`}
        >
          <WorkshopParchmentShell
            as="div"
            variant="codex"
            sheetKey={sheetKey}
            seed={seed}
            className="flex flex-col min-h-0 max-h-[inherit] h-full w-full"
            innerClassName="flex flex-col min-h-0 max-h-[inherit] h-full px-5 py-5 sm:px-9 sm:py-7 md:px-11 md:py-9 lg:px-11 lg:py-9 overflow-hidden"
          >
            {/* Row 1: Pinned Parchment Header */}
            <header className="shrink-0 space-y-3 pb-3 border-b border-[#4C2325]/25">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <Dialog.Title
                      className="font-display font-bold text-[#261012] leading-snug tracking-tight"
                      style={{ fontSize: 'clamp(1.15rem, 2.2vw, 1.5rem)' }}
                    >
                      {title}
                    </Dialog.Title>
                    {headerRight && <div className="shrink-0">{headerRight}</div>}
                  </div>
                  <span
                    aria-hidden="true"
                    className="mt-1.5 block w-10 h-[2px] bg-[var(--color-primary)] rounded-none"
                  />
                  {description ? (
                    <Dialog.Description className="mt-1.5 font-body text-xs sm:text-sm text-[#5A2C26] leading-snug">
                      {description}
                    </Dialog.Description>
                  ) : (
                    <Dialog.Description className="sr-only">{title}</Dialog.Description>
                  )}
                </div>

                <Dialog.Close
                  disabled={closeDisabled}
                  aria-label="Close registration pass"
                  className="shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] -mr-1 -mt-1 rounded-none border border-[#4C2325]/60 bg-[#4C2325]/[0.08] text-[#261012] cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]"
                >
                  <X className="w-5 h-5" aria-hidden="true" />
                </Dialog.Close>
              </div>
              {headerExtra}
            </header>

            {/* Row 2: Scrollable Parchment Body */}
            <div className="ws-codex-scroll flex-1 min-h-0 overflow-y-auto py-4 pr-2 sm:pr-2.5 space-y-4">
              {children}
            </div>

            {/* Row 3: Pinned Ticket-Stub Footer */}
            {footer && (
              <footer className="shrink-0 pt-3.5 border-t border-dashed border-[#4C2325]/45">
                {footer}
              </footer>
            )}
          </WorkshopParchmentShell>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

interface HoldCountdownBadgeProps {
  expiresAtMs: number;
  serverOffsetMs: number;
  intentState: string;
  onLowTimeChange: (isLow: boolean) => void;
  onExpire: () => void;
}

/**
 * Isolated wall-clock countdown badge anchored to server_now/expires_at.
 * Re-syncs on tab wake (visibilitychange/focus) with zero modal re-renders per second.
 */
const HoldCountdownBadge = React.memo<HoldCountdownBadgeProps>(
  ({ expiresAtMs, serverOffsetMs, intentState, onLowTimeChange, onExpire }) => {
    const computeRemaining = useCallback(() => {
      if (!Number.isFinite(expiresAtMs)) return 0;
      const nowServerMs = Date.now() + serverOffsetMs;
      return Math.max(0, Math.ceil((expiresAtMs - nowServerMs) / 1000));
    }, [expiresAtMs, serverOffsetMs]);

    const [seconds, setSeconds] = useState<number>(() => computeRemaining());
    const expiredFiredRef = useRef(false);
    const lowFiredRef = useRef(false);

    useEffect(() => {
      expiredFiredRef.current = false;
      lowFiredRef.current = false;
      const next = computeRemaining();
      setSeconds(next);
      if (next <= 120 && intentState === 'HOLD') {
        lowFiredRef.current = true;
        onLowTimeChange(true);
      } else if (next > 120) {
        onLowTimeChange(false);
      }
      if (next <= 0 && intentState === 'HOLD') {
        expiredFiredRef.current = true;
        onExpire();
      }
    }, [computeRemaining, intentState, onExpire, onLowTimeChange]);

    useEffect(() => {
      if (intentState !== 'HOLD') return undefined;

      const tick = () => {
        const next = computeRemaining();
        setSeconds((prev) => (prev === next ? prev : next));
        if (next <= 120 && !lowFiredRef.current) {
          lowFiredRef.current = true;
          onLowTimeChange(true);
        }
        if (next <= 0 && !expiredFiredRef.current) {
          expiredFiredRef.current = true;
          onExpire();
        }
      };

      const id = window.setInterval(tick, 1000);
      const handleWake = () => {
        if (document.visibilityState === 'visible') tick();
      };
      document.addEventListener('visibilitychange', handleWake);
      window.addEventListener('focus', tick);

      return () => {
        window.clearInterval(id);
        document.removeEventListener('visibilitychange', handleWake);
        window.removeEventListener('focus', tick);
      };
    }, [computeRemaining, intentState, onExpire, onLowTimeChange]);

    const isWarning = intentState === 'QR_DISABLED' || intentState === 'EXPIRED' || seconds <= 120;
    const badgeLabel =
      intentState === 'QR_DISABLED'
        ? 'QR DISABLED'
        : intentState === 'EXPIRED'
          ? 'GRACE WINDOW'
          : formatCountdown(seconds);

    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-none border px-2.5 py-1 font-body text-xs font-bold uppercase tracking-wider tabular-nums ${
          isWarning
            ? 'border-[#9B1D0A] bg-[#9B1D0A]/[0.11] text-[#7F1D1D]'
            : 'border-[#4C2325]/60 bg-[#4C2325]/[0.08] text-[#261012]'
        }`}
      >
        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{badgeLabel}</span>
      </span>
    );
  },
);
HoldCountdownBadge.displayName = 'HoldCountdownBadge';

/* -------------------------------------------------------------------------- */
/* Main Single-Workshop Bulk Registration Pass Modal                          */
/* -------------------------------------------------------------------------- */

export const WorkshopCheckoutModal: React.FC<WorkshopCheckoutModalProps> = ({
  open,
  onOpenChange,
  workshops,
  discountRules,
  initialWorkshopIds,
  resumeIntentId = null,
  onOrderSubmitted,
  onViewMyRegistrations,
  returnFocusRef,
}) => {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const userDraftKey = auth.user?.user_id ?? auth.user?.id ?? auth.user?.csea_code ?? null;
  const userFullName = String(auth.user?.full_name || auth.user?.name || '');
  const userEmail = String(auth.user?.email || '');
  const userPhone = String(auth.user?.phone || '');
  const userCollege = String(auth.user?.college || '');

  const [step, setStep] = useState<CheckoutStep>('details');
  const [targetWorkshopId, setTargetWorkshopId] = useState<number | null>(
    initialWorkshopIds[0] ?? null,
  );
  const [attendees, setAttendees] = useState<EditableAttendee[]>([]);
  const [buyerName, setBuyerName] = useState(userFullName);
  const [buyerEmail, setBuyerEmail] = useState(userEmail);
  const [buyerPhone, setBuyerPhone] = useState(userPhone);

  // Step 1 validation state
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const [step1Submitted, setStep1Submitted] = useState(false);

  // Step 2 state
  const [intent, setIntent] = useState<PaymentIntentResponse | null>(null);
  const [intentState, setIntentState] = useState<string>('HOLD');
  const [qrDisabled, setQrDisabled] = useState(false);
  const [qrImageError, setQrImageError] = useState(false);
  const [qrSwitchedMsg, setQrSwitchedMsg] = useState<string | null>(null);
  const [timerAnchor, setTimerAnchor] = useState<{
    expiresAtMs: number;
    serverOffsetMs: number;
  }>({ expiresAtMs: 0, serverOffsetMs: 0 });
  const [isLowTime, setIsLowTime] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [copiedAmount, setCopiedAmount] = useState(false);
  const [copiedPass, setCopiedPass] = useState(false);
  const copyUpiTimerRef = useRef<number | null>(null);
  const copyAmountTimerRef = useRef<number | null>(null);
  const copyPassTimerRef = useRef<number | null>(null);

  // Step 3 state + live validation
  const [utrNumber, setUtrNumber] = useState('');
  const [senderUpiId, setSenderUpiId] = useState('');
  const [step3Touched, setStep3Touched] = useState<Record<string, boolean>>({});
  const [step3Submitted, setStep3Submitted] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateClientUuid());
  const [confirmedOrder, setConfirmedOrder] = useState<SubmittedOrderResult['order'] | null>(null);
  const [confirmedAttendeesSnapshot, setConfirmedAttendeesSnapshot] = useState<EditableAttendee[]>([]);

  // Separate-workshop self-overlap confirmation modal state
  const [overlapPairs, setOverlapPairs] = useState<WorkshopOverlapPair[] | null>(null);
  const [overlapConfirmChecked, setOverlapConfirmChecked] = useState(false);
  const [overlapErrorMsg, setOverlapErrorMsg] = useState<string | null>(null);
  const [overlapPaused, setOverlapPaused] = useState(false);

  // Shared status / errors
  const [loading, setLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [isHydratingIntent, setIsHydratingIntent] = useState(false);
  const [hydrationFailed, setHydrationFailed] = useState(false);
  const [hydrationRetryTick, setHydrationRetryTick] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [paymentsPausedMsg, setPaymentsPausedMsg] = useState<string | null>(null);

  // Synchronous mutexes prevent double-click duplicate requests
  const startInFlightRef = useRef(false);
  const switchInFlightRef = useRef(false);
  const submitInFlightRef = useRef(false);
  const hydrationReqIdRef = useRef(0);

  useEffect(() => {
    return () => {
      if (copyUpiTimerRef.current != null) window.clearTimeout(copyUpiTimerRef.current);
      if (copyAmountTimerRef.current != null) window.clearTimeout(copyAmountTimerRef.current);
      if (copyPassTimerRef.current != null) window.clearTimeout(copyPassTimerRef.current);
    };
  }, []);

  const workshopMap = useMemo(() => {
    const map = new Map<number, PublicWorkshop>();
    for (const ws of workshops) map.set(ws.id, ws);
    return map;
  }, [workshops]);

  const targetWorkshop = useMemo(
    () => (targetWorkshopId != null ? workshopMap.get(targetWorkshopId) ?? null : null),
    [workshopMap, targetWorkshopId],
  );

  const maxSeatsAllowed = useMemo(() => {
    if (!targetWorkshop) return 1;
    return Math.min(MAX_BULK_SEATS, Math.max(0, targetWorkshop.available_seats));
  }, [targetWorkshop]);

  const offerPreview = useMemo(
    () => computeGroupOfferPreview(targetWorkshop, attendees.length, discountRules),
    [targetWorkshop, attendees.length, discountRules],
  );

  const step1Validation = useMemo(
    () => validateAllAttendees(attendees, workshopMap),
    [attendees, workshopMap],
  );

  const utrCheck = useMemo(() => validateUtrInput(utrNumber), [utrNumber]);
  const vpaError = useMemo(() => validateVpa(senderUpiId), [senderUpiId]);
  const buyerErrors = useMemo<BuyerFieldErrors>(
    () => ({
      buyer_name: validateBuyerField('buyer_name', buyerName),
      buyer_phone: validateBuyerField('buyer_phone', buyerPhone),
      buyer_email: validateBuyerField('buyer_email', buyerEmail),
    }),
    [buyerName, buyerPhone, buyerEmail],
  );

  const syncCountdown = useCallback(
    (serverRemainingSeconds: number, serverNowIso?: string, expiresAtIso?: string) => {
      const clamped = Math.max(0, Math.floor(serverRemainingSeconds));
      const parsedServerNow = serverNowIso ? Date.parse(serverNowIso) : Number.NaN;
      const parsedExpiresAt = expiresAtIso ? Date.parse(expiresAtIso) : Number.NaN;
      const serverOffsetMs = Number.isFinite(parsedServerNow)
        ? parsedServerNow - Date.now()
        : 0;
      const expiresAtMs = Number.isFinite(parsedExpiresAt)
        ? parsedExpiresAt
        : Date.now() + serverOffsetMs + clamped * 1000;
      setTimerAnchor({ expiresAtMs, serverOffsetMs });
      setIsLowTime(clamped <= 120);
    },
    [],
  );

  const handleTimerExpire = useCallback(() => {
    setIntentState('EXPIRED');
  }, []);

  const handleLowTimeChange = useCallback((low: boolean) => {
    setIsLowTime(low);
  }, []);

  const latestRef = useRef({
    targetWorkshopId,
    attendeesCount: attendees.length,
    userDraftKey,
    intentId: intent?.intent_id ?? null,
    pathname: location.pathname,
    search: location.search,
    initialWorkshopIds,
    workshopMap,
    userFullName,
    userEmail,
    userPhone,
    userCollege,
    clearAuthState: auth.clearAuthState,
    onOpenChange,
    navigate,
  });

  latestRef.current = {
    targetWorkshopId,
    attendeesCount: attendees.length,
    userDraftKey,
    intentId: intent?.intent_id ?? null,
    pathname: location.pathname,
    search: location.search,
    initialWorkshopIds,
    workshopMap,
    userFullName,
    userEmail,
    userPhone,
    userCollege,
    clearAuthState: auth.clearAuthState,
    onOpenChange,
    navigate,
  };

  // Stable callback ref so inline parent onOpenChange props never abort hydration
  const interceptUnauthorized = useCallback((err: WorkshopApiError) => {
    if (err.status !== 401) return false;
    const snap = latestRef.current;
    if (snap.targetWorkshopId != null) {
      savePendingWorkshopSelection({
        workshopIds: [snap.targetWorkshopId],
        attendeeCount: snap.attendeesCount,
        source: 'detail',
        savedAt: Date.now(),
      });
    }
    if (snap.userDraftKey != null && snap.intentId) {
      saveActiveIntentId(snap.userDraftKey, snap.intentId);
    }
    const target = `${snap.pathname}${snap.search}`;
    snap.clearAuthState();
    snap.onOpenChange(false);
    snap.navigate(buildLoginRedirectUrl(target, 'session_expired'), { replace: true });
    return true;
  }, []);

  const seedInitialAttendee = useCallback((wsId: number | null) => {
    if (wsId == null) {
      setAttendees([]);
      setTouchedFields({});
      setStep1Submitted(false);
      return;
    }
    const snap = latestRef.current;
    const ws = snap.workshopMap.get(wsId);
    const alreadySelf = Boolean(ws?.my_registration?.is_self);
    setAttendees([
      {
        localId: generateClientUuid(),
        workshop_id: wsId,
        attendee_name: alreadySelf ? '' : snap.userFullName,
        attendee_email: alreadySelf ? '' : snap.userEmail,
        attendee_phone: alreadySelf ? '' : snap.userPhone,
        college: alreadySelf ? '' : snap.userCollege,
        is_self: !alreadySelf,
      },
    ]);
    setTouchedFields({});
    setStep1Submitted(false);
  }, []);

  const wasOpenRef = useRef(false);
  const lastResumedIdRef = useRef<string | null>(null);
  const lastRetryTickRef = useRef(0);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      lastResumedIdRef.current = null;
      lastRetryTickRef.current = 0;
      hydrationReqIdRef.current += 1;
      setIsHydratingIntent(false);
      setLoading(false);
      setIsMutating(false);
      setHydrationRetryTick(0);
      return undefined;
    }

    const isOpening = !wasOpenRef.current;
    const resumeChanged = resumeIntentId !== lastResumedIdRef.current;
    const isManualRetry =
      hydrationRetryTick > 0 && hydrationRetryTick !== lastRetryTickRef.current;
    if (!isOpening && !resumeChanged && !isManualRetry) {
      return undefined;
    }
    wasOpenRef.current = true;
    lastResumedIdRef.current = resumeIntentId ?? null;
    lastRetryTickRef.current = hydrationRetryTick;

    const snap = latestRef.current;
    setErrorMsg(null);
    setPaymentsPausedMsg(null);
    setQrSwitchedMsg(null);
    setOverlapPaused(false);
    setHydrationFailed(false);
    setOverlapPairs(null);
    setOverlapConfirmChecked(false);
    setOverlapErrorMsg(null);
    setQrImageError(false);
    setBuyerName(snap.userFullName);
    setBuyerEmail(snap.userEmail);
    setBuyerPhone(snap.userPhone);
    setUtrNumber('');
    setSenderUpiId('');
    setStep3Touched({});
    setStep3Submitted(false);
    setIdempotencyKey(generateClientUuid());
    setConfirmedAttendeesSnapshot([]);

    if (!resumeIntentId) {
      setIsHydratingIntent(false);
      setLoading(false);
      const firstId = snap.initialWorkshopIds[0] ?? null;
      setTargetWorkshopId(firstId);
      seedInitialAttendee(firstId);
      setIntent(null);
      setConfirmedOrder(null);
      setStep('details');
      return undefined;
    }

    const reqId = ++hydrationReqIdRef.current;
    const controller = new AbortController();
    setIsHydratingIntent(true);
    setLoading(true);
    void getPaymentIntentApi(resumeIntentId, controller.signal)
      .then((data) => {
        if (controller.signal.aborted || hydrationReqIdRef.current !== reqId) return;
        setHydrationRetryTick(0);
        lastRetryTickRef.current = 0;

        const restoredWsId =
          data.order_draft.workshop_ids?.[0] ?? snap.initialWorkshopIds[0] ?? null;
        setTargetWorkshopId(restoredWsId);

        // Restore attendee rows so ← EDIT DETAILS preserves user's exact entries!
        const draftAtts = data.order_draft.attendees ?? [];
        if (draftAtts.length > 0 && restoredWsId != null) {
          setAttendees(
            draftAtts
              .filter((a) => a.workshop_id === restoredWsId)
              .map((a) => ({
                ...a,
                localId: generateClientUuid(),
              })),
          );
        } else {
          seedInitialAttendee(restoredWsId);
        }

        if (data.state === 'SUBMITTED' && data.existing_order) {
          if (snap.userDraftKey != null) clearActiveIntentId(snap.userDraftKey);
          setConfirmedOrder({
            id: '',
            pass_code: data.existing_order.pass_code,
            status: data.existing_order.status as 'PENDING' | 'APPROVED' | 'REJECTED',
            amount_paise: data.expected_amount_paise,
            utr_number: '',
            assigned_upi_code: data.upi_code || '',
            over_capacity_flag: false,
            overlap_acknowledged: data.order_draft.overlap_acknowledged,
            created_at: data.server_now,
          });
          setStep('confirmed');
          return;
        }

        if (data.state === 'SWITCHED' || data.state === 'CANCELLED' || data.grace_expired) {
          if (snap.userDraftKey != null) clearActiveIntentId(snap.userDraftKey);
          const fallbackWsId = snap.initialWorkshopIds[0] ?? restoredWsId;
          setTargetWorkshopId(fallbackWsId);
          seedInitialAttendee(fallbackWsId);
          setIntent(null);
          if (data.grace_expired) {
            setErrorMsg(
              'Your previous hold expired more than 24 hours ago. Contact a student coordinator if you already completed your transfer.',
            );
          }
          setStep('details');
          return;
        }

        setIntent({
          intent_id: data.intent_id,
          upi_code: data.upi_code || '',
          qr_image_url: data.qr_image_url || '',
          upi_id: data.upi_id || '',
          owner_label: cleanCoordinatorLabel(data.owner_label),
          expected_amount_paise: data.expected_amount_paise,
          remaining_seconds: data.remaining_seconds,
          server_now: data.server_now,
          expires_at: data.expires_at,
          overlap_acknowledged: data.order_draft.overlap_acknowledged,
        });
        setIntentState(data.state);
        setQrDisabled(data.qr_disabled);
        syncCountdown(data.remaining_seconds, data.server_now, data.expires_at);
        setStep(data.state === 'EXPIRED' ? 'utr' : 'payment');
      })
      .catch((err) => {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          hydrationReqIdRef.current !== reqId
        ) {
          return;
        }
        if (err instanceof WorkshopApiError) {
          if (interceptUnauthorized(err)) return;
          if (err.status === 404 || err.status === 403 || err.code === 'INTENT_NOT_FOUND') {
            if (snap.userDraftKey != null) clearActiveIntentId(snap.userDraftKey);
            const fallbackWsId = snap.initialWorkshopIds[0] ?? null;
            setTargetWorkshopId(fallbackWsId);
            seedInitialAttendee(fallbackWsId);
            setStep('details');
            return;
          }
          setHydrationFailed(true);
          setErrorMsg(mapCheckoutServerError(err));
          return;
        }
        setHydrationFailed(true);
        setErrorMsg('Network issue while restoring your payment session. Please retry.');
      })
      .finally(() => {
        if (hydrationReqIdRef.current === reqId) {
          setLoading(false);
          setIsHydratingIntent(false);
        }
      });

    return () => controller.abort();
  }, [
    open,
    resumeIntentId,
    hydrationRetryTick,
    interceptUnauthorized,
    seedInitialAttendee,
    syncCountdown,
  ]);

  const markFieldTouched = (localId: string, field: AttendeeField) => {
    setTouchedFields((prev) => ({ ...prev, [`${localId}:${field}`]: true }));
  };

  const setSeatCount = (nextCount: number) => {
    if (targetWorkshopId == null) return;
    const clamped = Math.max(1, Math.min(Math.max(1, maxSeatsAllowed), nextCount));
    setErrorMsg(null);
    setAttendees((prev) => {
      if (clamped === prev.length) return prev;
      if (clamped < prev.length) {
        const removedIds = new Set(prev.slice(clamped).map((r) => r.localId));
        setTouchedFields((tf) => {
          const nextTf: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(tf)) {
            if (!removedIds.has(k.split(':')[0])) nextTf[k] = v;
          }
          return nextTf;
        });
        return prev.slice(0, clamped);
      }
      const additions: EditableAttendee[] = [];
      for (let i = prev.length; i < clamped; i += 1) {
        additions.push({
          localId: generateClientUuid(),
          workshop_id: targetWorkshopId,
          attendee_name: '',
          attendee_email: '',
          attendee_phone: '',
          college: userCollege,
          is_self: false,
        });
      }
      if (additions.length === 1) {
        focusElementById(attendeeFieldDomId('attendee_name', additions[0].localId));
      }
      return [...prev, ...additions];
    });
  };

  const updateAttendee = (localId: string, patch: Partial<EditableAttendee>) => {
    setErrorMsg(null);
    setAttendees((prev) =>
      prev.map((row) => {
        if (row.localId !== localId) return row;
        const clearsSelf =
          patch.attendee_email !== undefined || patch.attendee_phone !== undefined;
        return {
          ...row,
          ...patch,
          ...(clearsSelf ? { is_self: false } : {}),
        };
      }),
    );
  };

  const removeAttendee = (localId: string) => {
    if (attendees.length <= 1) return;
    setAttendees((prev) => prev.filter((row) => row.localId !== localId));
    setTouchedFields((prev) => {
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(`${localId}:`)) next[k] = v;
      }
      return next;
    });
  };

  const startPaymentSession = async (overlapAcknowledged: boolean) => {
    if (startInFlightRef.current) return;
    if (targetWorkshopId == null || attendees.length === 0) {
      setErrorMsg('Please select a workshop and add at least one attendee to continue.');
      return;
    }

    if (!overlapAcknowledged) {
      setStep1Submitted(true);
      const check = validateAllAttendees(attendees, workshopMap);
      if (
        check.totalFieldErrors > 0 ||
        check.duplicateLocalIds.size > 0 ||
        check.overCapacityMessages.length > 0
      ) {
        if (check.totalFieldErrors > 0) {
          setErrorMsg(
            `Please complete ${check.totalFieldErrors} required field${check.totalFieldErrors === 1 ? '' : 's'} highlighted below before proceeding.`,
          );
        } else if (check.duplicatePairsMessage) {
          setErrorMsg(null);
        } else {
          setErrorMsg(check.overCapacityMessages[0]);
        }
        focusElementById(check.firstInvalidElementId);
        return;
      }
    }

    startInFlightRef.current = true;
    setLoading(true);
    setIsMutating(true);
    setErrorMsg(null);
    setPaymentsPausedMsg(null);
    setOverlapErrorMsg(null);
    setQrSwitchedMsg(null);
    try {
      const res = await createPaymentIntentApi({
        workshop_ids: [targetWorkshopId],
        attendees: attendees.map(({ localId: _omit, ...rest }) => ({
          ...rest,
          workshop_id: targetWorkshopId,
          attendee_name: rest.attendee_name.trim(),
          attendee_email: rest.attendee_email.trim(),
          attendee_phone: rest.attendee_phone.trim(),
          college: rest.college.trim(),
        })),
        overlap_acknowledged: overlapAcknowledged,
        channel: 'ONLINE',
      });
      setIntent({
        ...res,
        owner_label: cleanCoordinatorLabel(res.owner_label),
      });
      setIntentState('HOLD');
      setQrDisabled(false);
      setQrImageError(false);
      setOverlapPairs(null);
      setOverlapConfirmChecked(false);
      setOverlapErrorMsg(null);
      setOverlapPaused(false);
      setIdempotencyKey(generateClientUuid());
      syncCountdown(res.remaining_seconds, res.server_now, res.expires_at);
      clearPendingWorkshopSelection();
      if (userDraftKey != null) {
        saveActiveIntentId(userDraftKey, res.intent_id);
      }
      setStep('payment');
    } catch (err) {
      if (err instanceof WorkshopApiError) {
        if (interceptUnauthorized(err)) return;
        if (
          err.status === 409 &&
          err.code === 'TIME_OVERLAP_CONFIRM_REQUIRED' &&
          err.overlaps &&
          err.overlaps.length > 0
        ) {
          setOverlapPairs(err.overlaps);
          setOverlapConfirmChecked(false);
          return;
        }
        const friendly = mapCheckoutServerError(err);
        if (
          err.code === 'NO_ACTIVE_QR_AVAILABLE' ||
          err.code === 'NO_BACKUP_QR_AVAILABLE' ||
          err.status === 503
        ) {
          if (overlapAcknowledged && overlapPairs) {
            setOverlapPaused(true);
            setOverlapErrorMsg(friendly);
          } else {
            setPaymentsPausedMsg(friendly);
          }
          return;
        }
        if (overlapAcknowledged && overlapPairs) {
          setOverlapPaused(false);
          setOverlapErrorMsg(friendly);
        } else {
          setErrorMsg(friendly);
        }
      } else {
        const msg = 'Could not create payment session. Please retry in a moment.';
        if (overlapAcknowledged && overlapPairs) {
          setOverlapPaused(false);
          setOverlapErrorMsg(msg);
        } else {
          setErrorMsg(msg);
        }
      }
    } finally {
      startInFlightRef.current = false;
      setLoading(false);
      setIsMutating(false);
    }
  };

  const handleSwitchBackupQr = async () => {
    if (!intent || switchInFlightRef.current) return;
    switchInFlightRef.current = true;
    setLoading(true);
    setIsMutating(true);
    setErrorMsg(null);
    setPaymentsPausedMsg(null);
    setQrSwitchedMsg(null);
    try {
      const next = await switchPaymentIntentQrApi(intent.intent_id);
      setIntent({
        ...next,
        owner_label: cleanCoordinatorLabel(next.owner_label),
      });
      setIntentState('HOLD');
      setQrDisabled(false);
      setQrImageError(false);
      setIdempotencyKey(generateClientUuid());
      syncCountdown(next.remaining_seconds, next.server_now, next.expires_at);
      setQrSwitchedMsg(`Switched to Backup QR #${next.upi_code} — please scan this new QR.`);
      if (userDraftKey != null) {
        saveActiveIntentId(userDraftKey, next.intent_id);
      }
    } catch (err) {
      if (err instanceof WorkshopApiError) {
        if (interceptUnauthorized(err)) return;
        const friendly = mapCheckoutServerError(err);
        if (
          err.code === 'NO_BACKUP_QR_AVAILABLE' ||
          err.code === 'NO_ACTIVE_QR_AVAILABLE' ||
          err.status === 503
        ) {
          setPaymentsPausedMsg(friendly);
          return;
        }
        setErrorMsg(friendly);
      } else {
        setErrorMsg('Failed to switch to backup QR. Please retry shortly.');
      }
    } finally {
      switchInFlightRef.current = false;
      setLoading(false);
      setIsMutating(false);
    }
  };

  const handleCopyUpiId = async () => {
    if (!intent?.upi_id) return;
    try {
      await navigator.clipboard.writeText(intent.upi_id);
      setCopiedUpi(true);
      if (copyUpiTimerRef.current != null) window.clearTimeout(copyUpiTimerRef.current);
      copyUpiTimerRef.current = window.setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      setErrorMsg('Copy failed — please select and copy the UPI ID manually.');
    }
  };

  const handleCopyAmount = async () => {
    if (!intent) return;
    const rupeeText = (intent.expected_amount_paise / 100).toFixed(
      intent.expected_amount_paise % 100 === 0 ? 0 : 2,
    );
    try {
      await navigator.clipboard.writeText(rupeeText);
      setCopiedAmount(true);
      if (copyAmountTimerRef.current != null) window.clearTimeout(copyAmountTimerRef.current);
      copyAmountTimerRef.current = window.setTimeout(() => setCopiedAmount(false), 2000);
    } catch {
      setErrorMsg('Copy failed — please note the exact amount displayed above.');
    }
  };

  const handleCopyPassCode = async (passCode: string) => {
    try {
      await navigator.clipboard.writeText(passCode);
      setCopiedPass(true);
      if (copyPassTimerRef.current != null) window.clearTimeout(copyPassTimerRef.current);
      copyPassTimerRef.current = window.setTimeout(() => setCopiedPass(false), 2000);
    } catch {
      // Ignore clipboard failure in restricted contexts
    }
  };

  const handleSubmitOrder = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!intent || submitInFlightRef.current) return;

    setStep3Submitted(true);
    const liveUtr = validateUtrInput(utrNumber);
    const liveVpaErr = validateVpa(senderUpiId);
    const bNameErr = validateBuyerField('buyer_name', buyerName);
    const bPhoneErr = validateBuyerField('buyer_phone', buyerPhone);
    const bEmailErr = validateBuyerField('buyer_email', buyerEmail);

    const firstId = liveUtr.error
      ? 'utr-number'
      : liveVpaErr
        ? 'sender-upi-id'
        : bNameErr
          ? 'buyer-name'
          : bPhoneErr
            ? 'buyer-phone'
            : bEmailErr
              ? 'buyer-email'
              : null;

    if (firstId) {
      setErrorMsg(
        liveUtr.error ||
          liveVpaErr ||
          bNameErr ||
          bPhoneErr ||
          bEmailErr ||
          'Please fix the highlighted fields.',
      );
      focusElementById(firstId);
      return;
    }

    submitInFlightRef.current = true;
    setLoading(true);
    setIsMutating(true);
    setErrorMsg(null);
    try {
      const result = await submitWorkshopOrderApi({
        intent_id: intent.intent_id,
        idempotency_key: idempotencyKey,
        buyer_name: buyerName.trim(),
        buyer_email: buyerEmail.trim(),
        buyer_phone: buyerPhone.trim(),
        sender_upi_id: senderUpiId.trim(),
        utr_number: liveUtr.cleaned,
      });
      if (userDraftKey != null) {
        clearActiveIntentId(userDraftKey);
      }
      setConfirmedAttendeesSnapshot(attendees);
      setConfirmedOrder(result.order);
      setIdempotencyKey(generateClientUuid());
      setStep('confirmed');
      onOrderSubmitted?.();
    } catch (err) {
      if (err instanceof WorkshopApiError) {
        if (interceptUnauthorized(err)) return;
        if (err.code === 'GRACE_WINDOW_EXPIRED' && userDraftKey != null) {
          clearActiveIntentId(userDraftKey);
        }
        setErrorMsg(mapCheckoutServerError(err));
      } else {
        setErrorMsg(mapCheckoutServerError({}));
      }
    } finally {
      submitInFlightRef.current = false;
      setLoading(false);
      setIsMutating(false);
    }
  };

  /** Returns cleanly to Step 1 preserving ALL entered attendee details */
  const handleEditDetails = () => {
    setErrorMsg(null);
    setPaymentsPausedMsg(null);
    setQrSwitchedMsg(null);
    if (attendees.length === 0 && targetWorkshopId != null) {
      seedInitialAttendee(targetWorkshopId);
    }
    setStep('details');
  };

  const stepIndex =
    step === 'details' ? 0 : step === 'payment' ? 1 : step === 'utr' ? 2 : 3;

  const stepItems: Array<{ key: CheckoutStep; num: string; label: string; shortLabel: string }> = [
    { key: 'details', num: '1', label: 'Attendees', shortLabel: 'Seats' },
    { key: 'payment', num: '2', label: 'UPI Payment', shortLabel: 'Pay' },
    { key: 'utr', num: '3', label: 'Confirm UTR', shortLabel: 'UTR' },
  ];

  const handleStepperClick = (idx: number, key: CheckoutStep) => {
    if (loading || idx >= stepIndex || step === 'confirmed') return;
    if (key === 'details') handleEditDetails();
    else if (key === 'payment' && intent) {
      setErrorMsg(null);
      setStep('payment');
    }
  };

  const stepTitle = isHydratingIntent
    ? 'Restoring Registration Pass...'
    : step === 'details'
      ? 'Workshop Registration Pass'
      : step === 'payment'
        ? 'Complete UPI Payment'
        : step === 'utr'
          ? 'Verify 12-Digit UTR'
          : 'Registration Submitted';

  const workshopCoordinators = targetWorkshop?.coordinators_json ?? [];

  const renderPausedBanner = (message: string, onRetry?: () => void) => (
    <div className="border-l-4 border border-[#8A3B12]/70 border-l-[#7D1708] bg-[#9C5214]/[0.10] p-4 space-y-3">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-5 h-5 text-[#7D1708] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 min-w-0">
          <p className="font-body text-sm font-bold text-[#261012]">
            Payments Temporarily Paused
          </p>
          <p className="font-body text-xs sm:text-sm text-[#5A2C26] leading-relaxed">
            {message}
          </p>
        </div>
      </div>

      {workshopCoordinators.length > 0 && (
        <ul className="pt-2.5 border-t border-dashed border-[#4C2325]/35 space-y-2 text-xs sm:text-sm font-body">
          {workshopCoordinators.slice(0, 3).map((poc) => {
            const waHref = toWaHref(poc.whatsapp || poc.phone);
            return (
              <li
                key={`${poc.name}-${poc.phone}`}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span className="text-[#261012] font-bold">{poc.name}</span>
                <div className="flex items-center gap-2">
                  <a
                    href={`tel:${poc.phone}`}
                    className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-none border border-[#7D1708]/65 bg-[#7D1708]/[0.08] text-[#7D1708] text-xs font-bold uppercase hover:bg-[#7D1708] hover:text-[var(--color-light)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7D1708]"
                  >
                    <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Call</span>
                  </a>
                  {waHref && (
                    <a
                      href={waHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-none border border-[#1F3814]/65 bg-[#1F3814]/[0.09] text-[#182E10] text-xs font-bold uppercase hover:bg-[#1F3814] hover:text-[var(--color-light)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F3814]"
                    >
                      <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>WhatsApp</span>
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {onRetry && (
        <button
          type="button"
          disabled={loading}
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-none border border-[#4C2325] bg-[#4C2325] text-[var(--color-accent)] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[#261012] disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry Availability</span>
        </button>
      )}
    </div>
  );

  const stepperHeader =
    !isHydratingIntent && step !== 'confirmed' ? (
      <nav aria-label="Registration steps">
        <ol className="flex items-center gap-1.5 sm:gap-2">
          {stepItems.map((item, idx) => {
            const isDone = idx < stepIndex;
            const isCurrent = idx === stepIndex;
            const canClickBack = isDone && !loading;
            const inner = (
              <>
                <span
                  className={`inline-flex items-center justify-center w-5 h-5 shrink-0 font-body text-xs font-bold border ${
                    isCurrent
                      ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)]'
                      : isDone
                        ? 'border-[#1F3814] bg-[#1F3814] text-[var(--color-light)]'
                        : 'border-[#4C2325]/45 bg-transparent text-[#5A2C26]'
                  }`}
                >
                  {isDone ? (
                    <Check className="w-3 h-3 stroke-[3]" aria-hidden="true" />
                  ) : (
                    item.num
                  )}
                </span>
                <span className="font-body text-xs font-bold uppercase tracking-normal sm:tracking-wider whitespace-nowrap">
                  <span className="min-[440px]:hidden">{item.shortLabel}</span>
                  <span className="hidden min-[440px]:inline">{item.label}</span>
                </span>
              </>
            );
            const cellClass = `flex items-center justify-center gap-1.5 min-h-[44px] w-full px-1.5 sm:px-2.5 rounded-none border ${
              isCurrent
                ? 'border-[var(--color-primary)] bg-[#9B1D0A]/[0.08] text-[#261012]'
                : isDone
                  ? 'border-[#1F3814]/65 bg-[#2B501D]/[0.11] text-[#182E10] hover:border-[#1F3814] cursor-pointer'
                  : 'border-[#4C2325]/50 bg-transparent text-[#5A2C26]'
            }`;
            return (
              <React.Fragment key={item.key}>
                <li className="flex-1 min-w-0" aria-current={isCurrent ? 'step' : undefined}>
                  {canClickBack ? (
                    <button
                      type="button"
                      onClick={() => handleStepperClick(idx, item.key)}
                      className={cellClass}
                    >
                      {inner}
                    </button>
                  ) : (
                    <div className={cellClass}>{inner}</div>
                  )}
                </li>
                {idx < stepItems.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="hidden sm:block w-3 h-px bg-[#4C2325]/40 shrink-0"
                  />
                )}
              </React.Fragment>
            );
          })}
        </ol>
      </nav>
    ) : null;

  const footerContent = isHydratingIntent ? undefined : step === 'details' ? (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="font-body text-sm text-[#261012] min-w-0">
        {targetWorkshop && attendees.length > 0 ? (
          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums">
            <span className="text-[#5A2C26] text-xs sm:text-sm font-medium">
              {attendees.length} {attendees.length === 1 ? 'seat' : 'seats'} ×{' '}
              <CurrencyAmount paise={targetWorkshop.fee_paise} />
              {offerPreview.discountPaise > 0 && (
                <span className="text-[#1F3814] font-semibold">
                  {' '}− <CurrencyAmount paise={offerPreview.discountPaise} />
                </span>
              )}
              {' ='}
            </span>
            <CurrencyAmount
              paise={offerPreview.totalPaise}
              className="text-lg font-bold text-[#7D1708]"
            />
          </div>
        ) : (
          <span className="text-xs text-[#5A2C26]">Add at least 1 attendee to continue</span>
        )}
        {step1Submitted && step1Validation.totalFieldErrors > 0 ? (
          <p className="text-xs font-semibold text-[#991B1B] mt-0.5">
            Fix {step1Validation.totalFieldErrors} highlighted field
            {step1Validation.totalFieldErrors === 1 ? '' : 's'} to proceed
          </p>
        ) : offerPreview.discountPaise > 0 ? (
          <p className="text-xs font-semibold text-[#1F3814] mt-0.5">
            Group discount applied — verified on server
          </p>
        ) : (
          <p className="text-xs text-[#5A2C26] mt-0.5">
            Final seat lock &amp; group discount verified on server
          </p>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={loading}
          onClick={() => onOpenChange(false)}
          className="min-h-[44px] px-4 py-2.5 rounded-none border border-[#4C2325]/70 bg-[#4C2325]/[0.08] text-[#261012] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={loading || !targetWorkshop || targetWorkshop.is_sold_out || attendees.length === 0}
          onClick={() => void startPaymentSession(false)}
          className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer hover:bg-[#7D1708] disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
        >
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <span>Reserving QR...</span>
            </>
          ) : (
            <>
              <span>Proceed to Payment</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </>
          )}
        </button>
      </div>
    </div>
  ) : step === 'payment' ? (
    <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
      <button
        type="button"
        disabled={loading}
        onClick={handleEditDetails}
        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-none border border-[#4C2325] bg-[#4C2325]/[0.09] text-[#261012] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>Edit Details</span>
      </button>
      <button
        type="button"
        disabled={loading || !intent?.upi_code}
        onClick={() => {
          setErrorMsg(null);
          setStep('utr');
          focusElementById('utr-number');
        }}
        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer hover:bg-[#7D1708] disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <span>I Have Paid — Enter UTR</span>
        <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
      </button>
    </div>
  ) : step === 'utr' ? (
    <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
      <button
        type="button"
        disabled={loading}
        onClick={() => {
          setErrorMsg(null);
          setStep('payment');
        }}
        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-none border border-[#4C2325] bg-[#4C2325]/[0.09] text-[#261012] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>Back to QR</span>
      </button>
      <button
        type="submit"
        form="workshop-utr-form"
        disabled={loading}
        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer hover:bg-[#7D1708] disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {loading ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span>Submitting...</span>
          </>
        ) : (
          <>
            <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Submit &amp; Confirm Pass</span>
            <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
          </>
        )}
      </button>
    </div>
  ) : (
    <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5">
      {onViewMyRegistrations && (
        <button
          type="button"
          onClick={onViewMyRegistrations}
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-none border border-[#4C2325] bg-[#4C2325]/[0.09] text-[#261012] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)]"
        >
          <Ticket className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>View My Registrations</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => onOpenChange(false)}
        className="inline-flex items-center justify-center min-h-[44px] px-6 py-2.5 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer hover:bg-[#7D1708]"
      >
        Done
      </button>
    </div>
  );

  const effectiveAmountPaise =
    intent?.expected_amount_paise ?? offerPreview.totalPaise;
  const seatCountSummary = `${attendees.length} ${attendees.length === 1 ? 'seat' : 'seats'}`;
  const alreadySelfReg = targetWorkshop?.my_registration?.is_self
    ? targetWorkshop.my_registration
    : null;

  return (
    <>
      <ParchmentDialog
        open={open}
        onOpenChange={onOpenChange}
        title={stepTitle}
        description="Official REACH'27 Workshop Registration Pass"
        sheetKey={`ws-checkout-${step}`}
        seed={202781}
        size="lg"
        closeDisabled={isMutating}
        headerExtra={stepperHeader}
        footer={footerContent}
        returnFocusRef={returnFocusRef}
        headerRight={
          (step === 'payment' || step === 'utr') && intent ? (
            <HoldCountdownBadge
              expiresAtMs={timerAnchor.expiresAtMs}
              serverOffsetMs={timerAnchor.serverOffsetMs}
              intentState={intentState}
              onLowTimeChange={handleLowTimeChange}
              onExpire={handleTimerExpire}
            />
          ) : null
        }
      >
        {isHydratingIntent ? (
          <div
            role="status"
            aria-label="Restoring your payment session"
            className="space-y-4 py-6 text-center"
          >
            <div className="aspect-square w-36 mx-auto border border-[#4C2325]/35 bg-[#4C2325]/[0.07] flex items-center justify-center">
              <Loader2
                className="w-7 h-7 animate-spin motion-reduce:animate-none text-[var(--color-primary)]"
                aria-hidden="true"
              />
            </div>
            <p className="font-body text-xs font-bold uppercase tracking-wider text-[#5A2C26]">
              Syncing active QR payment session...
            </p>
          </div>
        ) : (
          <>
            {paymentsPausedMsg &&
              renderPausedBanner(
                paymentsPausedMsg,
                step === 'payment'
                  ? () => void handleSwitchBackupQr()
                  : () => void startPaymentSession(false),
              )}

            {errorMsg && (
              <ParchmentAlert
                tone="danger"
                action={
                  hydrationFailed && resumeIntentId ? (
                    <button
                      type="button"
                      onClick={() => setHydrationRetryTick((t) => t + 1)}
                      className="min-h-[44px] px-3.5 py-1.5 rounded-none border border-[#9B1D0A] bg-[#9B1D0A]/[0.09] text-[#7F1D1D] font-body text-xs font-bold uppercase cursor-pointer hover:bg-[#9B1D0A] hover:text-[var(--color-light)]"
                    >
                      Retry
                    </button>
                  ) : undefined
                }
              >
                {errorMsg}
              </ParchmentAlert>
            )}

            {/* ── STEP 1: LOCKED SINGLE WORKSHOP & BULK ATTENDEE DETAILS ── */}
            {step === 'details' && (
              <div className="space-y-4">
                {!targetWorkshop ? (
                  <ParchmentAlert tone="danger" title="Workshop unavailable">
                    We could not locate this workshop. Please close and reopen registration from the
                    workshop page.
                  </ParchmentAlert>
                ) : (
                  <>
                    {/* Locked Single-Workshop Header Strip (zero other workshops listed) */}
                    <section
                      aria-label="Selected workshop"
                      className="pb-3.5 border-b border-dashed border-[#4C2325]/45 space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1.5 rounded-none border border-[#4C2325]/65 px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wider text-[#261012]">
                              <span
                                className="w-2 h-2 bg-[var(--color-primary)] shrink-0"
                                aria-hidden="true"
                              />
                              <span>{targetWorkshop.format === 'HANDS_ON' ? 'Hands-On' : 'Demo'}</span>
                            </span>
                            <span className="inline-flex items-center rounded-none border border-[#4C2325]/55 px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wider text-[#5A2C26] tabular-nums">
                              {targetWorkshop.is_sold_out
                                ? 'Sold Out'
                                : `${targetWorkshop.available_seats} seats open`}
                            </span>
                          </div>
                          <h3 className="font-body text-base sm:text-lg font-bold text-[#261012] leading-snug break-words">
                            {targetWorkshop.title}
                          </h3>
                        </div>

                        <div className="shrink-0 inline-flex items-baseline gap-1 rounded-none border border-[var(--color-support)] bg-[var(--color-base)] px-2.5 py-1.5 text-[var(--color-accent)]">
                          <CurrencyAmount paise={targetWorkshop.fee_paise} className="text-base font-bold leading-none" />
                          <span className="font-body text-xs text-[var(--color-light)]/90">/ seat</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-body text-xs sm:text-sm text-[#5A2C26]">
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          <Calendar className="w-3.5 h-3.5 shrink-0 text-[#7D1708]" aria-hidden="true" />
                          {formatWorkshopDate(targetWorkshop.date)} ·{' '}
                          {formatTime12h(targetWorkshop.start_time)}–{formatTime12h(targetWorkshop.end_time)}
                        </span>
                        <span className="inline-flex items-center gap-1.5 min-w-0 break-words">
                          <MapPin className="w-3.5 h-3.5 shrink-0 text-[#7D1708]" aria-hidden="true" />
                          <span>{targetWorkshop.venue}</span>
                        </span>
                      </div>
                    </section>

                    {targetWorkshop.is_sold_out && (
                      <ParchmentAlert tone="danger" title="Workshop sold out">
                        All seats for this workshop are currently occupied or held. Please check
                        back in a few minutes if a payment hold expires.
                      </ParchmentAlert>
                    )}

                    {/* Bulk Seat Stepper + Live Group Offer Progress */}
                    {!targetWorkshop.is_sold_out && (
                      <section className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="font-body text-xs font-bold uppercase tracking-wider text-[#261012]">
                              Number of Seats
                            </p>
                            <p className="font-body text-xs text-[#5A2C26]">
                              Book up to {maxSeatsAllowed} seat{maxSeatsAllowed === 1 ? '' : 's'} in one pass
                            </p>
                          </div>

                          <div
                            className="inline-flex items-stretch border border-[#4C2325]/65 bg-[#4C2325]/[0.07]"
                            role="group"
                            aria-label="Bulk seat count"
                          >
                            <button
                              type="button"
                              aria-label="Decrease seats"
                              disabled={attendees.length <= 1}
                              onClick={() => setSeatCount(attendees.length - 1)}
                              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] border-r border-[#4C2325]/40 text-[#261012] cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <Minus className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <span
                              aria-live="polite"
                              className="inline-flex items-center justify-center min-w-[3.25rem] px-2 font-body text-base font-bold text-[#261012] tabular-nums"
                            >
                              {attendees.length}
                            </span>
                            <button
                              type="button"
                              aria-label="Increase seats"
                              disabled={attendees.length >= maxSeatsAllowed}
                              onClick={() => setSeatCount(attendees.length + 1)}
                              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] border-l border-[#4C2325]/40 text-[#261012] cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <Plus className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {offerPreview.bestRule && offerPreview.discountPaise > 0 ? (
                          <ParchmentAlert tone="success">
                            <strong>Group Offer Unlocked</strong> — Saving{' '}
                            <CurrencyAmount paise={offerPreview.discountPaise} className="font-bold" />{' '}
                            on {attendees.length} seats!
                          </ParchmentAlert>
                        ) : offerPreview.nextRule && offerPreview.potentialSavingsPaise > 0 ? (
                          <ParchmentAlert tone="info">
                            <strong>Group Offer:</strong> Book {offerPreview.nextRule.min_qty}+ seats
                            for this workshop and save{' '}
                            <CurrencyAmount
                              paise={offerPreview.potentialSavingsPaise}
                              className="font-bold text-[#7D1708]"
                            />{' '}
                            — add <strong>{offerPreview.seatsNeeded}</strong> more{' '}
                            {offerPreview.seatsNeeded === 1 ? 'seat' : 'seats'} to unlock.
                          </ParchmentAlert>
                        ) : null}

                        {alreadySelfReg && (
                          <ParchmentAlert tone="warning">
                            You already hold Pass{' '}
                            <strong className="tabular-nums">{alreadySelfReg.pass_code}</strong> (
                            {alreadySelfReg.status === 'APPROVED' ? 'Approved' : 'Pending'}) for
                            this workshop — enter a friend or teammate&apos;s details below.
                          </ParchmentAlert>
                        )}

                        {step1Validation.overCapacityMessages.length > 0 && (
                          <ParchmentAlert tone="danger" title="Seat capacity exceeded">
                            <ul className="list-disc pl-4 space-y-0.5">
                              {step1Validation.overCapacityMessages.map((msg, i) => (
                                <li key={i}>{msg}</li>
                              ))}
                            </ul>
                          </ParchmentAlert>
                        )}

                        {step1Validation.duplicatePairsMessage && (
                          <ParchmentAlert tone="warning" title="Duplicate attendee detected">
                            {step1Validation.duplicatePairsMessage}
                          </ParchmentAlert>
                        )}

                        {intent && (
                          <ParchmentAlert tone="info">
                            Modifying attendee details updates your payment session and refreshes
                            your QR hold when you proceed.
                          </ParchmentAlert>
                        )}
                      </section>
                    )}

                    {/* Box-Free Editorial Attendee Sections Divided by Hairlines */}
                    {!targetWorkshop.is_sold_out && (
                      <section aria-label="Attendee details" className="divide-y divide-[#4C2325]/25">
                        {attendees.map((att, idx) => {
                          const seatErrors = step1Validation.errorsByLocalId[att.localId] || {};
                          const isDuplicate = step1Validation.duplicateLocalIds.has(att.localId);
                          const showErr = (field: AttendeeField) =>
                            step1Submitted || touchedFields[`${att.localId}:${field}`]
                              ? seatErrors[field]
                              : undefined;
                          const seatLabel =
                            idx === 0 && !alreadySelfReg && att.is_self
                              ? 'Seat #1 (You)'
                              : idx === 0 && alreadySelfReg
                                ? 'Seat #1 (Teammate / Guest)'
                                : `Seat #${idx + 1} (${att.is_self ? 'You' : 'Teammate / Guest'})`;

                          return (
                            <div
                              key={att.localId}
                              className={`py-4 first:pt-2 last:pb-1 space-y-3 ${
                                isDuplicate ? 'border-l-4 border-[#B91C1C] pl-3' : ''
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-body text-xs font-bold uppercase tracking-widest text-[#7D1708]">
                                    {seatLabel}
                                  </span>
                                  {isDuplicate && (
                                    <span className="rounded-none border border-[#9B1D0A] bg-[#9B1D0A]/[0.10] px-2 py-0.5 font-body text-xs font-bold uppercase text-[#7F1D1D]">
                                      Duplicate Email / Phone
                                    </span>
                                  )}
                                </div>
                                {attendees.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => removeAttendee(att.localId)}
                                    aria-label={`Remove attendee seat ${idx + 1}`}
                                    className="inline-flex items-center justify-center gap-1 min-h-[44px] min-w-[44px] px-2.5 rounded-none border border-[#4C2325]/60 text-[#5A2C26] font-body text-xs font-bold uppercase cursor-pointer hover:border-[#B91C1C] hover:text-[#991B1B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B91C1C]"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span className="hidden sm:inline">Remove</span>
                                  </button>
                                )}
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                                <ParchmentInput
                                  id={attendeeFieldDomId('attendee_name', att.localId)}
                                  name={`attendee_name_${idx}`}
                                  label="Full Name"
                                  required
                                  value={att.attendee_name}
                                  error={showErr('attendee_name')}
                                  onBlur={() => markFieldTouched(att.localId, 'attendee_name')}
                                  onChange={(e) =>
                                    updateAttendee(att.localId, { attendee_name: e.target.value })
                                  }
                                  placeholder="e.g., Arjun Kumar"
                                />
                                <ParchmentInput
                                  id={attendeeFieldDomId('attendee_email', att.localId)}
                                  name={`attendee_email_${idx}`}
                                  label="Email"
                                  type="email"
                                  required
                                  value={att.attendee_email}
                                  error={showErr('attendee_email')}
                                  onBlur={() => markFieldTouched(att.localId, 'attendee_email')}
                                  onChange={(e) =>
                                    updateAttendee(att.localId, { attendee_email: e.target.value })
                                  }
                                  placeholder="student@college.edu"
                                />
                                <ParchmentInput
                                  id={attendeeFieldDomId('attendee_phone', att.localId)}
                                  name={`attendee_phone_${idx}`}
                                  label="Phone"
                                  type="tel"
                                  inputMode="tel"
                                  required
                                  value={att.attendee_phone}
                                  error={showErr('attendee_phone')}
                                  onBlur={() => markFieldTouched(att.localId, 'attendee_phone')}
                                  onChange={(e) =>
                                    updateAttendee(att.localId, { attendee_phone: e.target.value })
                                  }
                                  placeholder="9876543210"
                                />
                                <ParchmentInput
                                  id={attendeeFieldDomId('college', att.localId)}
                                  name={`college_${idx}`}
                                  label="College"
                                  required
                                  value={att.college}
                                  error={showErr('college')}
                                  onBlur={() => markFieldTouched(att.localId, 'college')}
                                  onChange={(e) =>
                                    updateAttendee(att.localId, { college: e.target.value })
                                  }
                                  placeholder="CEG, Anna University"
                                />
                              </div>
                            </div>
                          );
                        })}
                      </section>
                    )}
                  </>
                )}
              </div>
            )}

            {/* ── STEP 2: CLEAN BURNT-PARCHMENT UPI PAYMENT PASS ── */}
            {step === 'payment' && intent && (
              <div className="space-y-4">
                {qrSwitchedMsg && (
                  <ParchmentAlert tone="success" title="Backup QR Ready">
                    {qrSwitchedMsg}
                  </ParchmentAlert>
                )}

                {intentState === 'EXPIRED' ? (
                  <ParchmentAlert tone="warning" title="Hold timer ended">
                    If you already completed payment, click <strong>I Have Paid — Enter UTR</strong>{' '}
                    to submit within 24 hours. Otherwise edit details to refresh your hold.
                  </ParchmentAlert>
                ) : isLowTime ? (
                  <ParchmentAlert tone="warning" title="Less than 2 minutes left on this hold">
                    Complete your UPI transfer now and keep the 12-digit UTR ready for Step 3.
                  </ParchmentAlert>
                ) : (
                  <ParchmentAlert tone="warning" title="Read before paying">
                    If your UPI app reports a daily limit or failure, tap{' '}
                    <strong>Switch Backup QR</strong> below. Save the{' '}
                    <strong>12-digit numeric UTR</strong> for Step 3.
                  </ParchmentAlert>
                )}

                {qrDisabled && (
                  <ParchmentAlert tone="danger" title="This QR was disabled by a coordinator">
                    Do <strong>not</strong> send new payments to this QR. Tap{' '}
                    <strong>Switch Backup QR</strong> — or proceed to Step 3 only if your transfer
                    already completed.
                  </ParchmentAlert>
                )}

                {/* Balanced 2-Column Ink-on-Parchment Payment Area */}
                <div className="pt-2 grid grid-cols-1 sm:grid-cols-[auto_minmax(0,1fr)] gap-5 sm:gap-7 items-start">
                  {/* Left: Double-Ink Framed QR + Switch Backup QR */}
                  <div className="flex flex-col items-center gap-2.5 mx-auto sm:mx-0">
                    <span className="inline-flex items-center rounded-none border border-[#4C2325]/65 bg-[#4C2325]/[0.09] px-2.5 py-0.5 font-body text-xs font-bold uppercase tracking-widest text-[#261012] tabular-nums">
                      QR #{intent.upi_code}
                    </span>

                    {!qrDisabled && (
                      <div className="w-44 sm:w-48 bg-white p-2 border-2 border-[#261012] outline outline-1 outline-offset-2 outline-[#4C2325]/45 flex items-center justify-center">
                        {intent.qr_image_url &&
                        isSafeQrImageUrl(intent.qr_image_url) &&
                        !qrImageError ? (
                          <img
                            src={intent.qr_image_url}
                            alt={`UPI Payment QR code #${intent.upi_code}`}
                            width={192}
                            height={192}
                            decoding="async"
                            fetchPriority="high"
                            onError={() => setQrImageError(true)}
                            className="w-full h-auto max-h-[28dvh] aspect-square object-contain mx-auto"
                          />
                        ) : (
                          <div className="w-full max-h-[28dvh] aspect-square flex flex-col items-center justify-center gap-1.5 px-2 text-center text-[#261012] text-xs font-body">
                            <AlertTriangle className="w-5 h-5 text-[#7D1708]" aria-hidden="true" />
                            <span>QR unavailable — copy UPI ID or switch backup QR.</span>
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={loading || intentState === 'EXPIRED'}
                      onClick={() => void handleSwitchBackupQr()}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-none border border-[#4C2325] bg-[#4C2325]/[0.09] text-[#261012] font-body text-xs font-bold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Switch Backup QR</span>
                    </button>
                  </div>

                  {/* Right: Gold Pay Exact Stamp, Clean Coordinator UPI ID, Receipt Summary */}
                  <div className="min-w-0 space-y-4">
                    <div className="space-y-1.5">
                      <p className="font-body text-xs font-bold uppercase tracking-widest text-[#5A2C26]">
                        Amount Due
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleCopyAmount()}
                        aria-label="Copy exact payment amount"
                        className="inline-flex items-center gap-3 min-h-[48px] px-4 py-2 rounded-none border border-[var(--color-support)] bg-[var(--color-base)] text-[var(--color-accent)] cursor-pointer hover:bg-[#261012]"
                      >
                        <span className="font-body text-xs font-bold uppercase tracking-wider text-[var(--color-light)]">
                          Pay Exact:
                        </span>
                        <CurrencyAmount
                          paise={intent.expected_amount_paise}
                          className="text-xl font-bold text-[var(--color-accent)] leading-none"
                        />
                        <span className="inline-flex items-center gap-1 pl-2 border-l border-[var(--color-accent)]/35 font-body text-xs font-bold uppercase text-[var(--color-light)]">
                          {copiedAmount ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-[var(--color-accent)]" aria-hidden="true" />
                              <span>Copied!</span>
                            </>
                          ) : (
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </span>
                      </button>
                    </div>

                    <div className="space-y-1.5 min-w-0">
                      <p className="font-body text-xs font-bold uppercase tracking-widest text-[#5A2C26]">
                        Coordinator UPI ID
                      </p>
                      <div className="flex items-stretch border border-[#4C2325]/55 bg-[#4C2325]/[0.07]">
                        <span className="flex-1 min-w-0 px-3 py-2.5 font-mono text-sm font-semibold text-[#261012] break-all flex items-center">
                          {qrDisabled
                            ? 'Disabled — switch backup QR'
                            : intent.upi_id || 'Unavailable'}
                        </span>
                        <button
                          type="button"
                          disabled={!intent.upi_id || qrDisabled}
                          onClick={() => void handleCopyUpiId()}
                          aria-label="Copy UPI ID"
                          className="shrink-0 min-h-[44px] min-w-[76px] px-3 border-l border-[#4C2325]/45 bg-[#4C2325]/[0.14] text-[#261012] font-body text-xs font-bold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-45"
                        >
                          {copiedUpi ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-[#1F3814]" aria-hidden="true" />
                              <span>Copied!</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="font-body text-xs text-[#5A2C26]">
                        Payee: <strong className="text-[#261012]">{cleanCoordinatorLabel(intent.owner_label)}</strong>
                      </p>
                    </div>

                    {targetWorkshop && (
                      <div className="pt-3 border-t border-dashed border-[#4C2325]/40 space-y-1 font-body text-xs sm:text-sm text-[#261012]">
                        <p className="font-bold leading-snug break-words">
                          {targetWorkshop.title}
                        </p>
                        <p className="text-[#5A2C26] tabular-nums">
                          {seatCountSummary} · {formatWorkshopDate(targetWorkshop.date)} ·{' '}
                          {formatTime12h(targetWorkshop.start_time)}–{formatTime12h(targetWorkshop.end_time)}
                        </p>
                        {intent.pricing && intent.pricing.discount_paise > 0 && (
                          <p className="text-[#1F3814] font-semibold">
                            Applied {intent.pricing.applied_rule?.name}: −
                            <CurrencyAmount paise={intent.pricing.discount_paise} />
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ── STEP 3: VERIFY 12-DIGIT UTR ── */}
            {step === 'utr' && intent && (
              <form
                id="workshop-utr-form"
                noValidate
                onSubmit={handleSubmitOrder}
                className="space-y-4"
              >
                {intentState === 'EXPIRED' && (
                  <ParchmentAlert tone="warning" title="Hold timer ended — grace window active">
                    Already completed your UPI transfer for{' '}
                    <CurrencyAmount paise={intent.expected_amount_paise} className="font-bold" />?
                    Submit your valid 12-digit UTR below so coordinators verify your payment.
                  </ParchmentAlert>
                )}

                <div className="border border-dashed border-[#4C2325]/50 bg-[#4C2325]/[0.06] px-3.5 py-2.5 font-body text-xs sm:text-sm text-[#261012] flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words">
                    Paid <CurrencyAmount paise={effectiveAmountPaise} className="font-bold text-[#7D1708]" /> to{' '}
                    <strong className="tabular-nums">QR #{intent.upi_code}</strong>
                    {targetWorkshop ? ` · ${targetWorkshop.title}` : ''}
                  </span>
                  <span className="shrink-0 font-bold text-[#5A2C26] tabular-nums">
                    {seatCountSummary}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <ParchmentInput
                    id="utr-number"
                    name="utr_number"
                    label={`12-Digit UTR (${utrCheck.digitCount} / 12 digits)`}
                    required
                    autoComplete="off"
                    inputMode="numeric"
                    maxLength={64}
                    value={utrNumber}
                    error={
                      step3Submitted || step3Touched.utr_number || utrCheck.isLikelyGpayId
                        ? utrCheck.error
                        : undefined
                    }
                    onBlur={() => setStep3Touched((p) => ({ ...p, utr_number: true }))}
                    onChange={(e) => {
                      setUtrNumber(e.target.value.replace(/\s+/g, '').slice(0, 64));
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="412345678901"
                    helperText="GPay: UPI transaction ID · PhonePe: UTR · Paytm: UPI Ref No."
                  />

                  <ParchmentInput
                    id="sender-upi-id"
                    name="sender_upi_id"
                    label="Your Sender UPI ID (VPA)"
                    required
                    value={senderUpiId}
                    error={step3Submitted || step3Touched.sender_upi_id ? vpaError : undefined}
                    onBlur={() => setStep3Touched((p) => ({ ...p, sender_upi_id: true }))}
                    onChange={(e) => {
                      setSenderUpiId(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="yourname@okhdfcbank"
                    helperText="Must include @ handle (e.g., yourname@okaxis)."
                  />
                </div>

                <div className="pt-3 border-t border-[#4C2325]/25 space-y-3">
                  <p className="font-body text-xs font-bold uppercase tracking-widest text-[#5A2C26]">
                    Buyer Contact Details
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <ParchmentInput
                      id="buyer-name"
                      name="buyer_name"
                      label="Buyer Name"
                      required
                      value={buyerName}
                      error={
                        step3Submitted || step3Touched.buyer_name
                          ? buyerErrors.buyer_name
                          : undefined
                      }
                      onBlur={() => setStep3Touched((p) => ({ ...p, buyer_name: true }))}
                      onChange={(e) => {
                        setBuyerName(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                    />
                    <ParchmentInput
                      id="buyer-phone"
                      name="buyer_phone"
                      label="Buyer Phone"
                      type="tel"
                      required
                      value={buyerPhone}
                      error={
                        step3Submitted || step3Touched.buyer_phone
                          ? buyerErrors.buyer_phone
                          : undefined
                      }
                      onBlur={() => setStep3Touched((p) => ({ ...p, buyer_phone: true }))}
                      onChange={(e) => {
                        setBuyerPhone(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                    />
                  </div>
                  <ParchmentInput
                    id="buyer-email"
                    name="buyer_email"
                    label="Buyer Email"
                    type="email"
                    required
                    value={buyerEmail}
                    error={
                      step3Submitted || step3Touched.buyer_email
                        ? buyerErrors.buyer_email
                        : undefined
                    }
                    onBlur={() => setStep3Touched((p) => ({ ...p, buyer_email: true }))}
                    onChange={(e) => {
                      setBuyerEmail(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                  />
                </div>
              </form>
            )}

            {/* ── POST-SUBMIT CONFIRMATION PASS ── */}
            {step === 'confirmed' && confirmedOrder && (
              <div className="space-y-4 py-2">
                <div className="text-center space-y-2">
                  <div className="inline-flex items-center justify-center w-12 h-12 rounded-none border-2 border-[#1F3814] bg-[#2B501D]/[0.12] mx-auto">
                    <CheckCircle2 className="w-7 h-7 text-[#1F3814]" aria-hidden="true" />
                  </div>
                  <h3 className="font-display text-xl sm:text-2xl font-bold text-[#261012]">
                    Payment Proof Received
                  </h3>
                  <p className="font-body text-sm text-[#5A2C26] max-w-md mx-auto">
                    Our REACH&apos;27 coordinators will verify your UTR and confirm your seat(s)
                    shortly.
                  </p>
                </div>

                <div className="border border-[#4C2325]/55 bg-[#4C2325]/[0.06] p-4 space-y-2.5 font-body text-sm text-[#261012]">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-dashed border-[#4C2325]/35">
                    <div>
                      <p className="text-xs font-bold uppercase tracking-widest text-[#5A2C26]">
                        Pass ID
                      </p>
                      <p className="text-base font-bold text-[#7D1708] tabular-nums break-all">
                        {confirmedOrder.pass_code}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyPassCode(confirmedOrder.pass_code)}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-none border border-[#4C2325]/60 bg-[#4C2325]/[0.14] text-[#261012] text-xs font-bold uppercase cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)]"
                    >
                      {copiedPass ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#1F3814]" aria-hidden="true" />
                          <span>Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Copy ID</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[#5A2C26] text-xs uppercase font-bold tracking-wider">
                      Status
                    </span>
                    <span
                      className={`inline-flex items-center rounded-none border px-2 py-0.5 text-xs font-bold uppercase tracking-wider ${
                        confirmedOrder.status === 'APPROVED'
                          ? 'border-[#1F3814] bg-[#1F3814] text-[var(--color-light)]'
                          : 'border-[#4C2325] bg-[#4C2325] text-[var(--color-accent)]'
                      }`}
                    >
                      {confirmedOrder.status === 'APPROVED'
                        ? 'Approved — Seat Confirmed'
                        : 'Pending Coordinator Verification'}
                    </span>
                  </div>

                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="text-[#5A2C26] text-xs uppercase font-bold tracking-wider">
                      Amount Paid
                    </span>
                    <CurrencyAmount
                      paise={confirmedOrder.amount_paise}
                      className="font-bold text-[#261012]"
                    />
                  </div>

                  {confirmedOrder.utr_number && (
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="text-[#5A2C26] text-xs uppercase font-bold tracking-wider">
                        UTR Reference
                      </span>
                      <span className="font-mono font-semibold tabular-nums break-all">
                        {formatUtrDisplay(confirmedOrder.utr_number)}
                      </span>
                    </div>
                  )}

                  {targetWorkshop && (
                    <div className="pt-2.5 border-t border-dashed border-[#4C2325]/35 space-y-1">
                      <p className="font-bold text-[#261012]">{targetWorkshop.title}</p>
                      <p className="text-xs text-[#5A2C26]">
                        {formatWorkshopDate(targetWorkshop.date)} ·{' '}
                        {formatTime12h(targetWorkshop.start_time)}–{formatTime12h(targetWorkshop.end_time)} ·{' '}
                        {targetWorkshop.venue}
                      </p>
                    </div>
                  )}

                  {(confirmedAttendeesSnapshot.length > 0 ? confirmedAttendeesSnapshot : attendees).length >
                    0 && (
                    <ul className="pt-2 border-t border-[#4C2325]/20 space-y-1 text-xs text-[#5A2C26]">
                      {(confirmedAttendeesSnapshot.length > 0
                        ? confirmedAttendeesSnapshot
                        : attendees
                      ).map((att, idx) => (
                        <li key={att.localId} className="break-words">
                          <strong className="text-[#261012]">
                            #{idx + 1} {att.attendee_name || 'Attendee'}
                          </strong>
                          {att.college ? ` · ${att.college}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {confirmedOrder.over_capacity_flag && (
                  <ParchmentAlert tone="warning" title="Manual seat review flagged">
                    The hall filled while your payment completed. Your UTR was safely recorded—a
                    coordinator will contact you about an overflow seat or full refund.
                  </ParchmentAlert>
                )}
              </div>
            )}
          </>
        )}
      </ParchmentDialog>

      {/* Non-Blocking Separate-Workshop Self-Overlap Warning Modal (Burnt-Parchment) */}
      <ParchmentDialog
        open={Boolean(overlapPairs && overlapPairs.length > 0)}
        onOpenChange={(next) => {
          if (!next) {
            setOverlapPairs(null);
            setOverlapConfirmChecked(false);
            setOverlapErrorMsg(null);
            setOverlapPaused(false);
          }
        }}
        title="Schedule Time Conflict"
        description="You are already registered for another workshop running at the same time."
        sheetKey="ws-overlap-pass"
        seed={202793}
        size="md"
        closeDisabled={isMutating}
        footer={
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setOverlapPairs(null);
                setOverlapConfirmChecked(false);
                setOverlapErrorMsg(null);
                setOverlapPaused(false);
              }}
              className="min-h-[44px] px-4 py-2 rounded-none border border-[#4C2325] bg-[#4C2325]/[0.09] text-[#261012] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)] disabled:opacity-50"
            >
              Go Back &amp; Edit
            </button>
            <button
              type="button"
              disabled={!overlapConfirmChecked || loading}
              onClick={() => void startPaymentSession(true)}
              className="min-h-[44px] px-5 py-2 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer hover:bg-[#7D1708] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Confirm &amp; Proceed
            </button>
          </div>
        }
      >
        <div className="space-y-3.5">
          {overlapErrorMsg &&
            (overlapPaused ? (
              renderPausedBanner(overlapErrorMsg, () => void startPaymentSession(true))
            ) : (
              <ParchmentAlert tone="danger">{overlapErrorMsg}</ParchmentAlert>
            ))}

          <p className="font-body text-sm text-[#261012] leading-relaxed">
            The session below overlaps with a workshop you already hold a registration for. Proceed
            only if you still want to register yourself for both.
          </p>

          <ul className="space-y-2.5">
            {overlapPairs?.map((pair) => (
              <li
                key={`${pair.workshop_a_id}-${pair.workshop_b_id}`}
                className="p-3.5 border border-[#8A3B12]/70 bg-[#9C5214]/[0.10] text-sm font-body space-y-1 min-w-0"
              >
                <p className="font-bold text-[#261012] leading-snug break-words">
                  {pair.workshop_a_title}{' '}
                  <span className="text-[#7D1708] px-1" aria-hidden="true">
                    ↔
                  </span>{' '}
                  {pair.workshop_b_title}
                </p>
                <p className="font-body text-xs sm:text-sm text-[#5A2C26] tabular-nums">
                  {formatWorkshopDate(pair.date)} ·{' '}
                  <span className="whitespace-nowrap">
                    {formatTime12h(pair.start_a)}–{formatTime12h(pair.end_a)}
                  </span>{' '}
                  overlaps{' '}
                  <span className="whitespace-nowrap">
                    {formatTime12h(pair.start_b)}–{formatTime12h(pair.end_b)}
                  </span>
                </p>
              </li>
            ))}
          </ul>

          <label className="flex items-start gap-3 p-3 border border-[#4C2325]/55 bg-[#4C2325]/[0.06] cursor-pointer text-sm font-body min-h-[44px]">
            <input
              id="overlap-acknowledge"
              name="overlap_acknowledged"
              type="checkbox"
              checked={overlapConfirmChecked}
              onChange={(e) => setOverlapConfirmChecked(e.target.checked)}
              className="mt-[3px] h-4 w-4 shrink-0 accent-[var(--color-primary)] cursor-pointer"
            />
            <span className="text-[#261012] leading-relaxed">
              I understand these workshops run at the same time and still want to register myself
              for both.
            </span>
          </label>
        </div>
      </ParchmentDialog>
    </>
  );
};
