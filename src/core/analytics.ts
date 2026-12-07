import type { CanonicalEvent, CountryMeta } from '../types/domain';

export interface CountryAnalyticalBundle {
  meta: CountryMeta;
  macro: {
    population?: { year: string; value: number } | null;
    gdp?: { year: string; usdB: number } | null;
    cpiPct?: { year: string; value: number } | null;
    tradePctGdp?: { year: string; value: number } | null;
    comtrade?: { period: string; exportsUsdB: number; importsUsdB: number } | null;
  } | null;
  powerMix?: { totalMw: number; count: number; fuels: Record<string, number> } | null;
  bgpAsns?: number | null;
  ixpCount?: number | null;
  weatherTempC?: number | null;
  era5AnomalyC?: number | null;
}

export interface ComparativeMetricRow {
  label: string;
  source: string;
  methodologyNote: string;
  values: Array<{ iso2: string; formatted: string; numeric: number | null; period: string }>;
}

export function buildComparativeMatrix(items: CountryAnalyticalBundle[]): ComparativeMetricRow[] {
  const cleanFuels = new Set(['Hydro', 'Wind', 'Solar', 'Nuclear', 'Geothermal', 'Biomass', 'Wave and Tidal']);

  return [
    {
      label: 'Nominal GDP',
      source: 'World Bank API v2',
      methodologyNote: 'Current USD billions; national fiscal calendar lag 1–2y.',
      values: items.map((c) => ({
        iso2: c.meta.iso2,
        formatted: c.macro?.gdp ? `$${c.macro.gdp.usdB.toLocaleString()}B` : 'Unavailable',
        numeric: c.macro?.gdp?.usdB ?? null,
        period: c.macro?.gdp?.year || '—',
      })),
    },
    {
      label: 'Population & Derived GDP / Capita',
      source: 'World Bank SP.POP.TOTL / NY.GDP.MKTP.CD',
      methodologyNote: 'Derived per-capita ratio using matching WB series where both exist.',
      values: items.map((c) => {
        const pop = c.macro?.population?.value ?? null;
        const gdpB = c.macro?.gdp?.usdB ?? null;
        const perCap = pop && gdpB ? Math.round((gdpB * 1e9) / pop) : null;
        return {
          iso2: c.meta.iso2,
          formatted: pop ? `${(pop / 1e6).toFixed(1)}M · ${perCap ? `$${perCap.toLocaleString()}/cap` : '—'}` : 'Unavailable',
          numeric: perCap,
          period: c.macro?.population?.year || '—',
        };
      }),
    },
    {
      label: 'CPI Inflation (Annual %)',
      source: 'World Bank FP.CPI.TOTL.ZG',
      methodologyNote: 'Annual consumer price change; national baskets differ by country.',
      values: items.map((c) => ({
        iso2: c.meta.iso2,
        formatted: c.macro?.cpiPct != null ? `${c.macro.cpiPct.value}%` : 'Unavailable — non-reporting',
        numeric: c.macro?.cpiPct?.value ?? null,
        period: c.macro?.cpiPct?.year || '—',
      })),
    },
    {
      label: 'Trade Openness (% of GDP)',
      source: 'World Bank NE.TRD.GNFS.ZS',
      methodologyNote: 'Sum of exports + imports of goods & services as share of GDP.',
      values: items.map((c) => ({
        iso2: c.meta.iso2,
        formatted: c.macro?.tradePctGdp?.value != null ? `${c.macro.tradePctGdp.value.toFixed(1)}%` : 'Unavailable — non-reporting',
        numeric: c.macro?.tradePctGdp?.value ?? null,
        period: c.macro?.tradePctGdp?.year || '—',
      })),
    },
    {
      label: 'Merchandise Exports / Imports',
      source: 'UN Comtrade Public Preview (partnerCode=0)',
      methodologyNote: 'Annual USD goods flows; non-reporting economies appear Unavailable.',
      values: items.map((c) => {
        const com = c.macro?.comtrade;
        const has = com && (com.exportsUsdB > 0 || com.importsUsdB > 0);
        return {
          iso2: c.meta.iso2,
          formatted: has ? `$${com!.exportsUsdB}B / $${com!.importsUsdB}B` : 'Unavailable — non-reporting or API lag',
          numeric: has ? Number((com!.exportsUsdB - com!.importsUsdB).toFixed(1)) : null,
          period: com?.period || '2023',
        };
      }),
    },
    {
      label: 'Installed Power Grid & Non-Fossil Share',
      source: 'WRI Global Power Plant DB v1.3',
      methodologyNote: 'Nameplate capacity MW across indexed stations; newer builds omitted.',
      values: items.map((c) => {
        const pm = c.powerMix;
        if (!pm || pm.totalMw <= 0) {
          return { iso2: c.meta.iso2, formatted: 'No WRI stations indexed', numeric: null, period: 'Static' };
        }
        const cleanMw = Object.entries(pm.fuels).reduce(
          (acc, [fuel, mw]) => (cleanFuels.has(fuel) ? acc + mw : acc),
          0,
        );
        const pct = Math.round((cleanMw / pm.totalMw) * 100);
        return {
          iso2: c.meta.iso2,
          formatted: `${(pm.totalMw / 1000).toFixed(1)} GW (${pct}% non-fossil)`,
          numeric: pm.totalMw,
          period: `${pm.count} plants`,
        };
      }),
    },
    {
      label: 'Autonomous Systems & IXPs',
      source: 'RIPE NCC Stat & PeeringDB',
      methodologyNote: 'Routed national ASNs and verified public internet exchange facilities.',
      values: items.map((c) => {
        const asnTxt = c.bgpAsns != null ? `${c.bgpAsns.toLocaleString()} ASNs` : 'ASNs unavailable';
        const ixpTxt = c.ixpCount != null ? `${c.ixpCount} IXPs` : 'IXPs unavailable';
        return {
          iso2: c.meta.iso2,
          formatted: `${asnTxt} · ${ixpTxt}`,
          numeric: c.bgpAsns ?? null,
          period: 'Latest BGP',
        };
      }),
    },
  ];
}

export function filterEventsByTimeWindow(
  events: CanonicalEvent[],
  windowHours: number,
  cursorMs: number,
): CanonicalEvent[] {
  const minMs = cursorMs - windowHours * 3600000;
  return events.filter((ev) => {
    const t = Date.parse(ev.lastUpdatedAt || ev.firstObservedAt);
    if (!Number.isFinite(t)) return true;
    return t >= minMs && t <= cursorMs + 3600000;
  });
}

export function solveWadatiSeismicDistance({ tsMinusTpSec = 18.5, vpKms = 6.1, vsKms = 3.55 }) {
  const dt = Math.max(0.1, Number(tsMinusTpSec));
  const omoriCoeff = (vpKms * vsKms) / Math.max(0.1, vpKms - vsKms);
  const hypocentralDistKm = dt * omoriCoeff;
  return {
    tsMinusTpSec: Number(dt.toFixed(2)),
    omoriCoeff: Number(omoriCoeff.toFixed(2)),
    hypocentralDistKm: Number(hypocentralDistKm.toFixed(2)),
    pArrivalSec: Number((hypocentralDistKm / vpKms).toFixed(2)),
    sArrivalSec: Number((hypocentralDistKm / vsKms).toFixed(2)),
  };
}

export function solvePhotogrammetryGsd(params: {
  sensorWidthMm?: number;
  focalLengthMm?: number;
  altitudeM?: number;
  imageWidthPx?: number;
  measuredPx?: number;
}) {
  const sw = Math.max(1, Number(params.sensorWidthMm || 36));
  const fl = Math.max(1, Number(params.focalLengthMm || 80));
  const alt = Math.max(10, Number(params.altitudeM || 4500));
  const pxW = Math.max(64, Number(params.imageWidthPx || 4000));
  const mPx = Math.max(1, Number(params.measuredPx || 42));

  const swathWidthM = (alt * sw) / fl;
  const gsdCm = (swathWidthM / pxW) * 100;
  const targetSizeM = (mPx * gsdCm) / 100;

  return {
    gsdCm: Number(gsdCm.toFixed(2)),
    swathWidthM: Number(swathWidthM.toFixed(1)),
    targetSizeM: Number(targetSizeM.toFixed(2)),
  };
}

export function computeGreatCircleRfLink(params: {
  distanceKm: number;
  freqGhz?: number;
  elevationsM?: number[];
  hTxM?: number;
  hRxM?: number;
}) {
  const dKm = Math.max(0.5, params.distanceKm);
  const fGhz = Math.max(0.1, params.freqGhz || 2.4);
  const hTx = Math.max(2, params.hTxM || 45);
  const hRx = Math.max(2, params.hRxM || 35);
  // 4/3 Earth effective radius horizon & free-space path loss
  const rEffKm = 6371 * (4 / 3);
  const radioHorizonKm = Math.sqrt(2 * rEffKm * (hTx / 1000)) + Math.sqrt(2 * rEffKm * (hRx / 1000));
  const fsplDb = 92.45 + 20 * Math.log10(dKm) + 20 * Math.log10(fGhz);
  const midLambdaM = 0.3 / fGhz;
  const maxFresnelM = 0.5 * Math.sqrt(midLambdaM * dKm * 1000);

  const samples = (params.elevationsM && params.elevationsM.length >= 2) ? params.elevationsM : [10, 10];
  const startElev = samples[0] + hTx;
  const endElev = samples[samples.length - 1] + hRx;
  let minClearanceM = Infinity;
  let obstructed = false;

  for (let i = 0; i < samples.length; i++) {
    const f = i / Math.max(1, samples.length - 1);
    const d1 = f * dKm * 1000;
    const d2 = (1 - f) * dKm * 1000;
    const bulgeM = (d1 * d2) / (2 * rEffKm * 1000);
    const losElev = startElev + f * (endElev - startElev);
    const terrainM = samples[i] + bulgeM;
    const f1Req = Math.sqrt((midLambdaM * d1 * d2) / (d1 + d2)) * 0.6;
    const clearance = losElev - terrainM;
    if (clearance < minClearanceM) minClearanceM = clearance;
    if (clearance < f1Req) obstructed = true;
  }

  return {
    distanceKm: Number(dKm.toFixed(2)),
    radioHorizonKm: Number(radioHorizonKm.toFixed(1)),
    fsplDb: Number(fsplDb.toFixed(1)),
    maxFresnelM: Number(maxFresnelM.toFixed(1)),
    minClearanceM: Number((Number.isFinite(minClearanceM) ? minClearanceM : 0).toFixed(1)),
    losClear: !obstructed && dKm <= radioHorizonKm * 1.4,
  };
}
