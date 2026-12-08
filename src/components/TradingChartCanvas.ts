import { runGbmMonteCarlo, runKalmanFilter } from '../core/quantEngine';
import type { QuantAssetSeries } from '../data/gateway';

export interface TradingChartOptions {
  asset: QuantAssetSeries;
  showEma: boolean;
  showKalman: boolean;
  showGbmCone: boolean;
  onCrosshairMove?: (info: string | null) => void;
}

function emaArray(vals: number[], period: number): number[] {
  if (!vals.length) return [];
  const k = 2 / (period + 1);
  const out = [vals[0]];
  for (let i = 1; i < vals.length; i++) out.push(vals[i] * k + out[i - 1] * (1 - k));
  return out;
}

export class TradingChartCanvas {
  private canvas: HTMLCanvasElement;
  private opts: TradingChartOptions;
  private hoverIdx: number | null = null;
  private hoverY: number | null = null;
  private rafId: number | null = null;
  private liveOverridePrice: number | null = null;

  constructor(canvas: HTMLCanvasElement, opts: TradingChartOptions) {
    this.canvas = canvas;
    this.opts = opts;
    this.bindEvents();
    this.scheduleDraw();
  }

  updateOptions(patch: Partial<TradingChartOptions>): void {
    this.opts = { ...this.opts, ...patch };
    this.scheduleDraw();
  }

  updateLiveTick(price: number): void {
    if (!Number.isFinite(price) || price <= 0) return;
    this.liveOverridePrice = price;
    this.scheduleDraw();
  }

  destroy(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
  }

  private bindEvents(): void {
    const handleMove = (clientX: number, clientY: number) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const closes = this.opts.asset.closes.slice(-75);
      const showCone = this.opts.showGbmCone;
      const futureBars = showCone ? 16 : 0;
      const padL = 12;
      const padR = 58;
      const plotW = Math.max(40, rect.width - padL - padR);
      const totalSlots = closes.length + futureBars;
      const idx = Math.round(((x - padL) / plotW) * Math.max(1, totalSlots - 1));
      if (idx >= 0 && idx < closes.length) {
        this.hoverIdx = idx;
        this.hoverY = y;
        const baseIdx = Math.max(0, this.opts.asset.closes.length - closes.length) + idx;
        const dt = this.opts.asset.dates[baseIdx] || '';
        const o = this.opts.asset.opens?.[baseIdx] ?? this.opts.asset.closes[baseIdx];
        const h = this.opts.asset.highs?.[baseIdx] ?? o;
        const l = this.opts.asset.lows?.[baseIdx] ?? o;
        const c =
          idx === closes.length - 1 && this.liveOverridePrice !== null
            ? this.liveOverridePrice
            : this.opts.asset.closes[baseIdx];
        const v = this.opts.asset.volumes[baseIdx] || 0;
        const chg = o > 0 ? (((c - o) / o) * 100).toFixed(2) : '0.00';
        this.opts.onCrosshairMove?.(
          `${dt}  O:${o.toFixed(2)}  H:${h.toFixed(2)}  L:${l.toFixed(2)}  C:${c.toFixed(2)} (${Number(chg) >= 0 ? '+' : ''}${chg}%)  Vol:${v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v.toLocaleString()}`,
        );
      } else {
        this.hoverIdx = null;
        this.hoverY = null;
        this.opts.onCrosshairMove?.(null);
      }
      this.scheduleDraw();
    };

    this.canvas.addEventListener('pointermove', (e) => handleMove(e.clientX, e.clientY));
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverIdx = null;
      this.hoverY = null;
      this.opts.onCrosshairMove?.(null);
      this.scheduleDraw();
    });
  }

  private scheduleDraw(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.draw();
    });
  }

  draw(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(260, Math.round(rect.width || this.canvas.clientWidth || 720));
    const cssH = Math.max(220, Math.round(rect.height || 300));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvas.width !== cssW * dpr || this.canvas.height !== cssH * dpr) {
      this.canvas.width = cssW * dpr;
      this.canvas.height = cssH * dpr;
    }

    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pure Obsidian Trading Terminal Canvas Background
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, cssW, cssH);

    const a = this.opts.asset;
    const nBars = Math.min(75, a.closes.length);
    if (nBars < 4) return;
    const offset = a.closes.length - nBars;

    const opens = (a.opens || a.closes).slice(offset);
    const highs = (a.highs || a.closes).slice(offset);
    const lows = (a.lows || a.closes).slice(offset);
    const closes = a.closes.slice(offset);
    const vols = a.volumes.slice(offset);

    if (this.liveOverridePrice !== null && closes.length) {
      closes[closes.length - 1] = this.liveOverridePrice;
      highs[highs.length - 1] = Math.max(highs[highs.length - 1], this.liveOverridePrice);
      lows[lows.length - 1] = Math.min(lows[lows.length - 1], this.liveOverridePrice);
    }

    const futureDays = this.opts.showGbmCone ? 16 : 0;
    const mc = this.opts.showGbmCone ? runGbmMonteCarlo(closes, futureDays, 360) : null;
    const kalman = this.opts.showKalman ? runKalmanFilter(closes) : null;
    const ema9 = this.opts.showEma ? emaArray(closes, 9) : null;
    const ema21 = this.opts.showEma ? emaArray(closes, 21) : null;

    const allPriceVals = [...highs, ...lows];
    if (mc) {
      allPriceVals.push(...mc.p90, ...mc.p10);
    }
    const minP = Math.min(...allPriceVals) * 0.992;
    const maxP = Math.max(...allPriceVals) * 1.008;
    const pSpan = Math.max(1e-4, maxP - minP);

    const padL = 12;
    const padR = 62;
    const padT = 14;
    const padB = 22;
    const volH = 44;
    const priceH = Math.max(120, cssH - padT - padB - volH - 6);
    const plotW = Math.max(80, cssW - padL - padR);
    const totalSlots = nBars + futureDays;
    const stepX = plotW / Math.max(1, totalSlots - 1);
    const candleW = Math.max(2.5, Math.min(10, stepX * 0.64));

    const toX = (i: number) => padL + i * stepX;
    const toY = (p: number) => padT + (1 - (p - minP) / pSpan) * priceH;

    // Subtle Grid & Right-Axis Price Labels
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const val = minP + (pSpan * g) / 4;
      const gy = Math.round(toY(val)) + 0.5;
      ctx.strokeStyle = 'rgba(34, 229, 139, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(cssW - padR, gy);
      ctx.stroke();

      ctx.fillStyle = '#6c8778';
      ctx.fillText(val >= 1000 ? Math.round(val).toLocaleString() : val.toFixed(2), cssW - padR + 6, gy);
    }

    // Bottom Volume Histogram
    const maxVol = Math.max(1, ...vols);
    const volTop = padT + priceH + 6;
    for (let i = 0; i < nBars; i++) {
      const isUp = closes[i] >= opens[i];
      const vh = (vols[i] / maxVol) * (volH - 4);
      const vx = toX(i) - candleW / 2;
      ctx.fillStyle = isUp ? 'rgba(34, 229, 139, 0.28)' : 'rgba(244, 63, 94, 0.28)';
      ctx.fillRect(vx, volTop + volH - vh, candleW, vh);
    }

    // GBM Monte Carlo P10–P90 Cone
    if (mc) {
      const base = nBars - 1;
      ctx.fillStyle = 'rgba(34, 229, 139, 0.11)';
      ctx.beginPath();
      for (let k = 0; k <= futureDays; k++) {
        const px = toX(base + k);
        const py = toY(mc.p90[k]);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let k = futureDays; k >= 0; k--) {
        ctx.lineTo(toX(base + k), toY(mc.p10[k]));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#22e58b';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let k = 0; k <= futureDays; k++) {
        const px = toX(base + k);
        const py = toY(mc.p50[k]);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // OHLC Candlesticks
    for (let i = 0; i < nBars; i++) {
      const cx = Math.round(toX(i)) + 0.5;
      const oY = toY(opens[i]);
      const cY = toY(closes[i]);
      const hY = toY(highs[i]);
      const lY = toY(lows[i]);
      const bullish = closes[i] >= opens[i];
      const col = bullish ? '#22e58b' : '#f43f5e';

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(cx, hY);
      ctx.lineTo(cx, lY);
      ctx.stroke();

      const bodyTop = Math.min(oY, cY);
      const bodyH = Math.max(1.5, Math.abs(cY - oY));
      ctx.fillStyle = col;
      ctx.fillRect(cx - candleW / 2, bodyTop, candleW, bodyH);
    }

    // Overlays: EMA-9, EMA-21, Kalman State
    const drawPoly = (series: number[] | null, color: string, dashed = false) => {
      if (!series || series.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      for (let i = 0; i < series.length; i++) {
        const px = toX(i);
        const py = toY(series[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawPoly(ema9, '#22e58b');
    drawPoly(ema21, '#facc15');
    drawPoly(kalman, '#a855f7', true);

    // Live Spot Price Horizontal Reference Line & Tag
    const lastP = closes[nBars - 1];
    const lastY = Math.round(toY(lastP)) + 0.5;
    ctx.strokeStyle = 'rgba(34, 229, 139, 0.45)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, lastY);
    ctx.lineTo(cssW - padR, lastY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#22e58b';
    ctx.fillRect(cssW - padR + 2, lastY - 9, padR - 4, 18);
    ctx.fillStyle = '#05070a';
    ctx.font = 'bold 10px "JetBrains Mono", monospace';
    ctx.fillText(lastP >= 1000 ? Math.round(lastP).toLocaleString() : lastP.toFixed(2), cssW - padR + 6, lastY);

    // Interactive Crosshair
    if (this.hoverIdx !== null && this.hoverIdx >= 0 && this.hoverIdx < nBars) {
      const hx = Math.round(toX(this.hoverIdx)) + 0.5;
      const hy = this.hoverY ?? toY(closes[this.hoverIdx]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, volTop + volH);
      ctx.moveTo(padL, hy);
      ctx.lineTo(cssW - padR, hy);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}
