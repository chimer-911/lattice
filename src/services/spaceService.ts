export interface SpaceObserverTarget {
  label: string;
  iso2?: string;
  lat: number;
  lon: number;
}

export const WORLD_SPACE_CITIES: SpaceObserverTarget[] = [
  { label: 'Tromso, Norway (Aurora zone)', iso2: 'NO', lat: 69.649, lon: 18.955 },
  { label: 'Reykjavik, Iceland', iso2: 'IS', lat: 64.147, lon: -21.943 },
  { label: 'Tokyo, Japan', iso2: 'JP', lat: 35.687, lon: 139.75 },
  { label: 'San Francisco, United States', iso2: 'US', lat: 37.775, lon: -122.419 },
  { label: 'Santiago, Chile', iso2: 'CL', lat: -33.44, lon: -70.651 },
  { label: 'Cape Town, South Africa', iso2: 'ZA', lat: -33.925, lon: 18.424 },
  { label: 'Nairobi, Kenya', iso2: 'KE', lat: -1.292, lon: 36.822 },
  { label: 'Sydney, Australia', iso2: 'AU', lat: -33.869, lon: 151.209 },
];

export interface GeomagneticScaleSummary {
  scaleCode: string;
  label: string;
  riskLevel: 'quiet' | 'active' | 'storm';
  summary: string;
}

export function assessGeomagneticScale(kpRaw: number | string | null | undefined): GeomagneticScaleSummary {
  const kp = kpRaw != null && kpRaw !== '' ? Number(kpRaw) : NaN;
  if (!Number.isFinite(kp)) {
    return {
      scaleCode: 'Unavailable',
      label: 'NOAA Kp syncing',
      riskLevel: 'quiet',
      summary: 'Awaiting latest planetary K-index reading from NOAA SWPC.',
    };
  }
  if (kp >= 9) return { scaleCode: 'G5', label: 'G5 Extreme Storm', riskLevel: 'storm', summary: 'Widespread power grid voltage alarms and blackout HF/GNSS risk.' };
  if (kp >= 8) return { scaleCode: 'G4', label: 'G4 Severe Storm', riskLevel: 'storm', summary: 'Aurora visible to mid-latitudes; precision GPS phase lock degraded.' };
  if (kp >= 7) return { scaleCode: 'G3', label: 'G3 Strong Storm', riskLevel: 'storm', summary: 'Intermittent satellite surface charging and low-frequency radio interference.' };
  if (kp >= 6) return { scaleCode: 'G2', label: 'G2 Moderate Storm', riskLevel: 'storm', summary: 'High-latitude aurora possible; transformer alerts near 55° geomagnetic.' };
  if (kp >= 5) return { scaleCode: 'G1', label: 'G1 Minor Storm', riskLevel: 'storm', summary: 'Weak power grid fluctuations possible; aurora visible at high latitudes.' };
  if (kp >= 4) return { scaleCode: 'G0', label: 'Active Conditions', riskLevel: 'active', summary: 'Elevated solar wind coupling; high-latitude aurora possible under clear skies.' };
  return { scaleCode: 'Quiet', label: 'Quiet Geomagnetic State', riskLevel: 'quiet', summary: 'Nominal solar-terrestrial coupling (Kp < 4).' };
}
