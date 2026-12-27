import React, {
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  MapPin,
  Search,
  SlidersHorizontal,
  Ticket,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { Modal } from '../../components/ui/Modal';
import { WorkshopCatalogCard } from '../components/workshops/WorkshopCatalogCard';
import { WorkshopParchmentShell } from '../components/workshops/WorkshopParchmentShell';

const ORDER_DT_FMT = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const WorkshopCheckoutModal = lazy(() =>
  import('../components/workshops/WorkshopCheckoutModal').then((m) => ({
    default: m.WorkshopCheckoutModal,
  })),
);
import { CurrencyAmount } from '../components/workshops/CurrencyAmount';
import {
  formatOrderStatusLabel,
  formatUtrDisplay,
  mapPublicWorkshopError,
} from '../components/workshops/workshopValidation';
import {
  WorkshopApiError,
  fetchMyWorkshopOrders,
  fetchWorkshops,
  formatTime12h,
  formatWorkshopDate,
  getCachedMyWorkshopOrders,
  getCachedWorkshops,
  invalidateWorkshopsCache,
  isAbortError,
  type DiscountRule,
  type PublicWorkshop,
  type UserWorkshopOrder,
} from '../../services/workshopsApi';
import {
  buildLoginRedirectUrl,
  loadActiveIntentId,
} from '../../utils/redirect';

const SCROLL_STORAGE_KEY = 'reach_ws_catalog_scroll';
const PAGE_SIZE = 6;

type ViewMode = 'all' | 'mine';
type FormatFilter = 'ALL' | 'HANDS_ON' | 'DEMO';
type AvailabilityFilter = 'ALL' | 'AVAILABLE' | 'FILLING_FAST' | 'REGISTERED';
type SortOption = 'SCHEDULE' | 'PRICE_ASC' | 'PRICE_DESC' | 'SEATS_ASC';

const TOOLBAR_SELECT_CLS =
  'appearance-none min-h-[44px] w-full min-w-0 rounded-none border border-[var(--color-muted)]/55 bg-[var(--color-base)]/85 pl-3 pr-8 text-base lg:text-sm font-body text-[var(--color-light)] cursor-pointer focus:border-[var(--color-accent)] focus:outline-2 focus:outline-offset-0 focus:outline-[var(--color-accent)]';

const MODAL_SELECT_CLS =
  'appearance-none min-h-[44px] w-full min-w-0 rounded-none border border-[var(--color-muted)]/60 bg-[var(--color-base)] pl-3 pr-9 text-base font-body text-[var(--color-light)] cursor-pointer focus:border-[var(--color-accent)] focus:outline-2 focus:outline-offset-0 focus:outline-[var(--color-accent)]';

export const WorkshopsPage: React.FC = () => {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const [searchParams, setSearchParams] = useSearchParams();
  const returnTo = `${location.pathname}${location.search}`;

  const cachedCatalog = useMemo(() => getCachedWorkshops({ allowStale: true }), []);
  const [workshops, setWorkshops] = useState<PublicWorkshop[]>(() => cachedCatalog?.workshops ?? []);
  const [discountRules, setDiscountRules] = useState<DiscountRule[]>(
    () => cachedCatalog?.discount_rules ?? [],
  );
  const [loading, setLoading] = useState(() => !cachedCatalog);
  const [error, setError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    searchParams.get('view') === 'mine' ? 'mine' : 'all',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('ALL');
  const [availabilityFilter, setAvailabilityFilter] = useState<AvailabilityFilter>('ALL');
  const [sortOption, setSortOption] = useState<SortOption>('SCHEDULE');

  // Mobile / Tablet Filter Sheet
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [draftFormat, setDraftFormat] = useState<FormatFilter>('ALL');
  const [draftAvailability, setDraftAvailability] = useState<AvailabilityFilter>('ALL');
  const [draftSort, setDraftSort] = useState<SortOption>('SCHEDULE');

  // Checkout resume state (active single-workshop payment hold recovery)
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutMounted, setCheckoutMounted] = useState(false);
  const checkoutOpenerRef = useRef<HTMLElement | null>(null);
  const [resumeIntentId, setResumeIntentId] = useState<string | null>(null);
  const [savedActiveIntentId, setSavedActiveIntentId] = useState<string | null>(null);

  // My Registrations View
  const cachedOrders = useMemo(() => getCachedMyWorkshopOrders(), []);
  const [myOrders, setMyOrders] = useState<UserWorkshopOrder[]>(() => cachedOrders ?? []);
  const [myOrdersLoading, setMyOrdersLoading] = useState(false);
  const [myOrdersError, setMyOrdersError] = useState<string | null>(null);
  const [copiedPassCode, setCopiedPassCode] = useState<string | null>(null);
  const copyTimerRef = useRef<number>(0);
  const scrollRafRef = useRef<number>(0);
  const restoreRafRef = useRef<number>(0);

  const handleCopyPassCode = useCallback(async (passCode: string) => {
    try {
      await navigator.clipboard.writeText(passCode);
      setCopiedPassCode(passCode);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedPassCode(null), 1800);
    } catch {
      // Ignore clipboard failure in restricted contexts
    }
  }, []);

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (scrollRafRef.current) window.cancelAnimationFrame(scrollRafRef.current);
      if (restoreRafRef.current) window.cancelAnimationFrame(restoreRafRef.current);
    },
    [],
  );

  const catalogAbortRef = useRef<AbortController | null>(null);
  const myOrdersAbortRef = useRef<AbortController | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const authRef = useRef(auth);
  authRef.current = auth;

  const userDraftKey = auth.user?.user_id ?? auth.user?.id ?? auth.user?.csea_code ?? null;
  const isUserLoggedIn = Boolean(
    auth.isAuthenticated && auth.user && auth.user.admin_id == null && auth.user.adminId == null,
  );

  const currentPageRaw = Number.parseInt(searchParams.get('page') || '1', 10);
  const currentPage = Number.isFinite(currentPageRaw) && currentPageRaw >= 1 ? currentPageRaw : 1;

  const setPageInUrl = useCallback(
    (nextPage: number, opts?: { scroll?: boolean }) => {
      const hasPageParam = searchParams.has('page');
      if (nextPage <= 1 && !hasPageParam && !opts?.scroll) return;
      if (nextPage === currentPage && !opts?.scroll) return;
      if (nextPage !== currentPage || (nextPage <= 1 && hasPageParam)) {
        const next = new URLSearchParams(searchParams);
        if (nextPage <= 1) next.delete('page');
        else next.set('page', String(nextPage));
        setSearchParams(next, { replace: true });
      }
      if (opts?.scroll) {
        if (scrollRafRef.current) window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = window.requestAnimationFrame(() => {
          boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    },
    [searchParams, setSearchParams, currentPage],
  );

  const syncSavedIntent = useCallback(() => {
    if (!isUserLoggedIn || userDraftKey == null) {
      setSavedActiveIntentId(null);
      return;
    }
    setSavedActiveIntentId(loadActiveIntentId(userDraftKey));
  }, [isUserLoggedIn, userDraftKey]);

  const loadCatalog = useCallback(async (opts?: { silent?: boolean; bypassCache?: boolean }) => {
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;

    const hasAnyCache = Boolean(getCachedWorkshops({ allowStale: true }));
    if (!opts?.silent && !hasAnyCache) setLoading(true);
    setError(null);
    try {
      const data = await fetchWorkshops(controller.signal, { bypassCache: opts?.bypassCache });
      if (controller.signal.aborted) return;
      setWorkshops(data.workshops);
      setDiscountRules(data.discount_rules);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      if (!opts?.silent && !hasAnyCache) {
        const msg =
          err instanceof WorkshopApiError
            ? mapPublicWorkshopError(err)
            : err instanceof Error
              ? mapPublicWorkshopError({ status: 500, message: err.message })
              : 'Unable to load workshops right now. Please retry shortly.';
        setError(msg);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  const loadMyOrders = useCallback(
    async (opts?: { redirectOn401?: boolean; bypassCache?: boolean; silent?: boolean }) => {
      if (!isUserLoggedIn) {
        setMyOrders([]);
        setMyOrdersError(null);
        return;
      }
      const hasFreshCache = !opts?.bypassCache && Boolean(getCachedMyWorkshopOrders());
      myOrdersAbortRef.current?.abort();
      const controller = new AbortController();
      myOrdersAbortRef.current = controller;

      if (!opts?.silent && !hasFreshCache) setMyOrdersLoading(true);
      setMyOrdersError(null);
      try {
        const list = await fetchMyWorkshopOrders(controller.signal, {
          bypassCache: opts?.bypassCache,
        });
        if (controller.signal.aborted) return;
        setMyOrders(list);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (opts?.redirectOn401 && err instanceof WorkshopApiError && err.status === 401) {
          authRef.current.clearAuthState();
          navigate(buildLoginRedirectUrl('/workshops?view=mine', 'session_expired'), {
            replace: true,
          });
          return;
        }
        const msg =
          err instanceof WorkshopApiError
            ? mapPublicWorkshopError(err)
            : err instanceof Error
              ? mapPublicWorkshopError({ status: 500, message: err.message })
              : 'Unable to load your registrations right now.';
        setMyOrdersError(msg);
      } finally {
        if (!controller.signal.aborted) setMyOrdersLoading(false);
      }
    },
    [isUserLoggedIn, navigate],
  );

  // Split effects so catalog loads ONCE (no double-fetch or leaked abort!)
  useEffect(() => {
    const hasFresh = Boolean(getCachedWorkshops());
    if (hasFresh) return undefined;
    const hasStale = Boolean(getCachedWorkshops({ allowStale: true }));
    void loadCatalog({ silent: hasStale });
    return () => {
      catalogAbortRef.current?.abort();
    };
  }, [loadCatalog]);

  // Sync user-specific orders & active intent once auth initializes
  useEffect(() => {
    syncSavedIntent();
    if (!auth.isInitialized) return undefined;
    if (isUserLoggedIn) {
      const wantsMine = searchParams.get('view') === 'mine';
      void loadMyOrders({ redirectOn401: wantsMine, silent: !wantsMine });
    } else {
      setMyOrders([]);
    }
    return () => {
      myOrdersAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.isInitialized, isUserLoggedIn, syncSavedIntent, loadMyOrders]);

  // Keep viewMode strictly in sync with URL `?view=mine` on Back/Navbar navigation
  useEffect(() => {
    const wantsMine = searchParams.get('view') === 'mine';
    if (wantsMine && isUserLoggedIn) setViewMode('mine');
    else setViewMode('all');
  }, [searchParams, isUserLoggedIn]);

  // Restore scroll position ONLY on browser POP navigation, with instant scroll (no smooth fight)
  useEffect(() => {
    if (loading) return;
    try {
      const saved = sessionStorage.getItem(SCROLL_STORAGE_KEY);
      if (saved) {
        sessionStorage.removeItem(SCROLL_STORAGE_KEY);
        if (navigationType === 'POP') {
          const y = Number.parseInt(saved, 10);
          if (Number.isFinite(y) && y > 0) {
            if (restoreRafRef.current != null) window.cancelAnimationFrame(restoreRafRef.current);
            restoreRafRef.current = window.requestAnimationFrame(() =>
              window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior }),
            );
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, [loading, navigationType]);

  const handleViewChange = (next: ViewMode) => {
    setViewMode(next);
    const params = new URLSearchParams(searchParams);
    if (next === 'mine') {
      params.set('view', 'mine');
      params.delete('page');
      void loadMyOrders({ redirectOn401: true });
    } else {
      params.delete('view');
    }
    setSearchParams(params, { replace: true });
  };

  const openFilterSheet = () => {
    setDraftFormat(formatFilter);
    setDraftAvailability(availabilityFilter);
    setDraftSort(sortOption);
    setFilterSheetOpen(true);
  };

  const applyFilterSheet = () => {
    setFormatFilter(draftFormat);
    setAvailabilityFilter(draftAvailability);
    setSortOption(draftSort);
    setFilterSheetOpen(false);
    setPageInUrl(1);
  };

  const resetAllFilters = () => {
    setSearchQuery('');
    setFormatFilter('ALL');
    setAvailabilityFilter('ALL');
    setSortOption('SCHEDULE');
    setDraftFormat('ALL');
    setDraftAvailability('ALL');
    setDraftSort('SCHEDULE');
    setPageInUrl(1);
  };

  const activeFilterCount =
    (formatFilter !== 'ALL' ? 1 : 0) +
    (availabilityFilter !== 'ALL' ? 1 : 0) +
    (sortOption !== 'SCHEDULE' ? 1 : 0);

  const filteredWorkshops = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const list = workshops.filter((ws) => {
      if (formatFilter !== 'ALL' && ws.format !== formatFilter) return false;
      if (availabilityFilter === 'AVAILABLE' && ws.is_sold_out) return false;
      if (
        availabilityFilter === 'FILLING_FAST' &&
        (ws.is_sold_out ||
          ws.available_seats >= ws.capacity ||
          ws.available_seats > Math.max(5, Math.floor(ws.capacity * 0.2)))
      ) {
        return false;
      }
      if (availabilityFilter === 'REGISTERED' && !ws.my_registration) return false;
      if (q) {
        const hay = `${ws.title} ${ws.subtitle || ''} ${ws.difficulty} ${ws.venue}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortOption === 'PRICE_ASC') sorted.sort((a, b) => a.fee_paise - b.fee_paise);
    else if (sortOption === 'PRICE_DESC') sorted.sort((a, b) => b.fee_paise - a.fee_paise);
    else if (sortOption === 'SEATS_ASC') {
      sorted.sort((a, b) => {
        if (a.is_sold_out !== b.is_sold_out) return a.is_sold_out ? 1 : -1;
        return a.available_seats - b.available_seats;
      });
    } else {
      sorted.sort((a, b) =>
        `${a.date} ${a.start_time}`.localeCompare(`${b.date} ${b.start_time}`),
      );
    }
    return sorted;
  }, [workshops, deferredSearch, formatFilter, availabilityFilter, sortOption]);

  const totalPages = Math.max(1, Math.ceil(filteredWorkshops.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pageItems = filteredWorkshops.slice(startIdx, startIdx + PAGE_SIZE);
  const showFrom = filteredWorkshops.length === 0 ? 0 : startIdx + 1;
  const showTo = startIdx + pageItems.length;

  useEffect(() => {
    if (viewMode === 'all' && !loading && currentPage > totalPages) {
      setPageInUrl(totalPages);
    }
  }, [viewMode, loading, currentPage, totalPages, setPageInUrl]);

  // Product policy: ONLY single-workshop GROUP_SEATS bulk offers are shown
  const activeGroupRules = useMemo(
    () => discountRules.filter((r) => r.is_active && r.rule_type === 'GROUP_SEATS'),
    [discountRules],
  );
  const groupOfferHeadline = activeGroupRules[0] ?? null;

  const rememberScroll = useCallback(() => {
    try {
      sessionStorage.setItem(SCROLL_STORAGE_KEY, String(window.scrollY));
    } catch {
      // Ignore
    }
  }, []);

  const startingFeePaise = useMemo(() => {
    if (workshops.length === 0) return null;
    return Math.min(...workshops.map((w) => w.fee_paise));
  }, [workshops]);

  const showViewSwitcher = isUserLoggedIn && (myOrders.length > 0 || viewMode === 'mine');

  return (
    <div className="flex-1 pt-[4.75rem] md:pt-[5.5rem] pb-12 px-3 sm:px-5 md:px-6 lg:px-8 max-w-7xl w-full mx-auto font-body text-[var(--text-primary)] space-y-3.5 sm:space-y-4 overflow-x-clip min-w-0">
      {/* Razor-compact heading + mobile micro-stats + optional My Registrations switcher */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-3 min-w-0">
          <h1 className="font-display font-bold uppercase tracking-wide text-[var(--color-light)] text-xl sm:text-2xl leading-tight">
            {viewMode === 'mine' ? 'My Registrations' : 'Workshops'}
          </h1>
          <span className="hidden sm:inline-block h-[2px] w-8 bg-[var(--color-primary)] shrink-0" aria-hidden="true" />
          <span className="font-body text-xs uppercase tracking-wider text-[var(--color-muted)] tabular-nums truncate">
            {viewMode === 'mine'
              ? `${myOrders.length} ${myOrders.length === 1 ? 'Pass' : 'Passes'}`
              : loading && workshops.length === 0
                ? "REACH'27 Masterclasses"
                : startingFeePaise != null ? (
                  <>
                    {workshops.length} Masterclasses
                    <span className="sm:hidden">
                      {' · From '}
                      <CurrencyAmount paise={startingFeePaise} className="font-bold text-[var(--color-accent)]" />
                    </span>
                  </>
                ) : `${workshops.length} Masterclasses`}
          </span>
        </div>

        {showViewSwitcher && (
          <div
            role="tablist"
            aria-label="Workshop view switch"
            className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] p-1 gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'all'}
              onClick={() => handleViewChange('all')}
              className={`min-h-[44px] px-2 sm:px-3.5 rounded-none font-body text-xs font-bold uppercase tracking-normal min-[420px]:tracking-wider cursor-pointer whitespace-nowrap ${
                viewMode === 'all'
                  ? 'bg-[var(--color-primary)] text-[var(--color-light)]'
                  : 'text-[var(--color-muted)] hover:text-[var(--color-light)]'
              }`}
            >
              All Workshops
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'mine'}
              onClick={() => handleViewChange('mine')}
              className={`inline-flex items-center justify-center gap-1 min-h-[44px] px-2 sm:px-3.5 rounded-none font-body text-xs font-bold uppercase tracking-normal min-[420px]:tracking-wider cursor-pointer whitespace-nowrap tabular-nums ${
                viewMode === 'mine'
                  ? 'bg-[var(--color-primary)] text-[var(--color-light)]'
                  : 'text-[var(--color-muted)] hover:text-[var(--color-light)]'
              }`}
            >
              <Ticket className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="min-[420px]:hidden">
                {myOrdersLoading ? 'Passes' : `Passes (${myOrders.length})`}
              </span>
              <span className="hidden min-[420px]:inline">
                {myOrdersLoading ? 'My Registrations' : `My Registrations (${myOrders.length})`}
              </span>
            </button>
          </div>
        )}
      </header>

      {/* Resume active payment session banner (Android tab eviction recovery) */}
      {savedActiveIntentId && (
        <AlertBanner
          tone="warning"
          title="Pending payment session found"
          className="w-full max-w-full min-w-0 break-words"
          action={
            <button
              type="button"
              onClick={() => {
                checkoutOpenerRef.current = document.activeElement as HTMLElement | null;
                setResumeIntentId(savedActiveIntentId);
                setCheckoutMounted(true);
                setCheckoutOpen(true);
              }}
              className="min-h-[44px] px-4 py-2 rounded-none border border-[var(--color-warning)] bg-[var(--color-warning)] text-[var(--color-support)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer whitespace-nowrap"
            >
              Resume Checkout
            </button>
          }
        >
          You have an active QR payment session waiting for UTR confirmation.
        </AlertBanner>
      )}

      {/* ALL WORKSHOPS — Slim Floating Dark-Ember Toolbar + 6 Floating Burnt-Parchment Passes */}
      {viewMode === 'all' && (
        <div ref={boardRef} className="scroll-mt-24 space-y-5 min-w-0">
          {/* Slim Translucent Dark-Ember Toolbar (strictly rounded-none, SC 1.4.11 borders) */}
          <section
            aria-label="Workshop search, filters, and offers"
            className="rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] p-2.5 sm:px-3 sm:py-2.5 shadow-[var(--shadow-soft)] space-y-2.5 lg:space-y-0"
          >
            {/* Mobile & Tablet (<1024px): clean single Search + [Filters] row */}
            <div className="flex items-center gap-2 lg:hidden">
              <label htmlFor="ws-search-mobile" className="relative flex-1 min-w-0">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                  aria-hidden="true"
                />
                <input
                  id="ws-search-mobile"
                  name="q_mobile"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPageInUrl(1);
                  }}
                  placeholder="Search..."
                  aria-label="Search workshops"
                  className="w-full min-h-[44px] min-w-0 rounded-none border border-[var(--color-muted)]/55 bg-[var(--color-base)]/85 pl-9 pr-3 text-base font-body text-[var(--color-light)] placeholder:text-[var(--color-muted)] cursor-text focus:border-[var(--color-accent)] focus:outline-2 focus:outline-offset-0 focus:outline-[var(--color-accent)]"
                />
              </label>
              <button
                type="button"
                onClick={openFilterSheet}
                className="shrink-0 inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-none border border-[var(--color-muted)]/55 bg-[var(--color-base)]/85 font-body text-xs font-bold uppercase tracking-wider text-[var(--color-light)] cursor-pointer hover:border-[var(--color-accent)]"
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Filters</span>
                {activeFilterCount > 0 && (
                  <span className="inline-flex items-center justify-center min-w-[20px] h-[20px] px-1 bg-[var(--color-primary)] text-[var(--color-light)] text-xs font-bold tabular-nums">
                    {activeFilterCount}
                  </span>
                )}
              </button>
            </div>

            {/* Mobile quick-filter format chips (zero-tap-friction filtering on <768px) */}
            <div
              role="group"
              aria-label="Quick filter by format"
              className="grid grid-cols-3 gap-1.5 md:hidden"
            >
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'HANDS_ON', label: 'Hands-On' },
                  { id: 'DEMO', label: 'Demo' },
                ] as Array<{ id: FormatFilter; label: string }>
              ).map((opt) => {
                const active = formatFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setFormatFilter(opt.id);
                      setPageInUrl(1);
                    }}
                    className={`min-h-[44px] px-1 rounded-none border font-body text-xs font-bold uppercase tracking-normal min-[360px]:tracking-wider cursor-pointer transition-colors duration-150 ${
                      active
                        ? 'border-[var(--color-accent)] bg-[var(--color-primary)] text-[var(--color-light)]'
                        : 'border-[var(--color-muted)]/45 bg-[var(--color-base)]/65 text-[var(--color-muted)] hover:text-[var(--color-light)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Mobile & Tablet slim GROUP_SEATS offer strip (wraps cleanly at 320px — zero clipping) */}
            {groupOfferHeadline && (
              <div className="lg:hidden flex items-start gap-1.5 pt-2 border-t border-[var(--color-muted)]/30 text-xs font-body text-[var(--color-light)] min-w-0 leading-snug">
                <Ticket className="w-3.5 h-3.5 shrink-0 mt-[2px] text-[var(--color-accent)]" aria-hidden="true" />
                <p className="min-w-0 break-words">
                  <span className="font-bold uppercase tracking-wider text-[var(--color-accent)] mr-1.5">
                    Group Offer:
                  </span>
                  {groupOfferHeadline.discount_paise != null ? (
                    <>
                      Book {groupOfferHeadline.min_qty}+ seats &amp; save{' '}
                      <CurrencyAmount
                        paise={groupOfferHeadline.discount_paise}
                        className="font-semibold text-[var(--color-accent)] whitespace-nowrap"
                      />
                    </>
                  ) : groupOfferHeadline.fixed_bundle_price_paise != null ? (
                    <>
                      {groupOfferHeadline.min_qty} seats for{' '}
                      <CurrencyAmount
                        paise={groupOfferHeadline.fixed_bundle_price_paise}
                        className="font-semibold text-[var(--color-accent)] whitespace-nowrap"
                      />
                    </>
                  ) : (
                    groupOfferHeadline.name
                  )}
                </p>
              </div>
            )}

            {/* Desktop (>=1024px): Single unified dark-ember row */}
            <div className="hidden lg:flex items-center gap-2 xl:gap-2.5 min-w-0">
              <label htmlFor="ws-search-desktop" className="relative flex-1 min-w-[150px]">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                  aria-hidden="true"
                />
                <input
                  id="ws-search-desktop"
                  name="q"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPageInUrl(1);
                  }}
                  placeholder="Search workshops..."
                  aria-label="Search workshops"
                  className="w-full min-h-[44px] rounded-none border border-[var(--color-muted)]/55 bg-[var(--color-base)]/85 pl-9 pr-3 text-sm font-body text-[var(--color-light)] placeholder:text-[var(--color-muted)] placeholder:text-ellipsis cursor-text focus:border-[var(--color-accent)] focus:outline-2 focus:outline-offset-0 focus:outline-[var(--color-accent)]"
                />
              </label>

              <div className="relative w-[128px] xl:w-[136px] shrink-0">
                <select
                  id="ws-filter-format-desktop"
                  name="format"
                  aria-label="Filter by format"
                  value={formatFilter}
                  onChange={(e) => {
                    setFormatFilter(e.target.value as FormatFilter);
                    setPageInUrl(1);
                  }}
                  className={TOOLBAR_SELECT_CLS}
                >
                  <option value="ALL">All Formats</option>
                  <option value="HANDS_ON">Hands-On</option>
                  <option value="DEMO">Demo</option>
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                  aria-hidden="true"
                />
              </div>

              <div className="relative w-[132px] xl:w-[148px] shrink-0">
                <select
                  id="ws-filter-availability-desktop"
                  name="availability"
                  aria-label="Filter by availability"
                  value={availabilityFilter}
                  onChange={(e) => {
                    setAvailabilityFilter(e.target.value as AvailabilityFilter);
                    setPageInUrl(1);
                  }}
                  className={TOOLBAR_SELECT_CLS}
                >
                  <option value="ALL">All Seats</option>
                  <option value="AVAILABLE">Open Seats</option>
                  <option value="FILLING_FAST">Filling Fast</option>
                  {isUserLoggedIn && <option value="REGISTERED">Registered</option>}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                  aria-hidden="true"
                />
              </div>

              <div className="relative w-[152px] xl:w-[172px] shrink-0">
                <select
                  id="ws-sort-desktop"
                  name="sort"
                  aria-label="Sort workshops"
                  value={sortOption}
                  onChange={(e) => {
                    setSortOption(e.target.value as SortOption);
                    setPageInUrl(1);
                  }}
                  className={TOOLBAR_SELECT_CLS}
                >
                  <option value="SCHEDULE">Sort: Schedule</option>
                  <option value="PRICE_ASC">Price: Low → High</option>
                  <option value="PRICE_DESC">Price: High → Low</option>
                  <option value="SEATS_ASC">Fewest Seats</option>
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                  aria-hidden="true"
                />
              </div>

              {(activeFilterCount > 0 || searchQuery.trim().length > 0) && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  aria-label="Clear search and filters"
                  className="shrink-0 min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-none border border-[var(--color-muted)]/55 bg-[var(--color-base)]/85 text-[var(--color-light)] cursor-pointer hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}

              {groupOfferHeadline && (
                <>
                  <span
                    aria-hidden="true"
                    className="hidden xl:block h-7 w-px bg-[var(--color-text-muted)]/45 shrink-0 mx-0.5"
                  />
                  <div
                    className="flex items-center gap-1.5 xl:gap-2 shrink-0 max-w-[205px] xl:max-w-[300px] min-w-0"
                    title={groupOfferHeadline.name}
                  >
                    <Ticket
                      className="w-4 h-4 shrink-0 text-[var(--color-accent)]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 leading-tight">
                      <p className="hidden xl:block font-body text-xs font-bold uppercase tracking-wider text-[var(--color-accent)] truncate">
                        Group Offer
                      </p>
                      <p className="font-body text-xs text-[var(--color-light)] truncate">
                        {groupOfferHeadline.discount_paise != null ? (
                          <>
                            <span className="xl:hidden text-[var(--color-accent)] font-bold uppercase">Group: </span>
                            Book {groupOfferHeadline.min_qty}+ seats &amp; save{' '}
                            <CurrencyAmount
                              paise={groupOfferHeadline.discount_paise}
                              className="font-semibold text-[var(--color-accent)]"
                            />
                          </>
                        ) : groupOfferHeadline.fixed_bundle_price_paise != null ? (
                          <>
                            {groupOfferHeadline.min_qty} seats for{' '}
                            <CurrencyAmount
                              paise={groupOfferHeadline.fixed_bundle_price_paise}
                              className="font-semibold text-[var(--color-accent)]"
                            />
                          </>
                        ) : (
                          groupOfferHeadline.name
                        )}
                      </p>
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Grid Content — 6 Floating Burnt-Parchment Masterclass Passes (3×2 desktop, 2×3 tablet, 1×6 mobile) */}
          {loading ? (
            <div
              role="status"
              aria-label="Loading workshops"
              className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5"
            >
              {Array.from({ length: PAGE_SIZE }, (_, idx) => (
                <div
                  key={idx}
                  className="ws-skeleton-parchment min-h-[168px] md:min-h-[214px] rounded-none px-5 py-4 md:px-7 md:py-6 flex flex-col justify-between"
                >
                  <div className="ws-skeleton-bar flex items-center justify-between gap-2">
                    <span className="h-3.5 w-20 bg-[#4C2325]/18" />
                    <span className="h-5 w-16 bg-[#4C2325]/14 border border-[#4C2325]/25" />
                  </div>
                  <div className="ws-skeleton-bar space-y-2.5 my-3">
                    <span className="block h-5 w-4/5 bg-[#4C2325]/20" />
                    <span className="block h-5 w-3/5 bg-[#4C2325]/16" />
                    <span className="block h-[2px] w-8 bg-[var(--color-primary)]/50" />
                  </div>
                  <div className="ws-skeleton-bar pt-3 border-t border-dashed border-[#4C2325]/35 flex items-center justify-between">
                    <span className="h-3.5 w-28 bg-[#4C2325]/16" />
                    <span className="h-8 w-16 bg-[#4C2325]/28" />
                  </div>
                </div>
              ))}
              <span className="sr-only">Loading workshops...</span>
            </div>
          ) : error ? (
            <AlertBanner
              tone="danger"
              title="Could not load workshops"
              className="w-full max-w-full min-w-0 break-words"
              action={
                <button
                  type="button"
                  onClick={() => void loadCatalog()}
                  className="min-h-[44px] px-4 py-2 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs font-bold uppercase cursor-pointer"
                >
                  Retry
                </button>
              }
            >
              {error}
            </AlertBanner>
          ) : pageItems.length === 0 ? (
            <div className="rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] p-10 text-center space-y-3">
              <p className="font-body text-lg font-bold text-[var(--color-light)]">
                {workshops.length === 0
                  ? 'Workshops will be announced soon.'
                  : 'No workshops match your search and filters.'}
              </p>
              {workshops.length > 0 && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="min-h-[44px] px-5 py-2 rounded-none border border-[var(--color-text-muted)] bg-[var(--color-base)] text-[var(--color-light)] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:border-[var(--color-accent)]"
                >
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5 lg:gap-6">
                {pageItems.map((ws, idx) => (
                  <WorkshopCatalogCard
                    key={`${safePage}-${ws.id}`}
                    workshop={ws}
                    index={idx}
                    returnTo={returnTo}
                    onNavigate={rememberScroll}
                  />
                ))}
              </div>

              {/* Minimal Floating Pagination Bar (compact Page X of Y on mobile -> zero overflow at 25+ workshops!) */}
              <nav
                aria-label="Workshops pagination"
                className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2 sm:gap-3"
              >
                <p className="font-body text-xs sm:text-sm text-[var(--color-light)]/90 tabular-nums sm:mr-1">
                  Showing <strong className="text-[var(--color-light)]">{showFrom}–{showTo}</strong>{' '}
                  of <strong className="text-[var(--color-light)]">{filteredWorkshops.length}</strong>
                </p>

                {totalPages > 1 && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPageInUrl(safePage - 1, { scroll: true })}
                      className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] font-body text-xs font-bold uppercase text-[var(--color-light)] cursor-pointer hover:border-[var(--color-accent)] disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                      <span>Prev</span>
                    </button>

                    {/* Compact mobile counter avoids 320px-414px clipping when totalPages >= 4 */}
                    <span className="sm:hidden min-h-[44px] px-3 inline-flex items-center rounded-none border border-[var(--color-accent)] bg-[var(--color-base)] font-body text-xs font-bold text-[var(--color-accent)] tabular-nums whitespace-nowrap">
                      {safePage} / {totalPages}
                    </span>

                    <div className="hidden sm:flex flex-wrap items-center justify-center gap-1.5">
                      {Array.from({ length: totalPages }, (_, idx) => idx + 1)
                        .filter((p) => totalPages <= 5 || p === 1 || p === totalPages || Math.abs(p - safePage) <= 1)
                        .map((pageNum, i, arr) => {
                          const prev = arr[i - 1];
                          return (
                            <React.Fragment key={pageNum}>
                              {prev != null && pageNum - prev > 1 && (
                                <span className="px-1 text-[var(--color-muted)] text-xs font-bold" aria-hidden="true">
                                  …
                                </span>
                              )}
                              <button
                                type="button"
                                aria-current={pageNum === safePage ? 'page' : undefined}
                                onClick={() => setPageInUrl(pageNum, { scroll: true })}
                                className={`min-h-[44px] min-w-[44px] px-3 rounded-none border font-body text-xs font-bold tabular-nums cursor-pointer ${
                                  pageNum === safePage
                                    ? 'border-[var(--color-accent)] bg-[var(--color-base)] text-[var(--color-accent)] shadow-[var(--shadow-ember)]'
                                    : 'border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] text-[var(--color-light)] hover:border-[var(--color-secondary)]'
                                }`}
                              >
                                {pageNum}
                              </button>
                            </React.Fragment>
                          );
                        })}
                    </div>

                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPageInUrl(safePage + 1, { scroll: true })}
                      className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] font-body text-xs font-bold uppercase text-[var(--color-light)] cursor-pointer hover:border-[var(--color-accent)] disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </nav>
            </>
          )}
        </div>
      )}

      {/* MY REGISTRATIONS VIEW — Floating Burnt-Parchment Pass Tickets (Zero Dead Space) */}
      {viewMode === 'mine' && (
        <section aria-label="My workshop registrations" className="space-y-5 min-w-0">
          {myOrdersLoading ? (
            <div
              role="status"
              className="rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] py-16 flex items-center justify-center gap-2 text-[var(--color-light)]"
            >
              <Loader2 className="w-5 h-5 animate-spin motion-reduce:animate-none text-[var(--color-accent)]" aria-hidden="true" />
              <span className="font-body text-xs font-bold uppercase tracking-wider">Loading registrations...</span>
            </div>
          ) : myOrdersError ? (
            <AlertBanner
              tone="danger"
              title="Could not load registrations"
              className="w-full max-w-full min-w-0 break-words"
              action={
                <button
                  type="button"
                  onClick={() => void loadMyOrders({ redirectOn401: true })}
                  className="min-h-[44px] px-4 py-2 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs font-bold uppercase cursor-pointer"
                >
                  Retry
                </button>
              }
            >
              {myOrdersError}
            </AlertBanner>
          ) : myOrders.length === 0 ? (
            <WorkshopParchmentShell
              sheetKey="ws-mine-empty"
              seed={202721}
              className="max-w-2xl mx-auto w-full"
              innerClassName="text-center space-y-4"
            >
              <p className="font-body text-lg font-bold text-[var(--color-support)]">
                No workshop registrations yet.
              </p>
              <button
                type="button"
                onClick={() => handleViewChange('all')}
                className="min-h-[44px] px-5 py-2.5 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer hover:bg-[var(--color-secondary)] hover:text-[var(--color-support)]"
              >
                Browse Workshops
              </button>
            </WorkshopParchmentShell>
          ) : (
            <div
              className={
                myOrders.length === 1
                  ? 'max-w-[900px] mx-auto w-full space-y-5'
                  : 'grid grid-cols-1 xl:grid-cols-2 gap-6 max-w-6xl mx-auto w-full'
              }
            >
              {myOrders.map((order) => {
                const submittedText = (() => {
                  const d = new Date(order.created_at);
                  if (Number.isNaN(d.getTime())) return order.created_at;
                  return ORDER_DT_FMT.format(d).replace(/\b(am|pm)\b/g, (m) => m.toUpperCase());
                })();

                const statusStampClass =
                  order.status === 'APPROVED'
                    ? 'border-[#1F3814] bg-[#1F3814] text-[var(--color-light)]'
                    : order.status === 'REJECTED'
                      ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)]'
                      : 'border-[var(--color-base)] bg-[var(--color-base)] text-[var(--color-warning)]';

                return (
                  <WorkshopParchmentShell
                    key={order.id}
                    as="article"
                    sheetKey={`ws-order-${order.id}`}
                    seed={202730 + order.pass_code.charCodeAt(order.pass_code.length - 1)}
                    className="w-full"
                    innerClassName="space-y-5 min-w-0 text-[var(--color-support)]"
                  >
                    {/* Header: Ink-on-parchment Pass ID + Copy + Human Status Pill + Charred Clay Amount Stamp */}
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-dashed border-[var(--color-base)]/50 pb-4">
                      <div className="space-y-1.5 min-w-0">
                        <span className="font-body text-xs font-bold uppercase tracking-wider text-[var(--color-base)]">
                          Registration Pass ID
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-body text-lg sm:text-xl font-bold text-[var(--color-support)] tracking-wide break-all tabular-nums">
                            {order.pass_code}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyPassCode(order.pass_code)}
                            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-none border border-[var(--color-base)] bg-[#F7EFE6]/65 text-xs font-body font-bold text-[var(--color-support)] cursor-pointer hover:bg-[var(--color-base)] hover:text-[var(--color-light)]"
                            aria-label={`Copy pass ID ${order.pass_code}`}
                          >
                            {copiedPassCode === order.pass_code ? (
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
                      </div>

                      <div className="flex flex-col items-start sm:items-end gap-2 shrink-0">
                        <span className={`inline-flex items-center rounded-none border px-2.5 py-1 font-body text-xs font-bold uppercase tracking-wider ${statusStampClass}`}>
                          {formatOrderStatusLabel(order.status)}
                        </span>
                        <span className="inline-flex items-center rounded-none border border-[var(--color-support)] bg-[var(--color-base)] px-3 py-1.5 text-lg font-bold text-[var(--color-accent)] leading-none">
                          <CurrencyAmount paise={order.amount_paise} />
                        </span>
                      </div>
                    </div>

                    {/* Ink-on-parchment Metadata Strip */}
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                      <div className="min-w-0">
                        <dt className="font-body text-xs font-bold uppercase tracking-wider text-[var(--color-base)]">
                          UTR Reference
                        </dt>
                        <dd className="mt-0.5 font-body font-bold text-[var(--color-support)] tabular-nums break-all">
                          {formatUtrDisplay(order.utr_number)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="font-body text-xs font-bold uppercase tracking-wider text-[var(--color-base)]">
                          Submitted
                        </dt>
                        <dd className="mt-0.5 font-body font-semibold text-[var(--color-support)] tabular-nums">
                          {submittedText}
                        </dd>
                      </div>
                    </dl>

                    {order.overlap_acknowledged && (
                      <div className="border-l-4 border-[var(--color-base)] bg-[#F7EFE6]/60 px-3.5 py-2.5 text-sm font-body text-[var(--color-support)]">
                        <strong className="font-bold">Overlapping timings confirmed:</strong> You
                        confirmed during checkout that this workshop shares overlapping hours with
                        another session you registered for.
                      </div>
                    )}

                    {order.over_capacity_flag && (
                      <div className="border-l-4 border-[var(--color-primary)] bg-[#F7EFE6]/70 px-3.5 py-2.5 text-sm font-body text-[var(--color-support)]">
                        <strong className="font-bold text-[#7D1708]">Manual seat review:</strong>{' '}
                        Hall capacity filled while your payment completed. A coordinator will
                        contact you about an overflow seat or full refund.
                      </div>
                    )}

                    {order.rejection_reason && (
                      <div className="border-l-4 border-[var(--color-primary)] bg-[#F7EFE6]/70 px-3.5 py-2.5 text-sm font-body text-[#261012]">
                        <strong className="font-bold text-[#7D1708]">Rejection reason:</strong>{' '}
                        {order.rejection_reason}
                      </div>
                    )}

                    {/* Attendee & Workshop Breakdown */}
                    <div className="space-y-2.5 pt-2 border-t border-dashed border-[var(--color-base)]/50">
                      <h2 className="font-body text-xs font-bold uppercase tracking-widest text-[var(--color-base)]">
                        Workshops &amp; Attendees ({order.attendees.length})
                      </h2>
                      <ul className="space-y-2">
                        {order.attendees.map((att) => (
                          <li
                            key={att.id}
                            className="border border-[var(--color-base)]/45 bg-[#F7EFE6]/50 p-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5"
                          >
                            <div className="min-w-0 space-y-1">
                              <Link
                                to={`/workshops/${encodeURIComponent(att.workshop_slug)}`}
                                className="inline-flex items-center gap-1.5 font-body text-sm sm:text-base font-bold text-[var(--color-support)] hover:text-[#7D1708] underline-offset-2 hover:underline"
                              >
                                <span className="break-words">{att.workshop_title}</span>
                                <ExternalLink className="w-3.5 h-3.5 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
                              </Link>
                              <p className="font-body text-xs text-[var(--color-base)] flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span className="inline-flex items-center gap-1 tabular-nums">
                                  <Calendar className="w-3.5 h-3.5 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
                                  {formatWorkshopDate(att.workshop_date)} · {formatTime12h(att.start_time)}–{formatTime12h(att.end_time)}
                                </span>
                                <span className="inline-flex items-start gap-1 min-w-0 break-words">
                                  <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--color-primary)]" aria-hidden="true" />
                                  <span className="min-w-0 break-words">{att.venue}</span>
                                </span>
                              </p>
                            </div>

                            <div className="sm:text-right sm:max-w-[42%] min-w-0 border-t sm:border-t-0 border-[var(--color-base)]/30 pt-2 sm:pt-0 space-y-0.5 text-xs sm:text-sm">
                              <p className="font-body font-bold text-[var(--color-support)] break-words">
                                {att.attendee_name}
                              </p>
                              <p className="font-body text-[var(--color-base)] break-words">
                                {att.college}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </WorkshopParchmentShell>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Mobile / Tablet Filter Modal Sheet */}
      <Modal
        open={filterSheetOpen}
        onOpenChange={setFilterSheetOpen}
        title="Filter & Sort Workshops"
        description="Narrow workshops by format, seat availability, or schedule."
        size="sm"
        footer={
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setDraftFormat('ALL');
                setDraftAvailability('ALL');
                setDraftSort('SCHEDULE');
              }}
              className="min-h-[44px] px-4 rounded-none border border-[var(--color-muted)]/60 bg-[var(--color-base)] font-body text-xs font-bold uppercase tracking-wider text-[var(--text-primary)] cursor-pointer"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={applyFilterSheet}
              className="flex-1 min-h-[44px] px-5 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] font-body text-xs uppercase tracking-wider font-bold text-[var(--color-light)] cursor-pointer"
            >
              Apply Filters
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="ws-mob-format"
              className="block font-body text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]"
            >
              Format
            </label>
            <div className="relative">
              <select
                id="ws-mob-format"
                value={draftFormat}
                onChange={(e) => setDraftFormat(e.target.value as FormatFilter)}
                className={MODAL_SELECT_CLS}
              >
                <option value="ALL">All Formats</option>
                <option value="HANDS_ON">Hands-On</option>
                <option value="DEMO">Demo</option>
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                aria-hidden="true"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="ws-mob-avail"
              className="block font-body text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]"
            >
              Availability
            </label>
            <div className="relative">
              <select
                id="ws-mob-avail"
                value={draftAvailability}
                onChange={(e) => setDraftAvailability(e.target.value as AvailabilityFilter)}
                className={MODAL_SELECT_CLS}
              >
                <option value="ALL">All Seats</option>
                <option value="AVAILABLE">Open Seats</option>
                <option value="FILLING_FAST">Filling Fast</option>
                {isUserLoggedIn && <option value="REGISTERED">My Registered</option>}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                aria-hidden="true"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="ws-mob-sort"
              className="block font-body text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]"
            >
              Sort By
            </label>
            <div className="relative">
              <select
                id="ws-mob-sort"
                value={draftSort}
                onChange={(e) => setDraftSort(e.target.value as SortOption)}
                className={MODAL_SELECT_CLS}
              >
                <option value="SCHEDULE">Schedule</option>
                <option value="PRICE_ASC">Price: Low to High</option>
                <option value="PRICE_DESC">Price: High to Low</option>
                <option value="SEATS_ASC">Seats: Fewest Left</option>
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-muted)]"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* Authenticated Checkout Modal (lazy-loaded on first resume, kept mounted for focus return!) */}
      {isUserLoggedIn && checkoutMounted && (
        <Suspense fallback={null}>
          <WorkshopCheckoutModal
            open={checkoutOpen}
            returnFocusRef={checkoutOpenerRef}
            onOpenChange={(next) => {
              setCheckoutOpen(next);
              if (!next) {
                setResumeIntentId(null);
                syncSavedIntent();
              }
            }}
            workshops={workshops}
            discountRules={discountRules}
            initialWorkshopIds={[]}
            resumeIntentId={resumeIntentId}
            onViewMyRegistrations={() => {
              setCheckoutOpen(false);
              setResumeIntentId(null);
              handleViewChange('mine');
            }}
            onOrderSubmitted={() => {
              invalidateWorkshopsCache();
              syncSavedIntent();
              void loadCatalog({ silent: true, bypassCache: true });
              void loadMyOrders({ redirectOn401: false, bypassCache: true });
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
