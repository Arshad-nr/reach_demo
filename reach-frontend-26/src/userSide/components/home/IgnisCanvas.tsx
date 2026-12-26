import { useEffect, useRef } from 'react';

const FALLBACK_EMBER_COLORS = ['#D8402C', '#F2A93C', '#F5C84C'];

export interface IgnisCanvasProps {
  /** Pause the canvas requestAnimationFrame loop when false (e.g. modal open). */
  enabled?: boolean;
}

export function IgnisCanvas({ enabled = true }: IgnisCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const enabledRef = useRef(enabled);
  const syncLoopRef = useRef<(() => void) | null>(null);

  // Mount canvas engine once so pausing/resuming modals never wipes the frame buffer or jumps embers
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const styles = getComputedStyle(document.documentElement);
    const emberColors = [
      styles.getPropertyValue('--color-primary').trim() || FALLBACK_EMBER_COLORS[0],
      styles.getPropertyValue('--color-secondary').trim() || FALLBACK_EMBER_COLORS[1],
      styles.getPropertyValue('--color-accent').trim() || FALLBACK_EMBER_COLORS[2],
    ];

    const motionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    let animId = 0;
    let isDisposed = false;
    let isTabVisible = typeof document !== 'undefined' ? !document.hidden : true;
    let prefersReducedMotion = motionQuery ? motionQuery.matches : false;

    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const createEmber = (randomY = false) => ({
      x: Math.random() * width,
      y: randomY ? Math.random() * height : height + Math.random() * 60,
      radius: Math.random() * 2.2 + 0.8,
      speedY: Math.random() * 0.85 + 0.3,
      driftX: (Math.random() - 0.5) * 0.45,
      alpha: Math.random() * 0.65 + 0.2,
      color: emberColors[Math.floor(Math.random() * emberColors.length)],
    });

    const embers = Array.from({ length: 42 }, () => createEmber(true));

    const drawStatic = () => {
      ctx.clearRect(0, 0, width, height);
      for (const ember of embers) {
        ctx.globalAlpha = ember.alpha;
        ctx.fillStyle = ember.color;
        ctx.beginPath();
        ctx.arc(ember.x, ember.y, ember.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const handleResize = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
      drawStatic();
    };

    const stopLoop = () => {
      if (animId) {
        cancelAnimationFrame(animId);
        animId = 0;
      }
    };

    const render = () => {
      if (isDisposed || !enabledRef.current || !isTabVisible || prefersReducedMotion) {
        animId = 0;
        return;
      }
      ctx.clearRect(0, 0, width, height);
      for (const ember of embers) {
        ember.y -= ember.speedY;
        ember.x += ember.driftX;
        if (ember.y < -10) {
          Object.assign(ember, createEmber(false));
        }
        ctx.globalAlpha = ember.alpha;
        ctx.fillStyle = ember.color;
        ctx.beginPath();
        ctx.arc(ember.x, ember.y, ember.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      animId = requestAnimationFrame(render);
    };

    const syncLoop = () => {
      if (!isDisposed && enabledRef.current && isTabVisible && !prefersReducedMotion) {
        if (!animId) animId = requestAnimationFrame(render);
      } else {
        stopLoop();
      }
    };

    syncLoopRef.current = syncLoop;

    const handleVisibilityChange = () => {
      isTabVisible = !document.hidden;
      syncLoop();
    };

    const handleMotionChange = (event: MediaQueryListEvent) => {
      prefersReducedMotion = event.matches;
      syncLoop();
    };

    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    motionQuery?.addEventListener('change', handleMotionChange);

    drawStatic();
    syncLoop();

    return () => {
      isDisposed = true;
      stopLoop();
      syncLoopRef.current = null;
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      motionQuery?.removeEventListener('change', handleMotionChange);
    };
  }, []);

  useEffect(() => {
    enabledRef.current = enabled;
    syncLoopRef.current?.();
  }, [enabled]);

  return (
    <div
      className="fixed inset-0 -z-10 pointer-events-none overflow-hidden"
      style={{ backgroundColor: 'var(--color-base)' }}
      aria-hidden="true"
    >
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 40%, rgba(43, 27, 20, 0.25) 0%, rgba(24, 14, 10, 0.88) 85%), linear-gradient(180deg, rgba(24, 14, 10, 0.72) 0%, rgba(24, 14, 10, 0.28) 45%, rgba(24, 14, 10, 0.92) 100%)',
        }}
      />
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
    </div>
  );
}
