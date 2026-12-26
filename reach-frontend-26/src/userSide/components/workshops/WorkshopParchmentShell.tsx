import React, { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { cn } from '../../../components/ui/cn';

export interface WorkshopParchmentShellProps {
  children: React.ReactNode;
  className?: string;
  innerClassName?: string;
  /** 'sheet' for detail/registration pages; 'pass' for compact landscape cards; 'codex' for Living Scroll */
  variant?: 'sheet' | 'pass' | 'codex';
  /** Unique seed/key for procedural fallback only */
  sheetKey?: string;
  seed?: number;
  /** Semantic element wrapper */
  as?: 'div' | 'section' | 'article' | 'header';
  ariaLabel?: string;
  ariaLabelledBy?: string;
}

const DESK_LANDSCAPE_SRC = '/workshop-desk-landscape.webp';
const DESK_PORTRAIT_SRC = '/workshop-desk-portrait.webp';
const MOBILE_PASS_SRC = '/workshop-mobile-pass.webp';
const MOBILE_CODEX_SRC = '/workshop-mobile-codex.webp';

interface ParchmentCropMeta {
  bx: number;
  by: number;
  bw: number;
  bh: number;
  sliceX: number;
  sliceY: number;
}

// Tight PIL-measured opaque bounds so torn outer edges sit flush & symmetric with CSS box
const DESK_LANDSCAPE_META: ParchmentCropMeta = {
  bx: 0,
  by: 0,
  bw: 1600,
  bh: 958,
  sliceX: 118,
  sliceY: 111,
};

const DESK_PORTRAIT_META: ParchmentCropMeta = {
  bx: 0,
  by: 0,
  bw: 968,
  bh: 1600,
  sliceX: 115,
  sliceY: 112,
};

const MOBILE_PASS_META: ParchmentCropMeta = {
  bx: 4,
  by: 29,
  bw: 995,
  bh: 535,
  sliceX: 24,
  sliceY: 24,
};

const MOBILE_CODEX_META: ParchmentCropMeta = {
  bx: 35,
  by: 37,
  bw: 687,
  bh: 1271,
  sliceX: 26,
  sliceY: 26,
};

const imageCache = new Map<string, Promise<HTMLImageElement>>();
const loadedImages = new Map<string, HTMLImageElement>();

function loadParchmentImage(src: string): Promise<HTMLImageElement> {
  const ready = loadedImages.get(src);
  if (ready) return Promise.resolve(ready);
  const existing = imageCache.get(src);
  if (existing) return existing;
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      loadedImages.set(src, img);
      resolve(img);
    };
    img.onerror = (err) => {
      imageCache.delete(src);
      reject(err);
    };
    img.src = src;
  });
  imageCache.set(src, promise);
  return promise;
}

// Shared module-level matchMedia store (1 listener across all cards instead of 6!)
const MOBILE_MQ = '(max-width: 767px)';
let mobileMqList: MediaQueryList | null = null;
function getMobileMq(): MediaQueryList | null {
  if (typeof window === 'undefined') return null;
  if (!mobileMqList) mobileMqList = window.matchMedia(MOBILE_MQ);
  return mobileMqList;
}
function subscribeMobileMq(cb: () => void): () => void {
  const mq = getMobileMq();
  if (!mq) return () => {};
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
function getMobileSnapshot(): boolean {
  return getMobileMq()?.matches ?? false;
}

/**
 * Corner sizes in CSS pixels strictly bounded <= container inner padding across ALL breakpoints
 * so text, stamps, and buttons NEVER collide with charred edges or brass corner rivets.
 */
function getCornerCss(
  variant: 'sheet' | 'pass' | 'codex',
  isMobile: boolean,
): { x: number; y: number } {
  if (isMobile) {
    return variant === 'pass' ? { x: 14, y: 14 } : { x: 16, y: 16 };
  }
  if (variant === 'pass') return { x: 24, y: 22 };
  if (variant === 'codex') return { x: 40, y: 36 };
  return { x: 42, y: 38 };
}

function drawNineSliceParchment(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dstW: number,
  dstH: number,
  cssW: number,
  cssH: number,
  scale: number,
  meta: ParchmentCropMeta,
  variant: 'sheet' | 'pass' | 'codex',
  isMobile: boolean,
) {
  const { bx, by, bw, bh, sliceX: sx, sliceY: sy } = meta;
  const sCenterW = Math.max(1, bw - sx * 2);
  const sCenterH = Math.max(1, bh - sy * 2);

  const cornerCss = getCornerCss(variant, isMobile);
  const scaleX = cssW < cornerCss.x * 2.5 ? cssW / (cornerCss.x * 2.5) : 1;
  const scaleY = cssH < cornerCss.y * 2.5 ? cssH / (cornerCss.y * 2.5) : 1;
  const cornerScale = Math.min(1, scaleX, scaleY);

  const dx = Math.max(8, Math.round(cornerCss.x * cornerScale * scale));
  const dy = Math.max(8, Math.round(cornerCss.y * cornerScale * scale));
  const dCenterW = Math.max(1, dstW - dx * 2);
  const dCenterH = Math.max(1, dstH - dy * 2);

  ctx.clearRect(0, 0, dstW, dstH);

  // Corners (1:1 aspect — zero rivet distortion)
  ctx.drawImage(img, bx, by, sx, sy, 0, 0, dx, dy);
  ctx.drawImage(img, bx + bw - sx, by, sx, sy, dstW - dx, 0, dx, dy);
  ctx.drawImage(img, bx, by + bh - sy, sx, sy, 0, dstH - dy, dx, dy);
  ctx.drawImage(img, bx + bw - sx, by + bh - sy, sx, sy, dstW - dx, dstH - dy, dx, dy);

  // Edges (single-axis smooth stretch)
  ctx.drawImage(img, bx + sx, by, sCenterW, sy, dx, 0, dCenterW, dy);
  ctx.drawImage(img, bx + sx, by + bh - sy, sCenterW, sy, dx, dstH - dy, dCenterW, dy);
  ctx.drawImage(img, bx, by + sy, sx, sCenterH, 0, dy, dx, dCenterH);
  ctx.drawImage(img, bx + bw - sx, by + sy, sx, sCenterH, dstW - dx, dy, dx, dCenterH);

  // Center (clean bright antique paper interior)
  ctx.drawImage(img, bx + sx, by + sy, sCenterW, sCenterH, dx, dy, dCenterW, dCenterH);
}

/**
 * Workshop-local responsive Burnt Parchment surface wrapper.
 * - Sync `loadedImages` cache draws instantly in `useLayoutEffect` with zero fallback flash.
 * - Uses `data-painted` DOM attribute (zero React re-renders per card on paint).
 * - Uses `offsetWidth`/`offsetHeight` (immune to 3D tilt bounding-box inflation) & skips 0x0 hidden nodes.
 * - `overflow-x-clip` preserves sticky descendants inside codex/sheet.
 */
export const WorkshopParchmentShell: React.FC<WorkshopParchmentShellProps> = ({
  children,
  className,
  innerClassName,
  variant = 'sheet',
  sheetKey = 'ws-sheet',
  seed = 202705,
  as: Tag = 'section',
  ariaLabel,
  ariaLabelledBy,
}) => {
  const containerRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isMobile = useSyncExternalStore(subscribeMobileMq, getMobileSnapshot, () => false);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === 'undefined') return undefined;

    let cancelled = false;
    let rafId = 0;
    let paintGen = 0;
    let lastW = 0;
    let lastH = 0;
    let lastSrc = '';

    const paint = () => {
      rafId = 0;
      const canvas = canvasRef.current;
      const node = containerRef.current;
      if (!canvas || !node || cancelled) return;

      // Read layout size (immune to 3D tilt transform bbox expansion) and skip hidden 0x0 nodes
      const cssW = node.offsetWidth;
      const cssH = node.offsetHeight;
      if (cssW === 0 || cssH === 0) return;

      const isPortrait = variant === 'pass' ? false : cssH > cssW * 1.15;
      const src = isMobile
        ? variant === 'pass'
          ? MOBILE_PASS_SRC
          : MOBILE_CODEX_SRC
        : isPortrait
          ? DESK_PORTRAIT_SRC
          : DESK_LANDSCAPE_SRC;
      const meta = isMobile
        ? variant === 'pass'
          ? MOBILE_PASS_META
          : MOBILE_CODEX_META
        : isPortrait
          ? DESK_PORTRAIT_META
          : DESK_LANDSCAPE_META;

      const qW = Math.ceil(cssW / 16) * 16;
      const qH = Math.ceil(cssH / 16) * 16;
      if (qW === lastW && qH === lastH && src === lastSrc) return;
      lastW = qW;
      lastH = qH;
      lastSrc = src;
      const myGen = ++paintGen;

      const maxDim = 1600;
      const rawDpr = Math.min(1.5, Math.max(1, window.devicePixelRatio || 1));
      const scale = Math.min(rawDpr, maxDim / qW, maxDim / qH);
      const texW = Math.max(160, Math.round(qW * scale));
      const texH = Math.max(100, Math.round(qH * scale));

      const applyImg = (img: HTMLImageElement) => {
        if (cancelled || myGen !== paintGen || !canvasRef.current || !containerRef.current) return;
        const target = canvasRef.current;
        target.width = texW;
        target.height = texH;
        const ctx = target.getContext('2d');
        if (!ctx) return;
        drawNineSliceParchment(ctx, img, texW, texH, qW, qH, scale, meta, variant, isMobile);
        containerRef.current.setAttribute('data-painted', 'true');
      };

      const syncImg = loadedImages.get(src);
      if (syncImg) {
        applyImg(syncImg);
        return;
      }

      void loadParchmentImage(src)
        .then(applyImg)
        .catch(() => {
          // Dynamically import procedural fallback only if WebP fetch fails
          void import('../general/burntPaperUtils').then(({ createBurntParchmentCanvas }) => {
            if (cancelled || myGen !== paintGen || !canvasRef.current || !containerRef.current) {
              return;
            }
            const target = canvasRef.current;
            const padX = Math.max(14, Math.min(34, Math.round(texW * 0.04)));
            const padY = Math.max(14, Math.min(34, Math.round(texH * 0.05)));
            const fallback = createBurntParchmentCanvas(
              texW,
              texH,
              scale,
              { left: padX, top: padY, right: texW - padX, bottom: texH - padY },
              Math.round(14 * scale),
              `${sheetKey}-${seed}`,
              seed,
            );
            target.width = texW;
            target.height = texH;
            const ctx = target.getContext('2d');
            if (ctx) {
              ctx.clearRect(0, 0, texW, texH);
              ctx.drawImage(fallback, 0, 0, texW, texH);
              containerRef.current.setAttribute('data-painted', 'true');
            }
          });
        });
    };

    const schedule = () => {
      if (!rafId) rafId = window.requestAnimationFrame(paint);
    };

    paint();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(schedule);
      observer.observe(el);
      return () => {
        cancelled = true;
        if (rafId) window.cancelAnimationFrame(rafId);
        observer.disconnect();
      };
    }

    window.addEventListener('resize', schedule);
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', schedule);
    };
  }, [sheetKey, seed, variant, isMobile]);

  useEffect(() => {
    // Pre-warm both mobile/desktop textures isn't needed; only mark initial fallback cleanly
    if (containerRef.current && !containerRef.current.hasAttribute('data-painted')) {
      containerRef.current.setAttribute('data-painted', 'false');
    }
  }, []);

  // Safe inner padding strictly >= cornerCss across ALL breakpoints (zero scorch/rivet collision)
  const paddingClass =
    variant === 'pass'
      ? 'px-5 py-4 md:px-7 md:py-6'
      : variant === 'codex'
        ? 'px-5 py-5 md:px-11 md:py-10 lg:px-12 lg:py-10'
        : 'px-5 py-5 md:px-11 md:py-10 lg:px-12 lg:py-10';

  return (
    <Tag
      ref={containerRef as React.RefObject<never>}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn(
        'ws-parchment-shell relative min-w-0 rounded-none overflow-x-clip',
        isMobile ? 'ws-parchment-mobile-fallback' : 'ws-parchment-desk-fallback',
        className,
      )}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="ws-parchment-canvas pointer-events-none absolute inset-0 w-full h-full select-none"
      />
      <div
        className={cn(
          'relative z-10 min-w-0 w-full text-[#261012]',
          paddingClass,
          innerClassName,
        )}
      >
        {children}
      </div>
    </Tag>
  );
};

/** Semantic alias for listing Masterclass Pass cards */
export const WorkshopParchmentPass: React.FC<Omit<WorkshopParchmentShellProps, 'variant'>> = (
  props,
) => <WorkshopParchmentShell {...props} variant="pass" />;

/** Semantic alias for the `/workshops/:slug` Living Scroll Codex frame */
export const WorkshopParchmentCodex: React.FC<Omit<WorkshopParchmentShellProps, 'variant'>> = (
  props,
) => <WorkshopParchmentShell {...props} variant="codex" />;
