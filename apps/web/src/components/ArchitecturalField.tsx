import { useEffect, useRef } from 'react';

interface ArchitecturalFieldProps {
  /** 'landing' shows full drafted perspective + concentric signal arcs; 'workspace' is ultra-quiet */
  variant?: 'landing' | 'workspace';
  /** Increment to emit an expanding geometric signal pulse from center */
  pulseNonce?: number;
  /** Optional ref updated with normalized pointer coordinates without React re-renders */
  onPointerCoords?: (nx: number, ny: number) => void;
}

interface GridNode {
  baseX: number;
  baseY: number;
  depth: number;
  ox: number;
  oy: number;
  phase: number;
}

interface RippleWave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  accent: boolean;
}

const IDLE_RETURN_MS = 1800;

export function ArchitecturalField({
  variant = 'landing',
  pulseNonce = 0,
  onPointerCoords,
}: ArchitecturalFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ripplesRef = useRef<RippleWave[]>([]);
  const onPointerCoordsRef = useRef(onPointerCoords);
  onPointerCoordsRef.current = onPointerCoords;

  useEffect(() => {
    if (pulseNonce <= 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    ripplesRef.current.push({
      x: w * (variant === 'landing' ? 0.34 : 0.5),
      y: h * 0.5,
      radius: 12,
      maxRadius: Math.hypot(w, h) * 0.55,
      alpha: 0.24,
      accent: true,
    });
  }, [pulseNonce, variant]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const nodes: GridNode[] = [];
    const pointer = {
      x: width * 0.5,
      y: height * 0.5,
      active: false,
      lastMoveMs: 0,
    };

    const rebuildNodes = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      nodes.length = 0;
      const step = variant === 'landing' ? (width < 768 ? 64 : 74) : 92;
      const cols = Math.ceil(width / step) + 1;
      const rows = Math.ceil(height / step) + 1;
      const offsetX = (width - (cols - 1) * step) * 0.5;
      const offsetY = (height - (rows - 1) * step) * 0.5;

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const bx = offsetX + c * step;
          const by = offsetY + r * step;
          const distFromCenter = Math.hypot(
            (bx - width * 0.5) / Math.max(width, 1),
            (by - height * 0.5) / Math.max(height, 1)
          );
          nodes.push({
            baseX: bx,
            baseY: by,
            depth: 0.35 + Math.min(1, distFromCenter * 1.4) * 0.65,
            ox: 0,
            oy: 0,
            phase: (r * 0.35 + c * 0.27) % (Math.PI * 2),
          });
        }
      }
    };

    rebuildNodes();

    const handlePointerMove = (e: PointerEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      pointer.lastMoveMs = performance.now();

      if (onPointerCoordsRef.current) {
        const nx = (e.clientX / Math.max(width, 1)) * 2 - 1;
        const ny = -((e.clientY / Math.max(height, 1)) * 2 - 1);
        onPointerCoordsRef.current(nx, ny);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (variant !== 'landing') return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, input, a, form, [role="dialog"]')) {
        return;
      }
      ripplesRef.current.push({
        x: e.clientX,
        y: e.clientY,
        radius: 6,
        maxRadius: Math.min(width, height) * 0.45,
        alpha: 0.18,
        accent: false,
      });
    };

    const handlePointerLeave = () => {
      pointer.active = false;
    };

    window.addEventListener('resize', rebuildNodes, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    document.addEventListener('mouseleave', handlePointerLeave);

    let rafId = 0;
    let lastTime = performance.now();

    const render = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      const t = now * 0.001;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const isPulling = pointer.active && now - pointer.lastMoveMs < IDLE_RETURN_MS;
      const idleFade = isPulling
        ? Math.max(0, Math.min(1, 1 - Math.max(0, now - pointer.lastMoveMs - 650) / 1150))
        : 0;

      // Subtle architectural diagonal & vanishing perspective guides (landing only)
      if (variant === 'landing') {
        const focalX = width * 0.34 + (pointer.active ? (pointer.x - width * 0.5) * 0.035 : 0);
        const focalY = height * 0.52 + (pointer.active ? (pointer.y - height * 0.5) * 0.035 : 0);

        // Slow rotating concentric transmission arcs
        ctx.save();
        ctx.translate(focalX, focalY);
        const baseRadii = [110, 210, 330, 470];
        baseRadii.forEach((radius, idx) => {
          const rot = prefersReducedMotion ? 0 : t * (idx % 2 === 0 ? 0.055 : -0.04) + idx * 0.9;
          ctx.beginPath();
          ctx.strokeStyle =
            idx === 0 ? 'rgba(20, 20, 19, 0.085)' : 'rgba(20, 20, 19, 0.048)';
          ctx.lineWidth = 1;
          ctx.arc(0, 0, radius, rot, rot + Math.PI * 1.35);
          ctx.stroke();

          // Small geometric orbital tick riding each arc
          const tickAngle = rot + Math.PI * 1.35;
          const tx = Math.cos(tickAngle) * radius;
          const ty = Math.sin(tickAngle) * radius;
          ctx.fillStyle =
            idx === 0 ? 'rgba(217, 56, 30, 0.42)' : 'rgba(20, 20, 19, 0.16)';
          ctx.fillRect(tx - 1.5, ty - 1.5, 3, 3);
        });
        ctx.restore();
      }

      // Magnetic Swiss drafted crosshair grid (+ ticks with iron-filing spring lean)
      const pullRadius = variant === 'landing' ? 230 : 160;
      const maxPull = variant === 'landing' ? 14 : 6;
      const baseAlpha = variant === 'landing' ? 0.14 : 0.075;

      ctx.lineWidth = 1;

      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        let targetOx = 0;
        let targetOy = 0;
        let proximity = 0;

        if (!prefersReducedMotion) {
          targetOx += Math.sin(t * 0.45 + node.phase) * (variant === 'landing' ? 1.8 : 0.6);
          targetOy += Math.cos(t * 0.38 + node.phase) * (variant === 'landing' ? 1.8 : 0.6);
        }

        if (idleFade > 0.001) {
          const dx = pointer.x - node.baseX;
          const dy = pointer.y - node.baseY;
          const dist = Math.hypot(dx, dy);
          if (dist < pullRadius && dist > 1) {
            proximity = (1 - dist / pullRadius) * idleFade;
            const mag = proximity * proximity * maxPull * node.depth;
            targetOx += (dx / dist) * mag;
            targetOy += (dy / dist) * mag;
          }
        }

        node.ox += (targetOx - node.ox) * 0.08;
        node.oy += (targetOy - node.oy) * 0.08;

        const x = node.baseX + node.ox;
        const y = node.baseY + node.oy;

        // Draw crisp architectural '+' tick
        const tickSize = proximity > 0.25 ? 3.5 : 2.5;
        const alpha = baseAlpha + proximity * (variant === 'landing' ? 0.22 : 0.1);
        ctx.strokeStyle = `rgba(20, 20, 19, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(x - tickSize, y);
        ctx.lineTo(x + tickSize, y);
        ctx.moveTo(x, y - tickSize);
        ctx.lineTo(x, y + tickSize);
        ctx.stroke();

        // Subtle vector tether from closest nodes toward cursor on landing
        if (variant === 'landing' && proximity > 0.45) {
          ctx.strokeStyle = `rgba(20, 20, 19, ${((proximity - 0.45) * 0.16).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(node.baseX, node.baseY);
          ctx.stroke();
        }
      }

      // Expanding geometric signal pulse ripples
      if (ripplesRef.current.length > 0) {
        const activeRipples: RippleWave[] = [];
        for (const wave of ripplesRef.current) {
          wave.radius += dt * 320;
          const progress = wave.radius / wave.maxRadius;
          if (progress >= 1) continue;

          const currentAlpha = wave.alpha * (1 - progress);
          ctx.beginPath();
          ctx.strokeStyle = wave.accent
            ? `rgba(217, 56, 30, ${currentAlpha.toFixed(3)})`
            : `rgba(20, 20, 19, ${currentAlpha.toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.arc(wave.x, wave.y, wave.radius, 0, Math.PI * 2);
          ctx.stroke();

          activeRipples.push(wave);
        }
        ripplesRef.current = activeRipples;
      }

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', rebuildNodes);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('mouseleave', handlePointerLeave);
    };
  }, [variant]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0"
    />
  );
}
