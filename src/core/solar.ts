const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

export function toJulianDay(date: Date): number {
  return date.getTime() / 86400000 + 2440587.5;
}

export interface SolarPosition {
  elevationDeg: number;
  sunAzimuthDeg: number;
  shadowAzimuthDeg: number;
  shadowRatio: number | null;
  isDaylight: boolean;
  declinationDeg: number;
}

export function computeSolarPosition(date: Date, latDeg: number, lonDeg: number): SolarPosition {
  const jd = toJulianDay(date);
  const t = (jd - 2451545.0) / 36525.0;

  const L0 = (280.46646 + t * (36000.76983 + 0.0003032 * t)) % 360;
  const M = (357.52911 + t * (35999.05029 - 0.0001537 * t)) % 360;
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);

  const C =
    Math.sin(M * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * M * RAD) * 0.000289;

  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * t;
  const appLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);

  const meanObliq = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliqCorr = meanObliq + 0.00256 * Math.cos(omega * RAD);

  const sinDecl = Math.sin(obliqCorr * RAD) * Math.sin(appLong * RAD);
  const decl = Math.asin(Math.max(-1, Math.min(1, sinDecl))) * DEG;

  const y = Math.tan((obliqCorr / 2) * RAD) ** 2;
  const eqTime =
    4 *
    DEG *
    (y * Math.sin(2 * L0 * RAD) -
      2 * e * Math.sin(M * RAD) +
      4 * e * y * Math.sin(M * RAD) * Math.cos(2 * L0 * RAD) -
      0.5 * y * y * Math.sin(4 * L0 * RAD) -
      1.25 * e * e * Math.sin(2 * M * RAD));

  const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  let trueSolarMin = (utcMin + eqTime + 4 * lonDeg) % 1440;
  if (trueSolarMin < 0) trueSolarMin += 1440;

  let hourAngle = trueSolarMin / 4 - 180;
  if (hourAngle < -180) hourAngle += 360;

  const cosZen =
    Math.sin(latDeg * RAD) * Math.sin(decl * RAD) +
    Math.cos(latDeg * RAD) * Math.cos(decl * RAD) * Math.cos(hourAngle * RAD);
  const zenithDeg = Math.acos(Math.max(-1, Math.min(1, cosZen))) * DEG;
  const elevationDeg = 90 - zenithDeg;

  let azimuthDeg = 0;
  const denom = Math.cos(latDeg * RAD) * Math.sin(zenithDeg * RAD);
  if (Math.abs(denom) > 1e-6) {
    const val = (Math.sin(latDeg * RAD) * cosZen - Math.sin(decl * RAD)) / denom;
    const rawAz = Math.acos(Math.max(-1, Math.min(1, val))) * DEG;
    azimuthDeg = hourAngle > 0 ? (rawAz + 180) % 360 : (540 - rawAz) % 360;
  }

  const shadowAzimuthDeg = (azimuthDeg + 180) % 360;
  const shadowRatio = elevationDeg > 1 ? 1 / Math.tan(elevationDeg * RAD) : null;

  return {
    elevationDeg: Number(elevationDeg.toFixed(3)),
    sunAzimuthDeg: Number(azimuthDeg.toFixed(2)),
    shadowAzimuthDeg: Number(shadowAzimuthDeg.toFixed(2)),
    shadowRatio: shadowRatio !== null ? Number(shadowRatio.toFixed(4)) : null,
    isDaylight: elevationDeg > 0,
    declinationDeg: Number(decl.toFixed(3)),
  };
}

export function computeSolarTerminatorPolygon(
  date = new Date(),
  stepDeg = 4,
): { ring: [number, number][]; declDeg: number; subsolarLonDeg: number } {
  const ref = computeSolarPosition(date, 0, 0);
  const declRad = ref.declinationDeg * RAD;
  const jd = toJulianDay(date);
  const t = (jd - 2451545.0) / 36525.0;
  const L0 = (280.46646 + t * (36000.76983 + 0.0003032 * t)) % 360;
  const M = (357.52911 + t * (35999.05029 - 0.0001537 * t)) % 360;
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const meanObliq = 23 + (26 + (21.448 - t * 46.815) / 60) / 60;
  const y = Math.tan((meanObliq / 2) * RAD) ** 2;
  const eqTime = 4 * DEG * (y * Math.sin(2 * L0 * RAD) - 2 * e * Math.sin(M * RAD));
  const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const subLonRad = ((720 - utcMin - eqTime) / 4) * RAD;

  const tanDecl = Math.abs(Math.tan(declRad)) < 1e-4 ? (declRad >= 0 ? 1e-4 : -1e-4) : Math.tan(declRad);
  const nightPoleLat = declRad >= 0 ? -89.9 : 89.9;
  const ring: [number, number][] = [];
  for (let lon = -180; lon <= 180; lon += stepDeg) {
    const ha = lon * RAD - subLonRad;
    const lat = Math.atan(-Math.cos(ha) / tanDecl) * DEG;
    ring.push([lon, Number(Math.max(-85, Math.min(85, lat)).toFixed(3))]);
  }
  ring.push([180, nightPoleLat]);
  ring.push([-180, nightPoleLat]);
  ring.push(ring[0]);
  return { ring, declDeg: ref.declinationDeg, subsolarLonDeg: Number((subLonRad * DEG).toFixed(2)) };
}

export interface ShadowInverseMatch {
  isoUtc: string;
  sunAzimuthDeg: number;
  elevationDeg: number;
  azErrorDeg: number;
  ratioError: number;
  score: number;
}

/**
 * Inverse Solar Chronolocation: given an approximate latitude/longitude, observed shadow azimuth,
 * shadow-to-object height ratio (L/H), and target calendar day, searches across 24h UTC in 10m steps
 * to find solar times whose predicted cast shadow matches the observation.
 */
export function solveShadowInverseCandidates(params: {
  dateUtcYmd: string;
  latDeg: number;
  lonDeg: number;
  observedShadowAzDeg: number;
  observedRatioLH: number;
  stepMinutes?: number;
}): ShadowInverseMatch[] {
  const baseDate = Date.parse(`${params.dateUtcYmd}T00:00:00Z`);
  if (!Number.isFinite(baseDate)) return [];
  const step = Math.max(5, Math.min(30, params.stepMinutes || 10));
  const matches: ShadowInverseMatch[] = [];

  for (let min = 0; min < 1440; min += step) {
    const d = new Date(baseDate + min * 60_000);
    const sol = computeSolarPosition(d, params.latDeg, params.lonDeg);
    if (!sol.isDaylight || sol.shadowRatio === null || sol.elevationDeg < 2) continue;

    const rawDiff = Math.abs(((sol.shadowAzimuthDeg - params.observedShadowAzDeg + 540) % 360) - 180);
    const ratioErr = Math.abs(sol.shadowRatio - params.observedRatioLH) / Math.max(0.25, params.observedRatioLH);
    const score = rawDiff * 1.5 + ratioErr * 25;
    if (rawDiff <= 18 && ratioErr <= 0.65) {
      matches.push({
        isoUtc: d.toISOString(),
        sunAzimuthDeg: sol.sunAzimuthDeg,
        elevationDeg: sol.elevationDeg,
        azErrorDeg: Number(rawDiff.toFixed(2)),
        ratioError: Number(ratioErr.toFixed(3)),
        score: Number(score.toFixed(2)),
      });
    }
  }
  return matches.sort((a, b) => a.score - b.score).slice(0, 8);
}
