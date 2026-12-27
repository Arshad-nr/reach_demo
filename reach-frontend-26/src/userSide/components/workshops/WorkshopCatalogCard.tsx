import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Braces,
  Cloud,
  Code2,
  Cog,
  Cpu,
  Database,
  Network,
  Shield,
  Smartphone,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import {
  formatTime12h,
  formatWorkshopShortDate,
  prefetchWorkshopBySlug,
  type PublicWorkshop,
} from '../../../services/workshopsApi';

let detailChunkPrefetched = false;
function prefetchWorkshopDetailChunk(): void {
  if (detailChunkPrefetched) return;
  detailChunkPrefetched = true;
  void import('../../pages/WorkshopDetailPage').catch(() => {
    detailChunkPrefetched = false;
  });
}
import { CurrencyAmount } from './CurrencyAmount';
import { WorkshopParchmentPass } from './WorkshopParchmentShell';
import './workshops.css';

export interface WorkshopCatalogCardProps {
  workshop: PublicWorkshop;
  onNavigate?: () => void;
  /** Passed from parent so cards don't create 6 separate router context subscriptions */
  returnTo: string;
  /** Stagger index (0..5) for Ember Unfold entrance */
  index?: number;
}

function getTopicWatermarkIcon(
  workshop: PublicWorkshop,
): React.ComponentType<{ className?: string; strokeWidth?: number; 'aria-hidden'?: boolean }> {
  const hay = `${workshop.slug} ${workshop.title}`.toLowerCase();
  if (/(mobile|flutter|android|ios|fps)/.test(hay)) return Smartphone;
  if (/(react|design|a11y|frontend|css)/.test(hay)) return Code2;
  if (/(security|owasp|cyber|auth|xss)/.test(hay)) return Shield;
  if (/(postgres|database|sql|dbms|index)/.test(hay)) return Database;
  if (/(kubernetes|k8s|cloud|docker|container)/.test(hay)) return Cloud;
  if (/(vision|neural|\bml\b|edge)/.test(hay)) return Network;
  if (/(genai|llm|rag|\bai\b)/.test(hay)) return Cpu;
  if (/(ebpf|linux|kernel|trace|cli)/.test(hay)) return Terminal;
  if (/(compiler|llvm|\bast\b|ir\b)/.test(hay)) return Braces;
  if (/(rust|high-throughput|system)/.test(hay)) return Cog;
  return workshop.format === 'DEMO' ? Sparkles : Wrench;
}

// Shared module-level matchMedia store (2 listeners across all cards instead of 2 per card!)
let tiltFineMq: MediaQueryList | null = null;
let tiltReduceMq: MediaQueryList | null = null;
const tiltSubscribers = new Set<(enabled: boolean) => void>();
let tiltListenerAttached = false;

function computeCanTilt(): boolean {
  if (typeof window === 'undefined') return false;
  if (!tiltFineMq) tiltFineMq = window.matchMedia('(hover: hover) and (pointer: fine)');
  if (!tiltReduceMq) tiltReduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  return tiltFineMq.matches && !tiltReduceMq.matches;
}

function notifyTiltSubscribers() {
  const next = computeCanTilt();
  tiltSubscribers.forEach((cb) => cb(next));
}

function subscribeCanTilt(cb: (enabled: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const initial = computeCanTilt();
  cb(initial);
  tiltSubscribers.add(cb);
  if (!tiltListenerAttached && tiltFineMq && tiltReduceMq) {
    tiltFineMq.addEventListener('change', notifyTiltSubscribers);
    tiltReduceMq.addEventListener('change', notifyTiltSubscribers);
    tiltListenerAttached = true;
  }
  return () => {
    tiltSubscribers.delete(cb);
    if (tiltSubscribers.size === 0 && tiltListenerAttached && tiltFineMq && tiltReduceMq) {
      tiltFineMq.removeEventListener('change', notifyTiltSubscribers);
      tiltReduceMq.removeEventListener('change', notifyTiltSubscribers);
      tiltListenerAttached = false;
    }
  };
}

/**
 * Floating Burnt-Parchment "Masterclass Pass" card (strictly sharp `rounded-none`, React.memo).
 * - Compositor-only ember aura (static radial glow fading opacity 0->1; zero animated drop-shadow!)
 * - Compositor-only pre-feathered torchlight sheen moved via translate3d (zero blur/blend storm!)
 * - Top-aligned titles lock horizontal baselines across 1-line & 2-line neighbors
 * - Stacked short date + time eliminates double-truncation across 320px–1440px
 */
export const WorkshopCatalogCard: React.FC<WorkshopCatalogCardProps> = React.memo(
  ({ workshop, onNavigate, returnTo, index = 0 }) => {
    const WatermarkIcon = getTopicWatermarkIcon(workshop);
    const tiltRef = useRef<HTMLDivElement | null>(null);
    const sheenRef = useRef<HTMLSpanElement | null>(null);
    const rectRef = useRef<DOMRect | null>(null);
    const rafRef = useRef<number>(0);
    const canTiltRef = useRef<boolean>(false);

    useEffect(() => {
      const unsubscribe = subscribeCanTilt((enabled) => {
        canTiltRef.current = enabled;
      });
      return () => {
        unsubscribe();
        if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      };
    }, []);

    const handlePointerEnter = (e: React.PointerEvent<HTMLElement>) => {
      prefetchWorkshopDetailChunk();
      prefetchWorkshopBySlug(workshop.slug);
      if (e.pointerType !== 'mouse' || !canTiltRef.current || !tiltRef.current) return;
      rectRef.current = tiltRef.current.getBoundingClientRect();
      tiltRef.current.setAttribute('data-tilting', 'true');
    };

    const handleFocus = () => {
      prefetchWorkshopDetailChunk();
      prefetchWorkshopBySlug(workshop.slug);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'mouse' || !canTiltRef.current || !tiltRef.current) return;
      const node = tiltRef.current;
      const sheen = sheenRef.current;
      const rect = rectRef.current ?? node.getBoundingClientRect();
      rectRef.current = rect;
      const lx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const ly = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const px = lx / Math.max(1, rect.width);
      const py = ly / Math.max(1, rect.height);
      const ry = ((px - 0.5) * 4.5).toFixed(2); // max ±2.25deg
      const rx = ((0.5 - py) * 4.5).toFixed(2);
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = window.requestAnimationFrame(() => {
        node.style.setProperty('--ws-rx', `${rx}deg`);
        node.style.setProperty('--ws-ry', `${ry}deg`);
        node.style.setProperty('--ws-ty', '-4px');
        if (sheen) {
          sheen.style.setProperty('--ws-dx', `${lx.toFixed(1)}px`);
          sheen.style.setProperty('--ws-dy', `${ly.toFixed(1)}px`);
        }
      });
    };

    const handlePointerLeave = () => {
      rectRef.current = null;
      if (!tiltRef.current) return;
      const node = tiltRef.current;
      node.removeAttribute('data-tilting');
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = window.requestAnimationFrame(() => {
        node.style.setProperty('--ws-rx', '0deg');
        node.style.setProperty('--ws-ry', '0deg');
        node.style.setProperty('--ws-ty', '0px');
      });
    };

    const fillingFast =
      !workshop.is_sold_out &&
      workshop.available_seats < workshop.capacity &&
      workshop.available_seats <= Math.max(5, Math.floor(workshop.capacity * 0.2));
    const myReg = workshop.my_registration;

    const availabilityLabel = workshop.is_sold_out
      ? 'Sold Out'
      : fillingFast
        ? `${workshop.available_seats} Left`
        : `${workshop.available_seats} Open`;

    const availabilityClass = workshop.is_sold_out
      ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-light)]'
      : fillingFast
        ? 'border-[#7D1708] bg-[#F7EFE6]/60 text-[#7D1708]'
        : 'border-[#4C2325]/65 bg-[#F7EFE6]/40 text-[#261012]';

    const outerClasses = [
      'ws-pass-enter group relative block h-full w-full min-w-0 rounded-none text-left active:scale-[0.985] md:active:scale-100 motion-reduce:active:scale-100',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]',
    ].join(' ');

    const passContent = (
      <div className="relative h-full w-full">
        {/* Static compositor-only ember aura behind card (opacity transitions only!) */}
        <span
          aria-hidden="true"
          className="ws-pass-glow absolute -inset-3 z-0"
        />

        <div ref={tiltRef} className="ws-pass-tilt relative z-10 h-full w-full rounded-none">
          <WorkshopParchmentPass
            as="div"
            sheetKey={`ws-pass-${workshop.id}`}
            seed={202700 + (workshop.id % 97)}
            className="h-full"
            innerClassName="relative flex flex-col h-full min-h-[178px] md:min-h-[214px] min-w-0"
          >
            {/* Pre-feathered static torchlight sheen moved ONLY with translate3d */}
            <span
              aria-hidden="true"
              className="ws-pass-sheen-wrap absolute inset-[12px] md:inset-[20px] z-0"
            >
              <span ref={sheenRef} className="ws-pass-sheen block" />
            </span>

            {/* Faint engraved topic watermark behind right side */}
            <WatermarkIcon
              aria-hidden={true}
              strokeWidth={1.3}
              className="pointer-events-none absolute right-4 sm:right-5 top-1/2 -translate-y-1/2 w-20 h-20 sm:w-[100px] sm:h-[100px] text-[#4C2325] opacity-[0.06] sm:opacity-[0.07] select-none z-0"
            />

            {/* Row 1 — Top Meta Strip: tiny crimson square + format left; pressed-ink seat stamp right */}
            <div className="relative z-10 flex items-center justify-between gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 font-body text-xs font-bold uppercase tracking-wide text-[#261012] shrink-0 whitespace-nowrap">
                <span
                  className="w-2 h-2 shrink-0 bg-[var(--color-primary)] rounded-none"
                  aria-hidden="true"
                />
                <span>{workshop.format === 'HANDS_ON' ? 'Hands-On' : 'Demo'}</span>
              </span>

              <div className="flex items-center justify-end gap-1 min-w-0">
                {myReg && (
                  <span
                    className={`inline-flex items-center rounded-none border px-1.5 py-0.5 font-body text-xs font-bold uppercase tracking-normal leading-tight whitespace-nowrap ${
                      myReg.status === 'APPROVED'
                        ? 'border-[#1F3814] bg-[#1F3814] text-[var(--color-light)]'
                        : 'border-[#4C2325] bg-[#4C2325] text-[var(--color-warning)]'
                    }`}
                  >
                    {myReg.status === 'APPROVED' ? 'Reg.' : 'Pending'}
                  </span>
                )}
                <span
                  className={`inline-flex items-center rounded-none border px-2 py-0.5 font-body text-xs font-bold uppercase tracking-wide leading-tight whitespace-nowrap tabular-nums ${availabilityClass}`}
                >
                  {availabilityLabel}
                </span>
              </div>
            </div>

            {/* Row 2 — Focal Title Zone: top-aligned so neighbor rows lock horizontal datums! */}
            <div className="relative z-10 flex-1 flex flex-col justify-start pt-3.5 md:pt-4 pb-3 min-w-0">
              <h2 className="font-body text-[1.03rem] sm:text-[1.125rem] font-bold leading-snug text-[#261012] line-clamp-2 break-words max-w-[88%] sm:max-w-[84%]">
                {workshop.title}
              </h2>
              <span
                aria-hidden="true"
                className="mt-2.5 block w-8 h-[2px] bg-[var(--color-primary)] rounded-none origin-left transition-transform duration-200 ease-out motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-x-[1.75]"
              />
            </div>

            {/* Row 3 — Perforated Ticket-Stub Footer (stacked short date + time -> zero clipping on ANY width!) */}
            <div className="relative z-10 mt-auto pt-3 border-t border-dashed border-[#4C2325]/45 flex items-center justify-between gap-2.5 min-w-0">
              <div className="font-body text-xs font-medium text-[#261012] tabular-nums leading-snug min-w-0 flex flex-col">
                <span className="truncate font-semibold text-[#261012]">
                  {formatWorkshopShortDate(workshop.date)}
                </span>
                <span className="truncate text-[#5A2C26]">
                  {formatTime12h(workshop.start_time)}–{formatTime12h(workshop.end_time)}
                </span>
              </div>

              <span className="shrink-0 inline-flex items-center gap-1.5 rounded-none border px-2.5 py-1.5 text-sm font-bold leading-none transition-colors duration-200 motion-reduce:transition-none border-[var(--color-support)] bg-[var(--color-base)] text-[var(--color-accent)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-[var(--color-support)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:border-[var(--color-secondary)]">
                <CurrencyAmount paise={workshop.fee_paise} />
                <ArrowRight
                  className="w-3.5 h-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </span>
            </div>
          </WorkshopParchmentPass>
        </div>
      </div>
    );

    const animStyle = { animationDelay: `${Math.min(index, 6) * 45}ms` };

    return (
      <Link
        to={`/workshops/${encodeURIComponent(workshop.slug)}`}
        state={{ backTo: returnTo }}
        onClick={onNavigate}
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerCancel={handlePointerLeave}
        onFocus={handleFocus}
        onBlur={handlePointerLeave}
        style={animStyle}
        className={outerClasses}
      >
        {passContent}
      </Link>
    );
  },
);

WorkshopCatalogCard.displayName = 'WorkshopCatalogCard';
