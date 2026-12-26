import type { AttendeeDraft, PublicWorkshop } from '../../../services/workshopsApi';

export type AttendeeField =
  | 'workshop_id'
  | 'attendee_name'
  | 'attendee_email'
  | 'attendee_phone'
  | 'college';

export type AttendeeFieldErrors = Partial<Record<AttendeeField, string>>;

export type BuyerField = 'buyer_name' | 'buyer_phone' | 'buyer_email';
export type BuyerFieldErrors = Partial<Record<BuyerField, string>>;

export interface EditableAttendeeLike extends AttendeeDraft {
  localId: string;
}

export interface Step1ValidationResult {
  errorsByLocalId: Record<string, AttendeeFieldErrors>;
  duplicateLocalIds: Set<string>;
  duplicatePairsMessage: string | null;
  overCapacityMessages: string[];
  totalFieldErrors: number;
  firstInvalidElementId: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_RE = /^[\p{L}\p{M} .'-]+$/u;
const PHONE_CHARS_RE = /^[+]?[\d\s()-]{8,20}$/;
const VPA_RE = /^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62}[a-zA-Z0-9])?)*$/;

/** Strip spaces, hyphens, parentheses, and leading 0091/091/91/0 prefixes for Indian mobile numbers. */
export function normalizePhoneDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 14 && digits.startsWith('0091')) {
    return digits.slice(4);
  }
  if (digits.length === 13 && digits.startsWith('091')) {
    return digits.slice(3);
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

export function validatePersonName(raw: string, label = 'Full name'): string | undefined {
  const value = String(raw || '').trim();
  if (!value) return `${label} is required.`;
  if (value.length < 2) return `${label} must be at least 2 characters.`;
  if (!NAME_RE.test(value)) return `${label} contains invalid characters.`;
  return undefined;
}

export function validateEmail(raw: string): string | undefined {
  const value = String(raw || '').trim();
  if (!value) return 'Email address is required.';
  if (!EMAIL_RE.test(value)) return 'Enter a valid email address (e.g., student@college.edu).';
  return undefined;
}

export function validatePhone(raw: string): string | undefined {
  const value = String(raw || '').trim();
  if (!value) return 'Phone number is required.';
  if (!PHONE_CHARS_RE.test(value)) {
    return 'Enter a valid 10-digit mobile number (digits, spaces, +, -, () only).';
  }
  const normalized = normalizePhoneDigits(value);
  if (normalized.length < 8 || normalized.length > 15 || /^0+$/.test(normalized)) {
    return 'Enter a valid 10-digit mobile number.';
  }
  if (normalized.length === 10 && !/^[6-9]\d{9}$/.test(normalized)) {
    return 'Enter a valid 10-digit Indian mobile number.';
  }
  return undefined;
}

export function validateCollege(raw: string): string | undefined {
  const value = String(raw || '').trim();
  if (!value) return 'College name is required.';
  if (value.length < 2) return 'Enter your full college or institution name.';
  return undefined;
}

export function validateAttendeeField(
  field: AttendeeField,
  value: string | number,
): string | undefined {
  switch (field) {
    case 'workshop_id': {
      const id = Number(value);
      return Number.isInteger(id) && id > 0 ? undefined : 'Select a workshop.';
    }
    case 'attendee_name':
      return validatePersonName(String(value), 'Full name');
    case 'attendee_email':
      return validateEmail(String(value));
    case 'attendee_phone':
      return validatePhone(String(value));
    case 'college':
      return validateCollege(String(value));
    default:
      return undefined;
  }
}

export function validateBuyerField(field: BuyerField, value: string): string | undefined {
  switch (field) {
    case 'buyer_name':
      return validatePersonName(value, 'Buyer name');
    case 'buyer_email':
      return validateEmail(value);
    case 'buyer_phone':
      return validatePhone(value);
    default:
      return undefined;
  }
}

export function attendeeFieldDomId(field: AttendeeField, localId: string): string {
  const prefix: Record<AttendeeField, string> = {
    workshop_id: 'ws',
    attendee_name: 'name',
    attendee_email: 'email',
    attendee_phone: 'phone',
    college: 'college',
  };
  return `${prefix[field]}-${localId}`;
}

export function validateAllAttendees(
  attendees: EditableAttendeeLike[],
  workshopMap: Map<number, PublicWorkshop>,
): Step1ValidationResult {
  const errorsByLocalId: Record<string, AttendeeFieldErrors> = {};
  const duplicateLocalIds = new Set<string>();
  const duplicateWorkshops = new Set<string>();
  const seatCounts = new Map<number, number>();

  let totalFieldErrors = 0;
  let firstInvalidElementId: string | null = null;

  const fields: AttendeeField[] = [
    'workshop_id',
    'attendee_name',
    'attendee_email',
    'attendee_phone',
    'college',
  ];

  // Track email & phone per workshop to flag duplicate registrations in one checkout
  const seenEmailByWs = new Map<string, string>();
  const seenPhoneByWs = new Map<string, string>();

  for (const att of attendees) {
    const errs: AttendeeFieldErrors = {};
    for (const field of fields) {
      const msg = validateAttendeeField(field, att[field]);
      if (msg) {
        errs[field] = msg;
        totalFieldErrors += 1;
        if (!firstInvalidElementId) {
          firstInvalidElementId = attendeeFieldDomId(field, att.localId);
        }
      }
    }
    if (Object.keys(errs).length > 0) {
      errorsByLocalId[att.localId] = errs;
    }

    const wsId = Number(att.workshop_id);
    if (wsId > 0) {
      seatCounts.set(wsId, (seatCounts.get(wsId) ?? 0) + 1);
      const wsTitle = workshopMap.get(wsId)?.title || `Workshop #${wsId}`;

      const emailNorm = att.attendee_email.trim().toLowerCase();
      if (emailNorm && !errs.attendee_email) {
        const emailKey = `${wsId}|${emailNorm}`;
        const prevLocalId = seenEmailByWs.get(emailKey);
        if (prevLocalId) {
          duplicateLocalIds.add(prevLocalId);
          duplicateLocalIds.add(att.localId);
          duplicateWorkshops.add(wsTitle);
          if (!firstInvalidElementId) {
            firstInvalidElementId = attendeeFieldDomId('attendee_email', att.localId);
          }
        } else {
          seenEmailByWs.set(emailKey, att.localId);
        }
      }

      const phoneNorm = normalizePhoneDigits(att.attendee_phone);
      if (phoneNorm && !errs.attendee_phone) {
        const phoneKey = `${wsId}|${phoneNorm}`;
        const prevLocalId = seenPhoneByWs.get(phoneKey);
        if (prevLocalId) {
          duplicateLocalIds.add(prevLocalId);
          duplicateLocalIds.add(att.localId);
          duplicateWorkshops.add(wsTitle);
          if (!firstInvalidElementId) {
            firstInvalidElementId = attendeeFieldDomId('attendee_phone', att.localId);
          }
        } else {
          seenPhoneByWs.set(phoneKey, att.localId);
        }
      }
    }
  }

  const overCapacityMessages: string[] = [];
  for (const [wsId, count] of seatCounts.entries()) {
    const ws = workshopMap.get(wsId);
    if (ws && count > ws.available_seats) {
      overCapacityMessages.push(
        `${ws.title} only has ${ws.available_seats} seat${ws.available_seats === 1 ? '' : 's'} remaining, but ${count} ${count === 1 ? 'attendee is' : 'attendees are'} assigned.`,
      );
    }
  }

  const duplicatePairsMessage =
    duplicateLocalIds.size > 0
      ? `Duplicate attendee email or phone detected for ${Array.from(duplicateWorkshops).join(', ')}. Each seat in a workshop must belong to a unique attendee.`
      : null;

  return {
    errorsByLocalId,
    duplicateLocalIds,
    duplicatePairsMessage,
    overCapacityMessages,
    totalFieldErrors,
    firstInvalidElementId,
  };
}

export interface UtrValidationResult {
  cleaned: string;
  digitCount: number;
  isLikelyGpayId: boolean;
  error?: string;
}

export function validateUtrInput(raw: string): UtrValidationResult {
  const noSpaces = String(raw || '').replace(/\s+/g, '');
  const hasLetters = /[a-zA-Z]/.test(noSpaces);
  const hasInvalidPunct = /[^0-9a-zA-Z]/.test(noSpaces);
  const digitsOnly = noSpaces.replace(/\D/g, '');

  if (!noSpaces) {
    return {
      cleaned: '',
      digitCount: 0,
      isLikelyGpayId: false,
      error: 'Enter the 12-digit numeric UPI Transaction ID (UTR).',
    };
  }

  if (hasLetters) {
    return {
      cleaned: noSpaces,
      digitCount: digitsOnly.length,
      isLikelyGpayId: true,
      error:
        'That looks like a Google Pay Transaction ID. Please enter the 12-digit numeric UPI Transaction ID (UTR) shown below it.',
    };
  }

  if (hasInvalidPunct) {
    return {
      cleaned: digitsOnly,
      digitCount: digitsOnly.length,
      isLikelyGpayId: false,
      error: 'UTR must contain digits only (0–9).',
    };
  }

  if (digitsOnly.length < 12) {
    return {
      cleaned: digitsOnly,
      digitCount: digitsOnly.length,
      isLikelyGpayId: false,
      error: `Enter all 12 digits (${digitsOnly.length} / 12 digits entered).`,
    };
  }

  if (digitsOnly.length > 12) {
    return {
      cleaned: digitsOnly,
      digitCount: digitsOnly.length,
      isLikelyGpayId: false,
      error: `UTR must be exactly 12 digits (${digitsOnly.length} digits entered).`,
    };
  }

  return {
    cleaned: digitsOnly,
    digitCount: 12,
    isLikelyGpayId: false,
  };
}

export function validateVpa(raw: string): string | undefined {
  const value = String(raw || '').trim();
  if (!value) return 'UPI ID (VPA) is required.';
  if (!value.includes('@')) {
    return 'UPI ID must include "@" (e.g., yourname@okhdfcbank).';
  }
  if (value.length > 150 || !VPA_RE.test(value)) {
    return 'Enter a valid UPI ID handle (e.g., yourname@okhdfcbank).';
  }
  return undefined;
}

export interface AdminQrDraft {
  upi_code: string;
  owner_name: string;
  upi_id: string;
  qr_image_url: string;
  channel: 'ONLINE' | 'ONSITE' | 'BOTH';
  daily_txn_cap: string | number;
  daily_amount_cap_rupees: string | number;
}

export type AdminQrFieldErrors = Partial<Record<keyof AdminQrDraft, string>>;

export function isSafeQrImageUrl(raw: string): boolean {
  const value = String(raw || '').trim();
  if (!value) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return false;
  if (value.startsWith('/')) {
    if (value.startsWith('//')) return false;
    if (/%(?:00|2f|5c|252f|255c|2500)/i.test(value)) return false;
    if (/(^|\/)\.\.(\/|$)/.test(value)) return false;
    return true;
  }
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) return false;
    if (/%(?:00|2500|252f|255c)/i.test(value)) return false;
    if (/(?:^|\/|%2f)(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:\/|%2f|$)/i.test(parsed.pathname)) return false;
    if (parsed.protocol === 'https:') return true;
    const isProd = typeof import.meta !== 'undefined' && Boolean(import.meta.env?.PROD);
    return !isProd && parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function validateAdminQrDraft(
  draft: AdminQrDraft,
  existingCodes: string[],
  editingCode?: string | null,
): AdminQrFieldErrors {
  const errors: AdminQrFieldErrors = {};

  const code = draft.upi_code.trim();
  if (!editingCode) {
    if (!code) {
      errors.upi_code = 'Permanent UPI Code is required.';
    } else if (!/^[a-zA-Z0-9_-]{1,16}$/.test(code)) {
      errors.upi_code = 'Use 1–16 letters, numbers, "-" or "_".';
    } else if (existingCodes.some((c) => c.toLowerCase() === code.toLowerCase())) {
      errors.upi_code = `UPI Code "${code}" already exists in the pool.`;
    }
  }

  if (draft.owner_name.trim().length < 2) {
    errors.owner_name = 'Owner name must be at least 2 characters.';
  }

  const vpaError = validateVpa(draft.upi_id);
  if (vpaError) {
    errors.upi_id = vpaError;
  }

  if (!draft.qr_image_url.trim()) {
    errors.qr_image_url = 'QR image URL is required.';
  } else if (!isSafeQrImageUrl(draft.qr_image_url)) {
    const isProd = typeof import.meta !== 'undefined' && Boolean(import.meta.env?.PROD);
    errors.qr_image_url = isProd
      ? 'Enter a valid https:// or relative /path URL.'
      : 'Enter a valid https://, http://, or relative /path URL.';
  }

  const txnCap = Number(draft.daily_txn_cap);
  if (!Number.isInteger(txnCap) || txnCap < 1 || txnCap > 500) {
    errors.daily_txn_cap = 'Enter a whole number between 1 and 500.';
  }

  const amtRaw = String(draft.daily_amount_cap_rupees ?? '').trim();
  const amtCap = Number(amtRaw);
  if (
    !amtRaw ||
    !/^\d+(?:\.\d{1,2})?$/.test(amtRaw) ||
    !Number.isFinite(amtCap) ||
    amtCap < 100 ||
    amtCap > 5_000_000
  ) {
    errors.daily_amount_cap_rupees = 'Enter an amount between ₹100 and ₹50,00,000 (max 2 decimals).';
  }

  return errors;
}

export function formatUtrDisplay(utr: string): string {
  const clean = String(utr || '').replace(/\D/g, '');
  if (clean.length === 12) {
    return `${clean.slice(0, 4)} ${clean.slice(4, 8)} ${clean.slice(8, 12)}`;
  }
  return utr;
}

export function formatOrderStatusLabel(status: 'PENDING' | 'APPROVED' | 'REJECTED'): string {
  switch (status) {
    case 'APPROVED':
      return 'Approved — Seat Confirmed';
    case 'REJECTED':
      return 'Rejected';
    default:
      return 'Pending Coordinator Verification';
  }
}

export function mapPublicWorkshopError(err: {
  status?: number;
  code?: string;
  message?: string;
}): string {
  if (!err.status) {
    return 'Unable to reach the server right now. Check your connection and try again.';
  }
  return mapCheckoutServerError(err);
}

export function mapCheckoutServerError(err: {
  status?: number;
  code?: string;
  message?: string;
}): string {
  if (err.code === 'DUPLICATE_UTR' || (err.status === 409 && /utr/i.test(err.message || ''))) {
    return 'This 12-digit UTR has already been submitted for another registration. Double-check the number or contact a coordinator.';
  }

  if (
    err.code === 'NO_ACTIVE_QR_AVAILABLE' ||
    err.code === 'NO_BACKUP_QR_AVAILABLE' ||
    err.status === 503
  ) {
    return 'Payments temporarily paused due to high demand — please retry shortly or contact a coordinator.';
  }

  if (err.code === 'GRACE_WINDOW_EXPIRED') {
    return 'This payment hold expired more than 24 hours ago. Contact a student coordinator if you already completed your transfer.';
  }

  if (err.code === 'INSUFFICIENT_SEATS') {
    return 'Not enough seats remain for one of your selected workshops. Adjust attendee seats and try again.';
  }

  if (!err.status) {
    return 'Network interrupted — your 12-digit UTR and Sender UPI ID are preserved below. Tap Submit Payment Proof to retry safely without double-submitting.';
  }

  if (err.status === 401) {
    return 'Your session expired while switching apps. Sign in again to return without losing your reserved QR hold.';
  }

  if (err.status === 429) {
    const secMatch = String(err.message || '').match(/(\d+)\s*(?:s|sec|second)/i);
    if (secMatch) {
      return `Too many attempts right now. Please wait ${secMatch[1]} seconds before trying again.`;
    }
    return 'Too many attempts right now. Please wait a minute before trying again.';
  }

  const rawMsg = String(err.message || '').trim();
  // Never surface raw stack traces, SQL queries, relation/constraint names, PG codes, or internal errors
  if (
    !rawMsg ||
    /failed query:|postgres|pg_|drizzle|syntax error|relation "|duplicate key value|violates .* constraint|\bconstraint\s+"|\b23\d{3}\b|econnrefused|typeerror:|\b(?:select\s+.+?\s+from|insert\s+into|update\s+[\w."]+\s+set|delete\s+from|(?:drop|alter)\s+table)\b|at\s+\w+\s*\(/i.test(
      rawMsg,
    )
  ) {
    return 'Something went wrong while processing your request. Please retry in a moment or contact a coordinator.';
  }
  return rawMsg;
}

export function focusElementById(id: string | null): void {
  if (!id || typeof document === 'undefined') return;
  window.requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (typeof (el as HTMLElement).focus === 'function') {
        (el as HTMLElement).focus({ preventScroll: true });
      }
    }
  });
}
