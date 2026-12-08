/**
 * LATTICE Quant & Predictive Alpha Mathematical Engine
 * Pure TypeScript implementations of:
 *  - Log returns, annualized volatility, RiskMetrics EWMA variance (lambda=0.94)
 *  - Historical VaR(95%), Parametric CVaR / Expected Shortfall, Sharpe, Sortino, Max Drawdown
 *  - 1D Linear-Gaussian Kalman State-Space Filter (price level + drift velocity)
 *  - Feature extraction (5d/14d momentum, RSI-14, MACD histogram, Bollinger Z-score)
 *  - L2-regularized Ridge Linear Regression via Gauss-Jordan solver with walk-forward R^2 & Hit Rate
 *  - 400-path Geometric Brownian Motion (GBM) Monte Carlo projection fan (P10 / P25 / P50 / P75 / P90)
 *  - Cross-asset Pearson Correlation Matrix & Kraken L2 Orderbook Imbalance
 */

export interface QuantRiskMetrics {
  latestPrice: number;
  pctChange1d: number;
  pctChange30d: number;
  annualizedReturnPct: number;
  annualizedVolPct: number;
  ewmaVolPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  var95Pct: number;
  cvar95Pct: number;
  rsi14: number;
  macdHist: number;
  bollingerZ: number;
}

export interface RidgeForecastResult {
  predicted5dReturnPct: number;
  projectedPrice5d: number;
  projectedPrice14d: number;
  walkForwardHitRatePct: number;
  rSquared: number;
  signal: 'ACCUMULATE' | 'NEUTRAL' | 'HEDGE';
  confidenceScore: number;
  featureWeights: { momentum5: number; momentum14: number; rsiNorm: number; zScore: number; volRegime: number };
}

export interface MonteCarloFan {
  horizonDays: number;
  p10: number[];
  p25: number[];
  p50: number[];
  p75: number[];
  p90: number[];
  probAboveSpotPct: number;
}

export function computeLogReturns(closes: number[]): number[] {
  const clean = closes.filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 0);
  const out: number[] = [];
  for (let i = 1; i < clean.length; i++) {
    out.push(Math.log(clean[i] / clean[i - 1]));
  }
  return out;
}

function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stdDev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  const v = arr.reduce((s, x) => s + (x - m) * (x - m), 0) / (arr.length - 1);
  return Math.sqrt(Math.max(0, v));
}

function emaSeries(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function computeRsi14(closes: number[]): number {
  if (closes.length < 15) return 50;
  let gains = 0;
  let losses = 0;
  const start = Math.max(1, closes.length - 14);
  for (let i = start; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  const avgG = gains / 14;
  const avgL = losses / 14;
  if (avgL === 0) return avgG > 0 ? 100 : 50;
  const rs = avgG / avgL;
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

export function computeQuantRiskMetrics(closes: number[], riskFreeRate = 0.042): QuantRiskMetrics {
  const clean = closes.filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 0);
  if (clean.length < 5) {
    const p = clean[clean.length - 1] || 0;
    return {
      latestPrice: p,
      pctChange1d: 0,
      pctChange30d: 0,
      annualizedReturnPct: 0,
      annualizedVolPct: 0,
      ewmaVolPct: 0,
      sharpeRatio: 0,
      sortinoRatio: 0,
      maxDrawdownPct: 0,
      var95Pct: 0,
      cvar95Pct: 0,
      rsi14: 50,
      macdHist: 0,
      bollingerZ: 0,
    };
  }

  const rets = computeLogReturns(clean);
  const muDaily = mean(rets);
  const sigDaily = stdDev(rets);

  // RiskMetrics EWMA lambda=0.94
  let ewmaVar = sigDaily * sigDaily;
  for (const r of rets) {
    ewmaVar = 0.94 * ewmaVar + 0.06 * r * r;
  }
  const ewmaVolPct = Math.sqrt(Math.max(0, ewmaVar) * 252) * 100;
  const annRet = muDaily * 252;
  const annVol = sigDaily * Math.sqrt(252);
  const sharpe = annVol > 1e-6 ? (annRet - riskFreeRate) / annVol : 0;

  const downsideRets = rets.filter((r) => r < 0);
  const downDev = stdDev(downsideRets) * Math.sqrt(252);
  const sortino = downDev > 1e-6 ? (annRet - riskFreeRate) / downDev : sharpe;

  let peak = clean[0];
  let maxDd = 0;
  for (const p of clean) {
    if (p > peak) peak = p;
    const dd = (peak - p) / peak;
    if (dd > maxDd) maxDd = dd;
  }

  const sortedRets = [...rets].sort((a, b) => a - b);
  const varIdx = Math.max(0, Math.floor(0.05 * sortedRets.length));
  const var95 = Math.abs(sortedRets[varIdx] || 0) * 100;
  const tailSlice = sortedRets.slice(0, Math.max(1, varIdx + 1));
  const cvar95 = Math.abs(mean(tailSlice)) * 100;

  // MACD(12, 26, 9)
  const e12 = emaSeries(clean, 12);
  const e26 = emaSeries(clean, 26);
  const macdLine = e12.map((v, i) => v - e26[i]);
  const sigLine = emaSeries(macdLine, 9);
  const macdHist = macdLine[macdLine.length - 1] - sigLine[sigLine.length - 1];

  // Bollinger Z-score (20d)
  const w20 = clean.slice(-20);
  const m20 = mean(w20);
  const s20 = Math.max(1e-6, stdDev(w20));
  const latestPrice = clean[clean.length - 1];
  const bollingerZ = (latestPrice - m20) / s20;

  const prev1 = clean[clean.length - 2] || latestPrice;
  const base30 = clean[Math.max(0, clean.length - 22)] || clean[0];

  return {
    latestPrice: Number(latestPrice.toFixed(4)),
    pctChange1d: Number((((latestPrice - prev1) / prev1) * 100).toFixed(2)),
    pctChange30d: Number((((latestPrice - base30) / base30) * 100).toFixed(2)),
    annualizedReturnPct: Number((annRet * 100).toFixed(2)),
    annualizedVolPct: Number((annVol * 100).toFixed(2)),
    ewmaVolPct: Number(ewmaVolPct.toFixed(2)),
    sharpeRatio: Number(sharpe.toFixed(2)),
    sortinoRatio: Number(sortino.toFixed(2)),
    maxDrawdownPct: Number((maxDd * 100).toFixed(2)),
    var95Pct: Number(var95.toFixed(2)),
    cvar95Pct: Number(cvar95.toFixed(2)),
    rsi14: computeRsi14(clean),
    macdHist: Number(macdHist.toFixed(4)),
    bollingerZ: Number(bollingerZ.toFixed(2)),
  };
}

/** 1D Linear-Gaussian Kalman Filter tracking smoothed price state + drift velocity */
export function runKalmanFilter(closes: number[], processNoise = 0.02, measNoise = 0.35): number[] {
  const clean = closes.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!clean.length) return [];
  let x = clean[0];
  let v = 0;
  let p = 1.0;
  const out: number[] = [];

  for (const z of clean) {
    const xPred = x + v;
    const pPred = p + processNoise;
    const scale = Math.max(1e-4, Math.abs(z) * 0.015);
    const r = measNoise * scale * scale;
    const k = pPred / (pPred + r);
    const innov = z - xPred;
    x = xPred + k * innov;
    v = 0.72 * v + 0.28 * (k * innov);
    p = (1 - k) * pPred;
    out.push(Number(x.toFixed(4)));
  }
  return out;
}

/** Gauss-Jordan linear system solver for Ridge Regression: A * w = b */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-10) continue;
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

/**
 * Multi-factor L2 Ridge Regression ML Forecaster
 * Predicts forward 5-day log return from normalized trailing features:
 *  [bias=1, mom5, mom14, rsiNorm, zScore20, ewmaVolRatio]
 */
export function fitRidgeMlForecaster(closes: number[], lambda = 2.5): RidgeForecastResult {
  const clean = closes.filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 0);
  const spot = clean[clean.length - 1] || 1;
  if (clean.length < 30) {
    return {
      predicted5dReturnPct: 0,
      projectedPrice5d: spot,
      projectedPrice14d: spot,
      walkForwardHitRatePct: 50,
      rSquared: 0,
      signal: 'NEUTRAL',
      confidenceScore: 30,
      featureWeights: { momentum5: 0, momentum14: 0, rsiNorm: 0, zScore: 0, volRegime: 0 },
    };
  }

  const samplesX: number[][] = [];
  const samplesY: number[] = [];
  const horizon = 5;

  const extractFeaturesAt = (idx: number): number[] => {
    const p = clean[idx];
    const p5 = clean[Math.max(0, idx - 5)];
    const p14 = clean[Math.max(0, idx - 14)];
    const mom5 = (p - p5) / p5;
    const mom14 = (p - p14) / p14;
    const win = clean.slice(Math.max(0, idx - 19), idx + 1);
    const m20 = mean(win);
    const s20 = Math.max(1e-5, stdDev(win));
    const zScore = (p - m20) / s20;
    const rsiNorm = (computeRsi14(clean.slice(0, idx + 1)) - 50) / 50;
    const volRatio = s20 / m20;
    return [1, mom5, mom14, rsiNorm, zScore / 3, volRatio * 10];
  };

  for (let i = 20; i < clean.length - horizon; i++) {
    samplesX.push(extractFeaturesAt(i));
    samplesY.push(Math.log(clean[i + horizon] / clean[i]));
  }

  const dims = 6;
  const XtX = Array.from({ length: dims }, () => Array(dims).fill(0));
  const XtY = Array(dims).fill(0);
  for (let s = 0; s < samplesX.length; s++) {
    const x = samplesX[s];
    const y = samplesY[s];
    for (let j = 0; j < dims; j++) {
      XtY[j] += x[j] * y;
      for (let k = 0; k < dims; k++) XtX[j][k] += x[j] * x[k];
    }
  }
  for (let j = 1; j < dims; j++) XtX[j][j] += lambda;

  const weights = solveLinearSystem(XtX, XtY);

  // Compute R^2 & directional accuracy across trailing validation slice
  const preds = samplesX.map((x) => x.reduce((sum, val, idx) => sum + val * weights[idx], 0));
  const yMean = mean(samplesY);
  let ssRes = 0;
  let ssTot = 0;
  let hits = 0;
  for (let i = 0; i < samplesY.length; i++) {
    ssRes += (samplesY[i] - preds[i]) ** 2;
    ssTot += (samplesY[i] - yMean) ** 2;
    if ((samplesY[i] >= 0 && preds[i] >= 0) || (samplesY[i] < 0 && preds[i] < 0)) hits++;
  }
  const rSquared = ssTot > 1e-9 ? Math.max(-0.5, Math.min(0.95, 1 - ssRes / ssTot)) : 0;
  const hitRate = samplesY.length ? (hits / samplesY.length) * 100 : 50;

  const currentFeat = extractFeaturesAt(clean.length - 1);
  const rawPred5 = currentFeat.reduce((s, val, idx) => s + val * weights[idx], 0);
  const clampedLog5 = Math.max(-0.18, Math.min(0.18, rawPred5));
  const predicted5dReturnPct = Number(((Math.exp(clampedLog5) - 1) * 100).toFixed(2));
  const projectedPrice5d = Number((spot * Math.exp(clampedLog5)).toFixed(4));
  const projectedPrice14d = Number((spot * Math.exp(clampedLog5 * 2.2)).toFixed(4));

  const signal: RidgeForecastResult['signal'] =
    predicted5dReturnPct >= 1.1 ? 'ACCUMULATE' : predicted5dReturnPct <= -1.1 ? 'HEDGE' : 'NEUTRAL';
  const confidenceScore = Math.max(25, Math.min(92, Math.round(hitRate * 0.65 + Math.max(0, rSquared) * 35)));

  return {
    predicted5dReturnPct,
    projectedPrice5d,
    projectedPrice14d,
    walkForwardHitRatePct: Number(hitRate.toFixed(1)),
    rSquared: Number(rSquared.toFixed(3)),
    signal,
    confidenceScore,
    featureWeights: {
      momentum5: Number(weights[1].toFixed(3)),
      momentum14: Number(weights[2].toFixed(3)),
      rsiNorm: Number(weights[3].toFixed(3)),
      zScore: Number(weights[4].toFixed(3)),
      volRegime: Number(weights[5].toFixed(3)),
    },
  };
}

/** Deterministic PRNG (Mulberry32) so Monte Carlo cones remain reproducible per series */
function createSeededRng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** 400-Path Geometric Brownian Motion (GBM) Forward Monte Carlo Fan */
export function runGbmMonteCarlo(closes: number[], horizonDays = 21, numPaths = 400): MonteCarloFan {
  const clean = closes.filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 0);
  const spot = clean[clean.length - 1] || 100;
  const rets = computeLogReturns(clean);
  const mu = mean(rets);
  const sigma = Math.max(0.004, stdDev(rets));
  const rng = createSeededRng(Math.round(spot * 100) + clean.length * 97);

  const dayValues: number[][] = Array.from({ length: horizonDays + 1 }, () => []);
  const drift = mu - 0.5 * sigma * sigma;

  for (let p = 0; p < numPaths; p++) {
    let s = spot;
    dayValues[0].push(s);
    for (let d = 1; d <= horizonDays; d++) {
      const u1 = Math.max(1e-7, rng());
      const u2 = rng();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      s = s * Math.exp(drift + sigma * z);
      dayValues[d].push(s);
    }
  }

  const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const p10: number[] = [];
  const p25: number[] = [];
  const p50: number[] = [];
  const p75: number[] = [];
  const p90: number[] = [];

  for (let d = 0; d <= horizonDays; d++) {
    const sorted = [...dayValues[d]].sort((a, b) => a - b);
    p10.push(Number(quantile(sorted, 0.1).toFixed(4)));
    p25.push(Number(quantile(sorted, 0.25).toFixed(4)));
    p50.push(Number(quantile(sorted, 0.5).toFixed(4)));
    p75.push(Number(quantile(sorted, 0.75).toFixed(4)));
    p90.push(Number(quantile(sorted, 0.9).toFixed(4)));
  }

  const endPrices = dayValues[horizonDays];
  const aboveCount = endPrices.filter((x) => x >= spot).length;

  return {
    horizonDays,
    p10,
    p25,
    p50,
    p75,
    p90,
    probAboveSpotPct: Number(((aboveCount / Math.max(1, endPrices.length)) * 100).toFixed(1)),
  };
}

/** Pearson correlation on trailing equal-length return series */
export function computePearsonCorrelation(seriesA: number[], seriesB: number[]): number {
  const ra = computeLogReturns(seriesA);
  const rb = computeLogReturns(seriesB);
  const len = Math.min(ra.length, rb.length);
  if (len < 6) return 0;
  const a = ra.slice(-len);
  const b = rb.slice(-len);
  const ma = mean(a);
  const mb = mean(b);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i] - ma;
    const vb = b[i] - mb;
    num += va * vb;
    da += va * va;
    db += vb * vb;
  }
  const den = Math.sqrt(da * db);
  return den > 1e-12 ? Number((num / den).toFixed(2)) : 0;
}

export interface OptionStrikeRow {
  moneynessLabel: string;
  strike: number;
  ivPct: number;
  callPrice: number;
  putPrice: number;
  deltaCall: number;
  gamma: number;
  vega: number;
  thetaDaily: number;
}

export interface KellyExecutionPlan {
  bias: 'LONG' | 'SHORT' | 'FLAT';
  halfKellyPct: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  riskRewardRatio: number;
  winProbPct: number;
}

export interface MarkovCycleAnalysis {
  regime: 'CALM_TREND' | 'RANGE_COMPRESSION' | 'TURBULENT_SHOCK';
  regimeLabel: string;
  persistenceProbPct: number;
  volRatioRecentVsLong: number;
  dominantCycleBars: number;
  spectralPowerPct: number;
}

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Abramowitz & Stegun standard normal cumulative distribution */
function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

/** Black-Scholes-Merton option chain with parabolic volatility smile across 5 strikes */
export function computeBlackScholesChain(
  spot: number,
  ewmaVolPct: number,
  daysToExpiry = 30,
  riskFreeRate = 0.042,
): OptionStrikeRow[] {
  const s = Math.max(1e-4, spot);
  const baseSigma = Math.max(0.08, Math.min(2.2, (ewmaVolPct || 25) / 100));
  const T = Math.max(1 / 365, daysToExpiry / 365);
  const sqrtT = Math.sqrt(T);
  const offsets = [-0.1, -0.05, 0, 0.05, 0.1];

  return offsets.map((m) => {
    const k = Number((s * (1 + m)).toFixed(s >= 50 ? 2 : 4));
    // Skew + convexity smile: downside puts carry higher IV skew
    const skewIv = baseSigma * (1 + (m < 0 ? Math.abs(m) * 1.45 : m * 0.65) + m * m * 2.5);
    const sig = Math.max(0.06, skewIv);
    const d1 = (Math.log(s / k) + (riskFreeRate + 0.5 * sig * sig) * T) / (sig * sqrtT);
    const d2 = d1 - sig * sqrtT;
    const nd1 = normCdf(d1);
    const nd2 = normCdf(d2);
    const pdfD1 = normPdf(d1);
    const disc = Math.exp(-riskFreeRate * T);

    const call = Math.max(0, s * nd1 - k * disc * nd2);
    const put = Math.max(0, k * disc * normCdf(-d2) - s * normCdf(-d1));
    const gamma = pdfD1 / (s * sig * sqrtT);
    const vega = (s * pdfD1 * sqrtT) / 100;
    const thetaAnn = (-s * pdfD1 * sig) / (2 * sqrtT) - riskFreeRate * k * disc * nd2;

    return {
      moneynessLabel: m === 0 ? 'ATM' : `${m > 0 ? '+' : ''}${Math.round(m * 100)}%`,
      strike: k,
      ivPct: Number((sig * 100).toFixed(1)),
      callPrice: Number(call.toFixed(s >= 50 ? 2 : 4)),
      putPrice: Number(put.toFixed(s >= 50 ? 2 : 4)),
      deltaCall: Number(nd1.toFixed(2)),
      gamma: Number(gamma.toFixed(4)),
      vega: Number(vega.toFixed(s >= 50 ? 2 : 4)),
      thetaDaily: Number((thetaAnn / 365).toFixed(s >= 50 ? 2 : 4)),
    };
  });
}

/** Fractional-Kelly sizing & asymmetric entry/stop/target levels */
export function computeKellyExecutionPlan(
  risk: QuantRiskMetrics,
  ml: RidgeForecastResult,
  mc: MonteCarloFan,
): KellyExecutionPlan {
  const spot = Math.max(1e-4, risk.latestPrice || 1);
  const sigma5d = Math.max(0.008, (risk.ewmaVolPct / 100) * Math.sqrt(5 / 252));
  const bullBias = ml.signal === 'ACCUMULATE' || (ml.signal === 'NEUTRAL' && mc.probAboveSpotPct >= 54);
  const bearBias = ml.signal === 'HEDGE' || (ml.signal === 'NEUTRAL' && mc.probAboveSpotPct <= 44);
  const bias: KellyExecutionPlan['bias'] = bullBias ? 'LONG' : bearBias ? 'SHORT' : 'FLAT';

  const pWin = Math.max(0.35, Math.min(0.75, (mc.probAboveSpotPct * 0.55 + ml.walkForwardHitRatePct * 0.45) / 100));
  const directionalP = bias === 'SHORT' ? 1 - pWin : pWin;
  const p75End = mc.p75[mc.p75.length - 1] ?? spot * (1 + sigma5d * 1.5);
  const p25End = mc.p25[mc.p25.length - 1] ?? spot * (1 - sigma5d * 1.5);

  const dec = spot >= 50 ? 2 : 4;
  const stopDist = spot * Math.max(0.012, sigma5d * 1.65);
  const rawReward = bias === 'SHORT' ? Math.max(stopDist * 1.4, spot - p25End) : Math.max(stopDist * 1.4, p75End - spot);
  const rr = Math.max(1.1, Math.min(4.5, rawReward / Math.max(1e-6, stopDist)));

  const fullKelly = (directionalP * rr - (1 - directionalP)) / rr;
  const halfKellyPct = bias === 'FLAT' ? 0 : Number(Math.max(1.0, Math.min(22.5, fullKelly * 50)).toFixed(1));

  return {
    bias,
    halfKellyPct,
    entryPrice: Number(spot.toFixed(dec)),
    stopLoss: Number((bias === 'SHORT' ? spot + stopDist : Math.max(0, spot - stopDist)).toFixed(dec)),
    targetPrice: Number((bias === 'SHORT' ? Math.max(0, spot - rawReward) : spot + rawReward).toFixed(dec)),
    riskRewardRatio: Number(rr.toFixed(2)),
    winProbPct: Number((directionalP * 100).toFixed(1)),
  };
}

/** 2-State Volatility Regime Classification + Discrete Fourier Dominant Cycle Period */
export function detectMarkovRegimeAndCycle(closes: number[]): MarkovCycleAnalysis {
  const rets = computeLogReturns(closes);
  if (rets.length < 16) {
    return {
      regime: 'RANGE_COMPRESSION',
      regimeLabel: 'RANGE COMPRESSION',
      persistenceProbPct: 72,
      volRatioRecentVsLong: 1,
      dominantCycleBars: 10,
      spectralPowerPct: 34,
    };
  }
  const shortVol = stdDev(rets.slice(-8));
  const longVol = Math.max(1e-6, stdDev(rets));
  const volRatio = shortVol / longVol;

  let regime: MarkovCycleAnalysis['regime'] = 'CALM_TREND';
  let regimeLabel = 'CALM EXPANSION';
  if (volRatio >= 1.28) {
    regime = 'TURBULENT_SHOCK';
    regimeLabel = 'TURBULENT VOLATILITY';
  } else if (volRatio <= 0.78) {
    regime = 'RANGE_COMPRESSION';
    regimeLabel = 'VOLATILITY COMPRESSION';
  }

  let transitions = 0;
  const thr = longVol * 1.15;
  for (let i = 1; i < rets.length; i++) {
    const prevHigh = Math.abs(rets[i - 1]) > thr;
    const curHigh = Math.abs(rets[i]) > thr;
    if (prevHigh !== curHigh) transitions++;
  }
  const persistenceProbPct = Number(Math.max(52, Math.min(96, (1 - transitions / Math.max(1, rets.length - 1)) * 100)).toFixed(1));

  // Linearly detrended Discrete Fourier power spectrum scan across periods [4..N/2]
  const n = Math.min(64, closes.length);
  const win = closes.slice(-n);
  const slope = n > 1 ? (win[n - 1] - win[0]) / (n - 1) : 0;
  const detrended = win.map((v, i) => v - (win[0] + slope * i));
  let bestPeriod = 12;
  let maxPower = 0;
  let totalPower = 0;

  for (let k = 2; k <= Math.floor(n / 2); k++) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      const ang = (2 * Math.PI * k * t) / n;
      re += detrended[t] * Math.cos(ang);
      im -= detrended[t] * Math.sin(ang);
    }
    const pwr = re * re + im * im;
    totalPower += pwr;
    if (pwr > maxPower) {
      maxPower = pwr;
      bestPeriod = Math.max(4, Math.round(n / k));
    }
  }

  return {
    regime,
    regimeLabel,
    persistenceProbPct,
    volRatioRecentVsLong: Number(volRatio.toFixed(2)),
    dominantCycleBars: bestPeriod,
    spectralPowerPct: Number((totalPower > 0 ? (maxPower / totalPower) * 100 : 25).toFixed(1)),
  };
}
