import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowLeft,
  Calendar,
  Check,
  Clock,
  Copy,
  MapPin,
  MessageCircle,
  Phone,
  ShieldCheck,
  User,
  Users,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { AlertBanner } from '../../components/ui/AlertBanner';
import {
  WorkshopParchmentCodex,
  WorkshopParchmentShell,
} from '../components/workshops/WorkshopParchmentShell';
import { CurrencyAmount } from '../components/workshops/CurrencyAmount';
import {
  formatOrderStatusLabel,
  isSafeQrImageUrl,
  mapPublicWorkshopError,
} from '../components/workshops/workshopValidation';
import {
  WorkshopApiError,
  fetchWorkshopBySlug,
  fetchWorkshops,
  formatTime12h,
  formatWorkshopDate,
  getCachedWorkshopBySlug,
  getCachedWorkshops,
  invalidateWorkshopsCache,
  isAbortError,
  type DiscountRule,
  type PublicWorkshop,
} from '../../services/workshopsApi';
import {
  buildLoginRedirectUrl,
  loadActiveIntentId,
  savePendingWorkshopSelection,
} from '../../utils/redirect';
import '../components/workshops/workshops.css';

const WorkshopCheckoutModal = lazy(() =>
  import('../components/workshops/WorkshopCheckoutModal').then((m) => ({
    default: m.WorkshopCheckoutModal,
  })),
);

type ChapterId = 'overview' | 'timeline' | 'speaker' | 'essentials' | 'contacts';
type MobileTabId = 'overview' | 'timeline' | 'info';

const DESKTOP_MQ = '(min-width: 1024px)';
let desktopMqList: MediaQueryList | null = null;
function getDesktopMq(): MediaQueryList | null {
  if (typeof window === 'undefined') return null;
  if (!desktopMqList) desktopMqList = window.matchMedia(DESKTOP_MQ);
  return desktopMqList;
}
function subscribeDesktopMq(cb: () => void): () => void {
  const mq = getDesktopMq();
  if (!mq) return () => {};
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
function getDesktopSnapshot(): boolean {
  return getDesktopMq()?.matches ?? false;
}

function toWaHref(rawPhone: string): string | null {
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return null;
  // Prefix 91 for standard 10-digit Indian coordinator numbers
  const normalized = digits.length === 10 && /^[6-9]/.test(digits) ? `91${digits}` : digits;
  return `https://wa.me/${normalized}`;
}

function computeDurationLabel(start: string, end: string): string | null {
  const [sh, sm] = String(start || '').split(':').map((n) => Number.parseInt(n, 10));
  const [eh, em] = String(end || '').split(':').map((n) => Number.parseInt(n, 10));
  if (![sh, sm, eh, em].every(Number.isFinite)) return null;
  const totalMin = eh * 60 + em - (sh * 60 + sm);
  if (totalMin <= 0) return null;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

/** Crisp rotated CSS square ornament matching site sharp aesthetic (zero cross-OS glyph drift) */
const SectionDiamond: React.FC = () => (
  <span
    aria-hidden="true"
    className="w-1.5 h-1.5 shrink-0 rotate-45 bg-[var(--color-primary)] inline-block"
  />
);

/**
 * `/workshops/:slug` — Signature "The Living Scroll" Codex.
 * - Single-mounted Codex (desktop OR mobile via matchMedia — halves canvases & removes duplicate IDs)
 * - Zero-re-render scroll tracking (passive rAF + cached chapter offsets + direct DOM progress & mask vars)
 * - Crisp opaque sticky tab bar (`top-[59px] md:top-[71px]`) clearing mobile/tablet Navbars cleanly
 */
export const WorkshopDetailPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isDesktop = useSyncExternalStore(subscribeDesktopMq, getDesktopSnapshot, () => true);

  const backTo = useMemo(() => {
    const raw = (location.state as { backTo?: unknown } | null)?.backTo;
    if (typeof raw === 'string' && /^\/workshops(\?|$)/.test(raw)) {
      return raw;
    }
    return '/workshops';
  }, [location.state]);

  const initialDetail = useMemo(
    () => (slug ? getCachedWorkshopBySlug(slug, { allowStale: true }) : null),
    // Seed synchronously on mount only; slug transitions handled in effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [workshop, setWorkshop] = useState<PublicWorkshop | null>(
    () => initialDetail?.workshop ?? null,
  );
  const [allWorkshops, setAllWorkshops] = useState<PublicWorkshop[]>(
    () => getCachedWorkshops({ allowStale: true })?.workshops ?? [],
  );
  const [discountRules, setDiscountRules] = useState<DiscountRule[]>(
    () => initialDetail?.discount_rules ?? getCachedWorkshops({ allowStale: true })?.discount_rules ?? [],
  );
  const [loading, setLoading] = useState(() => !initialDetail);
  const [error, setError] = useState<string | null>(null);
  const [bannerImgError, setBannerImgError] = useState(false);
  const [speakerImgError, setSpeakerImgError] = useState(false);
  const [copiedPass, setCopiedPass] = useState(false);
  const copyTimerRef = useRef<number>(0);

  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutMounted, setCheckoutMounted] = useState(false);
  const checkoutOpenerRef = useRef<HTMLElement | null>(null);
  const [resumeIntentId, setResumeIntentId] = useState<string | null>(null);
  const [savedActiveIntentId, setSavedActiveIntentId] = useState<string | null>(null);

  // Zero-re-render Living Scroll DOM refs
  const leftZoneRef = useRef<HTMLDivElement | null>(null);
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);
  const progressBarRef = useRef<HTMLSpanElement | null>(null);
  const chapterOffsetsRef = useRef<Array<{ id: ChapterId; top: number }>>([]);
  const activeChapterRef = useRef<ChapterId>('overview');
  const manualChapterLockRef = useRef<ChapterId | null>(null);
  const tabScrollRafRef = useRef<number>(0);
  const [activeChapter, setActiveChapter] = useState<ChapterId>('overview');
  const [mobileTab, setMobileTab] = useState<MobileTabId>('overview');
  const mobileTabListRef = useRef<HTMLDivElement | null>(null);

  const detailAbortRef = useRef<AbortController | null>(null);
  const catalogAbortRef = useRef<AbortController | null>(null);

  const userDraftKey = auth.user?.user_id ?? auth.user?.id ?? auth.user?.csea_code ?? null;
  const isUserLoggedIn = Boolean(
    auth.isAuthenticated && auth.user && auth.user.admin_id == null && auth.user.adminId == null,
  );

  useEffect(() => {
    setBannerImgError(false);
    setSpeakerImgError(false);
    setActiveChapter('overview');
    activeChapterRef.current = 'overview';
    setMobileTab('overview');
    if (progressBarRef.current) progressBarRef.current.style.transform = 'scaleY(0)';
    if (leftZoneRef.current) leftZoneRef.current.removeAttribute('data-scrolled');
    if (scrollPaneRef.current) scrollPaneRef.current.scrollTop = 0;
  }, [slug]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (tabScrollRafRef.current) window.cancelAnimationFrame(tabScrollRafRef.current);
    },
    [],
  );

  const handleCopyPass = useCallback(async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedPass(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedPass(false), 1800);
    } catch {
      // Ignore clipboard error
    }
  }, []);

  const syncSavedIntent = useCallback(() => {
    if (!isUserLoggedIn || userDraftKey == null) {
      setSavedActiveIntentId(null);
      return;
    }
    setSavedActiveIntentId(loadActiveIntentId(userDraftKey));
  }, [isUserLoggedIn, userDraftKey]);

  const loadDetail = useCallback(
    async (opts?: { silent?: boolean; bypassCache?: boolean }) => {
      if (!slug) return;
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;

      const hasCached = Boolean(getCachedWorkshopBySlug(slug, { allowStale: true }));
      if (!opts?.silent && !hasCached) setLoading(true);
      setError(null);
      try {
        const res = await fetchWorkshopBySlug(slug, controller.signal, {
          bypassCache: opts?.bypassCache,
        });
        if (controller.signal.aborted) return;
        setWorkshop(res.workshop);
        setDiscountRules(res.discount_rules);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (!opts?.silent && !hasCached) {
          const msg =
            err instanceof WorkshopApiError
              ? mapPublicWorkshopError(err)
              : err instanceof Error
                ? mapPublicWorkshopError({ status: 500, message: err.message })
                : 'Unable to load workshop.';
          setError(msg);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [slug],
  );

  // Instant 0ms seed from catalog/detail cache; silently revalidate if stale or missing
  useEffect(() => {
    if (!slug) return undefined;
    const cached = getCachedWorkshopBySlug(slug, { allowStale: true });
    const fresh = getCachedWorkshopBySlug(slug);
    if (cached) {
      setWorkshop(cached.workshop);
      setDiscountRules(cached.discount_rules);
      setLoading(false);
      setError(null);
    }
    if (!fresh) {
      void loadDetail({ silent: Boolean(cached) });
    }
    return () => {
      detailAbortRef.current?.abort();
      catalogAbortRef.current?.abort();
    };
  }, [slug, loadDetail]);

  useEffect(() => {
    syncSavedIntent();
  }, [syncSavedIntent]);

  // Reuse SWR cached catalog instantly when opening checkout; fetch only if absent
  useEffect(() => {
    if (!checkoutOpen || !isUserLoggedIn || allWorkshops.length > 0) return undefined;
    const cached = getCachedWorkshops();
    if (cached && cached.workshops.length > 0) {
      setAllWorkshops(cached.workshops);
      setDiscountRules(cached.discount_rules);
      return undefined;
    }
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    void fetchWorkshops(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setAllWorkshops(res.workshops);
        setDiscountRules(res.discount_rules);
      })
      .catch(() => {
        // Falls back cleanly to single workshop already loaded
      });
    return () => controller.abort();
  }, [checkoutOpen, isUserLoggedIn, allWorkshops.length]);

  // Auto-open fresh checkout when returning from /login?redirect=/workshops/:slug?intent=register
  useEffect(() => {
    if (!auth.isInitialized || !isUserLoggedIn || !workshop) return;
    if (searchParams.get('intent') !== 'register') return;
    setResumeIntentId(null);
    setCheckoutMounted(true);
    setCheckoutOpen(true);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('intent');
    setSearchParams(nextParams, { replace: true });
  }, [auth.isInitialized, isUserLoggedIn, workshop, searchParams, setSearchParams]);

  const chapters = useMemo(() => {
    if (!workshop) return [] as Array<{ id: ChapterId; label: string }>;
    const list: Array<{ id: ChapterId; label: string }> = [
      { id: 'overview', label: 'Overview' },
    ];
    if (workshop.syllabus_json.length > 0) list.push({ id: 'timeline', label: 'Timeline' });
    if (workshop.speaker_json) list.push({ id: 'speaker', label: 'Speaker' });
    if (workshop.prerequisites_json.length > 0 || workshop.policies_json.length > 0) {
      list.push({ id: 'essentials', label: 'Essentials' });
    }
    if (workshop.coordinators_json.length > 0) list.push({ id: 'contacts', label: 'Contacts' });
    return list;
  }, [workshop]);

  // Zero-re-render passive scroll + cached chapter offsets
  useEffect(() => {
    if (!workshop || !isDesktop) return undefined;
    const pane = scrollPaneRef.current;
    const leftZone = leftZoneRef.current;
    if (!pane || !leftZone) return undefined;

    let rafId = 0;

    const measureOffsets = () => {
      const next: Array<{ id: ChapterId; top: number }> = [];
      for (const ch of chapters) {
        const el = pane.querySelector<HTMLElement>(`[data-chapter="${ch.id}"]`);
        if (el) next.push({ id: ch.id, top: el.offsetTop });
      }
      chapterOffsetsRef.current = next;
    };

    const syncScrollDom = () => {
      rafId = 0;
      const { scrollTop, scrollHeight, clientHeight } = pane;
      const maxScroll = Math.max(0, scrollHeight - clientHeight);
      const isScrollable = maxScroll > 8;
      const atTop = scrollTop <= 6;
      const atBottom = scrollTop >= maxScroll - 6;

      const edge = !isScrollable
        ? 'none'
        : atTop
          ? 'top'
          : atBottom
            ? 'bottom'
            : 'both';
      if (pane.getAttribute('data-scroll-edge') !== edge) {
        pane.setAttribute('data-scroll-edge', edge);
      }
      const scrollableStr = isScrollable ? 'true' : 'false';
      if (leftZone.getAttribute('data-scrollable') !== scrollableStr) {
        leftZone.setAttribute('data-scrollable', scrollableStr);
      }
      if (scrollTop > 16 && leftZone.getAttribute('data-scrolled') !== 'true') {
        leftZone.setAttribute('data-scrolled', 'true');
      }

      const progress = isScrollable ? Math.min(1, Math.max(0, scrollTop / maxScroll)) : 0;
      if (progressBarRef.current) {
        progressBarRef.current.style.transform = `scaleY(${progress})`;
      }

      // Keep diamond locked on explicitly clicked chapter (even when clamped near bottom)
      // until the user performs a manual scroll/wheel/touch/key gesture.
      const locked = manualChapterLockRef.current;
      let current: ChapterId = 'overview';
      if (locked) {
        current = locked;
      } else {
        const offsets = chapterOffsetsRef.current;
        if (isScrollable && atBottom && offsets.length > 0) {
          current = offsets[offsets.length - 1].id;
        } else {
          // Sweeping proportional probe tracks progress 0->1 so lower chapters (e.g. Essentials)
          // always light up in sync with the crimson rail bar rather than skipping straight to bottom.
          const probeY = scrollTop + progress * Math.max(0, clientHeight - 48);
          for (const item of offsets) {
            if (item.top <= probeY) current = item.id;
          }
        }
      }
      if (current !== activeChapterRef.current) {
        activeChapterRef.current = current;
        setActiveChapter(current);
      }
    };

    const schedule = () => {
      if (!rafId) rafId = window.requestAnimationFrame(syncScrollDom);
    };

    const onResize = () => {
      measureOffsets();
      schedule();
    };

    const clearManualLock = () => {
      if (manualChapterLockRef.current) manualChapterLockRef.current = null;
    };

    measureOffsets();
    syncScrollDom();

    pane.addEventListener('scroll', schedule, { passive: true });
    pane.addEventListener('wheel', clearManualLock, { passive: true });
    pane.addEventListener('touchstart', clearManualLock, { passive: true });
    pane.addEventListener('pointerdown', clearManualLock, { passive: true });
    pane.addEventListener('keydown', clearManualLock);
    window.addEventListener('resize', onResize);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(onResize);
      observer.observe(pane);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      pane.removeEventListener('scroll', schedule);
      pane.removeEventListener('wheel', clearManualLock);
      pane.removeEventListener('touchstart', clearManualLock);
      pane.removeEventListener('pointerdown', clearManualLock);
      pane.removeEventListener('keydown', clearManualLock);
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [workshop, chapters, isDesktop]);

  const scrollToChapter = useCallback((chapterId: ChapterId) => {
    const pane = scrollPaneRef.current;
    if (!pane) return;
    const target = pane.querySelector<HTMLElement>(`[data-chapter="${chapterId}"]`);
    if (!target) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = prefersReduced ? 'auto' : 'smooth';
    manualChapterLockRef.current = chapterId;
    if (window.getComputedStyle(pane).overflowY === 'visible') {
      target.scrollIntoView({ behavior, block: 'start' });
    } else {
      // Clear top fixed 32px feathered mask fade so heading lands razor-sharp
      pane.scrollTo({ top: Math.max(0, target.offsetTop - 36), behavior });
    }
    activeChapterRef.current = chapterId;
    setActiveChapter(chapterId);
  }, []);

  const handleMobileTabChange = useCallback((tabId: MobileTabId) => {
    setMobileTab(tabId);
    const bar = mobileTabListRef.current;
    if (bar && typeof window !== 'undefined') {
      const rect = bar.getBoundingClientRect();
      const navBottom = window.innerWidth >= 768 ? 71 : 59;
      if (rect.top <= navBottom + 2) {
        if (tabScrollRafRef.current) window.cancelAnimationFrame(tabScrollRafRef.current);
        tabScrollRafRef.current = window.requestAnimationFrame(() => {
          tabScrollRafRef.current = 0;
          bar.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    }
  }, []);

  const initialWorkshopIds = useMemo(() => (workshop ? [workshop.id] : []), [workshop?.id]);
  const modalWorkshops = useMemo(() => {
    if (allWorkshops.length > 0) return allWorkshops;
    return workshop ? [workshop] : [];
  }, [allWorkshops, workshop]);
  const applicableGroupRules = useMemo(
    () =>
      workshop
        ? discountRules.filter(
            (rule) =>
              rule.is_active &&
              rule.rule_type === 'GROUP_SEATS' &&
              (rule.applicable_workshop_ids.length === 0 ||
                rule.applicable_workshop_ids.includes(workshop.id)),
          )
        : [],
    [discountRules, workshop],
  );

  const handleRegisterClick = useCallback(() => {
    if (!workshop) return;
    if (!isUserLoggedIn) {
      savePendingWorkshopSelection({
        workshopIds: [workshop.id],
        source: 'detail',
        savedAt: Date.now(),
      });
      navigate(
        buildLoginRedirectUrl(`/workshops/${encodeURIComponent(workshop.slug)}?intent=register`),
      );
      return;
    }
    checkoutOpenerRef.current = document.activeElement as HTMLElement | null;
    setResumeIntentId(null);
    setCheckoutMounted(true);
    setCheckoutOpen(true);
  }, [workshop, isUserLoggedIn, navigate]);

  if (loading) {
    return (
      <div
        role="status"
        aria-label="Loading workshop details"
        className="flex-1 pt-24 md:pt-28 pb-24 lg:pb-16 px-3 sm:px-5 max-w-6xl w-full mx-auto space-y-4"
      >
        <div className="h-[44px] w-40 rounded-none border border-[var(--color-muted)]/45 bg-[#0F0E0D]/[0.65]" />
        <div className="ws-skeleton-parchment rounded-none px-5 py-6 md:px-11 md:py-10 min-h-[calc(100dvh-11rem)] lg:h-[clamp(500px,calc(100dvh-10rem),740px)] flex flex-col lg:flex-row gap-8">
          <div className="ws-skeleton-bar flex-1 space-y-4">
            <div className="flex gap-2">
              <span className="h-6 w-24 border border-[#4C2325]/30 bg-[#4C2325]/12" />
              <span className="h-6 w-28 border border-[#4C2325]/30 bg-[#4C2325]/12" />
            </div>
            <span className="block h-8 w-4/5 bg-[#4C2325]/20" />
            <span className="block h-[2px] w-12 bg-[var(--color-primary)]/50" />
            <span className="block h-4 w-full bg-[#4C2325]/14" />
            <span className="block h-4 w-5/6 bg-[#4C2325]/14" />
            <div className="pt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-[#4C2325]/20">
              <span className="h-12 bg-[#4C2325]/12" />
              <span className="h-12 bg-[#4C2325]/12" />
            </div>
            <div className="pt-4 space-y-2.5">
              <span className="block h-4 w-32 bg-[#4C2325]/18" />
              <span className="block h-4 w-full bg-[#4C2325]/12" />
              <span className="block h-4 w-11/12 bg-[#4C2325]/12" />
              <span className="block h-4 w-4/5 bg-[#4C2325]/12" />
            </div>
          </div>
          <div className="ws-skeleton-bar hidden lg:flex lg:w-[34%] flex-col justify-between border-l border-[#4C2325]/20 pl-8 space-y-5">
            <div className="space-y-3">
              <span className="block h-7 w-3/4 bg-[#4C2325]/16" />
              <span className="block h-4 w-full bg-[#4C2325]/12" />
              <span className="block h-4 w-2/3 bg-[#4C2325]/12" />
            </div>
            <div className="space-y-3">
              <span className="block h-10 w-28 bg-[#4C2325]/20" />
              <span className="block h-12 w-full bg-[var(--color-primary)]/45" />
            </div>
          </div>
        </div>
        <div
          aria-hidden="true"
          className="lg:hidden fixed inset-x-0 bottom-0 h-[68px] border-t border-[var(--color-muted)]/35 bg-[#1B0D0E]/95"
        />
        <span className="sr-only">Loading workshop...</span>
      </div>
    );
  }

  if (error || !workshop) {
    return (
      <div className="flex-1 pt-24 md:pt-28 pb-20 px-3 sm:px-5 max-w-4xl w-full mx-auto space-y-5">
        <Link
          to={backTo}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] text-[var(--color-light)] font-body text-xs font-bold uppercase tracking-wider hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back to Workshops</span>
        </Link>
        <WorkshopParchmentShell sheetKey="ws-error" seed={202731}>
          <AlertBanner tone="danger" title="Workshop unavailable">
            {error || 'The requested workshop could not be found.'}
          </AlertBanner>
        </WorkshopParchmentShell>
      </div>
    );
  }

  const duration = computeDurationLabel(workshop.start_time, workshop.end_time);
  const myReg = workshop.my_registration;

  const ctaLabel = workshop.is_sold_out
    ? 'Sold Out'
    : myReg?.is_self
      ? 'Register Others'
      : isUserLoggedIn
        ? 'Register Now'
        : 'Sign In to Register';

  // Reusable box-free Ink-on-Parchment editorial blocks
  const overviewBlock = (
    <section
      data-chapter="overview"
      aria-labelledby="ws-overview-heading"
      className="space-y-4"
    >
      {workshop.banner_url && isSafeQrImageUrl(workshop.banner_url) && !bannerImgError && (
        <div className="aspect-[16/9] lg:max-h-[210px] xl:max-h-[240px] w-full border border-[#4C2325]/55 overflow-hidden">
          <img
            src={workshop.banner_url}
            alt={workshop.title}
            width={960}
            height={540}
            fetchPriority="high"
            decoding="async"
            onError={() => setBannerImgError(true)}
            className="w-full h-full object-cover"
          />
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <SectionDiamond />
          <h2
            id="ws-overview-heading"
            className="font-body text-xs font-bold uppercase tracking-[0.14em] text-[#5A2C26]"
          >
            Overview
          </h2>
        </div>
        <p className="text-[15px] sm:text-base font-body text-[#261012] leading-[1.7] max-w-[62ch] whitespace-pre-line [overflow-wrap:anywhere]">
          {workshop.description}
        </p>
      </div>

      {workshop.perks_json.length > 0 && (
        <div className="pt-4 border-t border-dashed border-[#4C2325]/40 space-y-2.5">
          <h3 className="font-body text-xs font-bold uppercase tracking-[0.14em] text-[#5A2C26]">
            Included With Your Pass
          </h3>
          <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-x-6 gap-y-2">
            {workshop.perks_json.map((perk, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2.5 text-sm sm:text-[15px] font-body text-[#261012] leading-snug"
              >
                <Check
                  className="w-4 h-4 shrink-0 mt-[3px] text-[var(--color-primary)] stroke-[2.5]"
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words">{perk}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );

  const timelineBlock = workshop.syllabus_json.length > 0 && (
    <section
      data-chapter="timeline"
      aria-labelledby="ws-timeline-heading"
      className="space-y-3"
    >
      <div className="flex items-center gap-2">
        <SectionDiamond />
        <h2
          id="ws-timeline-heading"
          className="font-body text-xs font-bold uppercase tracking-[0.14em] text-[#5A2C26]"
        >
          Session Timeline
        </h2>
      </div>

      <ol className="relative pl-1">
        {workshop.syllabus_json.map((mod, idx) => {
          const isLast = idx === workshop.syllabus_json.length - 1;
          return (
            <li
              key={idx}
              className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-3 items-stretch"
            >
              {/* Illuminated Crimson Margin Numeral + continuous vertical sepia spine */}
              <div className="relative flex flex-col items-center">
                <span className="font-body text-base font-bold text-[#7D1708] tabular-nums leading-6">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className="mt-1 mb-1 flex-1 w-px bg-[#4C2325]/35 min-h-[24px]"
                  />
                )}
              </div>

              <div
                className={`min-w-0 space-y-1.5 ${
                  !isLast ? 'pb-4 mb-3 border-b border-[#4C2325]/22' : 'pb-1'
                }`}
              >
                <div className="flex flex-col min-[400px]:flex-row min-[400px]:items-baseline min-[400px]:justify-between gap-1.5 min-[400px]:gap-2">
                  <h3 className="font-body text-[15px] sm:text-base font-bold text-[#261012] leading-6 [overflow-wrap:anywhere] min-w-0 flex-1">
                    {mod.title}
                  </h3>
                  {mod.duration && (
                    <span className="self-start min-[400px]:self-auto shrink-0 rounded-none border border-[#4C2325]/70 px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wider text-[#261012] tabular-nums whitespace-nowrap leading-4">
                      {mod.duration}
                    </span>
                  )}
                </div>
                {mod.topics.length > 0 && (
                  <ul className="pl-4 list-disc space-y-1 text-sm font-body text-[#5A2C26] leading-relaxed">
                    {mod.topics.map((topic, tIdx) => (
                      <li key={tIdx} className="break-words">
                        {topic}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );

  const speakerBlock = workshop.speaker_json && (
    <section
      data-chapter="speaker"
      aria-labelledby="ws-speaker-heading"
      className="space-y-3"
    >
      <div className="flex items-center gap-2">
        <SectionDiamond />
        <h2
          id="ws-speaker-heading"
          className="font-body text-xs font-bold uppercase tracking-[0.14em] text-[#5A2C26]"
        >
          Speaker
        </h2>
      </div>

      <div className="flex flex-col sm:flex-row gap-4 items-start">
        <div className="w-20 h-20 shrink-0 rounded-none border border-[#4C2325]/70 outline outline-1 outline-offset-2 outline-[#4C2325]/35 bg-[#F7EFE6]/35 overflow-hidden flex items-center justify-center">
          {workshop.speaker_json.photo_url &&
          isSafeQrImageUrl(workshop.speaker_json.photo_url) &&
          !speakerImgError ? (
            <img
              src={workshop.speaker_json.photo_url}
              alt={workshop.speaker_json.name}
              width={80}
              height={80}
              loading="lazy"
              decoding="async"
              onError={() => setSpeakerImgError(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <User className="w-9 h-9 text-[#4C2325]" strokeWidth={1.6} aria-hidden="true" />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="font-body text-lg font-bold text-[#261012] leading-snug break-words">
            {workshop.speaker_json.name}
          </h3>
          <p className="font-body text-xs font-bold uppercase tracking-wider text-[#7D1708] break-words">
            {workshop.speaker_json.role} · {workshop.speaker_json.organization}
          </p>
          {workshop.speaker_json.bio && (
            <p className="text-sm sm:text-[15px] font-body text-[#5A2C26] leading-relaxed pt-0.5 max-w-[58ch]">
              {workshop.speaker_json.bio}
            </p>
          )}
        </div>
      </div>
    </section>
  );

  const essentialsBlock = (workshop.prerequisites_json.length > 0 ||
    workshop.policies_json.length > 0) && (
    <section
      data-chapter="essentials"
      aria-labelledby="ws-essentials-heading"
      className="space-y-3"
    >
      <div className="flex items-center gap-2">
        <SectionDiamond />
        <h2
          id="ws-essentials-heading"
          className="font-body text-xs font-bold uppercase tracking-[0.14em] text-[#5A2C26]"
        >
          Prerequisites &amp; Policies
        </h2>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-5 xl:gap-6">
        {workshop.prerequisites_json.length > 0 && (
          <div className="space-y-2 min-w-0">
            <h3 className="font-body text-xs font-bold uppercase tracking-wider text-[#261012]">
              Prerequisites
            </h3>
            <ul className="list-disc pl-5 space-y-1.5 text-sm sm:text-[15px] font-body text-[#261012] leading-relaxed">
              {workshop.prerequisites_json.map((item, idx) => (
                <li key={idx} className="break-words">
                  {item}
                </li>
              ))}
            </ul>
          </div>
        )}

        {workshop.policies_json.length > 0 && (
          <div className="space-y-2 min-w-0 sm:pl-6 sm:border-l sm:border-[#4C2325]/25 lg:pl-0 lg:border-l-0 xl:pl-6 xl:border-l xl:border-[#4C2325]/25">
            <h3 className="font-body text-xs font-bold uppercase tracking-wider text-[#261012]">
              Policies &amp; Guidelines
            </h3>
            <ul className="space-y-2 text-sm sm:text-[15px] font-body text-[#261012] leading-relaxed">
              {workshop.policies_json.map((policy, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <ShieldCheck
                    className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words">{policy}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );

  const contactsBlock = workshop.coordinators_json.length > 0 && (
    <section
      data-chapter="contacts"
      aria-labelledby="ws-contacts-heading"
      className="space-y-3"
    >
      <div className="flex items-center gap-2">
        <SectionDiamond />
        <h2
          id="ws-contacts-heading"
          className="font-body text-xs font-bold uppercase tracking-[0.14em] text-[#5A2C26]"
        >
          Student Coordinators
        </h2>
      </div>

      {/* Continuous bottom dashed hairline instead of disconnected per-card lines */}
      <div className="pb-3 border-b border-dashed border-[#4C2325]/35 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-4">
        {workshop.coordinators_json.map((poc, idx) => {
          const waHref = toWaHref(poc.whatsapp || poc.phone);
          return (
            <div key={`${poc.name}-${poc.phone}-${idx}`} className="space-y-1.5 min-w-0">
              <p className="font-body text-base font-bold text-[#261012] break-words leading-tight">
                {poc.name}
              </p>
              <p className="font-body text-xs font-medium text-[#5A2C26] tabular-nums break-words">
                {poc.role ? `${poc.role} · ` : ''}
                {poc.phone}
              </p>
              <div className="flex items-center gap-2 pt-1">
                <a
                  href={`tel:${poc.phone}`}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 border border-[#7D1708]/55 bg-[#F7EFE6]/55 font-body text-xs font-bold uppercase tracking-wider text-[#7D1708] hover:bg-[#7D1708] hover:text-[var(--color-light)] transition-colors duration-150"
                >
                  <Phone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Call</span>
                </a>
                {waHref && (
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 border border-[#1F3814]/55 bg-[#F7EFE6]/55 font-body text-xs font-bold uppercase tracking-wider text-[#1F3814] hover:bg-[#1F3814] hover:text-[var(--color-light)] transition-colors duration-150"
                  >
                    <MessageCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>WhatsApp</span>
                  </a>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );

  const offerInkNote = applicableGroupRules.length > 0 && (
    <div className="space-y-1 border-l-2 border-[var(--color-primary)] pl-3">
      <p className="font-body text-xs font-bold uppercase tracking-wider text-[#7D1708]">
        Group Offer
      </p>
      {applicableGroupRules.slice(0, 2).map((rule) => (
        <p key={rule.id} className="font-body text-xs text-[#261012] leading-snug">
          {rule.discount_paise != null ? (
            <>
              Book {rule.min_qty}+ seats for this workshop &amp;{' '}
              <span className="font-bold text-[#7D1708] whitespace-nowrap">
                save <CurrencyAmount paise={rule.discount_paise} />
              </span>
            </>
          ) : rule.fixed_bundle_price_paise != null ? (
            <>
              Book {rule.min_qty} seats for{' '}
              <span className="font-bold text-[#7D1708] whitespace-nowrap">
                <CurrencyAmount paise={rule.fixed_bundle_price_paise} />
              </span>
            </>
          ) : (
            rule.name
          )}
        </p>
      ))}
    </div>
  );

  const regStatusInkNotice = myReg && (
    <div className="border border-[#4C2325]/65 bg-[#F7EFE6]/50 p-3 space-y-1.5">
      <p className="font-body text-xs font-bold uppercase tracking-wider text-[#7D1708]">
        {formatOrderStatusLabel(myReg.status)}
      </p>
      <div className="flex items-center justify-between gap-2">
        <span className="font-body text-xs font-bold text-[#261012] tabular-nums break-all">
          {myReg.pass_code}
        </span>
        <button
          type="button"
          onClick={() => void handleCopyPass(myReg.pass_code)}
          aria-label="Copy pass ID"
          className="shrink-0 inline-flex items-center gap-1 min-h-[44px] px-2.5 border border-[#4C2325]/70 text-xs font-body font-bold text-[#261012] cursor-pointer hover:bg-[#4C2325] hover:text-[var(--color-light)]"
        >
          {copiedPass ? (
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
  );

  return (
    <div className="flex-1 pt-[4.75rem] md:pt-[5.5rem] pb-24 lg:pb-6 px-3 sm:px-5 md:px-6 lg:px-8 max-w-6xl w-full mx-auto font-body text-[var(--text-primary)] space-y-3 sm:space-y-3.5 overflow-x-clip min-w-0">
      {/* Floating dark-ember Back button */}
      <div className="flex items-center justify-between gap-3">
        <Link
          to={backTo}
          className="inline-flex items-center gap-2 min-h-[44px] px-3.5 sm:px-4 py-2 rounded-none border border-[var(--color-muted)]/55 bg-[#0F0E0D]/[0.74] font-body text-xs font-bold uppercase tracking-wider text-[var(--color-light)] shadow-[var(--shadow-soft)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">Workshops</span>
          <span className="hidden sm:inline">Back to Workshops</span>
        </Link>
      </div>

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

      {/* Single-mounted Codex: renders ONLY desktop Living Scroll OR mobile Tabbed Codex */}
      {isDesktop ? (
        <WorkshopParchmentCodex
          as="article"
          sheetKey={`ws-codex-${workshop.slug}`}
          seed={202700 + (workshop.id % 97)}
          className="ws-living-codex-frame w-full"
          innerClassName="ws-codex-inner-compact h-full min-h-0"
        >
          <div className="ws-living-codex-grid">
            {/* LEFT ZONE — Lit-Fuse Chapter Rail + Feathered Scroll Manuscript (~64%) */}
            <div
              ref={leftZoneRef}
              className="ws-living-codex-left pr-6 xl:pr-8 border-r border-[#4C2325]/25 relative"
            >
              {/* Lit-Fuse Chapter Rail */}
              <nav
                aria-label="Manuscript chapters"
                className="relative w-[120px] xl:w-[128px] shrink-0 pr-3 pt-1 flex flex-col gap-1"
              >
                <div className="relative pl-3.5">
                  {/* Track pinned center-to-center between first and last chapter buttons (zero dangling ends!) */}
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-[18px] bottom-[18px] w-[2px] bg-[#4C2325]/20"
                  />
                  <span
                    ref={progressBarRef}
                    aria-hidden="true"
                    className="absolute left-0 top-[18px] bottom-[18px] w-[2px] bg-[var(--color-primary)] origin-top"
                    style={{ transform: 'scaleY(0)' }}
                  />
                  <ul className="space-y-1">
                    {chapters.map((ch) => {
                      const active = activeChapter === ch.id;
                      return (
                        <li key={ch.id}>
                          <button
                            type="button"
                            onClick={() => scrollToChapter(ch.id)}
                            aria-current={active ? 'true' : undefined}
                            className={`relative w-full text-left min-h-[36px] py-1.5 font-body text-xs uppercase tracking-wide whitespace-nowrap cursor-pointer transition-colors duration-150 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)] ${
                              active
                                ? 'font-bold text-[#261012]'
                                : 'font-medium text-[#5A2C26] hover:text-[#261012]'
                            }`}
                          >
                            {active && (
                              <span
                                aria-hidden="true"
                                className="absolute -left-[17px] top-1/2 -translate-y-1/2 w-[8px] h-[8px] rotate-45 bg-[var(--color-primary)]"
                              />
                            )}
                            <span>{ch.label}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </nav>

              {/* Feathered Scroll Window (zero-re-render CSS var mask-image!) */}
              <div className="relative flex-1 min-w-0 min-h-0">
                <div
                  ref={scrollPaneRef}
                  role="region"
                  tabIndex={0}
                  data-scroll-edge="top"
                  aria-label="Workshop manuscript"
                  className="ws-living-codex-scrollpane ws-codex-scroll relative pr-3 pb-12 space-y-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]"
                >
                  {overviewBlock}
                  {timelineBlock && (
                    <div className="pt-5 border-t border-[#4C2325]/22">{timelineBlock}</div>
                  )}
                  {speakerBlock && (
                    <div className="pt-5 border-t border-[#4C2325]/22">{speakerBlock}</div>
                  )}
                  {essentialsBlock && (
                    <div className="pt-5 border-t border-[#4C2325]/22">{essentialsBlock}</div>
                  )}
                  {contactsBlock && (
                    <div className="pt-5 border-t border-[#4C2325]/22">{contactsBlock}</div>
                  )}
                </div>

                {/* Feathered pulsing ink scroll cue (pure CSS opacity controlled by data-scrolled) */}
                <div
                  aria-hidden="true"
                  className="ws-scroll-cue-wrap pointer-events-none absolute bottom-1 inset-x-0 flex justify-center"
                >
                  <span className="ws-scroll-cue inline-flex items-center gap-1 font-body text-xs font-bold uppercase tracking-wider text-[#5A2C26] bg-gradient-to-r from-transparent via-[#F4DEC0]/95 to-transparent px-5 py-0.5">
                    <span>Scroll manuscript</span>
                    <ArrowDown className="w-3.5 h-3.5 text-[var(--color-primary)]" />
                  </span>
                </div>
              </div>
            </div>

            {/* RIGHT ZONE — Pinned Static Pass Stub (~36%, clean top-to-bottom rhythm with zero dead void) */}
            <aside className="ws-living-codex-right ws-codex-scroll pl-6 xl:pl-8 justify-start lg:gap-3.5 xl:gap-5 ws-stub-compact">
              <div className="ws-stub-top space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-none border border-[#4C2325]/65 px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wider text-[#261012]">
                    <span className="w-2 h-2 bg-[var(--color-primary)] shrink-0" aria-hidden="true" />
                    <span>{workshop.format === 'HANDS_ON' ? 'Hands-On' : 'Demo'}</span>
                  </span>
                  <span className="inline-flex items-center rounded-none border border-[#4C2325]/70 px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wider text-[#5A2C26]">
                    {workshop.difficulty}
                  </span>
                </div>

                <div>
                  <h1
                    className="font-display font-bold tracking-tight text-[#261012] leading-[1.2] break-words"
                    style={{ fontSize: 'clamp(1.3rem, 1.8vw, 1.8rem)' }}
                  >
                    {workshop.title}
                  </h1>
                  <span
                    aria-hidden="true"
                    className="mt-2.5 block w-14 h-[3px] bg-[var(--color-primary)] rounded-none"
                  />
                </div>

                {workshop.subtitle && (
                  <p className="font-body text-sm text-[#5A2C26] leading-relaxed line-clamp-3">
                    {workshop.subtitle}
                  </p>
                )}

                <dl className="ws-stub-dl pt-3 border-t border-dashed border-[#4C2325]/45 space-y-2.5 text-sm">
                  <div className="flex items-start gap-2.5">
                    <Calendar
                      className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <dt className="sr-only">Date</dt>
                      <dd className="font-body font-bold text-[#261012] tabular-nums leading-snug">
                        {formatWorkshopDate(workshop.date)}
                      </dd>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <Clock
                      className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <dt className="sr-only">Time</dt>
                      <dd className="font-body text-xs sm:text-sm font-semibold text-[#5A2C26] tabular-nums leading-snug">
                        {formatTime12h(workshop.start_time)}–{formatTime12h(workshop.end_time)}
                        {duration ? ` (${duration})` : ''}
                      </dd>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <MapPin
                      className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <dt className="sr-only">Venue</dt>
                      <dd className="font-body text-sm font-semibold text-[#261012] leading-snug break-words">
                        {workshop.venue}
                      </dd>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <Users
                      className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]"
                      aria-hidden="true"
                    />
                    <dt className="sr-only">Seats Remaining</dt>
                    <dd className="font-body text-sm font-semibold text-[#261012] tabular-nums leading-snug">
                      {workshop.is_sold_out
                        ? 'Sold Out'
                        : `${workshop.available_seats} / ${workshop.capacity} seats open`}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="ws-stub-footer pt-4 border-t border-dashed border-[#4C2325]/45 space-y-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-body text-xs font-bold uppercase tracking-widest text-[#5A2C26]">
                    Registration Fee
                  </span>
                  <CurrencyAmount
                    paise={workshop.fee_paise}
                    className="text-3xl font-bold text-[#261012] leading-none"
                  />
                </div>

                {offerInkNote}
                {regStatusInkNotice}

                <button
                  type="button"
                  disabled={workshop.is_sold_out}
                  onClick={handleRegisterClick}
                  className="w-full min-h-[48px] px-5 py-3 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[var(--color-secondary)] hover:text-[var(--color-support)] hover:border-[var(--color-secondary)] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {ctaLabel}
                </button>

                <p className="text-xs font-body text-[#5A2C26] leading-snug">
                  Seats held for 7 min during UPI checkout. Carry your college ID.
                </p>
              </div>
            </aside>
          </div>
        </WorkshopParchmentCodex>
      ) : (
        /* MOBILE & TABLET (<1024px) — Box-Free Tabbed Ink Codex on crisp cream vellum */
        <WorkshopParchmentCodex
          as="article"
          sheetKey={`ws-codex-mob-${workshop.slug}`}
          seed={202700 + (workshop.id % 97)}
          className="w-full"
          innerClassName="space-y-4"
        >
          <header className="space-y-2.5 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 rounded-none border border-[#4C2325]/65 px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wider text-[#261012]">
                <span className="w-2 h-2 bg-[var(--color-primary)] shrink-0" aria-hidden="true" />
                <span>{workshop.format === 'HANDS_ON' ? 'Hands-On' : 'Demo'}</span>
              </span>
              <span className="inline-flex items-center rounded-none border border-[#4C2325]/70 px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wider text-[#5A2C26]">
                {workshop.difficulty}
              </span>
            </div>

            <div>
              <h1
                className="font-display font-bold tracking-tight text-[#261012] leading-[1.22] [overflow-wrap:anywhere]"
                style={{ fontSize: 'clamp(1.22rem, 4vw, 1.72rem)' }}
              >
                {workshop.title}
              </h1>
              <span
                aria-hidden="true"
                className="mt-2 block w-14 h-[3px] bg-[var(--color-primary)] rounded-none"
              />
            </div>

            {workshop.subtitle && (
              <p className="text-sm font-body text-[#5A2C26] leading-relaxed [overflow-wrap:anywhere]">
                {workshop.subtitle}
              </p>
            )}
          </header>

          <dl className="pt-3 border-t border-dashed border-[#4C2325]/40 grid grid-cols-1 min-[360px]:grid-cols-2 gap-x-3 gap-y-2.5 text-sm">
            <div className="flex items-start gap-2 min-w-0">
              <Calendar className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]" aria-hidden="true" />
              <dd className="font-body font-bold text-[#261012] tabular-nums leading-snug min-w-0">
                <span className="block">{formatWorkshopDate(workshop.date)}</span>
                <span className="block text-xs font-semibold text-[#5A2C26] mt-0.5 break-words">
                  {formatTime12h(workshop.start_time)}–{formatTime12h(workshop.end_time)}
                  {duration ? ` (${duration})` : ''}
                </span>
              </dd>
            </div>

            <div className="flex items-start gap-2 min-w-0">
              <Users className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]" aria-hidden="true" />
              <dd className="font-body text-sm font-bold text-[#261012] tabular-nums leading-snug">
                {workshop.is_sold_out ? (
                  'Sold Out'
                ) : (
                  <>
                    <span className="block">{workshop.available_seats} seats open</span>
                    <span className="block text-xs font-semibold text-[#5A2C26] mt-0.5">
                      of {workshop.capacity} capacity
                    </span>
                  </>
                )}
              </dd>
            </div>

            <div className="flex items-start gap-2 min-w-0 min-[360px]:col-span-2 pt-2 border-t border-[#4C2325]/15">
              <MapPin className="w-4 h-4 shrink-0 mt-[3px] text-[#7D1708]" aria-hidden="true" />
              <dd className="font-body text-sm font-semibold text-[#261012] leading-snug [overflow-wrap:anywhere] min-w-0">
                {workshop.venue}
              </dd>
            </div>
          </dl>

          {offerInkNote}
          {regStatusInkNotice}

          {/* Seamless opaque sticky tab bar matching sampled vellum tones (clears 59px/71px Navbar) */}
          <div
            ref={mobileTabListRef}
            role="tablist"
            aria-label="Workshop details sections"
            className={`ws-mobile-tablist sticky top-[59px] md:top-[71px] scroll-mt-[59px] md:scroll-mt-[71px] z-20 mx-0 px-0 grid border-b border-[#4C2325]/35 gap-0.5 ${
              workshop.syllabus_json.length > 0 ? 'grid-cols-3' : 'grid-cols-2'
            }`}
          >
            {(
              [
                { id: 'overview', label: 'Overview' },
                ...(workshop.syllabus_json.length > 0
                  ? [{ id: 'timeline' as MobileTabId, label: 'Timeline' }]
                  : []),
                { id: 'info', label: 'Info' },
              ] as Array<{ id: MobileTabId; label: string }>
            ).map((tab) => {
              const active = mobileTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`ws-mob-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`ws-mob-panel-${tab.id}`}
                  aria-label={tab.id === 'info' ? 'Speaker, prerequisites, policies, and coordinators' : undefined}
                  onClick={() => handleMobileTabChange(tab.id)}
                  className={`min-h-[44px] px-1.5 py-2 text-center font-body text-xs uppercase tracking-wide whitespace-nowrap cursor-pointer border-b-2 transition-colors duration-150 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-primary)] ${
                    active
                      ? 'border-[var(--color-primary)] font-bold text-[#261012]'
                      : 'border-transparent font-semibold text-[#5A2C26] hover:text-[#261012]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div
            id={`ws-mob-panel-${mobileTab}`}
            role="tabpanel"
            aria-labelledby={`ws-mob-tab-${mobileTab}`}
            className="pt-1 space-y-5"
          >
            {mobileTab === 'overview' && overviewBlock}
            {mobileTab === 'timeline' && timelineBlock}
            {mobileTab === 'info' && (
              <>
                {speakerBlock}
                {essentialsBlock && (
                  <div className="pt-4 border-t border-dashed border-[#4C2325]/40">
                    {essentialsBlock}
                  </div>
                )}
                {contactsBlock && (
                  <div className="pt-4 border-t border-dashed border-[#4C2325]/40">
                    {contactsBlock}
                  </div>
                )}
              </>
            )}
          </div>
        </WorkshopParchmentCodex>
      )}

      {/* Mobile Sticky Bottom Summary Bar (z-40, Charred Clay, safe-area inset aware) */}
      {!isDesktop && (
        <div className="fixed bottom-0 inset-x-0 z-40 border-t border-[var(--color-accent)] bg-[var(--color-base)] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[var(--shadow-soft)]">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-lg font-bold text-[var(--color-accent)] leading-tight">
                <CurrencyAmount paise={workshop.fee_paise} />
              </p>
              <p className="font-body text-xs text-[var(--color-muted)] truncate tabular-nums">
                {workshop.is_sold_out ? 'Sold out' : `${workshop.available_seats} left`}
              </p>
            </div>
            <button
              type="button"
              disabled={workshop.is_sold_out}
              onClick={handleRegisterClick}
              className="shrink-0 min-h-[44px] px-5 py-2.5 rounded-none border border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)] font-body text-xs uppercase tracking-wider font-bold cursor-pointer hover:bg-[var(--color-secondary)] hover:text-[var(--color-support)] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {ctaLabel}
            </button>
          </div>
        </div>
      )}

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
            workshops={modalWorkshops}
            discountRules={discountRules}
            initialWorkshopIds={initialWorkshopIds}
            resumeIntentId={resumeIntentId}
            onViewMyRegistrations={() => {
              setCheckoutOpen(false);
              setResumeIntentId(null);
              navigate('/workshops?view=mine');
            }}
            onOrderSubmitted={() => {
              invalidateWorkshopsCache();
              syncSavedIntent();
              void loadDetail({ silent: true });
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
