export interface RawAdsbAircraft {
  hex?: string;
  flight?: string;
  lat?: number;
  lon?: number;
  alt_baro?: number | 'ground';
  alt_geom?: number;
  gs?: number;
  track?: number;
  squawk?: string;
  nac_p?: number;
  nic?: number;
}

export interface NormalizedAirTrack {
  hex: string;
  callsign: string;
  lat: number;
  lon: number;
  altFt: number;
  speedKt: number;
  heading: number;
  squawk: string;
  nacp: number;
  nic: number;
  phase: 'cruise' | 'terminal' | 'surface' | 'advisory';
  gpsDegraded: boolean;
}

export interface GnssIntegrityZone {
  lat: number;
  lon: number;
  totalAc: number;
  degradedAc: number;
  interferencePct: number;
  severity: 'HIGH' | 'MODERATE';
}

export function normalizeAircraftTrack(ac: RawAdsbAircraft): NormalizedAirTrack {
  const cs = String(ac.flight || '').trim().toUpperCase();
  const sq = String(ac.squawk || '');
  const isEmergency = sq === '7500' || sq === '7600' || sq === '7700';
  const altFt = ac.alt_baro === 'ground' ? 0 : Number(ac.alt_baro || ac.alt_geom || 0);
  const nacp = ac.nac_p !== undefined ? Number(ac.nac_p) : 11;
  const nic = ac.nic !== undefined ? Number(ac.nic) : 8;
  const gpsDegraded = (nacp <= 4 || nic <= 3) && altFt > 1000;
  const phase = isEmergency ? 'advisory' : altFt > 18000 ? 'cruise' : altFt > 1000 ? 'terminal' : 'surface';

  return {
    hex: String(ac.hex || ''),
    callsign: cs || 'TRACK-' + String(ac.hex || '').slice(-4),
    lat: Number(ac.lat),
    lon: Number(ac.lon),
    altFt,
    speedKt: Number(ac.gs || 0),
    heading: Number(ac.track || 0),
    squawk: isEmergency ? sq : '',
    nacp,
    nic,
    phase,
    gpsDegraded,
  };
}

export function detectGnssIntegrityZones(tracks: NormalizedAirTrack[]): GnssIntegrityZone[] {
  const bins = new Map<string, { lat: number; lon: number; total: number; degraded: number }>();
  for (const a of tracks) {
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon) || a.altFt < 1000) continue;
    const glat = Math.floor(a.lat);
    const glon = Math.floor(a.lon);
    const k = `${glat},${glon}`;
    if (!bins.has(k)) bins.set(k, { lat: glat + 0.5, lon: glon + 0.5, total: 0, degraded: 0 });
    const b = bins.get(k)!;
    b.total++;
    if (a.gpsDegraded) b.degraded++;
  }

  const alerts: GnssIntegrityZone[] = [];
  for (const b of bins.values()) {
    const pct = b.total > 0 ? (b.degraded / b.total) * 100 : 0;
    if (b.total >= 2 && pct >= 15) {
      alerts.push({
        lat: b.lat,
        lon: b.lon,
        totalAc: b.total,
        degradedAc: b.degraded,
        interferencePct: Math.round(pct),
        severity: pct >= 50 ? 'HIGH' : 'MODERATE',
      });
    }
  }
  return alerts.sort((a, b) => b.interferencePct - a.interferencePct);
}
