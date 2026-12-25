import { useEffect, useRef } from 'react';
import { poyoSound } from '../audio/poyoSoundEngine';

interface PeerSignalDiagramProps {
  roomCode: string;
  onPulse?: () => void;
}

interface Packet {
  t: number; // 0..1 along geodesic arc
  speed: number;
  dir: 1 | -1;
  lead: boolean;
}

export function PeerSignalDiagram({ roomCode, onPulse }: PeerSignalDiagramProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const roomCodeRef = useRef<string>(roomCode);
  const onPulseRef = useRef(onPulse);

  roomCodeRef.current = roomCode;
  onPulseRef.current = onPulse;

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    let width = container.clientWidth || 440;
    let height = container.clientHeight || 220;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = Math.max(240, container.clientWidth);
      height = Math.max(180, container.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    // Inertial 3D orbital state (inspired by spiral physics, bespoke to P2P beaming)
    let yaw = 0.42;
    let targetYaw = 0.42;
    let pitch = 0.36;
    let targetPitch = 0.36;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let lastDetentBucket = Math.round(yaw / 0.35);

    const packets: Packet[] = [
      { t: 0.08, speed: 0.24, dir: 1, lead: true },
      { t: 0.36, speed: 0.21, dir: 1, lead: false },
      { t: 0.68, speed: 0.23, dir: -1, lead: false },
      { t: 0.85, speed: 0.19, dir: -1, lead: false },
    ];

    const spawnBurst = () => {
      packets.push({ t: 0.02, speed: 0.42, dir: 1, lead: true });
      if (packets.length > 10) packets.shift();
      poyoSound.playHoverBlip();
      onPulseRef.current?.();
    };

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;

      targetYaw += dx * 0.0085;
      targetPitch = Math.max(-0.55, Math.min(0.85, targetPitch + dy * 0.005));

      const bucket = Math.round(targetYaw / 0.35);
      if (bucket !== lastDetentBucket) {
        lastDetentBucket = bucket;
        poyoSound.playDetent(Math.min(1.2, Math.abs(dx) * 0.08 + 0.5));
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured
      }
    };

    const onClick = () => {
      spawnBurst();
    };

    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
        e.preventDefault();
        targetYaw += (e.deltaX || e.deltaY) * 0.003;
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    // Orthographic 3D projection helper
    const project = (
      x: number,
      y: number,
      z: number,
      cx: number,
      cy: number,
      scale: number
    ) => {
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const x1 = x * cosY - z * sinY;
      const z1 = x * sinY + z * cosY;

      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const y2 = y * cosP - z1 * sinP;
      const z2 = y * sinP + z1 * cosP;

      const persp = 4.2 / (4.2 - z2 * 0.45);
      return {
        sx: cx + x1 * scale * persp,
        sy: cy + y2 * scale * persp,
        z: z2,
      };
    };

    let rafId = 0;
    let lastTime = performance.now();

    const draw = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      if (!dragging && !prefersReduced) {
        targetYaw += dt * 0.14;
      }
      yaw += (targetYaw - yaw) * 0.08;
      pitch += (targetPitch - pitch) * 0.08;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.52;
      const scale = Math.min(width * 0.28, height * 0.36);

      // 1. Equatorial drafted orbital ring + tilted meridian ring
      const rings: Array<{ tiltX: number; tiltZ: number; r: number; alpha: number }> = [
        { tiltX: 0, tiltZ: 0, r: 1.32, alpha: 0.24 },
        { tiltX: 0.58, tiltZ: 0.22, r: 1.02, alpha: 0.15 },
        { tiltX: -0.52, tiltZ: -0.18, r: 0.72, alpha: 0.11 },
      ];

      rings.forEach((ring) => {
        ctx.beginPath();
        const segs = 72;
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const rx = Math.cos(a) * ring.r;
          const ry = Math.sin(a) * ring.r * Math.sin(ring.tiltX);
          const rz = Math.sin(a) * ring.r * Math.cos(ring.tiltX);
          const p = project(rx, ry, rz, cx, cy, scale);
          if (i === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        }
        ctx.strokeStyle = `rgba(20, 20, 19, ${ring.alpha})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      });

      // 2. Subtle meridian tick marks around the primary ring
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        const pInner = project(Math.cos(a) * 1.26, 0, Math.sin(a) * 1.26, cx, cy, scale);
        const pOuter = project(Math.cos(a) * 1.38, 0, Math.sin(a) * 1.38, cx, cy, scale);
        ctx.strokeStyle = i % 6 === 0 ? 'rgba(20, 20, 19, 0.35)' : 'rgba(20, 20, 19, 0.14)';
        ctx.beginPath();
        ctx.moveTo(pInner.sx, pInner.sy);
        ctx.lineTo(pOuter.sx, pOuter.sy);
        ctx.stroke();
      }

      // 3. Peer nodes (01 desktop <-> 02 mobile) on opposite poles of the orbital ring
      const nodeA3 = { x: -1.32, y: 0, z: 0 };
      const nodeB3 = { x: 1.32, y: 0, z: 0 };
      const nodeA = project(nodeA3.x, nodeA3.y, nodeA3.z, cx, cy, scale);
      const nodeB = project(nodeB3.x, nodeB3.y, nodeB3.z, cx, cy, scale);

      // 4. Geodesic transmission arc bridging peer A <-> peer B
      ctx.beginPath();
      const arcSteps = 48;
      for (let s = 0; s <= arcSteps; s++) {
        const u = s / arcSteps;
        const ax = nodeA3.x + (nodeB3.x - nodeA3.x) * u;
        const ay = -Math.sin(u * Math.PI) * 0.92;
        const az = Math.sin(u * Math.PI) * 0.25;
        const pt = project(ax, ay, az, cx, cy, scale);
        if (s === 0) ctx.moveTo(pt.sx, pt.sy);
        else ctx.lineTo(pt.sx, pt.sy);
      }
      ctx.strokeStyle = 'rgba(20, 20, 19, 0.65)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // 5. Animated lossless 64 KB packet squares riding the transmission arc
      for (const pkt of packets) {
        if (!prefersReduced) {
          pkt.t += pkt.speed * pkt.dir * dt;
          if (pkt.t > 1) pkt.t -= 1;
          if (pkt.t < 0) pkt.t += 1;
        }
        const u = pkt.t;
        const ax = nodeA3.x + (nodeB3.x - nodeA3.x) * u;
        const ay = -Math.sin(u * Math.PI) * 0.92;
        const az = Math.sin(u * Math.PI) * 0.25;
        const pt = project(ax, ay, az, cx, cy, scale);

        const size = pkt.lead ? 6 : 4;
        ctx.fillStyle = pkt.lead ? '#d9381e' : '#141413';
        ctx.fillRect(pt.sx - size / 2, pt.sy - size / 2, size, size);
      }

      // 6. Sharp Swiss peer node markers + mono annotations
      const drawNode = (
        pt: { sx: number; sy: number },
        label: string,
        align: 'left' | 'right'
      ) => {
        ctx.fillStyle = '#fcfcfb';
        ctx.strokeStyle = '#141413';
        ctx.lineWidth = 1.25;
        ctx.fillRect(pt.sx - 5, pt.sy - 5, 10, 10);
        ctx.strokeRect(pt.sx - 5, pt.sy - 5, 10, 10);

        ctx.fillStyle = '#141413';
        ctx.fillRect(pt.sx - 2, pt.sy - 2, 4, 4);

        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = align;
        ctx.fillStyle = '#6b6b66';
        ctx.fillText(label, pt.sx + (align === 'left' ? 12 : -12), pt.sy + 3.5);
      };

      drawNode(nodeA, '01 desktop', nodeA.sx < cx ? 'right' : 'left');
      drawNode(nodeB, '02 mobile', nodeB.sx >= cx ? 'left' : 'right');

      // Top-left & bottom-right quiet instrument telemetry
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#6b6b66';
      ctx.fillText(`FIG. 01 · P2P LINK [${roomCodeRef.current || '----'}]`, 12, 18);

      ctx.textAlign = 'right';
      ctx.fillText('DRAG TO ORBIT · CLICK TO PULSE', width - 12, height - 10);

      if (!prefersReduced) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-56 sm:h-64 border border-[#141413] bg-[#fcfcfb]/80 select-none overflow-hidden"
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full cursor-grab active:cursor-grabbing touch-none"
      />
    </div>
  );
}
