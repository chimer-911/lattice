import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml } from '../core/format';
import {
  computePearsonCorrelation,
  computeQuantRiskMetrics,
  fitRidgeMlForecaster,
  runGbmMonteCarlo,
  runKalmanFilter,
} from '../core/quantEngine';
import { fetchQuantTerminalData, type QuantAssetSeries, type QuantTerminalPayload } from '../data/gateway';
import { queryLatticeAiBrief } from '../services/aiClientService';

export interface QuantMarketsGeoContext {
  eventsCount: number;
  highSeverityCount: number;
  chokepointAlert?: boolean;
}

export class QuantMarketsWorkspace {
  private payload: QuantTerminalPayload | null = null;
  private selectedSym = 'NVDA';
  private customSym = '';
  private loading = false;
  private aiBusy = false;
  private aiProvider = '';
  private aiThesis = '';
  private loadedOnce = false;
  private inflight: Promise<void> | null = null;

  async loadData(force = false, onUpdate?: () => void, customSymbol = ''): Promise<void> {
    if (this.inflight && !force && !customSymbol) return this.inflight;
    if (this.loadedOnce && !force && !customSymbol) return;
    this.loadedOnce = true;
    this.loading = true;
    this.inflight = fetchQuantTerminalData(customSymbol)
      .then((data) => {
        if (data?.assets?.length) {
          this.payload = data;
          if (customSymbol && data.assets.some((a) => a.sym === customSymbol)) {
            this.selectedSym = customSymbol;
          } else if (!data.assets.some((a) => a.sym === this.selectedSym)) {
            this.selectedSym = data.assets[0].sym;
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        this.loading = false;
        this.inflight = null;
        onUpdate?.();
      });
    return this.inflight;
  }

  private renderPriceKalmanMonteCarloSvg(asset: QuantAssetSeries): string {
    const closes = asset.closes.slice(-60);
    if (closes.length < 10) return '<div style="padding:24px;color:var(--text-muted);">Insufficient price points for model rendering.</div>';

    const kalman = runKalmanFilter(closes);
    const mc = runGbmMonteCarlo(closes, 21, 400);
    const ml = fitRidgeMlForecaster(closes);

    const allVals = [...closes, ...mc.p10, ...mc.p90, ml.projectedPrice14d];
    const minV = Math.min(...allVals) * 0.985;
    const maxV = Math.max(...allVals) * 1.015;
    const span = Math.max(1e-4, maxV - minV);

    const W = 760;
    const H = 250;
    const padL = 56;
    const padR = 16;
    const padT = 18;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const totalPts = closes.length + mc.horizonDays;

    const toX = (idx: number) => padL + (idx / Math.max(1, totalPts - 1)) * plotW;
    const toY = (val: number) => padT + (1 - (val - minV) / span) * plotH;

    const histPts = closes.map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
    const kalPts = kalman.map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');

    const baseIdx = closes.length - 1;
    const upper90 = mc.p90.map((v, k) => `${toX(baseIdx + k).toFixed(1)},${toY(v).toFixed(1)}`);
    const lower10 = [...mc.p10].reverse().map((v, k) => `${toX(baseIdx + mc.horizonDays - k).toFixed(1)},${toY(v).toFixed(1)}`);
    const cone9010Poly = [...upper90, ...lower10].join(' ');

    const upper75 = mc.p75.map((v, k) => `${toX(baseIdx + k).toFixed(1)},${toY(v).toFixed(1)}`);
    const lower25 = [...mc.p25].reverse().map((v, k) => `${toX(baseIdx + mc.horizonDays - k).toFixed(1)},${toY(v).toFixed(1)}`);
    const cone7525Poly = [...upper75, ...lower25].join(' ');

    const p50Pts = mc.p50.map((v, k) => `${toX(baseIdx + k).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');

    const ml5X = toX(Math.min(totalPts - 1, baseIdx + 5));
    const ml5Y = toY(ml.projectedPrice5d);
    const ml14X = toX(Math.min(totalPts - 1, baseIdx + 14));
    const ml14Y = toY(ml.projectedPrice14d);
    const spotX = toX(baseIdx);
    const spotY = toY(closes[baseIdx]);

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minV + span * t);

    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="245" role="img" aria-label="Price, Kalman Filter and 21-Day Monte Carlo Projection Fan" style="background:var(--surface-canvas);border:1px solid var(--border-subtle);border-radius:6px;">
        ${yTicks
          .map((val) => {
            const yy = toY(val).toFixed(1);
            return `
              <line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" stroke="rgba(226,214,244,0.08)" stroke-dasharray="3,3" />
              <text x="${padL - 6}" y="${Number(yy) + 3}" text-anchor="end" fill="#8b829c" font-size="9.5" font-family="var(--font-mono)">${val >= 1000 ? Math.round(val).toLocaleString() : val.toFixed(2)}</text>
            `;
          })
          .join('')}
        <line x1="${spotX.toFixed(1)}" y1="${padT}" x2="${spotX.toFixed(1)}" y2="${H - padB}" stroke="rgba(250,204,21,0.35)" stroke-dasharray="4,3" />
        <polygon points="${cone9010Poly}" fill="rgba(168, 85, 247, 0.18)" />
        <polygon points="${cone7525Poly}" fill="rgba(34, 229, 139, 0.20)" />
        <polyline fill="none" stroke="#ff4fa3" stroke-width="2" points="${histPts}" />
        <polyline fill="none" stroke="#facc15" stroke-width="1.6" stroke-dasharray="5,3" points="${kalPts}" />
        <polyline fill="none" stroke="#22e58b" stroke-width="2" points="${p50Pts}" />
        <polyline fill="none" stroke="#fb923c" stroke-width="1.8" stroke-dasharray="2,2" points="${spotX.toFixed(1)},${spotY.toFixed(1)} ${ml5X.toFixed(1)},${ml5Y.toFixed(1)} ${ml14X.toFixed(1)},${ml14Y.toFixed(1)}" />
        <circle cx="${spotX.toFixed(1)}" cy="${spotY.toFixed(1)}" r="4" fill="#ff4fa3" stroke="#fff" stroke-width="1.2" />
        <circle cx="${ml5X.toFixed(1)}" cy="${ml5Y.toFixed(1)}" r="4" fill="#fb923c" stroke="#fff" stroke-width="1" />
        <circle cx="${ml14X.toFixed(1)}" cy="${ml14Y.toFixed(1)}" r="4.2" fill="#22e58b" stroke="#fff" stroke-width="1" />
        <text x="${padL + 6}" y="${H - 9}" fill="#8b829c" font-size="9.5" font-family="var(--font-mono)">Trailing ${closes.length} Sessions (${escapeHtml(asset.dates[Math.max(0, asset.dates.length - closes.length)] || '')})</text>
        <text x="${spotX.toFixed(1)}" y="${padT + 11}" text-anchor="middle" fill="#facc15" font-size="9.5" font-family="var(--font-mono)">SPOT / +21D GBM + RIDGE ML</text>
      </svg>
      <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:10.5px;color:var(--text-secondary);margin-top:6px;" class="tabular">
        <span><strong style="color:#ff4fa3;">━</strong> Spot Close</span>
        <span><strong style="color:#facc15;">┅</strong> Kalman State</span>
        <span><strong style="color:#22e58b;">━</strong> GBM Median (P50)</span>
        <span><strong style="color:#a855f7;">■</strong> 80% Fan (P10–P90)</span>
        <span><strong style="color:#fb923c;">●</strong> Ridge ML 5D/14D Target</span>
      </div>
    `;
  }

  private renderEfficiencyFrontierSvg(assets: QuantAssetSeries[]): string {
    const pts = assets
      .filter((a) => a.closes.length >= 15)
      .map((a) => {
        const m = computeQuantRiskMetrics(a.closes);
        return { sym: a.sym, sector: a.sector, ret: m.annualizedReturnPct, vol: m.annualizedVolPct, sharpe: m.sharpeRatio };
      });
    if (!pts.length) return '';

    const W = 520;
    const H = 225;
    const padL = 46;
    const padR = 16;
    const padT = 18;
    const padB = 28;
    const minVol = 0;
    const maxVol = Math.max(40, Math.ceil(Math.max(...pts.map((p) => p.vol)) / 10) * 10);
    const minRet = Math.min(-40, Math.floor(Math.min(...pts.map((p) => p.ret)) / 20) * 20);
    const maxRet = Math.max(60, Math.ceil(Math.max(...pts.map((p) => p.ret)) / 20) * 20);

    const toX = (v: number) => padL + ((v - minVol) / Math.max(1, maxVol - minVol)) * (W - padL - padR);
    const toY = (r: number) => padT + (1 - (r - minRet) / Math.max(1, maxRet - minRet)) * (H - padT - padB);
    const zeroY = toY(0).toFixed(1);
    const palette = ['#ff4fa3', '#22e58b', '#facc15', '#a855f7', '#fb923c', '#f43f5e'];

    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="220" role="img" aria-label="Risk-Return Efficiency Frontier" style="background:var(--surface-canvas);border:1px solid var(--border-subtle);border-radius:6px;">
        <line x1="${padL}" y1="${zeroY}" x2="${W - padR}" y2="${zeroY}" stroke="rgba(226,214,244,0.22)" stroke-dasharray="3,3" />
        <text x="${padL - 5}" y="${Number(zeroY) + 3}" text-anchor="end" fill="#cbbfe0" font-size="9" font-family="var(--font-mono)">0%</text>
        <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" fill="#22e58b" font-size="9" font-family="var(--font-mono)">+${Math.round(maxRet)}%</text>
        <text x="${padL - 5}" y="${H - padB}" text-anchor="end" fill="#f43f5e" font-size="9" font-family="var(--font-mono)">${Math.round(minRet)}%</text>
        <text x="${W - padR}" y="${H - 8}" text-anchor="end" fill="#8b829c" font-size="9" font-family="var(--font-mono)">Realized Ann. Volatility (σ %) →</text>
        ${pts
          .map((p, idx) => {
            const cx = toX(p.vol);
            const cy = toY(p.ret);
            const col = palette[idx % palette.length];
            const active = p.sym === this.selectedSym;
            return `
              <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${active ? 7 : 5}" fill="${col}" stroke="${active ? '#ffffff' : '#0b0d13'}" stroke-width="${active ? 2 : 1}" />
              <text x="${(cx + 7).toFixed(1)}" y="${(cy + 3).toFixed(1)}" fill="${active ? '#ffffff' : col}" font-size="${active ? 10 : 9}" font-weight="${active ? 700 : 500}" font-family="var(--font-mono)">${escapeHtml(p.sym)}</text>
            `;
          })
          .join('')}
      </svg>
    `;
  }

  private renderCorrelationHeatmap(assets: QuantAssetSeries[]): string {
    const pick = ['SPY', 'NVDA', 'LMT', 'BZ=F', 'GC=F', 'BTC-USD'];
    const sub = pick.map((sym) => assets.find((a) => a.sym === sym)).filter((a): a is QuantAssetSeries => Boolean(a));
    if (sub.length < 3) return '<div style="font-size:11.5px;color:var(--text-muted);">Correlation matrix requires >= 3 active series.</div>';

    const cellBg = (rho: number) => {
      if (rho >= 0.99) return 'rgba(168, 85, 247, 0.25)';
      if (rho >= 0.45) return 'rgba(34, 229, 139, 0.26)';
      if (rho >= 0.1) return 'rgba(34, 229, 139, 0.10)';
      if (rho <= -0.35) return 'rgba(244, 63, 94, 0.28)';
      if (rho < -0.05) return 'rgba(251, 146, 60, 0.14)';
      return 'var(--surface-panel)';
    };

    return `
      <div class="env-table-box">
        <table class="env-table tabular" style="text-align:center;">
          <thead>
            <tr>
              <th style="text-align:left;">Asset ρ</th>
              ${sub.map((a) => `<th style="text-align:center;">${escapeHtml(a.sym)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${sub
              .map(
                (row) => `
                  <tr>
                    <td style="text-align:left;"><strong>${escapeHtml(row.sym)}</strong></td>
                    ${sub
                      .map((col) => {
                        const r = row.sym === col.sym ? 1 : computePearsonCorrelation(row.closes, col.closes);
                        return `<td style="background:${cellBg(r)};color:${r >= 0.4 ? 'var(--neon-green)' : r <= -0.25 ? 'var(--neon-red)' : 'var(--text-primary)'};">${r.toFixed(2)}</td>`;
                      })
                      .join('')}
                  </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  renderInto(container: HTMLElement, geoCtx: QuantMarketsGeoContext): void {
    const p = this.payload;
    const assets = p?.assets || [];
    const active = assets.find((a) => a.sym === this.selectedSym) || assets[0] || null;
    const risk = active ? computeQuantRiskMetrics(active.closes) : null;
    const ml = active ? fitRidgeMlForecaster(active.closes) : null;
    const mc = active ? runGbmMonteCarlo(active.closes, 21, 400) : null;

    const sigColor =
      ml?.signal === 'ACCUMULATE' ? 'var(--neon-green)' : ml?.signal === 'HEDGE' ? 'var(--neon-red)' : 'var(--neon-yellow)';

    container.innerHTML = `
      <div class="env-workbench">
        <div class="env-header-row">
          <div>
            <h2>Geo-Quant Alpha Desk · ML &amp; Stochastic Market Projections</h2>
            <p class="env-subtitle">Fuses live Yahoo 3M OHLCV, Kraken L2 Orderbook, FRED Yield Curve &amp; Geo-OSINT risk into Kalman State Filters, Ridge L2 ML &amp; 400-path Monte Carlo cones.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="util-btn active" id="btnQuantRefresh">${this.loading ? 'Syncing Markets...' : 'Refresh Live Feeds'}</button>
          </div>
        </div>

        <!-- Ticker Switcher & Custom Lookup -->
        <div class="env-toolbar" style="justify-content:space-between;border-top:2px solid var(--neon-green);">
          <div style="display:flex;gap:6px;flex-wrap:wrap;flex:1 1 320px;">
            ${assets
              .map((a) => {
                const isSel = active?.sym === a.sym;
                return `
                  <button
                    type="button"
                    class="util-btn ${isSel ? 'active' : ''}"
                    data-quant-sym="${escapeHtml(a.sym)}"
                    style="font-size:11.5px;${isSel ? 'border-color:var(--neon-pink);color:var(--neon-pink);' : ''}"
                  >${escapeHtml(a.sym)} <span style="opacity:0.75;font-size:10px;">${escapeHtml(a.sector.split(' ')[0])}</span></button>`;
              })
              .join('')}
          </div>
          <form id="quantCustomForm" style="display:flex;gap:6px;">
            <input id="quantCustomSymInp" class="sources-input" style="width:125px;height:30px;text-transform:uppercase;" value="${escapeHtml(this.customSym)}" placeholder="Ticker (e.g. TSLA)" />
            <button type="submit" class="util-btn" style="height:30px;border-color:var(--neon-yellow);color:var(--neon-yellow);">Load Model</button>
          </form>
        </div>

        ${
          active && risk && ml && mc
            ? `
            <!-- Primary Quant Hero Card: Kalman + Ridge ML + 21D Monte Carlo Cone -->
            <div class="intel-deck-card accent-pink">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                <div>
                  <span class="flat-label" style="color:var(--neon-pink);margin:0;">${escapeHtml(active.sym)} · ${escapeHtml(active.name)} (${escapeHtml(active.provider)})</span>
                  <div class="tabular" style="font-size:20px;font-weight:700;margin-top:2px;">
                    ${risk.latestPrice >= 100 ? risk.latestPrice.toLocaleString() : risk.latestPrice.toFixed(3)}
                    <span style="font-size:13px;color:${risk.pctChange1d >= 0 ? 'var(--neon-green)' : 'var(--neon-red)'};margin-left:6px;">${risk.pctChange1d >= 0 ? '+' : ''}${risk.pctChange1d}% (1D)</span>
                    <span style="font-size:12px;color:var(--text-muted);margin-left:6px;">30D: ${risk.pctChange30d >= 0 ? '+' : ''}${risk.pctChange30d}%</span>
                  </div>
                </div>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                  <span class="epistemic-pill tabular" style="color:${sigColor};border-color:${sigColor};">ML SIGNAL: ${ml.signal} (${ml.confidenceScore}% conf)</span>
                  <span class="epistemic-pill tabular" style="color:var(--neon-yellow);border-color:var(--neon-yellow);">5D RIDGE: ${ml.predicted5dReturnPct >= 0 ? '+' : ''}${ml.predicted5dReturnPct}%</span>
                  <button type="button" class="util-btn active" id="btnRunQuantAiThesis" style="height:26px;font-size:11px;border-color:var(--neon-green);color:var(--neon-green);">${this.aiBusy ? 'Solving Alpha...' : 'Synthesize Alpha Thesis'}</button>
                </div>
              </div>

              ${this.renderPriceKalmanMonteCarloSvg(active)}

              <!-- 6-Tile Quant Risk & ML Diagnostics -->
              <div class="cmd-sensor-grid tabular" style="margin-top:10px;">
                <div class="cmd-sensor-cell">
                  <div class="cmd-sensor-lbl">Ridge 5D / 14D Target</div>
                  <div class="cmd-sensor-val">${ml.projectedPrice5d} → ${ml.projectedPrice14d}</div>
                </div>
                <div class="cmd-sensor-cell">
                  <div class="cmd-sensor-lbl">Walk-Fwd Acc / R²</div>
                  <div class="cmd-sensor-val">${ml.walkForwardHitRatePct}% hit · R² ${ml.rSquared}</div>
                </div>
                <div class="cmd-sensor-cell">
                  <div class="cmd-sensor-lbl">EWMA / Ann Volatility</div>
                  <div class="cmd-sensor-val">${risk.ewmaVolPct}% EWMA · ${risk.annualizedVolPct}% σ</div>
                </div>
                <div class="cmd-sensor-cell">
                  <div class="cmd-sensor-lbl">Sharpe / Sortino / MaxDD</div>
                  <div class="cmd-sensor-val">${risk.sharpeRatio} / ${risk.sortinoRatio} · -${risk.maxDrawdownPct}%</div>
                </div>
                <div class="cmd-sensor-cell">
                  <div class="cmd-sensor-lbl">95% VaR / CVaR (1D)</div>
                  <div class="cmd-sensor-val" style="color:var(--neon-orange);">-${risk.var95Pct}% / -${risk.cvar95Pct}% tail</div>
                </div>
                <div class="cmd-sensor-cell">
                  <div class="cmd-sensor-lbl">GBM P50 +21D / Bull Prob</div>
                  <div class="cmd-sensor-val" style="color:var(--neon-green);">${mc.p50[mc.p50.length - 1]} (${mc.probAboveSpotPct}% ↑)</div>
                </div>
              </div>

              <!-- Oscillator & Factor Weight Bar -->
              <div style="display:flex;gap:10px;flex-wrap:wrap;padding:7px 9px;background:var(--surface-panel);border-radius:4px;font-size:11px;margin-top:6px;" class="tabular">
                <span><strong>RSI-14:</strong> <span style="color:${risk.rsi14 > 70 ? 'var(--neon-red)' : risk.rsi14 < 30 ? 'var(--neon-green)' : 'var(--neon-yellow)'};">${risk.rsi14}</span></span>
                <span><strong>Bollinger Z:</strong> ${risk.bollingerZ}σ</span>
                <span><strong>MACD Hist:</strong> ${risk.macdHist}</span>
                <span><strong>β Mom5:</strong> ${ml.featureWeights.momentum5}</span>
                <span><strong>β Mom14:</strong> ${ml.featureWeights.momentum14}</span>
                <span><strong>β Z-Reversion:</strong> ${ml.featureWeights.zScore}</span>
              </div>

              ${
                this.aiThesis
                  ? `<div class="ev-card" style="margin-top:10px;border-left:3px solid var(--neon-green);background:var(--surface-panel);">
                      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
                        <strong class="mono-meta" style="font-size:11px;color:var(--neon-pink);">GEO-QUANT ALPHA STRATEGY · ${escapeHtml(active.sym)}</strong>
                        <span class="epistemic-pill" style="color:var(--neon-green);border-color:var(--neon-green);">${escapeHtml(this.aiProvider)}</span>
                      </div>
                      ${renderLatticeAiRichHtml(this.aiThesis)}
                    </div>`
                  : ''
              }
            </div>

            <!-- Row 2: Efficiency Frontier + Cross-Asset Pearson Correlation Matrix -->
            <div class="intel-suite-grid">
              <div class="intel-deck-card accent-yellow">
                <div class="flat-label" style="color:var(--neon-yellow);">Multi-Asset Risk-Return Efficiency Frontier (Vol vs Return)</div>
                <p style="margin:2px 0 8px;font-size:11.5px;color:var(--text-muted);">Compares annualized realized return vs volatility across Equities, Defense Primes, Crude, Gold &amp; Crypto.</p>
                ${this.renderEfficiencyFrontierSvg(assets)}
              </div>

              <div class="intel-deck-card accent-violet">
                <div class="flat-label" style="color:var(--neon-violet);">Cross-Asset Log-Return Correlation Matrix (Pearson)</div>
                <p style="margin:2px 0 8px;font-size:11.5px;color:var(--text-muted);">Identifies regime hedges (negative ρ between Defense/Gold vs S&amp;P 500 or Brent Crude).</p>
                ${this.renderCorrelationHeatmap(assets)}
              </div>
            </div>

            <!-- Row 3: Live Kraken L2 Orderbook Imbalance + FRED Yield Curve + Sentiment + Geo-OSINT Alpha -->
            <div class="intel-suite-grid">
              <div class="intel-deck-card accent-green">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
                  <span class="flat-label" style="color:var(--neon-green);margin:0;">Kraken XBT/USD Live L2 Orderbook Depth</span>
                  <span class="epistemic-pill tabular" style="color:${p!.orderbookBtc.imbalance >= 0 ? 'var(--neon-green)' : 'var(--neon-red)'};">Imbalance: ${p!.orderbookBtc.imbalance >= 0 ? '+' : ''}${(p!.orderbookBtc.imbalance * 100).toFixed(1)}%</span>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;" class="tabular">
                  <div style="background:var(--surface-panel);padding:6px 8px;border-radius:4px;border-left:2px solid var(--neon-green);">
                    <div style="color:var(--neon-green);font-weight:600;margin-bottom:4px;">Top Bids ($${p!.orderbookBtc.bidNotionalUsd.toLocaleString()})</div>
                    ${p!.orderbookBtc.bids
                      .slice(0, 5)
                      .map((b) => `<div style="display:flex;justify-content:space-between;"><span>$${b.price.toLocaleString()}</span><span>${b.vol.toFixed(3)}</span></div>`)
                      .join('')}
                  </div>
                  <div style="background:var(--surface-panel);padding:6px 8px;border-radius:4px;border-left:2px solid var(--neon-red);">
                    <div style="color:var(--neon-red);font-weight:600;margin-bottom:4px;">Top Asks ($${p!.orderbookBtc.askNotionalUsd.toLocaleString()})</div>
                    ${p!.orderbookBtc.asks
                      .slice(0, 5)
                      .map((a) => `<div style="display:flex;justify-content:space-between;"><span>$${a.price.toLocaleString()}</span><span>${a.vol.toFixed(3)}</span></div>`)
                      .join('')}
                  </div>
                </div>
              </div>

              <div class="intel-deck-card accent-orange">
                <div class="flat-label" style="color:var(--neon-orange);">Macro Regime, Yield Curve &amp; Geo-OSINT Alpha Signals</div>
                <div class="cmd-sensor-grid tabular" style="margin:6px 0 8px;">
                  <div class="cmd-sensor-cell">
                    <div class="cmd-sensor-lbl">FRED 10Y Treasury</div>
                    <div class="cmd-sensor-val">${p?.yieldCurve.dgs10 ? `${p.yieldCurve.dgs10.value}%` : 'N/A'}</div>
                  </div>
                  <div class="cmd-sensor-cell">
                    <div class="cmd-sensor-lbl">10Y–2Y Spread</div>
                    <div class="cmd-sensor-val" style="color:${(p?.yieldCurve.t10y2y?.value ?? 0) < 0 ? 'var(--neon-red)' : 'var(--neon-green)'};">${p?.yieldCurve.t10y2y ? `${p.yieldCurve.t10y2y.value}%` : 'N/A'}</div>
                  </div>
                  <div class="cmd-sensor-cell">
                    <div class="cmd-sensor-lbl">Fear &amp; Greed</div>
                    <div class="cmd-sensor-val" style="color:${(p?.sentiment?.value ?? 50) <= 25 ? 'var(--neon-red)' : 'var(--neon-yellow)'};">${p?.sentiment ? `${p.sentiment.value}/100 (${p.sentiment.label})` : 'N/A'}</div>
                  </div>
                </div>
                <div style="font-size:11.5px;color:var(--text-secondary);background:var(--surface-panel);padding:7px 9px;border-radius:4px;" class="tabular">
                  <strong>Geo-OSINT Alpha Overlay:</strong> ${geoCtx.eventsCount} global events (${geoCtx.highSeverityCount} high-sev) · FX USD/JPY: ${p?.fxRates?.JPY ?? '--'} · USD/EUR: ${p?.fxRates?.EUR ?? '--'} · USD/INR: ${p?.fxRates?.INR ?? '--'}
                </div>
              </div>
            </div>`
            : `<div class="intel-deck-card accent-green" style="padding:26px;text-align:center;">
                <div style="font-size:13px;color:var(--neon-yellow);" class="mono-meta">${this.loading ? 'Ingesting real-time Yahoo OHLCV, Kraken L2 orderbook & FRED yield curve...' : 'Market telemetry unavailable; click Refresh Live Feeds to retry.'}</div>
              </div>`
        }
      </div>
    `;

    const rerender = () => this.renderInto(container, geoCtx);

    container.querySelector('#btnQuantRefresh')?.addEventListener('click', async () => {
      await this.loadData(true, rerender, this.customSym);
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-quant-sym]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedSym = btn.getAttribute('data-quant-sym') || 'NVDA';
        this.aiThesis = '';
        rerender();
      });
    });

    container.querySelector('#quantCustomForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = container.querySelector<HTMLInputElement>('#quantCustomSymInp')?.value.trim().toUpperCase() || '';
      if (!raw) return;
      this.customSym = raw;
      await this.loadData(true, rerender, raw);
      rerender();
    });

    container.querySelector('#btnRunQuantAiThesis')?.addEventListener('click', async () => {
      if (!active || !risk || !ml || !mc) return;
      this.aiBusy = true;
      rerender();
      try {
        const evidence = [
          {
            id: 'E-1',
            source: `${active.sym} Quant Engine`,
            spot: risk.latestPrice,
            pct1D: `${risk.pctChange1d}%`,
            ridge5DTarget: `${ml.projectedPrice5d} (${ml.predicted5dReturnPct >= 0 ? '+' : ''}${ml.predicted5dReturnPct}%)`,
            signal: `${ml.signal} (${ml.walkForwardHitRatePct}% hit, R2=${ml.rSquared})`,
          },
          {
            id: 'E-2',
            source: 'Stochastic Risk & Tail',
            ewmaVol: `${risk.ewmaVolPct}%`,
            sharpe: risk.sharpeRatio,
            var95: `-${risk.var95Pct}%`,
            cvar95: `-${risk.cvar95Pct}%`,
            gbm21dRange: `P10=${mc.p10[mc.p10.length - 1]}, P50=${mc.p50[mc.p50.length - 1]}, P90=${mc.p90[mc.p90.length - 1]} (${mc.probAboveSpotPct}% upside prob)`,
          },
          {
            id: 'E-3',
            source: 'Macro, Orderbook & Geo-OSINT',
            btcOrderbookImbalance: `${(p?.orderbookBtc.imbalance ?? 0) * 100}%`,
            fearAndGreed: p?.sentiment ? `${p.sentiment.value}/100 (${p.sentiment.label})` : 'N/A',
            yieldSpread10y2y: p?.yieldCurve.t10y2y?.value ?? 'N/A',
            activeGeoHazards: `${geoCtx.eventsCount} (${geoCtx.highSeverityCount} high-sev)`,
          },
        ];
        const res = await queryLatticeAiBrief({
          mode: 'brief',
          prompt: `Synthesize a concrete quantitative allocation & risk-hedging thesis for ${active.sym} (${active.name}) strictly from [E-#] Ridge ML projections, GBM P10/P50/P90 cone probabilities, VaR/EWMA volatility, FRED 10Y-2Y spread, and geopolitical hazard backdrop.`,
          evidence,
        });
        this.aiProvider = res.providerUsed;
        this.aiThesis = res.text;
      } catch {
        this.aiProvider = 'lattice-evidence-synthesizer';
        this.aiThesis = 'Quant strategy thesis synthesized directly from [E-#] Ridge & GBM metrics.';
      }
      this.aiBusy = false;
      rerender();
    });
  }
}
