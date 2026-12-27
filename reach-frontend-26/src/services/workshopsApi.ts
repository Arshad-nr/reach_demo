import axios from 'axios';
import { env } from '../config/env';

const apiClient = axios.create({
  baseURL: env.apiUrl,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

export interface WorkshopSyllabusItem {
  title: string;
  duration?: string;
  topics: string[];
}

export interface WorkshopSpeakerInfo {
  name: string;
  role: string;
  organization: string;
  bio?: string;
  photo_url?: string;
  linkedin_url?: string;
}

export interface WorkshopCoordinatorInfo {
  name: string;
  phone: string;
  whatsapp?: string;
  role?: string;
}

export interface MyRegistrationSummary {
  order_id: string;
  pass_code: string;
  status: 'PENDING' | 'APPROVED';
  is_self: boolean;
  count: number;
}

export interface PublicWorkshop {
  id: number;
  slug: string;
  title: string;
  subtitle: string | null;
  description: string;
  format: 'HANDS_ON' | 'DEMO';
  difficulty: string;
  banner_url: string | null;
  perks_json: string[];
  syllabus_json: WorkshopSyllabusItem[];
  prerequisites_json: string[];
  speaker_json: WorkshopSpeakerInfo | null;
  policies_json: string[];
  coordinators_json: WorkshopCoordinatorInfo[];
  date: string;
  start_time: string;
  end_time: string;
  venue: string;
  fee_paise: number;
  capacity: number;
  status: 'DRAFT' | 'OPEN' | 'CLOSED';
  occupied_seats: number;
  available_seats: number;
  is_sold_out: boolean;
  my_registration: MyRegistrationSummary | null;
}

export interface DiscountRule {
  id: number;
  name: string;
  rule_type: 'COMBO_WORKSHOPS' | 'GROUP_SEATS';
  min_qty: number;
  applicable_workshop_ids: number[];
  discount_paise: number | null;
  fixed_bundle_price_paise: number | null;
  is_active: boolean;
}

export interface WorkshopOverlapPair {
  workshop_a_id: number;
  workshop_a_title: string;
  workshop_b_id: number;
  workshop_b_title: string;
  date: string;
  start_a: string;
  end_a: string;
  start_b: string;
  end_b: string;
}

export interface AttendeeDraft {
  workshop_id: number;
  attendee_name: string;
  attendee_email: string;
  attendee_phone: string;
  college: string;
  is_self?: boolean;
}

export interface PaymentIntentPricing {
  subtotal_paise: number;
  discount_paise: number;
  total_paise: number;
  applied_rule: {
    id: number;
    name: string;
    rule_type: 'COMBO_WORKSHOPS' | 'GROUP_SEATS';
    discount_paise: number;
  } | null;
}

export interface PaymentIntentResponse {
  intent_id: string;
  upi_code: string;
  qr_image_url: string;
  upi_id: string;
  owner_label: string;
  expected_amount_paise: number;
  pricing?: PaymentIntentPricing;
  remaining_seconds: number;
  server_now: string;
  expires_at: string;
  overlap_acknowledged?: boolean;
}

export interface PaymentIntentStateResponse {
  intent_id: string;
  state: 'HOLD' | 'SUBMITTED' | 'SWITCHED' | 'EXPIRED' | 'CANCELLED' | 'QR_DISABLED';
  upi_code: string | null;
  upi_id: string | null;
  qr_image_url: string | null;
  owner_label: string | null;
  expected_amount_paise: number;
  order_draft: {
    workshop_ids: number[];
    attendees: AttendeeDraft[];
    overlap_acknowledged: boolean;
    applied_discount_rule_id: number | null;
    subtotal_paise: number;
    discount_paise: number;
  };
  remaining_seconds: number;
  server_now: string;
  expires_at: string;
  qr_disabled: boolean;
  grace_expired?: boolean;
  existing_order: { pass_code: string; status: string } | null;
}

export interface SubmitOrderPayload {
  intent_id: string;
  idempotency_key: string;
  buyer_name: string;
  buyer_email: string;
  buyer_phone: string;
  sender_upi_id: string;
  utr_number: string;
}

export interface SubmittedOrderResult {
  replayed: boolean;
  order: {
    id: string;
    pass_code: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    amount_paise: number;
    utr_number: string;
    assigned_upi_code: string;
    over_capacity_flag: boolean;
    overlap_acknowledged: boolean;
    created_at: string;
  };
}

export interface UserWorkshopOrder {
  id: string;
  pass_code: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  amount_paise: number;
  utr_number: string;
  sender_upi_id: string;
  overlap_acknowledged: boolean;
  over_capacity_flag: boolean;
  rejection_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
  attendees: Array<{
    id: string;
    workshop_id: number;
    attendee_name: string;
    attendee_email: string;
    attendee_phone: string;
    college: string;
    checked_in_at: string | null;
    workshop_title: string;
    workshop_slug: string;
    workshop_date: string;
    start_time: string;
    end_time: string;
    venue: string;
  }>;
}

export interface AdminWorkshopCatalogItem {
  id: number;
  slug: string;
  title: string;
  date: string;
  start_time: string;
  end_time: string;
  venue: string;
  status: 'DRAFT' | 'OPEN' | 'CLOSED';
  capacity: number;
}

export interface AdminWorkshopOrder {
  id: string;
  pass_code: string;
  user_id: number;
  buyer_name: string;
  buyer_email: string;
  buyer_phone: string;
  sender_upi_id: string;
  assigned_upi_code: string;
  upi_owner_name: string;
  upi_status: 'ACTIVE' | 'PAUSED' | 'EXHAUSTED' | 'ARCHIVED' | 'EMERGENCY_DISABLED';
  utr_number: string;
  amount_paise: number;
  overlap_acknowledged: boolean;
  over_capacity_flag: boolean;
  channel: 'ONLINE' | 'ONSITE';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  match_source: 'MANUAL' | 'CSV_AUTO' | null;
  rejection_reason: string | null;
  reviewed_by: number | null;
  reviewed_at: string | null;
  created_at: string;
  attendees: Array<{
    id: string;
    order_id: string;
    workshop_id: number;
    attendee_name: string;
    attendee_email: string;
    attendee_phone: string;
    college: string;
    checked_in_at: string | null;
    workshop_title: string;
  }>;
}

export interface AdminUpiAccount {
  id: number;
  upi_code: string;
  owner_name: string;
  owner_admin_id: number | null;
  owner_admin_email: string | null;
  upi_id: string;
  qr_image_url: string;
  channel: 'ONLINE' | 'ONSITE' | 'BOTH';
  daily_txn_cap: number;
  daily_amount_cap_paise: number;
  status: 'ACTIVE' | 'PAUSED' | 'EXHAUSTED' | 'ARCHIVED' | 'EMERGENCY_DISABLED';
  approved_24h: number;
  pending_24h: number;
  active_holds: number;
  txn_load_24h: number;
  amount_load_24h_paise: number;
  linked_orders_count: number;
  created_at: string;
  updated_at: string;
}

export interface CsvReconcileResult {
  mode: 'preview' | 'commit';
  upi_code: string;
  parsed_rows: number;
  skipped_rows: number;
  approved_count: number;
  matched: Array<{
    order_id: string;
    pass_code: string;
    utr_number: string;
    amount_paise: number;
    buyer_name: string;
    row_number: number;
  }>;
  amount_mismatch: Array<{
    order_id: string;
    pass_code: string;
    utr_number: string;
    expected_paise: number;
    csv_amount_paise: number;
    row_number: number;
  }>;
  already_approved: Array<{
    order_id: string;
    pass_code: string;
    utr_number: string;
    row_number: number;
  }>;
  unmatched_csv_rows: Array<{
    row_number: number;
    utr_number: string;
    amount_paise: number;
  }>;
}

export interface EmergencyRemoveResult {
  action: 'DELETED' | 'EMERGENCY_DISABLED';
  upi_code: string;
  linked_orders: number;
  affected_active_holds: number;
}

export interface ManagedWorkshop {
  id: number;
  slug: string;
  title: string;
  subtitle: string | null;
  description: string;
  format: 'HANDS_ON' | 'DEMO';
  difficulty: string;
  banner_url: string | null;
  perks_json: string[];
  syllabus_json: WorkshopSyllabusItem[];
  prerequisites_json: string[];
  speaker_json: WorkshopSpeakerInfo | null;
  policies_json: string[];
  coordinators_json: WorkshopCoordinatorInfo[];
  date: string;
  start_time: string;
  end_time: string;
  venue: string;
  fee_paise: number;
  capacity: number;
  status: 'DRAFT' | 'OPEN' | 'CLOSED';
  committed_seats: number;
  active_hold_seats: number;
  occupied_seats: number;
  linked_attendee_rows: number;
  created_at?: string;
  updated_at?: string;
}

export interface WorkshopWritePayload {
  slug: string;
  title: string;
  subtitle?: string | null;
  description: string;
  format: 'HANDS_ON' | 'DEMO';
  difficulty: string;
  banner_url?: string | null;
  perks_json: string[];
  syllabus_json: WorkshopSyllabusItem[];
  prerequisites_json: string[];
  speaker_json?: WorkshopSpeakerInfo | null;
  policies_json: string[];
  coordinators_json: WorkshopCoordinatorInfo[];
  date: string;
  start_time: string;
  end_time: string;
  venue: string;
  fee_paise: number;
  capacity: number;
  status: 'DRAFT' | 'OPEN' | 'CLOSED';
}

export class WorkshopApiError extends Error {
  status?: number;
  code?: string;
  overlaps?: WorkshopOverlapPair[];
  payload?: Record<string, unknown>;

  constructor(
    message: string,
    status?: number,
    code?: string,
    payload?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'WorkshopApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
    if (payload && Array.isArray(payload.overlaps)) {
      this.overlaps = payload.overlaps as WorkshopOverlapPair[];
    }
  }
}

function toWorkshopError(err: unknown, fallback: string): WorkshopApiError {
  if (err instanceof WorkshopApiError) return err;
  if (axios.isAxiosError(err)) {
    const data = (err.response?.data ?? {}) as Record<string, unknown>;
    const message =
      typeof data.message === 'string' && data.message.trim()
        ? data.message
        : err.response?.status
          ? `${fallback} (HTTP ${err.response.status})`
          : fallback;
    const code = typeof data.code === 'string' ? data.code : undefined;
    return new WorkshopApiError(message, err.response?.status, code, data);
  }
  if (err instanceof Error) {
    return new WorkshopApiError(err.message);
  }
  return new WorkshopApiError(fallback);
}

// ── Hoisted Singleton Formatters (avoids Intl construction per render/row!) ──

const INR_CURRENCY_INT = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});
const INR_CURRENCY_DEC = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const WORKSHOP_DATE_FMT = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});
const WORKSHOP_SHORT_DATE_FMT = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: '2-digit',
  month: 'short',
});

export function formatPaiseToInr(paise: number): string {
  const safePaise = Number.isFinite(paise) ? paise : 0;
  const rupees = safePaise / 100;
  const hasDecimals = safePaise % 100 !== 0;
  return (hasDecimals ? INR_CURRENCY_DEC : INR_CURRENCY_INT).format(rupees);
}

export function formatWorkshopDate(dateStr: string): string {
  const parsed = new Date(`${String(dateStr).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return WORKSHOP_DATE_FMT.format(parsed);
}

export function formatWorkshopShortDate(dateStr: string): string {
  const parsed = new Date(`${String(dateStr).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return WORKSHOP_SHORT_DATE_FMT.format(parsed);
}

export function formatTime12h(timeStr: string): string {
  const [hRaw, mRaw] = String(timeStr || '00:00').split(':');
  const h = Number.parseInt(hRaw || '0', 10);
  const m = Number.parseInt(mRaw || '0', 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return timeStr;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function isAbortError(err: unknown): boolean {
  return axios.isCancel(err) || (err instanceof Error && err.name === 'CanceledError');
}

// ── Persistent SWR Cache (60s fresh, 10m stale-while-revalidate + detail seed + prefetch) ──

const SWR_TTL_MS = 60_000;
const SWR_STALE_MS = 10 * 60_000;
const SESSION_CATALOG_PREFIX = 'reach_ws_catalog_v1:';
type CatalogPayload = {
  workshops: PublicWorkshop[];
  discount_rules: DiscountRule[];
  server_now: string;
};
type DetailPayload = {
  workshop: PublicWorkshop;
  discount_rules: DiscountRule[];
  server_now: string;
};

let catalogCache: { data: CatalogPayload; fetchedAt: number; key: string } | null = null;
let catalogInFlight: { key: string; promise: Promise<CatalogPayload> } | null = null;
const detailCache = new Map<string, { data: DetailPayload; fetchedAt: number; key: string }>();
const detailInFlight = new Map<string, Promise<DetailPayload>>();
let myOrdersCache: { data: UserWorkshopOrder[]; fetchedAt: number; key: string } | null = null;
let myOrdersInFlight: { key: string; promise: Promise<UserWorkshopOrder[]> } | null = null;

function getCacheScopeKey(): string {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('user_data')
      ? `auth:${localStorage.getItem('user_data')!.slice(0, 80)}`
      : 'guest';
  } catch {
    return 'guest';
  }
}

function hydrateCatalogFromSession(key: string): { data: CatalogPayload; fetchedAt: number; key: string } | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(`${SESSION_CATALOG_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data?: CatalogPayload; fetchedAt?: number };
    if (!parsed?.data || !Array.isArray(parsed.data.workshops) || typeof parsed.fetchedAt !== 'number') {
      return null;
    }
    if (Date.now() - parsed.fetchedAt > SWR_STALE_MS) {
      sessionStorage.removeItem(`${SESSION_CATALOG_PREFIX}${key}`);
      return null;
    }
    return { data: parsed.data, fetchedAt: parsed.fetchedAt, key };
  } catch {
    return null;
  }
}

function persistCatalogToSession(key: string, entry: { data: CatalogPayload; fetchedAt: number }): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(`${SESSION_CATALOG_PREFIX}${key}`, JSON.stringify(entry));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function seedDetailCacheFromCatalog(key: string, data: CatalogPayload, fetchedAt: number): void {
  for (const ws of data.workshops) {
    if (!ws?.slug) continue;
    const cacheKey = `${key}|${ws.slug}`;
    const existing = detailCache.get(cacheKey);
    if (!existing || existing.fetchedAt <= fetchedAt) {
      detailCache.set(cacheKey, {
        data: {
          workshop: ws,
          discount_rules: data.discount_rules,
          server_now: data.server_now,
        },
        fetchedAt,
        key,
      });
    }
  }
}

export function getCachedWorkshops(opts?: { allowStale?: boolean }): CatalogPayload | null {
  const key = getCacheScopeKey();
  if (!catalogCache || catalogCache.key !== key) {
    const restored = hydrateCatalogFromSession(key);
    if (restored) {
      catalogCache = restored;
      seedDetailCacheFromCatalog(key, restored.data, restored.fetchedAt);
    }
  }
  if (!catalogCache || catalogCache.key !== key) return null;
  const maxAge = opts?.allowStale ? SWR_STALE_MS : SWR_TTL_MS;
  if (Date.now() - catalogCache.fetchedAt > maxAge) return null;
  return catalogCache.data;
}

export function getCachedWorkshopBySlug(
  slug: string,
  opts?: { allowStale?: boolean },
): DetailPayload | null {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!cleanSlug) return null;
  const key = getCacheScopeKey();
  const maxAge = opts?.allowStale ? SWR_STALE_MS : SWR_TTL_MS;

  const direct = detailCache.get(`${key}|${cleanSlug}`);
  if (direct && direct.key === key && Date.now() - direct.fetchedAt <= maxAge) {
    return direct.data;
  }

  // Fall back seamlessly to cached catalog (RAM or sessionStorage) -> instant 0ms navigation!
  const catalog = getCachedWorkshops({ allowStale: opts?.allowStale });
  if (catalog) {
    const found = catalog.workshops.find((w) => w.slug.toLowerCase() === cleanSlug);
    if (found) {
      return {
        workshop: found,
        discount_rules: catalog.discount_rules,
        server_now: catalog.server_now,
      };
    }
  }
  return null;
}

export function getCachedMyWorkshopOrders(): UserWorkshopOrder[] | null {
  if (!myOrdersCache) return null;
  if (myOrdersCache.key !== getCacheScopeKey()) return null;
  if (Date.now() - myOrdersCache.fetchedAt > SWR_TTL_MS) return null;
  return myOrdersCache.data;
}

export function invalidateWorkshopsCache(): void {
  catalogCache = null;
  detailCache.clear();
  myOrdersCache = null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const keysToDelete: string[] = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(SESSION_CATALOG_PREFIX)) keysToDelete.push(k);
      }
      for (const k of keysToDelete) sessionStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

export function prefetchWorkshopBySlug(slug: string): void {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!cleanSlug) return;
  if (getCachedWorkshopBySlug(cleanSlug)) return; // Already fresh
  void fetchWorkshopBySlug(cleanSlug).catch(() => {
    // Best-effort prefetch
  });
}

// ── Public Endpoints ─────────────────────────────────────────

// Wraps a shared in-flight promise so one caller's AbortSignal cancels only that caller,
// not the shared network request reused by sibling components (e.g. StrictMode double-mount).
function withAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function fetchWorkshops(
  signal?: AbortSignal,
  opts?: { bypassCache?: boolean },
): Promise<CatalogPayload> {
  const key = getCacheScopeKey();
  if (!opts?.bypassCache) {
    const cached = getCachedWorkshops();
    if (cached) return cached;
    if (catalogInFlight && catalogInFlight.key === key) {
      return withAbortSignal(catalogInFlight.promise, signal);
    }
  }
  const req = apiClient
    .get<{ success: boolean; data: CatalogPayload }>('/workshops')
    .then((res) => {
      const data = res.data.data;
      const now = Date.now();
      catalogCache = { data, fetchedAt: now, key };
      seedDetailCacheFromCatalog(key, data, now);
      persistCatalogToSession(key, { data, fetchedAt: now });
      return data;
    })
    .catch((err) => {
      if (isAbortError(err)) throw err;
      throw toWorkshopError(err, 'Failed to load workshops');
    })
    .finally(() => {
      if (catalogInFlight && catalogInFlight.promise === req) catalogInFlight = null;
    });
  catalogInFlight = { key, promise: req };
  return withAbortSignal(req, signal);
}

export async function fetchWorkshopBySlug(
  slug: string,
  signal?: AbortSignal,
  opts?: { bypassCache?: boolean },
): Promise<DetailPayload> {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  const key = getCacheScopeKey();
  const cacheKey = `${key}|${cleanSlug}`;

  if (!opts?.bypassCache) {
    const cached = getCachedWorkshopBySlug(cleanSlug);
    if (cached) return cached;
    const inflight = detailInFlight.get(cacheKey);
    if (inflight) return withAbortSignal(inflight, signal);
  }

  const req = apiClient
    .get<{ success: boolean; data: DetailPayload }>(
      `/workshops/${encodeURIComponent(cleanSlug)}`,
    )
    .then((res) => {
      const data = res.data.data;
      detailCache.set(cacheKey, { data, fetchedAt: Date.now(), key });
      return data;
    })
    .catch((err) => {
      if (isAbortError(err)) throw err;
      throw toWorkshopError(err, 'Failed to load workshop details');
    })
    .finally(() => {
      if (detailInFlight.get(cacheKey) === req) detailInFlight.delete(cacheKey);
    });
  detailInFlight.set(cacheKey, req);
  return withAbortSignal(req, signal);
}

// ── Authenticated Checkout Endpoints ─────────────────────────

export async function createPaymentIntentApi(payload: {
  workshop_ids: number[];
  attendees: AttendeeDraft[];
  overlap_acknowledged: boolean;
  channel?: 'ONLINE' | 'ONSITE';
}): Promise<PaymentIntentResponse> {
  try {
    const res = await apiClient.post<{ success: boolean; data: PaymentIntentResponse }>(
      '/workshops/payment-intents',
      payload,
    );
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to start payment session');
  }
}

export async function getPaymentIntentApi(
  intentId: string,
  signal?: AbortSignal,
): Promise<PaymentIntentStateResponse> {
  try {
    const res = await apiClient.get<{ success: boolean; data: PaymentIntentStateResponse }>(
      `/workshops/payment-intents/${encodeURIComponent(intentId)}`,
      { signal },
    );
    return res.data.data;
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw toWorkshopError(err, 'Failed to check payment session');
  }
}

export async function switchPaymentIntentQrApi(
  intentId: string,
): Promise<PaymentIntentResponse & { previous_intent_id: string }> {
  try {
    const res = await apiClient.post<{
      success: boolean;
      data: PaymentIntentResponse & { previous_intent_id: string };
    }>(`/workshops/payment-intents/${encodeURIComponent(intentId)}/switch-qr`);
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to switch backup QR');
  }
}

export async function submitWorkshopOrderApi(
  payload: SubmitOrderPayload,
): Promise<SubmittedOrderResult> {
  try {
    const res = await apiClient.post<{ success: boolean; data: SubmittedOrderResult }>(
      '/workshops/orders',
      payload,
    );
    invalidateWorkshopsCache();
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to submit order');
  }
}

export async function fetchMyWorkshopOrders(
  signal?: AbortSignal,
  opts?: { bypassCache?: boolean },
): Promise<UserWorkshopOrder[]> {
  const key = getCacheScopeKey();
  if (!opts?.bypassCache) {
    const cached = getCachedMyWorkshopOrders();
    if (cached) return cached;
    if (myOrdersInFlight && myOrdersInFlight.key === key) {
      return withAbortSignal(myOrdersInFlight.promise, signal);
    }
  }
  const req = apiClient
    .get<{ success: boolean; data: UserWorkshopOrder[] }>('/workshops/my-orders')
    .then((res) => {
      const data = res.data.data;
      myOrdersCache = { data, fetchedAt: Date.now(), key };
      return data;
    })
    .catch((err) => {
      if (isAbortError(err)) throw err;
      throw toWorkshopError(err, 'Failed to load your workshop orders');
    })
    .finally(() => {
      if (myOrdersInFlight && myOrdersInFlight.promise === req) myOrdersInFlight = null;
    });
  myOrdersInFlight = { key, promise: req };
  return withAbortSignal(req, signal);
}

// ── Admin Endpoints ──────────────────────────────────────────

export async function fetchAdminWorkshopCatalog(
  signal?: AbortSignal,
): Promise<AdminWorkshopCatalogItem[]> {
  try {
    const res = await apiClient.get<{ success: boolean; data: AdminWorkshopCatalogItem[] }>(
      '/admin/workshops/catalog',
      { signal },
    );
    return res.data.data;
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw toWorkshopError(err, 'Failed to load workshop catalog');
  }
}

export async function fetchAdminWorkshopOrders(
  params: {
    upi_code?: string;
    status?: string;
    workshop_id?: number;
    channel?: string;
    scope?: 'mine' | 'all';
    q?: string;
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<{
  orders: AdminWorkshopOrder[];
  total: number;
  scoped_to_owner: boolean;
  summary?: { pending_total: number; approved_total: number };
}> {
  try {
    const res = await apiClient.get<{
      success: boolean;
      data: {
        orders: AdminWorkshopOrder[];
        total: number;
        scoped_to_owner: boolean;
        summary?: { pending_total: number; approved_total: number };
      };
    }>('/admin/workshops/orders', { params, signal });
    return res.data.data;
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw toWorkshopError(err, 'Failed to load workshop orders');
  }
}

export async function updateAdminOrderStatusApi(
  orderId: string,
  payload: { status: 'APPROVED' | 'REJECTED'; rejection_reason?: string },
): Promise<AdminWorkshopOrder> {
  try {
    const res = await apiClient.patch<{ success: boolean; data: AdminWorkshopOrder }>(
      `/admin/workshops/orders/${encodeURIComponent(orderId)}/status`,
      payload,
    );
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to update order status');
  }
}

export async function reconcileCsvApi(payload: {
  upi_code: string;
  csv_text: string;
  mode: 'preview' | 'commit';
}): Promise<CsvReconcileResult> {
  try {
    const res = await apiClient.post<{ success: boolean; data: CsvReconcileResult }>(
      '/admin/workshops/orders/reconcile-csv',
      payload,
    );
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'CSV reconciliation failed');
  }
}

export async function fetchAdminUpiPool(signal?: AbortSignal): Promise<AdminUpiAccount[]> {
  try {
    const res = await apiClient.get<{ success: boolean; data: AdminUpiAccount[] }>(
      '/admin/workshops/upi-pool',
      { signal },
    );
    return res.data.data;
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw toWorkshopError(err, 'Failed to load UPI QR pool');
  }
}

export async function createAdminUpiAccountApi(payload: {
  upi_code: string;
  owner_name: string;
  owner_admin_id?: number | null;
  upi_id: string;
  qr_image_url: string;
  channel: 'ONLINE' | 'ONSITE' | 'BOTH';
  daily_txn_cap: number;
  daily_amount_cap_paise: number;
}): Promise<AdminUpiAccount> {
  try {
    const res = await apiClient.post<{ success: boolean; data: AdminUpiAccount }>(
      '/admin/workshops/upi-pool',
      payload,
    );
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to add QR account');
  }
}

export async function updateAdminUpiAccountApi(
  upiCode: string,
  payload: Partial<{
    owner_name: string;
    upi_id: string;
    qr_image_url: string;
    channel: 'ONLINE' | 'ONSITE' | 'BOTH';
    daily_txn_cap: number;
    daily_amount_cap_paise: number;
    status: 'ACTIVE' | 'PAUSED' | 'EXHAUSTED' | 'ARCHIVED' | 'EMERGENCY_DISABLED';
  }>,
): Promise<{ account: AdminUpiAccount; affected_active_holds: number }> {
  try {
    const res = await apiClient.patch<{
      success: boolean;
      data: { account: AdminUpiAccount; affected_active_holds: number };
    }>(`/admin/workshops/upi-pool/${encodeURIComponent(upiCode)}`, payload);
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to update QR account');
  }
}

export async function emergencyRemoveUpiAccountApi(
  upiCode: string,
): Promise<EmergencyRemoveResult> {
  try {
    const res = await apiClient.delete<{ success: boolean; data: EmergencyRemoveResult }>(
      `/admin/workshops/upi-pool/${encodeURIComponent(upiCode)}`,
    );
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to remove QR account');
  }
}

export async function fetchManagedWorkshops(
  signal?: AbortSignal,
): Promise<ManagedWorkshop[]> {
  try {
    const res = await apiClient.get<{ success: boolean; data: ManagedWorkshop[] }>(
      '/admin/workshops/manage',
      { signal },
    );
    return res.data.data;
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw toWorkshopError(err, 'Failed to load workshops for management');
  }
}

export async function createWorkshopApi(
  payload: WorkshopWritePayload,
): Promise<ManagedWorkshop> {
  try {
    const res = await apiClient.post<{ success: boolean; data: ManagedWorkshop }>(
      '/admin/workshops',
      payload,
    );
    invalidateWorkshopsCache();
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to create workshop');
  }
}

export async function updateWorkshopApi(
  workshopId: number,
  payload: Partial<WorkshopWritePayload>,
): Promise<ManagedWorkshop> {
  try {
    const res = await apiClient.patch<{ success: boolean; data: ManagedWorkshop }>(
      `/admin/workshops/${workshopId}`,
      payload,
    );
    invalidateWorkshopsCache();
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to update workshop');
  }
}

export async function deleteWorkshopApi(
  workshopId: number,
): Promise<{ deleted: boolean; id: number; slug: string }> {
  try {
    const res = await apiClient.delete<{
      success: boolean;
      data: { deleted: boolean; id: number; slug: string };
    }>(`/admin/workshops/${workshopId}`);
    invalidateWorkshopsCache();
    return res.data.data;
  } catch (err) {
    throw toWorkshopError(err, 'Failed to delete workshop');
  }
}
