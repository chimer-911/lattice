import type { NormalizedAirTrack } from '../core/mobility';
import { haversineKm } from '../core/geo';

export interface TransportHub {
  id: string;
  label: string;
  city: string;
  country: string;
  iso2: string;
  icao: string;
  lat: number;
  lon: number;
  portHint?: string;
}

export const WORLD_TRANSPORT_HUBS: TransportHub[] = [
  { id: 'hub-egll', label: 'London Heathrow (EGLL)', city: 'London', country: 'United Kingdom', iso2: 'GB', icao: 'EGLL', lat: 51.47, lon: -0.454 },
  { id: 'hub-rjtt', label: 'Tokyo Haneda (RJTT)', city: 'Tokyo', country: 'Japan', iso2: 'JP', icao: 'RJTT', lat: 35.549, lon: 139.78 },
  { id: 'hub-mpto', label: 'Panama City / Canal (MPTO)', city: 'Panama City', country: 'Panama', iso2: 'PA', icao: 'MPTO', lat: 9.071, lon: -79.383, portHint: 'chokepoint5' },
  { id: 'hub-essa', label: 'Stockholm Arlanda · Baltic (ESSA)', city: 'Stockholm', country: 'Sweden', iso2: 'SE', icao: 'ESSA', lat: 59.652, lon: 17.919 },
  { id: 'hub-kjfk', label: 'New York JFK (KJFK)', city: 'New York', country: 'United States', iso2: 'US', icao: 'KJFK', lat: 40.641, lon: -73.778 },
  { id: 'hub-eddf', label: 'Frankfurt (EDDF)', city: 'Frankfurt', country: 'Germany', iso2: 'DE', icao: 'EDDF', lat: 50.038, lon: 8.562 },
  { id: 'hub-omdb', label: 'Dubai Intl (OMDB)', city: 'Dubai', country: 'UAE', iso2: 'AE', icao: 'OMDB', lat: 25.253, lon: 55.366, portHint: 'chokepoint3' },
  { id: 'hub-wsss', label: 'Singapore Changi (WSSS)', city: 'Singapore', country: 'Singapore', iso2: 'SG', icao: 'WSSS', lat: 1.364, lon: 103.991, portHint: 'chokepoint2' },
  { id: 'hub-vabb', label: 'Mumbai CSMIA (VABB)', city: 'Mumbai', country: 'India', iso2: 'IN', icao: 'VABB', lat: 19.089, lon: 72.868 },
  { id: 'hub-sbgr', label: 'Sao Paulo Guarulhos (SBGR)', city: 'Sao Paulo', country: 'Brazil', iso2: 'BR', icao: 'SBGR', lat: -23.436, lon: -46.473 },
  { id: 'hub-hkjk', label: 'Nairobi Jomo Kenyatta (HKJK)', city: 'Nairobi', country: 'Kenya', iso2: 'KE', icao: 'HKJK', lat: -1.319, lon: 36.928 },
  { id: 'hub-yssy', label: 'Sydney Kingsford Smith (YSSY)', city: 'Sydney', country: 'Australia', iso2: 'AU', icao: 'YSSY', lat: -33.946, lon: 151.177 },
];

export function checkBalticAisCoverage(lat: number, lon: number): { covered: boolean; note: string } {
  const covered = Number.isFinite(lat) && Number.isFinite(lon) && lat >= 53 && lat <= 66.5 && lon >= 9 && lon <= 31;
  return {
    covered,
    note: covered
      ? 'Within Baltic/Nordic Digitraffic open AIS transponder coverage area (53°–66.5°N, 9°–31°E).'
      : 'Outside Baltic AIS coverage — Open Digitraffic Marine AIS covers Baltic Sea & Finnish waters only (53°–66.5°N, 9°–31°E). Commercial global satellite AIS is not freely available.',
  };
}

export function computeBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLon = (lon2 - lon1) * rad;
  const y = Math.sin(dLon) * Math.cos(lat2 * rad);
  const x =
    Math.cos(lat1 * rad) * Math.sin(lat2 * rad) -
    Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos(dLon);
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

export interface AirspaceRangeRow {
  track: NormalizedAirTrack;
  distKm: number;
  bearingDeg: number;
}

export function buildAirspaceRangeRows(
  tracks: NormalizedAirTrack[],
  centerLat: number,
  centerLon: number,
): AirspaceRangeRow[] {
  return tracks
    .map((track) => ({
      track,
      distKm: Math.round(haversineKm(centerLat, centerLon, track.lat, track.lon)),
      bearingDeg: computeBearingDeg(centerLat, centerLon, track.lat, track.lon),
    }))
    .sort((a, b) => a.distKm - b.distKm);
}
