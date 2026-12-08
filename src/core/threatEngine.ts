/**
 * LATTICE Counter-Terror & Pre-Incident Mathematical Intelligence Engine
 * Pure TypeScript implementations of:
 *  - Hawkes Self-Exciting Spatio-Temporal Point Process (contagion & retaliation hazard)
 *  - 6-Sensor Bayesian Log-Odds Pre-Incident Posterior Model (early warning before breaking news)
 *  - Multi-Layer Geospatial Convergence & Corridor Risk Clustering
 *  - Security-to-Markets Financial Contagion Beta Estimator
 */

export interface HawkesProcessResult {
  muBaselinePerHr: number;
  lambdaNowPerHr: number;
  branchingRatioEta: number;
  regime: 'SUPERCRITICAL_CASCADE' | 'ACTIVE_CLUSTERING' | 'DECAYING_TAIL' | 'QUIET_BASELINE';
  probEvent24hPct: number;
  probEvent72hPct: number;
  halfLifeHours: number;
  curve24h: number[];
}

export interface SensorContribution {
  id: string;
  label: string;
  signalStrengthPct: number;
  logOddsDelta: number;
  detail: string;
}

export interface BayesianThreatPosterior {
  score: number; // 0..100
  posture: 'CRITICAL' | 'HIGH' | 'ELEVATED' | 'GUARDED';
  leadHorizon: string;
  confidencePct: number;
  contributions: SensorContribution[];
}

export interface ConvergenceHotspot {
  id: string;
  name: string;
  region: string;
  lat: number;
  lon: number;
  score: number;
  ewHits: number;
  thermalHits: number;
  eventHits: number;
  primaryDriver: string;
}

export interface MarketContagionRow {
  sym: string;
  label: string;
  spot: number;
  chgPct: number;
  shockBeta10pt: number;
  projectedDeltaPct: number;
  hedgeRole: string;
}

/**
 * Hawkes self-exciting point process over recent security/event arrival timestamps.
 * lambda(t) = mu + sum_{t_i < t} alpha * exp(-beta * (t - t_i))
 */
export function computeHawkesThreatProcess(timestampsMs: number[], nowMs = Date.now()): HawkesProcessResult {
  const halfLifeHours = 8;
  const beta = Math.LN2 / halfLifeHours; // decay per hour
  const lookbackHrs = 72;
  const recentHrsAgo = timestampsMs
    .map((t) => (nowMs - t) / 3_600_000)
    .filter((h) => Number.isFinite(h) && h >= 0 && h <= lookbackHrs)
    .sort((a, b) => a - b);

  const count = recentHrsAgo.length;
  const mu = Math.max(0.06, Math.min(0.65, count / lookbackHrs * 0.55 || 0.08));
  // Self-excitation amplitude scaled by burstiness in trailing 12h vs 72h baseline
  const last12h = recentHrsAgo.filter((h) => h <= 12).length;
  const avg12h = Math.max(0.5, count / 6);
  const burstRatio = last12h / avg12h;
  const alpha = Math.min(beta * 0.92, 0.045 * Math.max(0.5, Math.min(2.2, burstRatio)));
  const eta = Number((alpha / beta).toFixed(2));

  const evalLambdaAt = (futureHr: number): number => {
    let exc = 0;
    for (const ageHr of recentHrsAgo) {
      exc += alpha * Math.exp(-beta * (ageHr + futureHr));
    }
    return mu + exc;
  };

  const lambdaNow = evalLambdaAt(0);
  const curve24h = Array.from({ length: 25 }, (_, hr) => Number(evalLambdaAt(hr).toFixed(3)));

  // Trapezoidal integral over [0..24h] and [0..72h] -> P(N >= 1) = 1 - exp(-Lambda)
  let int24 = 0;
  for (let i = 0; i < 24; i++) int24 += 0.5 * (evalLambdaAt(i) + evalLambdaAt(i + 1));
  let int72 = int24;
  for (let i = 24; i < 72; i++) int72 += 0.5 * (evalLambdaAt(i) + evalLambdaAt(i + 1));

  const prob24 = Math.min(99, Math.round((1 - Math.exp(-int24)) * 100));
  const prob72 = Math.min(99, Math.round((1 - Math.exp(-int72)) * 100));

  let regime: HawkesProcessResult['regime'] = 'QUIET_BASELINE';
  if (eta >= 0.78 && lambdaNow > mu * 1.9) regime = 'SUPERCRITICAL_CASCADE';
  else if (lambdaNow > mu * 1.35) regime = 'ACTIVE_CLUSTERING';
  else if (count >= 4) regime = 'DECAYING_TAIL';

  return {
    muBaselinePerHr: Number(mu.toFixed(3)),
    lambdaNowPerHr: Number(lambdaNow.toFixed(3)),
    branchingRatioEta: eta,
    regime,
    probEvent24hPct: prob24,
    probEvent72hPct: prob72,
    halfLifeHours,
    curve24h,
  };
}

/**
 * Bayesian log-odds fusion across 6 orthogonal physical, electronic, orbital & geopolitical sensors.
 */
export function computeBayesianThreatPosterior(inputs: {
  ewDegradedCount: number;
  highMwThermalCount: number;
  level4Advisories: number;
  milSatsTracked: number;
  cyberC2Count: number;
  wireVelocity24h: number;
}): BayesianThreatPosterior {
  const priorLogOdds = -1.25; // ~22% global baseline tension prior

  const sensors: Array<{ id: string; label: string; norm: number; weight: number; detail: string }> = [
    {
      id: 'ew_gps',
      label: 'GNSS / GPS Electronic Jamming',
      norm: Math.min(1, inputs.ewDegradedCount / 45),
      weight: 1.35,
      detail: `${inputs.ewDegradedCount} low-NIC military airspace tracks showing RF/GNSS interference`,
    },
    {
      id: 'firms_blast',
      label: 'Orbital High-MW Thermal Signatures',
      norm: Math.min(1, inputs.highMwThermalCount / 25),
      weight: 1.05,
      detail: `${inputs.highMwThermalCount} extreme (>80 MW) VIIRS/MODIS thermal detections`,
    },
    {
      id: 'mil_sat',
      label: 'Recon Satellite & ISR Cadence',
      norm: Math.min(1, inputs.milSatsTracked / 40),
      weight: 0.75,
      detail: `${inputs.milSatsTracked} tracked defense recon & early-warning payloads overhead`,
    },
    {
      id: 'advisory',
      label: 'Diplomatic Level-4 Threat Advisories',
      norm: Math.min(1, inputs.level4Advisories / 22),
      weight: 0.9,
      detail: `${inputs.level4Advisories} sovereign jurisdictions under Do-Not-Travel terrorism/conflict alerts`,
    },
    {
      id: 'cyber_c2',
      label: 'Botnet C2 & Infrastructure Targeting',
      norm: Math.min(1, inputs.cyberC2Count / 80),
      weight: 0.65,
      detail: `${inputs.cyberC2Count} active infrastructure command-and-control nodes logged`,
    },
    {
      id: 'wire_vel',
      label: 'Security & Militant Wire Velocity',
      norm: Math.min(1, inputs.wireVelocity24h / 18),
      weight: 1.15,
      detail: `${inputs.wireVelocity24h} verified security dispatches within trailing 48h window`,
    },
  ];

  let logOdds = priorLogOdds;
  const contributions: SensorContribution[] = sensors.map((s) => {
    const delta = (s.norm - 0.25) * s.weight;
    logOdds += delta;
    return {
      id: s.id,
      label: s.label,
      signalStrengthPct: Math.round(s.norm * 100),
      logOddsDelta: Number(delta.toFixed(2)),
      detail: s.detail,
    };
  });

  const prob = 1 / (1 + Math.exp(-logOdds));
  const score = Math.max(8, Math.min(98, Math.round(prob * 100)));
  const posture: BayesianThreatPosterior['posture'] =
    score >= 78 ? 'CRITICAL' : score >= 58 ? 'HIGH' : score >= 36 ? 'ELEVATED' : 'GUARDED';
  const leadHorizon =
    score >= 75 ? 'Immediate (0–12h surge risk)' : score >= 55 ? 'Short-Term (12–48h escalation window)' : 'Monitoring (48–72h tactical watch)';

  const activeSensors = sensors.filter((s) => s.norm > 0.1).length;
  const confidencePct = Math.min(95, Math.round(52 + activeSensors * 7));

  return {
    score,
    posture,
    leadHorizon,
    confidencePct,
    contributions,
  };
}

function haversineKmFast(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const STRATEGIC_CORRIDORS = [
  { id: 'levant', name: 'Eastern Med & Levant', region: 'Middle East', lat: 33.5, lon: 35.5, keywords: ['israel', 'lebanon', 'syria', 'gaza', 'jordan', 'beirut', 'tel aviv', 'levant'] },
  { id: 'redsea', name: 'Red Sea & Bab el-Mandeb', region: 'Maritime Chokepoint', lat: 13.5, lon: 42.8, keywords: ['yemen', 'houthi', 'red sea', 'sudan', 'somalia', 'eritrea', 'djibouti', 'ship'] },
  { id: 'hormuz', name: 'Strait of Hormuz & Gulf', region: 'Energy Corridor', lat: 26.5, lon: 56.3, keywords: ['iran', 'iraq', 'hormuz', 'persian gulf', 'tehran', 'tanker'] },
  { id: 'blacksea', name: 'Black Sea & Eastern Flank', region: 'Eastern Europe', lat: 45.2, lon: 33.8, keywords: ['ukraine', 'russia', 'black sea', 'crimea', 'belarus', 'drone', 'kyiv'] },
  { id: 'sahel', name: 'Central Sahel Tri-Border', region: 'West Africa', lat: 14.2, lon: 0.8, keywords: ['mali', 'niger', 'burkina', 'nigeria', 'sahel', 'chad', 'boko'] },
  { id: 'afpak', name: 'Khorasan & Durand Corridor', region: 'South-Central Asia', lat: 33.9, lon: 70.1, keywords: ['afghanistan', 'pakistan', 'kabul', 'khorasan', 'isis-k', 'taliban', 'baloch'] },
  { id: 'scs', name: 'Luzon & Taiwan Strait', region: 'Indo-Pacific', lat: 23.4, lon: 119.5, keywords: ['taiwan', 'south china sea', 'myanmar', 'philippines'] },
];

/** Evaluates multi-sensor geographic convergence within 850 km of strategic security corridors */
export function detectConvergenceZones(
  ewPts: Array<{ lat: number; lon: number }>,
  events: Array<{ lat: number; lon: number; category?: string; severity?: number }>,
  extra?: {
    advisories?: Array<{ country: string; level: number }>;
    wireTitles?: string[];
  },
): ConvergenceHotspot[] {
  const advs = extra?.advisories || [];
  const wireLower = (extra?.wireTitles || []).map((t) => t.toLowerCase());

  return STRATEGIC_CORRIDORS.map((cor) => {
    const ewHits = ewPts.filter((p) => haversineKmFast(cor.lat, cor.lon, p.lat, p.lon) <= 1100).length;
    const localEv = events.filter((e) => haversineKmFast(cor.lat, cor.lon, e.lat, e.lon) <= 950);
    const thermalHits = localEv.filter((e) => e.category === 'wildfire').length;
    const highSevHits = localEv.filter((e) => (e.severity || 0) >= 65).length;

    const matchingAdvs = advs.filter((a) => cor.keywords.some((kw) => a.country.toLowerCase().includes(kw)));
    const level4Hits = matchingAdvs.filter((a) => a.level === 4).length;
    const wireHits = wireLower.filter((t) => cor.keywords.some((kw) => t.includes(kw))).length;

    const score = Math.min(
      99,
      Math.round(18 + Math.min(28, ewHits * 5.5) + Math.min(24, level4Hits * 10 + matchingAdvs.length * 4) + Math.min(20, wireHits * 6) + Math.min(18, localEv.length * 2.2) + highSevHits * 3),
    );
    const driverParts: string[] = [];
    if (level4Hits > 0) driverParts.push(`${level4Hits} Level-4 Do-Not-Travel zone(s)`);
    if (wireHits > 0) driverParts.push(`${wireHits} active security dispatches`);
    if (ewHits > 0) driverParts.push(`${ewHits} GNSS EW jamming tracks`);
    if (thermalHits > 0) driverParts.push(`${thermalHits} orbital thermal hits`);
    const driver = driverParts.join(' · ') || 'Baseline strategic transit watch';

    return {
      id: cor.id,
      name: cor.name,
      region: cor.region,
      lat: cor.lat,
      lon: cor.lon,
      score,
      ewHits,
      thermalHits,
      eventHits: localEv.length + wireHits,
      primaryDriver: driver,
    };
  }).sort((a, b) => b.score - a.score);
}

/** Projects geopolitical escalation sensitivity onto live Defense, Oil, Gold, and Volatility prices */
export function computeThreatMarketContagion(
  threatScore: number,
  quotes: Array<{ sym: string; price: number; chgPct: number }>,
): MarketContagionRow[] {
  const betaMap: Record<string, { label: string; beta10: number; role: string }> = {
    'BZ=F': { label: 'Brent Crude Oil', beta10: 1.45, role: 'Chokepoint Supply Hedge' },
    'GC=F': { label: 'Gold Spot', beta10: 0.92, role: 'Safe-Haven Tail Hedge' },
    LMT: { label: 'Lockheed Martin', beta10: 1.18, role: 'Defense Procurement Proxy' },
    RTX: { label: 'RTX Corp', beta10: 1.12, role: 'Air Defense & EW Proxy' },
    '^VIX': { label: 'CBOE Volatility (VIX)', beta10: 3.4, role: 'Systemic Stress Index' },
  };
  const threatExcess = Math.max(0, (threatScore - 40) / 10);

  return quotes
    .map((q) => {
      const cfg = betaMap[q.sym] || { label: q.sym, beta10: 0.8, role: 'Macro Proxy' };
      return {
        sym: q.sym,
        label: cfg.label,
        spot: q.price,
        chgPct: q.chgPct,
        shockBeta10pt: cfg.beta10,
        projectedDeltaPct: Number((threatExcess * cfg.beta10).toFixed(2)),
        hedgeRole: cfg.role,
      };
    });
}
