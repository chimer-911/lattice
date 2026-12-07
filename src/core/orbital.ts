import { EARTH_RADIUS_KM, haversineKm } from './geo.ts';

const MU = 398600.4418;
const TWO_PI = Math.PI * 2;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export interface OmmRecord {
  OBJECT_NAME: string;
  NORAD_CAT_ID: number;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY?: number;
  INCLINATION?: number;
  RA_OF_ASC_NODE?: number;
  ARG_OF_PERICENTER?: number;
  MEAN_ANOMALY?: number;
}

export interface PropagatedSatellite {
  name: string;
  noradId: number;
  lat: number;
  lon: number;
  altKm: number;
  velKms: number;
  swathRadiusKm: number;
  inclinationDeg: number;
}

function gmstRad(date: Date): number {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const tut1 = (jd - 2451545.0) / 36525.0;
  let gmstSec =
    67310.54841 +
    (876600 * 3600 + 8640184.812866) * tut1 +
    0.093104 * tut1 * tut1 -
    6.2e-6 * tut1 * tut1 * tut1;
  gmstSec = ((gmstSec % 86400) + 86400) % 86400;
  return (gmstSec / 240) * DEG2RAD;
}

export function propagateOmm(omm: OmmRecord, date = new Date()): PropagatedSatellite | null {
  const epochStr = String(omm.EPOCH || '');
  const epochMs = Date.parse(epochStr.endsWith('Z') ? epochStr : epochStr + 'Z');
  if (!Number.isFinite(epochMs)) return null;
  const dtSec = (date.getTime() - epochMs) / 1000;

  const nRevPerDay = Number(omm.MEAN_MOTION);
  if (!nRevPerDay) return null;
  const nRadPerSec = (nRevPerDay * TWO_PI) / 86400;
  const ecc = Number(omm.ECCENTRICITY) || 0.0001;
  const inc = Number(omm.INCLINATION ?? 0) * DEG2RAD;
  const raan0 = Number(omm.RA_OF_ASC_NODE ?? 0) * DEG2RAD;
  const argp0 = Number(omm.ARG_OF_PERICENTER ?? 0) * DEG2RAD;
  const M0 = Number(omm.MEAN_ANOMALY ?? 0) * DEG2RAD;

  const a = Math.cbrt(MU / (nRadPerSec * nRadPerSec));
  const j2 = 1.08262668e-3;
  const p = a * (1 - ecc * ecc);
  const fac = -1.5 * j2 * (EARTH_RADIUS_KM / p) ** 2 * nRadPerSec;
  const raanDot = fac * Math.cos(inc);
  const argpDot = 0.5 * j2 * (EARTH_RADIUS_KM / p) ** 2 * nRadPerSec * (4 - 5 * Math.sin(inc) ** 2);

  const raan = raan0 + raanDot * dtSec;
  const argp = argp0 + argpDot * dtSec;
  let M = (M0 + nRadPerSec * dtSec) % TWO_PI;
  if (M < 0) M += TWO_PI;

  let E = M;
  for (let i = 0; i < 6; i++) {
    E -= (E - ecc * Math.sin(E) - M) / (1 - ecc * Math.cos(E));
  }

  const cosE = Math.cos(E);
  const sinE = Math.sin(E);
  const nu = Math.atan2(Math.sqrt(1 - ecc * ecc) * sinE, cosE - ecc);
  const r = a * (1 - ecc * cosE);
  const u = argp + nu;

  const cosR = Math.cos(raan);
  const sinR = Math.sin(raan);
  const cosU = Math.cos(u);
  const sinU = Math.sin(u);
  const cosI = Math.cos(inc);
  const sinI = Math.sin(inc);

  const xEci = r * (cosR * cosU - sinR * sinU * cosI);
  const yEci = r * (sinR * cosU + cosR * sinU * cosI);
  const zEci = r * (sinU * sinI);

  const th = gmstRad(date);
  const cosT = Math.cos(th);
  const sinT = Math.sin(th);
  const xEcef = cosT * xEci + sinT * yEci;
  const yEcef = -sinT * xEci + cosT * yEci;
  const zEcef = zEci;

  const lon = Math.atan2(yEcef, xEcef) * RAD2DEG;
  const rho = Math.hypot(xEcef, yEcef);
  const lat = Math.atan2(zEcef, rho) * RAD2DEG;
  const altKm = Math.max(120, Math.hypot(xEcef, yEcef, zEcef) - EARTH_RADIUS_KM);
  const velKms = Math.sqrt(Math.max(0, MU * (2 / r - 1 / a)));

  const horizonAngle = Math.acos(Math.min(1, EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altKm)));
  const swathRadiusKm = EARTH_RADIUS_KM * horizonAngle;

  return {
    name: omm.OBJECT_NAME,
    noradId: omm.NORAD_CAT_ID,
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    altKm: Number(altKm.toFixed(1)),
    velKms: Number(velKms.toFixed(2)),
    swathRadiusKm: Number(swathRadiusKm.toFixed(0)),
    inclinationDeg: Number(omm.INCLINATION ?? 0),
  };
}

export function computeGroundTrack(omm: OmmRecord, spanMin = 95, stepMin = 3, baseDate = new Date()) {
  const pts: Array<{ lat: number; lon: number; minOffset: number }> = [];
  for (let m = -20; m <= spanMin; m += stepMin) {
    const pos = propagateOmm(omm, new Date(baseDate.getTime() + m * 60000));
    if (pos) pts.push({ lat: pos.lat, lon: pos.lon, minOffset: m });
  }
  return pts;
}

export function computeFootprintPolygon(
  latDeg: number,
  lonDeg: number,
  altKm: number,
  minElDeg = 8,
  steps = 48,
): [number, number][] {
  const elRad = minElDeg * DEG2RAD;
  const centralAngle =
    Math.acos(Math.min(1, (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(120, altKm))) * Math.cos(elRad))) - elRad;
  const lat0 = latDeg * DEG2RAD;
  const lon0 = lonDeg * DEG2RAD;
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const brng = (i / steps) * TWO_PI;
    const lat2 = Math.asin(
      Math.sin(lat0) * Math.cos(centralAngle) + Math.cos(lat0) * Math.sin(centralAngle) * Math.cos(brng),
    );
    const lon2 =
      lon0 +
      Math.atan2(
        Math.sin(brng) * Math.sin(centralAngle) * Math.cos(lat0),
        Math.cos(centralAngle) - Math.sin(lat0) * Math.sin(lat2),
      );
    ring.push([
      Number((((lon2 * RAD2DEG + 540) % 360) - 180).toFixed(4)),
      Number((lat2 * RAD2DEG).toFixed(4)),
    ]);
  }
  return ring;
}

export function findOverpasses(
  omms: OmmRecord[],
  targetLat: number,
  targetLon: number,
  maxRangeKm = 1500,
  topK = 12,
  now = new Date(),
) {
  const hits: Array<PropagatedSatellite & { distKm: number; etaMin: number }> = [];
  for (const omm of omms) {
    const nowPos = propagateOmm(omm, now);
    if (!nowPos) continue;
    const nowDist = haversineKm(targetLat, targetLon, nowPos.lat, nowPos.lon);
    if (nowDist <= maxRangeKm) {
      hits.push({ ...nowPos, distKm: Math.round(nowDist), etaMin: 0 });
      continue;
    }
    let best: (PropagatedSatellite & { distKm: number; etaMin: number }) | null = null;
    for (let m = 4; m <= 60; m += 4) {
      const fp = propagateOmm(omm, new Date(now.getTime() + m * 60000));
      if (!fp) continue;
      const d = haversineKm(targetLat, targetLon, fp.lat, fp.lon);
      if (d <= maxRangeKm && (!best || d < best.distKm)) {
        best = { ...fp, distKm: Math.round(d), etaMin: m };
      }
    }
    if (best) hits.push(best);
  }
  return hits.sort((a, b) => a.etaMin - b.etaMin || a.distKm - b.distKm).slice(0, topK);
}

export function computeTopocentricPass(
  omm: OmmRecord,
  obsLatDeg: number,
  obsLonDeg: number,
  date = new Date(),
) {
  const p1 = propagateOmm(omm, date);
  const p2 = propagateOmm(omm, new Date(date.getTime() + 2000));
  if (!p1 || !p2) return null;

  const toEcef = (lat: number, lon: number, altKm: number): [number, number, number] => {
    const phi = lat * DEG2RAD;
    const lam = lon * DEG2RAD;
    const r = EARTH_RADIUS_KM + altKm;
    return [r * Math.cos(phi) * Math.cos(lam), r * Math.cos(phi) * Math.sin(lam), r * Math.sin(phi)];
  };
  const [ox, oy, oz] = toEcef(obsLatDeg, obsLonDeg, 0.05);
  const [sx1, sy1, sz1] = toEcef(p1.lat, p1.lon, p1.altKm);
  const [sx2, sy2, sz2] = toEcef(p2.lat, p2.lon, p2.altKm);

  const rx1 = sx1 - ox;
  const ry1 = sy1 - oy;
  const rz1 = sz1 - oz;
  const slant1 = Math.hypot(rx1, ry1, rz1);
  const slant2 = Math.hypot(sx2 - ox, sy2 - oy, sz2 - oz);
  const radialVelKms = (slant2 - slant1) / 2;

  const phiO = obsLatDeg * DEG2RAD;
  const lamO = obsLonDeg * DEG2RAD;
  const e = -Math.sin(lamO) * rx1 + Math.cos(lamO) * ry1;
  const n = -Math.sin(phiO) * Math.cos(lamO) * rx1 - Math.sin(phiO) * Math.sin(lamO) * ry1 + Math.cos(phiO) * rz1;
  const u = Math.cos(phiO) * Math.cos(lamO) * rx1 + Math.cos(phiO) * Math.sin(lamO) * ry1 + Math.sin(phiO) * rz1;

  const azimuthDeg = ((Math.atan2(e, n) * RAD2DEG) + 360) % 360;
  const elevationDeg = Math.asin(Math.max(-1, Math.min(1, u / Math.max(1e-6, slant1)))) * RAD2DEG;
  const dopplerKhz = -(8.2e9 * (radialVelKms * 1000)) / 299792458 / 1000;

  return {
    ...p1,
    azimuthDeg: Number(azimuthDeg.toFixed(1)),
    elevationDeg: Number(elevationDeg.toFixed(1)),
    slantRangeKm: Number(slant1.toFixed(1)),
    dopplerKhz: Number(dopplerKhz.toFixed(1)),
    visible: elevationDeg > 0,
  };
}
