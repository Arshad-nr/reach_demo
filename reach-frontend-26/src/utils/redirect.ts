const PENDING_SELECTION_KEY = 'reach_pending_workshop_selection';
const INTENT_KEY_PREFIX = 'reach_ws_intent_';

const AUTH_LOOP_PREFIXES = ['/login', '/register', '/forgot-password'];
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;

/**
 * Strict open-redirect guard: only allow relative internal paths starting
 * with a single slash (rejecting protocol-relative "//", backslashes,
 * control characters / whitespace bypasses, percent-encoded slashes,
 * cross-origin resolutions, and auth self-redirect loops).
 */
export function sanitizeRedirectPath(
  raw: string | null | undefined,
  fallback = '/workshops',
): string {
  if (!raw || CONTROL_CHAR_REGEX.test(raw)) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }

  let decoded = trimmed;
  for (let i = 0; i < 6; i += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return fallback;
    }
    if (
      CONTROL_CHAR_REGEX.test(decoded) ||
      !decoded.startsWith('/') ||
      decoded.startsWith('//') ||
      decoded.includes('\\')
    ) {
      return fallback;
    }
  }

  if (!/^\/(?!\/)/.test(decoded)) return fallback;

  const baseOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://reach.local';
  try {
    const resolved = new URL(trimmed, baseOrigin);
    const decodedResolved = new URL(decoded, baseOrigin);
    if (resolved.origin !== baseOrigin || decodedResolved.origin !== baseOrigin) return fallback;
    const pathsToCheck = [
      resolved.pathname.toLowerCase(),
      decodedResolved.pathname.toLowerCase(),
    ];
    if (
      pathsToCheck.some((p) =>
        AUTH_LOOP_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`)),
      )
    ) {
      return fallback;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}

export function buildLoginRedirectUrl(targetPath: string, reason?: string): string {
  const safeTarget = sanitizeRedirectPath(targetPath, '/workshops');
  const params = new URLSearchParams({ redirect: safeTarget });
  if (reason) params.set('reason', reason);
  return `/login?${params.toString()}`;
}

export interface PendingWorkshopSelection {
  workshopIds: number[];
  attendeeCount?: number;
  source?: 'catalog' | 'detail' | 'combo';
  savedAt: number;
}

export function savePendingWorkshopSelection(selection: PendingWorkshopSelection): void {
  try {
    sessionStorage.setItem(PENDING_SELECTION_KEY, JSON.stringify(selection));
  } catch {
    // Ignore storage quota/privacy failures
  }
}

export function loadPendingWorkshopSelection(): PendingWorkshopSelection | null {
  try {
    const raw = sessionStorage.getItem(PENDING_SELECTION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingWorkshopSelection;
    if (!parsed || !Array.isArray(parsed.workshopIds)) return null;
    // Expire pending selection after 30 minutes
    if (Date.now() - parsed.savedAt > 30 * 60 * 1000) {
      sessionStorage.removeItem(PENDING_SELECTION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingWorkshopSelection(): void {
  try {
    sessionStorage.removeItem(PENDING_SELECTION_KEY);
  } catch {
    // Ignore
  }
}

export function getIntentStorageKey(userId: string | number): string {
  return `${INTENT_KEY_PREFIX}${String(userId)}`;
}

export function saveActiveIntentId(userId: string | number, intentId: string): void {
  try {
    localStorage.setItem(getIntentStorageKey(userId), intentId);
  } catch {
    // Ignore
  }
}

export function loadActiveIntentId(userId: string | number): string | null {
  try {
    return localStorage.getItem(getIntentStorageKey(userId));
  } catch {
    return null;
  }
}

export function clearActiveIntentId(userId: string | number): void {
  try {
    localStorage.removeItem(getIntentStorageKey(userId));
  } catch {
    // Ignore
  }
}

/**
 * Remove all user-scoped workshop intent drafts from localStorage on logout
 * so shared laptops never leak checkout state across accounts.
 */
export function clearAllWorkshopDrafts(): void {
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(INTENT_KEY_PREFIX)) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      localStorage.removeItem(key);
    }
    sessionStorage.removeItem(PENDING_SELECTION_KEY);
  } catch {
    // Ignore
  }
}
