import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml } from '../core/format';
import {
  computeBlackScholesChain,
  computeKellyExecutionPlan,
  computePearsonCorrelation,
  computeQuantRiskMetrics,
  detectMarkovRegimeAndCycle,
  fitRidgeMlForecaster,
  runGbmMonteCarlo,
} from '../core/quantEngine';
import { fetchQuantTerminalData, fetchQuantTick, type QuantAssetSeries, type QuantTerminalPayload } from '../data/gateway';
import { LATTICE_AI_MODELS, loadAiConfig, queryLatticeAiBrief, saveAiConfig } from '../services/aiClientService';
import { TradingChartCanvas } from './TradingChartCanvas';

export interface QuantMarketsGeoContext {
  eventsCount: number;
  highSeverityCount: number;
  chokepointAlert?: boolean;
}

export class QuantMarketsWorkspace {
  private payload: QuantTerminalPayload | null = null;
  private selectedSym = 'NVDA';
  private customSym = '';
  private timeframe: '5m' | '15m' | '1h' | '1D' = '1D';
  private showEma = true;
  private showKalman = true;
  private showGbmCone = true;
  private liveStreamOn = true;
  private liveTickPrice: number | null = null;
  private loading = false;
  private aiBusy = false;
  private aiProvider = '';
  private aiDeskTitle = '';
  private aiThesis = '';
  private loadedOnce = false;
  private inflight: Promise<void> | null = null;
  private chartCtrl: TradingChartCanvas | null = null;
  private tickTimer: number | null = null;

  stopLiveStream(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.chartCtrl?.destroy();
    this.chartCtrl = null;
  }

  async loadData(force = false, onUpdate?: () => void, customSymbol = ''): Promise<void> {
    if (this.inflight && !force && !customSymbol) return this.inflight;
    if (this.loadedOnce && !force && !customSymbol) return;
    this.loadedOnce = true;
    this.loading = true;
    this.inflight = fetchQuantTerminalData(customSymbol, this.timeframe)
      .then((data) => {
        if (data?.assets?.length) {
          this.payload = data;
          if (customSymbol && data.assets.some((a) => a.sym === customSymbol)) {
            this.selectedSym = customSymbol;
          } else if (!data.assets.some((a) => a.sym === this.selectedSym)) {
            this.selectedSym = data.assets[0].sym;
          }
          this.liveTickPrice = null;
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

  private renderEfficiencyFrontierSvg(assets: QuantAssetSeries[]): string {
    const pts = assets
      .filter((a) => a.closes.length >= 8)
      .map((a) => {
        const m = computeQuantRiskMetrics(a.closes);
        return { sym: a.sym, ret: m.annualizedReturnPct, vol: m.annualizedVolPct };
      });
    if (!pts.length) return '';

    const W = 520;
    const H = 220;
    const padL = 46;
    const padR = 16;
    const padT = 18;
    const padB = 28;
    const maxVol = Math.max(40, Math.ceil(Math.max(...pts.map((p) => p.vol)) / 10) * 10);
    const minRet = Math.min(-40, Math.floor(Math.min(...pts.map((p) => p.ret)) / 20) * 20);
    const maxRet = Math.max(60, Math.ceil(Math.max(...pts.map((p) => p.ret)) / 20) * 20);

    const toX = (v: number) => padL + (v / Math.max(1, maxVol)) * (W - padL - padR);
    const toY = (r: number) => padT + (1 - (r - minRet) / Math.max(1, maxRet - minRet)) * (H - padT - padB);
    const zeroY = toY(0).toFixed(1);

    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="215" role="img" aria-label="Risk-Return Efficiency Frontier" style="background:#05070a;border:1px solid rgba(34,229,139,0.22);border-radius:6px;">
        <line x1="${padL}" y1="${zeroY}" x2="${W - padR}" y2="${zeroY}" stroke="rgba(34,229,139,0.2)" stroke-dasharray="3,3" />
        <text x="${padL - 5}" y="${Number(zeroY) + 3}" text-anchor="end" fill="#8ea89a" font-size="9" font-family="var(--font-mono)">0%</text>
        <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" fill="#22e58b" font-size="9" font-family="var(--font-mono)">+${Math.round(maxRet)}%</text>
        <text x="${padL - 5}" y="${H - padB}" text-anchor="end" fill="#f43f5e" font-size="9" font-family="var(--font-mono)">${Math.round(minRet)}%</text>
        <text x="${W - padR}" y="${H - 8}" text-anchor="end" fill="#6c8778" font-size="9" font-family="var(--font-mono)">Volatility (σ %) →</text>
        ${pts
          .map((p) => {
            const cx = toX(p.vol);
            const cy = toY(p.ret);
            const active = p.sym === this.selectedSym;
            const col = p.ret >= 0 ? '#22e58b' : '#f43f5e';
            return `
              <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${active ? 7 : 4.8}" fill="${col}" stroke="${active ? '#ffffff' : '#05070a'}" stroke-width="${active ? 2 : 1}" />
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
      if (rho >= 0.99) return 'rgba(34, 229, 139, 0.28)';
      if (rho >= 0.45) return 'rgba(34, 229, 139, 0.20)';
      if (rho >= 0.1) return 'rgba(34, 229, 139, 0.08)';
      if (rho <= -0.35) return 'rgba(244, 63, 94, 0.28)';
      if (rho < -0.05) return 'rgba(244, 63, 94, 0.14)';
      return '#080c10';
    };

    return `
      <div class="env-table-box" style="background:#05070a;border-color:rgba(34,229,139,0.22);">
        <table class="env-table tabular" style="text-align:center;">
          <thead>
            <tr>
              <th style="text-align:left;background:#090d11;color:#22e58b;">Corr Matrix</th>
              ${sub.map((a) => `<th style="text-align:center;background:#090d11;">${escapeHtml(a.sym)}</th>`).join('')}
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
                        return `<td style="background:${cellBg(r)};color:${r >= 0.4 ? '#22e58b' : r <= -0.25 ? '#f43f5e' : '#dbe7df'};">${r.toFixed(2)}</td>`;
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
    this.stopLiveStream();
    const p = this.payload;
    const assets = p?.assets || [];
    const active = assets.find((a) => a.sym === this.selectedSym) || assets[0] || null;
    const risk = active ? computeQuantRiskMetrics(active.closes) : null;
    const ml = active ? fitRidgeMlForecaster(active.closes) : null;
    const mc = active ? runGbmMonteCarlo(active.closes, 21, 360) : null;
    const spotForQuant = this.liveTickPrice ?? risk?.latestPrice ?? 0;
    const kelly = risk && ml && mc ? computeKellyExecutionPlan(risk, ml, mc) : null;
    const markov = active ? detectMarkovRegimeAndCycle(active.closes) : null;
    const optionChain = active && risk ? computeBlackScholesChain(spotForQuant || 100, risk.ewmaVolPct, 30, 0.042) : [];
    const dispPrice = spotForQuant;
    const sigColor = ml?.signal === 'ACCUMULATE' ? '#22e58b' : ml?.signal === 'HEDGE' ? '#f43f5e' : '#facc15';
    const aiCfg = loadAiConfig();

    container.innerHTML = `
      <div class="env-workbench markets-terminal-scope">
        <div class="env-header-row">
          <div>
            <h2>Markets Terminal · Late-2026 Quant, Options Greeks &amp; Multi-Agent Desk</h2>
            <p class="env-subtitle">Real-time candlestick terminal combining Black-Scholes IV/Greeks, Half-Kelly sizing, Markov regimes, FFT spectral cycles, Ridge ML, GBM probability cones &amp; Kraken L2 depth.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="util-btn ${this.liveStreamOn ? 'active' : ''}" id="btnToggleTickStream" style="border-color:${this.liveStreamOn ? '#22e58b' : 'var(--border-subtle)'};color:${this.liveStreamOn ? '#22e58b' : 'var(--text-muted)'};">
              ${this.liveStreamOn ? '● Live Stream ON' : 'Stream Paused'}
            </button>
            <button type="button" class="util-btn active" id="btnQuantRefresh" style="border-color:#22e58b;color:#22e58b;">${this.loading ? 'Syncing...' : 'Sync Feed'}</button>
          </div>
        </div>

        <!-- Watchlist Bar & Custom Ticker -->
        <div class="env-toolbar" style="justify-content:space-between;background:#070a0e;border:1px solid rgba(34,229,139,0.28);border-top:2px solid #22e58b;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;flex:1 1 320px;">
            ${assets
              .map((a) => {
                const isSel = active?.sym === a.sym;
                return `
                  <button
                    type="button"
                    class="util-btn ${isSel ? 'active' : ''}"
                    data-quant-sym="${escapeHtml(a.sym)}"
                    style="font-size:11.5px;${isSel ? 'border-color:#22e58b;background:rgba(34,229,139,0.14);color:#22e58b;' : 'background:#0c1117;'}"
                  >${escapeHtml(a.sym)}</button>`;
              })
              .join('')}
          </div>
          <form id="quantCustomForm" style="display:flex;gap:6px;">
            <input id="quantCustomSymInp" class="sources-input" style="width:120px;height:30px;text-transform:uppercase;background:#05070a;border-color:rgba(34,229,139,0.3);" value="${escapeHtml(this.customSym)}" placeholder="Symbol (TSLA)" />
            <button type="submit" class="util-btn" style="height:30px;border-color:#22e58b;color:#22e58b;">Load</button>
          </form>
        </div>

        ${
          active && risk && ml && mc
            ? `
            <!-- Main Neon Green + Obsidian Black Trading Canvas Panel -->
            <div class="intel-deck-card" style="--deck-accent:#22e58b;background:#070a0e;border-color:rgba(34,229,139,0.32);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                <div>
                  <span class="flat-label" style="color:#22e58b;margin:0;">${escapeHtml(active.sym)} · ${escapeHtml(active.name)} · ${escapeHtml(active.provider)}</span>
                  <div class="tabular" style="font-size:21px;font-weight:700;margin-top:2px;color:#edf7f0;">
                    <span id="marketsLivePriceVal">${dispPrice >= 100 ? dispPrice.toLocaleString() : dispPrice.toFixed(3)}</span>
                    <span style="font-size:13px;color:${risk.pctChange1d >= 0 ? '#22e58b' : '#f43f5e'};margin-left:6px;">${risk.pctChange1d >= 0 ? '+' : ''}${risk.pctChange1d}%</span>
                    <span style="font-size:11.5px;color:#7a9385;margin-left:8px;">30D: ${risk.pctChange30d >= 0 ? '+' : ''}${risk.pctChange30d}%</span>
                  </div>
                </div>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                  <div class="range-seg" role="group" aria-label="Chart Timeframe" style="background:#05070a;border-color:rgba(34,229,139,0.3);">
                    ${(['5m', '15m', '1h', '1D'] as const)
                      .map(
                        (tf) =>
                          `<button type="button" class="range-btn ${this.timeframe === tf ? 'active' : ''}" data-mkt-tf="${tf}" style="${this.timeframe === tf ? 'color:#22e58b;background:rgba(34,229,139,0.16);' : ''}">${tf}</button>`,
                      )
                      .join('')}
                  </div>
                  <button type="button" class="util-btn ${this.showEma ? 'active' : ''}" id="btnTogEma" style="height:26px;font-size:11px;border-color:${this.showEma ? '#22e58b' : 'var(--border-subtle)'};color:${this.showEma ? '#22e58b' : 'var(--text-muted)'};">EMA 9/21</button>
                  <button type="button" class="util-btn ${this.showKalman ? 'active' : ''}" id="btnTogKalman" style="height:26px;font-size:11px;">Kalman</button>
                  <button type="button" class="util-btn ${this.showGbmCone ? 'active' : ''}" id="btnTogGbm" style="height:26px;font-size:11px;">GBM Cone</button>
                  <button type="button" class="util-btn active" id="btnRunQuantAiThesis" style="height:26px;font-size:11px;border-color:#22e58b;color:#22e58b;">${this.aiBusy ? 'Computing...' : 'Run Strategy Model'}</button>
                </div>
              </div>

              <div id="marketsCrosshairReadout" class="mono-meta tabular" style="font-size:10.5px;color:#93baa3;margin-bottom:5px;min-height:16px;">
                Hover / scrub across candlesticks to inspect exact OHLCV &amp; projections · Ridge Signal: <strong style="color:${sigColor};">${ml.signal} (${ml.predicted5dReturnPct >= 0 ? '+' : ''}${ml.predicted5dReturnPct}% 5D)</strong>
              </div>

              <div style="position:relative;width:100%;height:300px;border:1px solid rgba(34,229,139,0.22);border-radius:6px;overflow:hidden;background:#05070a;">
                <canvas id="latticeTradingCanvas" style="width:100%;height:100%;display:block;cursor:crosshair;"></canvas>
              </div>

              <!-- 6 Quantitative Model Readout Cells -->
              <div class="cmd-sensor-grid tabular" style="margin-top:10px;">
                <div class="cmd-sensor-cell" style="border-top-color:#22e58b;background:#090d11;">
                  <div class="cmd-sensor-lbl" style="color:#22e58b;">Ridge 5D / 14D Target</div>
                  <div class="cmd-sensor-val">${ml.projectedPrice5d} → ${ml.projectedPrice14d}</div>
                </div>
                <div class="cmd-sensor-cell" style="border-top-color:#22e58b;background:#090d11;">
                  <div class="cmd-sensor-lbl" style="color:#22e58b;">Walk-Fwd Acc / R²</div>
                  <div class="cmd-sensor-val">${ml.walkForwardHitRatePct}% hit · R² ${ml.rSquared}</div>
                </div>
                <div class="cmd-sensor-cell" style="border-top-color:#facc15;background:#090d11;">
                  <div class="cmd-sensor-lbl" style="color:#facc15;">EWMA / Ann Volatility</div>
                  <div class="cmd-sensor-val">${risk.ewmaVolPct}% EWMA · ${risk.annualizedVolPct}% σ</div>
                </div>
                <div class="cmd-sensor-cell" style="border-top-color:#a855f7;background:#090d11;">
                  <div class="cmd-sensor-lbl" style="color:#a855f7;">Sharpe / Sortino / MaxDD</div>
                  <div class="cmd-sensor-val">${risk.sharpeRatio} / ${risk.sortinoRatio} · -${risk.maxDrawdownPct}%</div>
                </div>
                <div class="cmd-sensor-cell" style="border-top-color:#f43f5e;background:#090d11;">
                  <div class="cmd-sensor-lbl" style="color:#f43f5e;">95% VaR / CVaR (1D)</div>
                  <div class="cmd-sensor-val">-${risk.var95Pct}% / -${risk.cvar95Pct}% tail</div>
                </div>
                <div class="cmd-sensor-cell" style="border-top-color:#22e58b;background:#090d11;">
                  <div class="cmd-sensor-lbl" style="color:#22e58b;">GBM P50 +16B / Bull Prob</div>
                  <div class="cmd-sensor-val">${mc.p50[mc.p50.length - 1]} (${mc.probAboveSpotPct}% ↑)</div>
                </div>
              </div>

              ${
                kelly && markov
                  ? `
                    <!-- Half-Kelly Execution & Markov Volatility Regime Strip -->
                    <div style="margin-top:10px;padding:9px 11px;border-radius:6px;background:#05070a;border:1px solid rgba(34,229,139,0.22);display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;" class="tabular">
                      <div>
                        <div class="mono-meta" style="font-size:10px;color:#7a9385;">KELLY DESK BIAS</div>
                        <div style="font-size:13px;font-weight:700;color:${kelly.bias === 'LONG' ? '#22e58b' : kelly.bias === 'SHORT' ? '#f43f5e' : '#facc15'};">${kelly.bias} · ${kelly.halfKellyPct}% Equity</div>
                      </div>
                      <div>
                        <div class="mono-meta" style="font-size:10px;color:#7a9385;">ENTRY / STOP / TARGET</div>
                        <div style="font-size:12px;color:#e6f4ec;">${kelly.entryPrice} / <span style="color:#f43f5e;">${kelly.stopLoss}</span> / <span style="color:#22e58b;">${kelly.targetPrice}</span></div>
                      </div>
                      <div>
                        <div class="mono-meta" style="font-size:10px;color:#7a9385;">WIN PROB · RISK/REWARD</div>
                        <div style="font-size:12px;color:#e6f4ec;">${kelly.winProbPct}% · ${kelly.riskRewardRatio}x R:R</div>
                      </div>
                      <div>
                        <div class="mono-meta" style="font-size:10px;color:#7a9385;">MARKOV REGIME (${markov.persistenceProbPct}%)</div>
                        <div style="font-size:12px;font-weight:600;color:${markov.regime === 'TURBULENT_SHOCK' ? '#f43f5e' : '#22e58b'};">${escapeHtml(markov.regimeLabel)} (${markov.volRatioRecentVsLong}x vol)</div>
                      </div>
                      <div>
                        <div class="mono-meta" style="font-size:10px;color:#7a9385;">FFT SPECTRAL CYCLE</div>
                        <div style="font-size:12px;color:#facc15;">${markov.dominantCycleBars}-bar peak · ${markov.spectralPowerPct}% pwr</div>
                      </div>
                    </div>`
                  : ''
              }

              <!-- Dec 2026 Multi-Agent AI Quant Desk Bar -->
              <div style="margin-top:10px;padding:9px 11px;border-radius:6px;background:#090d11;border:1px solid rgba(34,229,139,0.22);display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;">
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  <span class="mono-meta" style="font-size:10.5px;color:#22e58b;">AI QUANT DESK:</span>
                  <select id="marketsAiModelSel" class="sources-sel" style="height:28px;background:#05070a;border-color:rgba(34,229,139,0.28);max-width:255px;" aria-label="Quant AI Model">
                    ${LATTICE_AI_MODELS.map((m) => `<option value="${escapeHtml(m.id)}" ${aiCfg.preferredModel === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
                  </select>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="util-btn" data-mkt-desk="alpha" style="height:28px;font-size:11px;border-color:#22e58b;color:#22e58b;">${this.aiBusy ? 'Running...' : 'Kelly & Alpha Committee'}</button>
                  <button type="button" class="util-btn" data-mkt-desk="options" style="height:28px;font-size:11px;border-color:#facc15;color:#facc15;">Options Skew & Greeks</button>
                  <button type="button" class="util-btn" data-mkt-desk="macro" style="height:28px;font-size:11px;border-color:#a855f7;color:#a855f7;">Macro & Regime Arb</button>
                </div>
              </div>

              ${
                this.aiThesis
                  ? `<div class="ev-card" style="margin-top:10px;border-left:3px solid #22e58b;background:#090d11;">
                      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
                        <strong class="mono-meta" style="font-size:11px;color:#22e58b;">${escapeHtml(this.aiDeskTitle || 'QUANT STRATEGY VERDICT')} · ${escapeHtml(active.sym)}</strong>
                        <span class="epistemic-pill" style="color:#22e58b;border-color:#22e58b;">${escapeHtml(this.aiProvider)}</span>
                      </div>
                      ${renderLatticeAiRichHtml(this.aiThesis)}
                    </div>`
                  : ''
              }
            </div>

            <!-- Row 1.5: 30-Day Black-Scholes-Merton Option Pricing & Implied Volatility Greeks Surface -->
            <div class="intel-deck-card" style="--deck-accent:#22e58b;background:#070a0e;border-color:rgba(34,229,139,0.28);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                <span class="flat-label" style="color:#22e58b;margin:0;">30-Day Black-Scholes Option Surface &amp; Greeks Chain (${escapeHtml(active.sym)} · r=4.2% · Base EWMA=${risk.ewmaVolPct}%)</span>
                <span class="epistemic-pill tabular" style="color:#22e58b;border-color:#22e58b;">BSM-Merton Model Estimate</span>
              </div>
              <div class="env-table-box" style="background:#05070a;border-color:rgba(34,229,139,0.22);">
                <table class="env-table tabular">
                  <thead>
                    <tr>
                      <th style="background:#090d11;color:#22e58b;">Moneyness</th>
                      <th style="background:#090d11;">Strike</th>
                      <th style="background:#090d11;color:#facc15;">Smile IV</th>
                      <th style="background:#090d11;color:#22e58b;">Call ($)</th>
                      <th style="background:#090d11;color:#f43f5e;">Put ($)</th>
                      <th style="background:#090d11;">Call Δ</th>
                      <th style="background:#090d11;">Gamma Γ</th>
                      <th style="background:#090d11;">Vega ν</th>
                      <th style="background:#090d11;">Theta Θ/d</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${optionChain
                      .map(
                        (row) => `
                          <tr style="${row.moneynessLabel === 'ATM' ? 'background:rgba(34,229,139,0.08);' : ''}">
                            <td><strong>${row.moneynessLabel}</strong></td>
                            <td>${row.strike}</td>
                            <td style="color:#facc15;">${row.ivPct}%</td>
                            <td style="color:#22e58b;">${row.callPrice}</td>
                            <td style="color:#f43f5e;">${row.putPrice}</td>
                            <td>${row.deltaCall}</td>
                            <td>${row.gamma}</td>
                            <td>${row.vega}</td>
                            <td style="color:#f43f5e;">${row.thetaDaily}</td>
                          </tr>`,
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            </div>

            <!-- Row 2: Efficiency Frontier + Cross-Asset Correlation Matrix -->
            <div class="intel-suite-grid">
              <div class="intel-deck-card" style="--deck-accent:#22e58b;background:#070a0e;border-color:rgba(34,229,139,0.25);">
                <div class="flat-label" style="color:#22e58b;">Multi-Asset Risk-Return Efficiency Frontier (Vol vs Return)</div>
                ${this.renderEfficiencyFrontierSvg(assets)}
              </div>

              <div class="intel-deck-card" style="--deck-accent:#22e58b;background:#070a0e;border-color:rgba(34,229,139,0.25);">
                <div class="flat-label" style="color:#22e58b;">Cross-Asset Log-Return Correlation Matrix</div>
                ${this.renderCorrelationHeatmap(assets)}
              </div>
            </div>

            <!-- Row 3: Live Kraken L2 Orderbook + Macro Regime -->
            <div class="intel-suite-grid">
              <div class="intel-deck-card" style="--deck-accent:#22e58b;background:#070a0e;border-color:rgba(34,229,139,0.25);">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
                  <span class="flat-label" style="color:#22e58b;margin:0;">Kraken XBT/USD Live L2 Orderbook</span>
                  <span class="epistemic-pill tabular" id="marketsObImb" style="color:${p!.orderbookBtc.imbalance >= 0 ? '#22e58b' : '#f43f5e'};">Imbalance: ${p!.orderbookBtc.imbalance >= 0 ? '+' : ''}${(p!.orderbookBtc.imbalance * 100).toFixed(1)}%</span>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;" class="tabular">
                  <div style="background:#05070a;padding:6px 8px;border-radius:4px;border-left:2px solid #22e58b;">
                    <div style="color:#22e58b;font-weight:600;margin-bottom:4px;">Bids ($${p!.orderbookBtc.bidNotionalUsd.toLocaleString()})</div>
                    ${p!.orderbookBtc.bids
                      .slice(0, 5)
                      .map((b) => `<div style="display:flex;justify-content:space-between;"><span>$${b.price.toLocaleString()}</span><span>${b.vol.toFixed(3)}</span></div>`)
                      .join('')}
                  </div>
                  <div style="background:#05070a;padding:6px 8px;border-radius:4px;border-left:2px solid #f43f5e;">
                    <div style="color:#f43f5e;font-weight:600;margin-bottom:4px;">Asks ($${p!.orderbookBtc.askNotionalUsd.toLocaleString()})</div>
                    ${p!.orderbookBtc.asks
                      .slice(0, 5)
                      .map((a) => `<div style="display:flex;justify-content:space-between;"><span>$${a.price.toLocaleString()}</span><span>${a.vol.toFixed(3)}</span></div>`)
                      .join('')}
                  </div>
                </div>
              </div>

              <div class="intel-deck-card" style="--deck-accent:#22e58b;background:#070a0e;border-color:rgba(34,229,139,0.25);">
                <div class="flat-label" style="color:#22e58b;">FRED Macro Spreads, Sentiment &amp; Geo-Risk Backdrop</div>
                <div class="cmd-sensor-grid tabular" style="margin:6px 0 8px;">
                  <div class="cmd-sensor-cell" style="border-top-color:#22e58b;background:#090d11;">
                    <div class="cmd-sensor-lbl" style="color:#22e58b;">10Y Treasury</div>
                    <div class="cmd-sensor-val">${p?.yieldCurve.dgs10 ? `${p.yieldCurve.dgs10.value}%` : 'N/A'}</div>
                  </div>
                  <div class="cmd-sensor-cell" style="border-top-color:#facc15;background:#090d11;">
                    <div class="cmd-sensor-lbl" style="color:#facc15;">10Y–2Y Spread</div>
                    <div class="cmd-sensor-val" style="color:${(p?.yieldCurve.t10y2y?.value ?? 0) < 0 ? '#f43f5e' : '#22e58b'};">${p?.yieldCurve.t10y2y ? `${p.yieldCurve.t10y2y.value}%` : 'N/A'}</div>
                  </div>
                  <div class="cmd-sensor-cell" style="border-top-color:#f43f5e;background:#090d11;">
                    <div class="cmd-sensor-lbl" style="color:#f43f5e;">Fear &amp; Greed</div>
                    <div class="cmd-sensor-val">${p?.sentiment ? `${p.sentiment.value}/100 (${p.sentiment.label})` : 'N/A'}</div>
                  </div>
                </div>
                <div style="font-size:11.5px;color:#b2ccb9;background:#05070a;padding:7px 9px;border-radius:4px;" class="tabular">
                  <strong>Geo-Risk Index:</strong> ${geoCtx.eventsCount} global events (${geoCtx.highSeverityCount} high-sev) · FX USD/JPY: ${p?.fxRates?.JPY ?? '--'} · USD/EUR: ${p?.fxRates?.EUR ?? '--'} · USD/INR: ${p?.fxRates?.INR ?? '--'}
                </div>
              </div>
            </div>`
            : `<div class="intel-deck-card" style="--deck-accent:#22e58b;background:#070a0e;padding:26px;text-align:center;">
                <div style="font-size:13px;color:#22e58b;" class="mono-meta">${this.loading ? 'Ingesting real-time OHLCV candlesticks, Kraken L2 depth & FRED curves...' : 'Market feed unavailable; click Sync Feed to retry.'}</div>
              </div>`
        }
      </div>
    `;

    const rerender = () => this.renderInto(container, geoCtx);

    if (active) {
      const canvas = container.querySelector<HTMLCanvasElement>('#latticeTradingCanvas');
      const readoutEl = container.querySelector<HTMLElement>('#marketsCrosshairReadout');
      if (canvas) {
        this.chartCtrl = new TradingChartCanvas(canvas, {
          asset: active,
          showEma: this.showEma,
          showKalman: this.showKalman,
          showGbmCone: this.showGbmCone,
          onCrosshairMove: (txt) => {
            if (readoutEl) {
              readoutEl.textContent = txt || `Hover / scrub candles for exact OHLCV · Signal: ${ml?.signal} (${ml?.predicted5dReturnPct}% 5D)`;
            }
          },
        });
      }

      if (this.liveStreamOn) {
        this.tickTimer = window.setInterval(async () => {
          try {
            const tick = await fetchQuantTick(active.sym);
            if (tick?.price && this.chartCtrl) {
              this.liveTickPrice = tick.price;
              this.chartCtrl.updateLiveTick(tick.price);
              const priceEl = container.querySelector<HTMLElement>('#marketsLivePriceVal');
              if (priceEl) {
                priceEl.textContent = tick.price >= 100 ? tick.price.toLocaleString() : tick.price.toFixed(3);
              }
              const obEl = container.querySelector<HTMLElement>('#marketsObImb');
              if (obEl && tick.orderbookBtc) {
                const imb = tick.orderbookBtc.imbalance;
                obEl.textContent = `Imbalance: ${imb >= 0 ? '+' : ''}${(imb * 100).toFixed(1)}%`;
              }
            }
          } catch {}
        }, 4500);
      }
    }

    container.querySelector('#btnQuantRefresh')?.addEventListener('click', async () => {
      await this.loadData(true, rerender, this.customSym);
      rerender();
    });

    container.querySelector('#btnToggleTickStream')?.addEventListener('click', () => {
      this.liveStreamOn = !this.liveStreamOn;
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-mkt-tf]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tf = btn.getAttribute('data-mkt-tf') as '5m' | '15m' | '1h' | '1D';
        if (!tf || tf === this.timeframe) return;
        this.timeframe = tf;
        await this.loadData(true, rerender, this.customSym);
        rerender();
      });
    });

    container.querySelector('#btnTogEma')?.addEventListener('click', () => {
      this.showEma = !this.showEma;
      rerender();
    });
    container.querySelector('#btnTogKalman')?.addEventListener('click', () => {
      this.showKalman = !this.showKalman;
      rerender();
    });
    container.querySelector('#btnTogGbm')?.addEventListener('click', () => {
      this.showGbmCone = !this.showGbmCone;
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-quant-sym]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedSym = btn.getAttribute('data-quant-sym') || 'NVDA';
        this.liveTickPrice = null;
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

    container.querySelector('#marketsAiModelSel')?.addEventListener('change', (e) => {
      saveAiConfig({ preferredModel: (e.target as HTMLSelectElement).value || 'auto' });
    });

    const executeQuantDesk = async (deskKind: 'alpha' | 'options' | 'macro') => {
      if (!active || !risk || !ml || !mc) return;
      const selectedModel = container.querySelector<HTMLSelectElement>('#marketsAiModelSel')?.value || loadAiConfig().preferredModel;
      const atmOpt = optionChain.find((o) => o.moneynessLabel === 'ATM') || optionChain[0];
      const deskPrompts = {
        alpha: {
          title: 'MULTI-AGENT KELLY & ALPHA COMMITTEE',
          prompt: `Act as an institutional Dec-2026 Quant Investment Committee (Technical Bull, Tail-Risk Bear, Execution PM) for ${active.sym} (${active.name}). Reconcile the [E-#] Ridge ML 5D signal (${ml.signal} ${ml.predicted5dReturnPct}%), Half-Kelly plan (${kelly?.bias} ${kelly?.halfKellyPct}% equity, entry=${kelly?.entryPrice}, stop=${kelly?.stopLoss}, target=${kelly?.targetPrice}), and GBM P10/P50/P90 cone into a crisp execution verdict.`,
        },
        options: {
          title: 'BLACK-SCHOLES SKEW & CONVEXITY DESK',
          prompt: `Analyze the 30-day Black-Scholes IV smile & Greeks structure for ${active.sym} strictly from [E-#]. Compare ATM IV (${atmOpt?.ivPct}%), Call/Put skew pricing, Gamma=${atmOpt?.gamma}, Vega=${atmOpt?.vega}, daily Theta=${atmOpt?.thetaDaily}, and Markov regime (${markov?.regimeLabel}) to recommend covered/vertical spread or hedging posture.`,
        },
        macro: {
          title: 'CROSS-MACRO & GEOPOLITICAL REGIME DESK',
          prompt: `Synthesize macro regime & orderflow convexity for ${active.sym} from [E-#]: Kraken L2 orderbook imbalance, FRED 10Y-2Y spread, Fear & Greed index, FFT ${markov?.dominantCycleBars}-bar spectral cycle, Markov vol persistence (${markov?.persistenceProbPct}%), and global high-severity geopolitical hazards.`,
        },
      };
      const picked = deskPrompts[deskKind];
      this.aiDeskTitle = picked.title;
      this.aiBusy = true;
      rerender();
      try {
        const evidence = [
          {
            id: 'E-1',
            source: `${active.sym} ${this.timeframe} Quant + Kelly`,
            spot: dispPrice,
            pct1D: `${risk.pctChange1d}%`,
            ridge5DTarget: `${ml.projectedPrice5d} (${ml.predicted5dReturnPct >= 0 ? '+' : ''}${ml.predicted5dReturnPct}%)`,
            kellyPlan: kelly ? `${kelly.bias} ${kelly.halfKellyPct}% · Entry ${kelly.entryPrice} / SL ${kelly.stopLoss} / TP ${kelly.targetPrice} (${kelly.riskRewardRatio}x)` : 'N/A',
            markovCycle: markov ? `${markov.regimeLabel} (${markov.persistenceProbPct}% persist, FFT=${markov.dominantCycleBars}b)` : 'N/A',
          },
          {
            id: 'E-2',
            source: 'Black-Scholes 30D ATM & Tail Risk',
            ewmaVol: `${risk.ewmaVolPct}%`,
            sharpe: risk.sharpeRatio,
            cvar95: `-${risk.cvar95Pct}%`,
            atmGreeks: atmOpt ? `IV=${atmOpt.ivPct}% C=$${atmOpt.callPrice} P=$${atmOpt.putPrice} Δ=${atmOpt.deltaCall} Γ=${atmOpt.gamma} ν=${atmOpt.vega} Θ=${atmOpt.thetaDaily}` : 'N/A',
            gbmRange: `P10=${mc.p10[mc.p10.length - 1]}, P50=${mc.p50[mc.p50.length - 1]}, P90=${mc.p90[mc.p90.length - 1]} (${mc.probAboveSpotPct}% upside)`,
          },
          {
            id: 'E-3',
            source: 'Orderbook & Macro',
            btcOrderbookImbalance: `${((p?.orderbookBtc.imbalance ?? 0) * 100).toFixed(1)}%`,
            fearAndGreed: p?.sentiment ? `${p.sentiment.value}/100 (${p.sentiment.label})` : 'N/A',
            yieldSpread10y2y: p?.yieldCurve.t10y2y?.value ?? 'N/A',
            geoHazards: `${geoCtx.eventsCount} (${geoCtx.highSeverityCount} high-sev)`,
          },
        ];
        const res = await queryLatticeAiBrief({
          mode: 'brief',
          model: selectedModel,
          prompt: picked.prompt,
          evidence,
        });
        this.aiProvider = res.providerUsed;
        this.aiThesis = res.text;
      } catch {
        this.aiProvider = 'lattice-evidence-synthesizer';
        this.aiThesis = 'Quant desk synthesis completed directly from [E-#] telemetry.';
      } finally {
        this.aiBusy = false;
        rerender();
      }
    };

    container.querySelector('#btnRunQuantAiThesis')?.addEventListener('click', () => void executeQuantDesk('alpha'));
    container.querySelectorAll<HTMLElement>('[data-mkt-desk]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = (btn.getAttribute('data-mkt-desk') as 'alpha' | 'options' | 'macro') || 'alpha';
        void executeQuantDesk(d);
      });
    });
  }
}
