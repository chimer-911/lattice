import type { CanonicalEvent, CountryMeta } from '../types/domain';
import { haversineKm } from '../core/geo';
import { assessTerritoryCoverage } from '../core/locations';
import { normalizeEpistemicKind } from '../core/model';

export interface EventsFilterState {
  category: string;
  verification: 'all' | 'verified' | 'media';
  status: 'all' | 'ongoing' | 'advisory' | 'reviewing' | 'historical';
  regionQuery: string;
  countryIso2: string | null;
}

export interface GroupedEventsResult {
  filtered: CanonicalEvent[];
  officialUpdates: CanonicalEvent[];
  directObservations: CanonicalEvent[];
  mediaReports: CanonicalEvent[];
}

export interface PreparednessLink {
  label: string;
  authority: string;
  url: string;
}

export function getPreparednessResources(category: CanonicalEvent['category']): PreparednessLink[] {
  switch (category) {
    case 'seismic':
      return [
        { label: 'USGS Earthquake Hazards & ShakeAlert', authority: 'U.S. Geological Survey', url: 'https://www.usgs.gov/programs/earthquake-hazards' },
        { label: 'Earthquake Safety Guidance', authority: 'Ready.gov', url: 'https://www.ready.gov/earthquakes' },
      ];
    case 'wildfire':
      return [
        { label: 'Active Wildfire Incident Information', authority: 'InciWeb / USFS', url: 'https://inciweb.wildfire.gov/' },
        { label: 'Wildfire Preparedness Guidance', authority: 'Ready.gov', url: 'https://www.ready.gov/wildfires' },
      ];
    case 'disaster':
      return [
        { label: 'Global Disaster Alert & Coordination System', authority: 'UN OCHA / EC JRC', url: 'https://www.gdacs.org/' },
        { label: 'Severe Weather Official Warnings', authority: 'World Meteorological Org (WMO)', url: 'https://severeweather.wmo.int/' },
      ];
    case 'spacewx':
      return [
        { label: 'NOAA Space Weather Scales & Advisories', authority: 'NOAA SWPC', url: 'https://www.swpc.noaa.gov/noaa-scales-explanation' },
      ];
    case 'maritime':
      return [
        { label: 'Maritime Chokepoint Monitor', authority: 'IMF PortWatch', url: 'https://portwatch.imf.org/' },
      ];
    default:
      return [
        { label: 'Humanitarian Situation Updates', authority: 'UN OCHA ReliefWeb', url: 'https://reliefweb.int/' },
      ];
  }
}

export function filterAndGroupEvents(
  events: CanonicalEvent[],
  filters: EventsFilterState,
  countriesMeta: Record<string, CountryMeta> = {},
): GroupedEventsResult {
  const q = filters.regionQuery.trim().toLowerCase();
  const selMeta = filters.countryIso2 ? countriesMeta[filters.countryIso2.toUpperCase()] : undefined;
  const selCov = selMeta ? assessTerritoryCoverage(selMeta) : null;

  const filtered = events.filter((ev) => {
    if (filters.category !== 'all' && ev.category !== filters.category) return false;

    const canonKind = normalizeEpistemicKind(ev.epistemicKind);
    if (filters.verification === 'verified' && canonKind === 'reported_by_media') return false;
    if (filters.verification === 'media' && canonKind !== 'reported_by_media') return false;

    if (filters.status !== 'all') {
      const normalizedStatus = ev.status === 'easing' ? 'advisory' : ev.status;
      if (normalizedStatus !== filters.status) return false;
    }

    if (selMeta) {
      const isoMatch = ev.countryIso2?.toUpperCase() === selMeta.iso2;
      const nameMatch = ev.regionLabel.toLowerCase().includes(selMeta.name.toLowerCase());
      const distMatch = selCov?.hasCoordinates
        ? haversineKm(selMeta.lat, selMeta.lon, ev.lat, ev.lon) <= 950
        : false;
      if (!isoMatch && !nameMatch && !distMatch) return false;
    }

    if (q) {
      const hay = `${ev.title} ${ev.regionLabel} ${ev.sourceIds.join(' ')} ${ev.countryIso2 || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const officialUpdates: CanonicalEvent[] = [];
  const directObservations: CanonicalEvent[] = [];
  const mediaReports: CanonicalEvent[] = [];

  for (const ev of filtered) {
    const kind = normalizeEpistemicKind(ev.epistemicKind);
    if (kind === 'official_update') officialUpdates.push(ev);
    else if (kind === 'reported_by_media') mediaReports.push(ev);
    else directObservations.push(ev);
  }

  return { filtered, officialUpdates, directObservations, mediaReports };
}
