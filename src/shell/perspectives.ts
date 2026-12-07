import type { LatticePerspectiveId } from '../core/entities';

export interface PerspectiveLegendItem {
  label: string;
  color: string;
  freshness: string;
}

export interface PerspectiveDefinition {
  id: LatticePerspectiveId;
  label: string;
  shortLabel: string;
  accentColor: string;
  description: string;
  layers: string[];
  legend: PerspectiveLegendItem[];
  sourceNote: string;
}

export const LATTICE_PERSPECTIVES: PerspectiveDefinition[] = [
  {
    id: 'global_overview',
    label: 'Global Overview',
    shortLabel: 'Overview',
    accentColor: 'var(--accent-primary)',
    description: 'Neutral geographic baseline combining active hazard incidents and major maritime corridors.',
    layers: ['events', 'chokepoints', 'terminator'],
    legend: [
      { label: 'Verified seismic / disaster event', color: 'var(--tone-alert)', freshness: 'Near-real-time' },
      { label: 'Maritime corridor chokepoint', color: 'var(--tone-official)', freshness: 'Weekly delayed' },
    ],
    sourceNote: 'USGS · EMSC · UN GDACS · NASA EONET · IMF PortWatch',
  },
  {
    id: 'events_crises',
    label: 'Events & Crises',
    shortLabel: 'Events',
    accentColor: 'var(--tone-alert)',
    description: 'Deduplicated earthquakes, floods, storms, wildfires, and qualified press alerts.',
    layers: ['events', 'firms', 'gdacs'],
    legend: [
      { label: 'Official bulletin (GDACS / EONET)', color: 'var(--tone-official)', freshness: 'Near-real-time' },
      { label: 'Sensor observation (USGS / FIRMS)', color: 'var(--tone-alert)', freshness: 'Near-real-time' },
      { label: 'Media report (GDELT — unverified)', color: 'var(--tone-media)', freshness: '15 min' },
    ],
    sourceNote: 'USGS · EMSC · NASA FIRMS · NASA EONET · UN GDACS · GDELT v2',
  },
  {
    id: 'economy_trade',
    label: 'Economy & Trade',
    shortLabel: 'Economy',
    accentColor: 'var(--tone-observed)',
    description: 'Macroeconomic releases, merchandise trade flows, port transit series, and delayed session markets.',
    layers: ['chokepoints'],
    legend: [
      { label: 'Chokepoint transit index', color: 'var(--tone-observed)', freshness: 'Delayed weekly' },
      { label: 'No reporting / gap territory', color: 'var(--tone-unavailable)', freshness: 'Unavailable' },
    ],
    sourceNote: 'World Bank · UN Comtrade · IMF PortWatch · ECB · FRED · Yahoo EOD',
  },
  {
    id: 'mobility_oceans',
    label: 'Mobility & Oceans',
    shortLabel: 'Mobility',
    accentColor: 'var(--tone-official)',
    description: 'Maritime corridors, offshore NDBC buoys, and Baltic open AIS transponder tracks.',
    layers: ['chokepoints', 'ais', 'buoys'],
    legend: [
      { label: 'Digitraffic AIS (Baltic envelope only)', color: 'var(--tone-observed)', freshness: 'Near-real-time' },
      { label: 'NOAA NDBC marine buoy', color: 'var(--tone-official)', freshness: 'Hourly' },
    ],
    sourceNote: 'Digitraffic Marine AIS (Baltic only) · NOAA NDBC · IMF PortWatch',
  },
  {
    id: 'aviation',
    label: 'Aviation & Airspace',
    shortLabel: 'Aviation',
    accentColor: 'var(--tone-official)',
    description: 'Airport METAR conditions, open ADS-B tracks, and aircraft GPS NACp integrity zones.',
    layers: ['flights', 'metar'],
    legend: [
      { label: 'ADS-B track observation', color: 'var(--tone-official)', freshness: 'Live' },
      { label: 'Low NACp navigation zone', color: 'var(--tone-media)', freshness: 'Derived from NACp' },
    ],
    sourceNote: 'OpenSky / adsb.fi · NOAA Aviation Weather METAR',
  },
  {
    id: 'energy_grid',
    label: 'Energy & Grid',
    shortLabel: 'Energy',
    accentColor: 'var(--tone-media)',
    description: 'Utility-scale generation assets, fuel capacity breakdowns, and energy price context.',
    layers: ['plants'],
    legend: [
      { label: 'Thermal / fossil power plant', color: 'var(--tone-media)', freshness: 'Historical (WRI)' },
      { label: 'Hydro / wind / solar / nuclear', color: 'var(--tone-observed)', freshness: 'Historical (WRI)' },
    ],
    sourceNote: 'WRI Global Power Plant Database v1.3 · FRED Brent',
  },
  {
    id: 'telecom_digital',
    label: 'Telecom & Digital Infra',
    shortLabel: 'Telecom',
    accentColor: 'var(--tone-model)',
    description: 'Subsea cable corridors, PeeringDB exchange hubs, CAIDA IODA outages, and DNS/ASN resolution.',
    layers: ['cables', 'ixps'],
    legend: [
      { label: 'Subsea fiber cable system', color: 'var(--tone-model)', freshness: 'Reference' },
      { label: 'Internet Exchange Point (PeeringDB)', color: 'var(--tone-official)', freshness: 'Periodic' },
    ],
    sourceNote: 'TeleGeography · PeeringDB · CAIDA IODA · Cloudflare DoH · RIPEstat',
  },
  {
    id: 'space_earth_obs',
    label: 'Space & Earth Observation',
    shortLabel: 'Space / EO',
    accentColor: 'var(--tone-model)',
    description: 'NOAA SWPC geomagnetic conditions, SGP4 orbital passes, launches, and Sentinel-2 L2A STAC scenes.',
    layers: ['sats', 'terminator'],
    legend: [
      { label: 'SGP4 orbital pass (model estimate)', color: 'var(--tone-model)', freshness: 'Model / CelesTrak OMM' },
      { label: 'Sentinel-2 acquisition footprint', color: 'var(--tone-observed)', freshness: 'Periodic (~5d)' },
    ],
    sourceNote: 'NOAA SWPC · CelesTrak GP · SpaceDevs · Element84 Copernicus STAC · NASA DONKI',
  },
  {
    id: 'climate_hazards',
    label: 'Climate & Hazards',
    shortLabel: 'Climate',
    accentColor: 'var(--tone-observed)',
    description: 'Current weather conditions paired separately with 30-day Open-Meteo ERA5 reanalysis curves.',
    layers: ['weather', 'radar', 'events'],
    legend: [
      { label: 'Precipitation radar (RainViewer)', color: 'var(--tone-official)', freshness: 'Near-real-time' },
      { label: 'ERA5 reanalysis baseline', color: 'var(--tone-model)', freshness: 'Model estimate' },
    ],
    sourceNote: 'Open-Meteo Forecast & ERA5 Reanalysis · RainViewer',
  },
  {
    id: 'cities_urban',
    label: 'Cities & Urban Systems',
    shortLabel: 'Cities',
    accentColor: 'var(--accent-primary)',
    description: 'Settlement gazetteer, urban infrastructure context, and OSM facility lookup near anchor.',
    layers: ['cities', 'infra'],
    legend: [
      { label: 'Natural Earth populated settlement', color: 'var(--accent-primary)', freshness: 'Static reference' },
    ],
    sourceNote: 'Natural Earth Gazetteer · OpenStreetMap Overpass',
  },
  {
    id: 'industry_infra',
    label: 'Industry & Infrastructure',
    shortLabel: 'Industry',
    accentColor: 'var(--tone-media)',
    description: 'Critical ports, power plants, industrial nodes, and cross-sector spatial dependencies.',
    layers: ['plants', 'chokepoints', 'infra'],
    legend: [
      { label: 'Generation & industrial hub', color: 'var(--tone-media)', freshness: 'Historical / OSM' },
    ],
    sourceNote: 'WRI Power Plants · IMF PortWatch · OpenStreetMap Overpass',
  },
  {
    id: 'public_cameras',
    label: 'Public Cameras & Webcams',
    shortLabel: 'Cameras',
    accentColor: 'var(--tone-observed)',
    description: 'Audited official transport, weather, and municipal portals across 12 covered countries.',
    layers: ['cameras'],
    legend: [
      { label: 'Verified working agency feed', color: 'var(--tone-observed)', freshness: 'Probed status' },
      { label: 'Unavailable / restricted endpoint', color: 'var(--tone-unavailable)', freshness: 'Audit log' },
    ],
    sourceNote: 'TfL · Vegvesen · Fintraffic · State DOTs · HK TD · LTA · NZTA · Vegagerdin',
  },
  {
    id: 'geopolitics_news',
    label: 'Geopolitics & News',
    shortLabel: 'Geopolitics',
    accentColor: 'var(--tone-media)',
    description: 'GDELT global reporting clusters and Google News RSS items clearly isolated from sensor claims.',
    layers: ['events'],
    legend: [
      { label: 'Reported by media (requires verification)', color: 'var(--tone-media)', freshness: '15 min' },
    ],
    sourceNote: 'GDELT v2 · Google News RSS',
  },
];

export function getPerspectiveDef(id: LatticePerspectiveId): PerspectiveDefinition {
  return LATTICE_PERSPECTIVES.find((p) => p.id === id) || LATTICE_PERSPECTIVES[0];
}
