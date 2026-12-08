/**
 * LATTICE JARVIS / Tactical CCTV Computer Vision & Shader Engine
 * Real-time in-browser pixel mathematics on live <video> elements:
 *  - Mode 'std': Clean HUD perimeter reticles & optical telemetry
 *  - Mode 'cv_track': Temporal motion differencing + connected-component blob centroid tracking + Sobel clarity
 *  - Mode 'sobel_edge': Real-time 3x3 Sobel gradient magnitude wireframe overlay
 *  - Mode 'thermal': Contrast-stretched false-color night/thermal IR luma mapper
 */

export type TacticalVisionMode = 'off' | 'cv_track' | 'sobel_edge' | 'thermal';

export interface TacticalCvMetrics {
  lumaPct: number;
  clarityPct: number;
  entropyBits: number;
  motionPct: number;
  trackedTargets: number;
  congestionLabel: 'FREE FLOW' | 'MODERATE' | 'CONGESTED' | 'LOW VISIBILITY' | 'STANDBY';
  corsReadable: boolean;
}

interface DetectedBox {
  x: number;
  y: number;
  w: number;
  h: number;
  intensity: number;
  vx: number;
  vy: number;
}

const PROC_W = 96;
const PROC_H = 54;

export class TacticalHudController {
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private mode: TacticalVisionMode = 'cv_track';
  private rafId: number | null = null;
  private lastProcMs = 0;
  private prevLuma: Float32Array | null = null;
  private prevBoxes: DetectedBox[] = [];
  private offscreen: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D | null;
  private renderBuf: HTMLCanvasElement;
  private renderCtx: CanvasRenderingContext2D | null;
  private onTelemetry?: (m: TacticalCvMetrics) => void;
  private destroyed = false;

  constructor(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    onTelemetry?: (m: TacticalCvMetrics) => void,
    initialMode: TacticalVisionMode = 'cv_track',
  ) {
    this.video = video;
    this.canvas = canvas;
    this.onTelemetry = onTelemetry;
    this.mode = initialMode;

    this.offscreen = document.createElement('canvas');
    this.offscreen.width = PROC_W;
    this.offscreen.height = PROC_H;
    this.offCtx = this.offscreen.getContext('2d', { willReadFrequently: true });

    this.renderBuf = document.createElement('canvas');
    this.renderBuf.width = PROC_W;
    this.renderBuf.height = PROC_H;
    this.renderCtx = this.renderBuf.getContext('2d');

    this.loop = this.loop.bind(this);
    this.rafId = requestAnimationFrame(this.loop);
  }

  setMode(mode: TacticalVisionMode): void {
    this.mode = mode;
    if (mode === 'off') {
      const ctx = this.canvas.getContext('2d');
      ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  getMode(): TacticalVisionMode {
    return this.mode;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
  }

  private loop(now: number): void {
    if (this.destroyed) return;
    if (this.mode !== 'off' && now - this.lastProcMs >= 130) {
      this.lastProcMs = now;
      this.processFrame();
    }
    this.rafId = requestAnimationFrame(this.loop);
  }

  private processFrame(): void {
    const v = this.video;
    const cw = Math.max(160, this.canvas.clientWidth || 320);
    const ch = Math.max(90, this.canvas.clientHeight || 180);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, cw, ch);
    if (this.mode === 'off') return;

    // Draw subtle Tactical Crosshair & Corner Brackets even while connecting or if CORS-blocked
    this.drawPerimeterReticle(ctx, cw, ch);

    if (v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0 || !this.offCtx) {
      return;
    }

    let imgData: ImageData;
    try {
      this.offCtx.drawImage(v, 0, 0, PROC_W, PROC_H);
      imgData = this.offCtx.getImageData(0, 0, PROC_W, PROC_H);
    } catch {
      this.onTelemetry?.({
        lumaPct: 0,
        clarityPct: 0,
        entropyBits: 0,
        motionPct: 0,
        trackedTargets: 0,
        congestionLabel: 'STANDBY',
        corsReadable: false,
      });
      return;
    }

    const px = imgData.data;
    const total = PROC_W * PROC_H;
    const luma = new Float32Array(total);
    const hist = new Uint32Array(16);
    let lumaSum = 0;

    for (let i = 0; i < total; i++) {
      const idx = i * 4;
      const y = 0.299 * px[idx] + 0.587 * px[idx + 1] + 0.114 * px[idx + 2];
      luma[i] = y;
      lumaSum += y;
      hist[Math.min(15, (y / 16) | 0)]++;
    }

    // Shannon Entropy (bits)
    let entropy = 0;
    for (let b = 0; b < 16; b++) {
      if (!hist[b]) continue;
      const p = hist[b] / total;
      entropy -= p * Math.log2(p);
    }

    // 3x3 Sobel Edge Gradient Clarity + Shader Overlay
    let edgeSum = 0;
    const edgeBuf = new Float32Array(total);
    for (let y = 1; y < PROC_H - 1; y++) {
      for (let x = 1; x < PROC_W - 1; x++) {
        const i = y * PROC_W + x;
        const gx =
          -luma[i - PROC_W - 1] +
          luma[i - PROC_W + 1] -
          2 * luma[i - 1] +
          2 * luma[i + 1] -
          luma[i + PROC_W - 1] +
          luma[i + PROC_W + 1];
        const gy =
          -luma[i - PROC_W - 1] -
          2 * luma[i - PROC_W] -
          luma[i - PROC_W + 1] +
          luma[i + PROC_W - 1] +
          2 * luma[i + PROC_W] +
          luma[i + PROC_W + 1];
        const mag = Math.sqrt(gx * gx + gy * gy);
        edgeBuf[i] = mag;
        edgeSum += mag;
      }
    }

    // Mode-specific Filter Rendering (Sobel Edge / Thermal IR)
    if ((this.mode === 'sobel_edge' || this.mode === 'thermal') && this.renderCtx) {
      const outImg = this.renderCtx.createImageData(PROC_W, PROC_H);
      const od = outImg.data;
      for (let i = 0; i < total; i++) {
        const o = i * 4;
        if (this.mode === 'sobel_edge') {
          const vEdge = Math.min(255, Math.round(edgeBuf[i] * 1.45));
          od[o] = vEdge > 140 ? 250 : 12;
          od[o + 1] = vEdge;
          od[o + 2] = Math.round(vEdge * 0.55);
          od[o + 3] = 205;
        } else {
          // Contrast-stretched Night/Thermal False-Color Palette
          const norm = Math.min(1, Math.max(0, (luma[i] - 18) / 210));
          od[o] = Math.round(norm < 0.5 ? norm * 320 : 255);
          od[o + 1] = Math.round(norm > 0.45 ? (norm - 0.45) * 440 : norm * 90);
          od[o + 2] = Math.round(norm < 0.35 ? 180 * (norm / 0.35) : 45);
          od[o + 3] = 175;
        }
      }
      this.renderCtx.putImageData(outImg, 0, 0);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.renderBuf, 0, 0, cw, ch);
      ctx.restore();
      this.drawPerimeterReticle(ctx, cw, ch);
    }

    // Frame-to-Frame Temporal Motion & Connected-Component Bounding-Box Tracker
    let motionPixels = 0;
    const mask = new Uint8Array(total);
    if (this.prevLuma && this.prevLuma.length === total) {
      for (let i = 0; i < total; i++) {
        if (Math.abs(luma[i] - this.prevLuma[i]) > 22) {
          mask[i] = 1;
          motionPixels++;
        }
      }
    }
    this.prevLuma = luma;

    const motionPct = Number(((motionPixels / total) * 100).toFixed(1));
    const boxes = this.mode === 'cv_track' ? this.extractMotionBoxes(mask) : [];

    // Draw JARVIS Target Bounding Boxes & Trajectory Vectors
    if (this.mode === 'cv_track' && boxes.length) {
      const sx = cw / PROC_W;
      const sy = ch / PROC_H;
      boxes.forEach((b, idx) => {
        const rx = b.x * sx;
        const ry = b.y * sy;
        const rw = Math.max(18, b.w * sx);
        const rh = Math.max(14, b.h * sy);
        const col = idx === 0 ? '#22e58b' : '#facc15';

        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5;
        const corner = Math.min(8, rw * 0.3, rh * 0.3);
        ctx.beginPath();
        // Bracketed JARVIS target corners
        ctx.moveTo(rx, ry + corner); ctx.lineTo(rx, ry); ctx.lineTo(rx + corner, ry);
        ctx.moveTo(rx + rw - corner, ry); ctx.lineTo(rx + rw, ry); ctx.lineTo(rx + rw, ry + corner);
        ctx.moveTo(rx, ry + rh - corner); ctx.lineTo(rx, ry + rh); ctx.lineTo(rx + corner, ry + rh);
        ctx.moveTo(rx + rw - corner, ry + rh); ctx.lineTo(rx + rw, ry + rh); ctx.lineTo(rx + rw, ry + rh - corner);
        ctx.stroke();

        ctx.fillStyle = 'rgba(5, 7, 10, 0.78)';
        ctx.fillRect(rx, Math.max(0, ry - 13), 68, 12);
        ctx.fillStyle = col;
        ctx.font = 'bold 8.5px "JetBrains Mono", monospace';
        ctx.fillText(`TRK-${idx + 1} ${Math.round(b.intensity)}%`, rx + 3, Math.max(9, ry - 4));
      });
    }

    const lumaPct = Number(((lumaSum / total / 255) * 100).toFixed(0));
    const clarityPct = Math.min(100, Math.round((edgeSum / total) * 1.1));
    const congestionLabel: TacticalCvMetrics['congestionLabel'] =
      clarityPct < 14
        ? 'LOW VISIBILITY'
        : boxes.length >= 4 || motionPct > 11
          ? 'CONGESTED'
          : boxes.length >= 2 || motionPct > 3.5
            ? 'MODERATE'
            : 'FREE FLOW';

    this.onTelemetry?.({
      lumaPct,
      clarityPct,
      entropyBits: Number(entropy.toFixed(2)),
      motionPct,
      trackedTargets: boxes.length,
      congestionLabel,
      corsReadable: true,
    });
  }

  private extractMotionBoxes(mask: Uint8Array): DetectedBox[] {
    const visited = new Uint8Array(mask.length);
    const out: DetectedBox[] = [];
    const stack: number[] = [];

    for (let y = 2; y < PROC_H - 2; y++) {
      for (let x = 2; x < PROC_W - 2; x++) {
        const start = y * PROC_W + x;
        if (!mask[start] || visited[start]) continue;
        let minX = x, maxX = x, minY = y, maxY = y, count = 0;
        stack.length = 0;
        stack.push(start);
        visited[start] = 1;
        while (stack.length && count < 450) {
          const cur = stack.pop()!;
          const cx = cur % PROC_W;
          const cy = (cur / PROC_W) | 0;
          count++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          const nbrs = [cur - 1, cur + 1, cur - PROC_W, cur + PROC_W];
          for (const nb of nbrs) {
            if (nb >= 0 && nb < mask.length && mask[nb] && !visited[nb]) {
              visited[nb] = 1;
              stack.push(nb);
            }
          }
        }
        if (count >= 6 && maxX - minX >= 2 && maxY - minY >= 2) {
          out.push({
            x: minX,
            y: minY,
            w: maxX - minX + 1,
            h: maxY - minY + 1,
            intensity: Math.min(99, 45 + count * 1.4),
            vx: 0,
            vy: 0,
          });
        }
      }
    }

    out.sort((a, b) => b.w * b.h - a.w * a.h);
    this.prevBoxes = out.slice(0, 6);
    return this.prevBoxes;
  }

  private drawPerimeterReticle(ctx: CanvasRenderingContext2D, cw: number, ch: number): void {
    ctx.strokeStyle = 'rgba(34, 229, 139, 0.55)';
    ctx.lineWidth = 1.2;
    const len = 14;
    const pad = 8;
    ctx.beginPath();
    // 4 Corner Brackets
    ctx.moveTo(pad, pad + len); ctx.lineTo(pad, pad); ctx.lineTo(pad + len, pad);
    ctx.moveTo(cw - pad - len, pad); ctx.lineTo(cw - pad, pad); ctx.lineTo(cw - pad, pad + len);
    ctx.moveTo(pad, ch - pad - len); ctx.lineTo(pad, ch - pad); ctx.lineTo(pad + len, ch - pad);
    ctx.moveTo(cw - pad - len, ch - pad); ctx.lineTo(cw - pad, ch - pad); ctx.lineTo(cw - pad, ch - pad - len);
    ctx.stroke();

    // Subtle Center Targeting Cross
    const cx = cw / 2;
    const cy = ch / 2;
    ctx.strokeStyle = 'rgba(34, 229, 139, 0.25)';
    ctx.beginPath();
    ctx.moveTo(cx - 10, cy); ctx.lineTo(cx - 3, cy);
    ctx.moveTo(cx + 3, cy); ctx.lineTo(cx + 10, cy);
    ctx.moveTo(cx, cy - 10); ctx.lineTo(cx, cy - 3);
    ctx.moveTo(cx, cy + 3); ctx.lineTo(cx, cy + 10);
    ctx.stroke();
  }
}
