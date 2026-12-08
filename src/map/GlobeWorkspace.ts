import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import { ArcLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { DecodedCountry } from '../core/geo';
import type { CanonicalEvent, CountryMeta, PowerPlantTuple, VerifiedCameraRecord } from '../types/domain';
import type { NormalizedAirTrack } from '../core/mobility';
import type { PropagatedSatellite } from '../core/orbital';

export type BasemapId = 'carto' | 'sat' | 'terrain' | 'night';

export interface CityFeatureItem {
  name: string;
  country: string;
  iso2: string;
  lat: number;
  lon: number;
  pop?: number;
  capital?: boolean;
}

export interface GlobeCallbacks {
  onHover: (txt: string, clientPos?: { x: number; y: number } | null) => void;
  onCameraMove: (cam: { lat: number; lon: number; zoom: number; altKm: number; pitch: number; bearing: number }) => void;
  onSelectCountry: (c: DecodedCountry, meta: CountryMeta | undefined, lat: number, lon: number) => void;
  onSelectCity?: (city: CityFeatureItem) => void;
  onSelectEvent: (ev: CanonicalEvent) => void;
  onSelectChokepoint: (cp: { portid: string; name: string; country: string; lat: number; lon: number }) => void;
  onSelectPlant: (p: PowerPlantTuple) => void;
  onSelectCamera?: (cam: VerifiedCameraRecord) => void;
  onSelectBuoy?: (buoy: { stn: string; lat: number; lon: number; waveM: number | null; seaTempC: number | null }) => void;
  onSelectAis?: (ais: { mmsi?: number; geometry?: { coordinates: [number, number] }; properties?: { sog?: number } }) => void;
  onSelectFlight?: (flight: NormalizedAirTrack) => void;
  onSelectSat?: (sat: PropagatedSatellite) => void;
  onPickCoordinate?: (lat: number, lon: number) => void;
  onFpsSample: (fps: number) => void;
}

export interface OverlayArc {
  source: [number, number];
  target: [number, number];
  label: string;
}

export class GlobeWorkspace {
  private map: maplibregl.Map;
  private overlay: MapLibreOverlay | null = null;
  private ready = false;
  private perfActive = true;
  private autoSpin = true;
  private projectionMode: 'globe' | 'mercator' = 'globe';
  private spinPauseUntil = 0;
  private spinUserDragging = false;
  private spinLastTs = 0;
  private callbacks: GlobeCallbacks;
  private countries: DecodedCountry[] = [];
  private cities: CityFeatureItem[] = [];
  private metaByNum = new Map<string, CountryMeta>();
  private themeMode: 'dark' | 'light' = 'dark';
  private activeBasemap: BasemapId = 'carto';
  private overlayOpacity = 0.9;
  private layersCfg = {
    events: true,
    chokepoints: true,
    cables: true,
    plants: false,
    buoys: false,
    ais: false,
    flights: false,
    sats: false,
    cameras: false,
    radar: true,
    terminator: true,
  };
  private dataset = {
    events: [] as CanonicalEvent[],
    chokepoints: [] as Array<{ portid: string; name: string; country: string; lat: number; lon: number }>,
    plants: [] as PowerPlantTuple[],
    buoys: [] as Array<{ stn: string; lat: number; lon: number; waveM: number | null; seaTempC: number | null }>,
    ais: [] as Array<{ mmsi?: number; geometry?: { coordinates: [number, number] }; properties?: { sog?: number } }>,
    flights: [] as NormalizedAirTrack[],
    sats: [] as PropagatedSatellite[],
    cameras: [] as VerifiedCameraRecord[],
    infraNodes: [] as Array<{ lat: number; lon: number; kind: string; name: string }>,
    arcs: [] as OverlayArc[],
    terminatorRing: [] as [number, number][],
    proximityCenter: null as { lat: number; lon: number; radiusKm: number } | null,
    cableGeo: null as { type: string; features: unknown[] } | null,
  };

  constructor(container: HTMLElement, callbacks: GlobeCallbacks) {
    this.callbacks = callbacks;
    const isCompact = typeof window !== 'undefined' && window.innerWidth <= 768;

    this.map = new maplibregl.Map({
      container,
      center: [10, 18],
      zoom: isCompact ? 1.3 : 1.9,
      minZoom: 1.0,
      maxZoom: 19,
      pitch: isCompact ? 0 : 12,
      bearing: 0,
      attributionControl: false,
      pixelRatio: isCompact ? Math.min(window.devicePixelRatio || 1, 1.35) : Math.min(window.devicePixelRatio || 1, 2),
      fadeDuration: isCompact ? 0 : 180,
      canvasContextAttributes: { antialias: !isCompact, preserveDrawingBuffer: false },
      style: {
        version: 8,
        projection: { type: 'globe' },
        sources: {
          'carto-dark': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 16,
            attribution: 'Esri Dark Gray Canvas',
          },
          'carto-light': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 16,
            attribution: 'Esri Light Gray Canvas',
          },
          sat: {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 18,
            attribution: 'Esri World Imagery',
          },
          'night-lights': {
            type: 'raster',
            tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_CityLights_2012/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg'],
            tileSize: 256,
            maxzoom: 8,
            attribution: 'NASA Earth Observatory VIIRS Nighttime Lights',
          },
          terrain: {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Physical_Map/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 10,
            attribution: 'Esri World Physical Relief',
          },
          'ref-dark': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 16,
            attribution: 'Esri Reference',
          },
          'ref-light': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 16,
            attribution: 'Esri Reference',
          },
          'ref-places': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 19,
            attribution: 'Esri Places & Boundaries',
          },
          'ref-roads': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 19,
            attribution: 'Esri Streets & Transport',
          },
          'aws-dem': {
            type: 'raster-dem',
            tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 14,
            attribution: 'Terrain: Tilezen / USGS / SRTM',
          },
        },
        layers: [
          { id: 'ocean-bg', type: 'background', paint: { 'background-color': '#090e15' } },
          { id: 'base-carto-dark', type: 'raster', source: 'carto-dark', paint: { 'raster-opacity': 0.92 } },
          { id: 'base-carto-light', type: 'raster', source: 'carto-light', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.96 } },
          { id: 'base-sat', type: 'raster', source: 'sat', layout: { visibility: 'none' }, paint: { 'raster-brightness-max': 0.9 } },
          { id: 'base-terrain', type: 'raster', source: 'terrain', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.88 } },
          { id: 'base-night-lights', type: 'raster', source: 'night-lights', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.82 } },
        ],
        sky: {
          'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.85, 5, 0.55, 7, 0],
          'sky-color': '#06090e',
          'horizon-color': '#273a52',
          'horizon-fog-blend': 0.35,
        },
      },
    });

    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

    // Attach deck.gl with verified non-interleaved WebGL2 overlay so terrain meshes never clip scatter points
    this.overlay = new MapLibreOverlay({
      interleaved: false,
      layers: [],
    });
    this.map.addControl(this.overlay);

    this.map.on('style.load', () => {
      try { this.map.setProjection({ type: 'globe' }); } catch {}
      this.initBaseVectorLayers();
      this.ready = true;
      this.syncCountriesSource();
      this.syncCitiesSource();
      this.applyThemePaint();
      this.syncAll();
    });

    this.bindMapInteractions();
    this.startPerfMonitor();
    this.startAutoSpinLoop();
  }

  private buildGraticuleGeoJson(): GeoJSON.FeatureCollection {
    const features: GeoJSON.Feature[] = [];
    for (let lon = -180; lon < 180; lon += 30) {
      const coords: [number, number][] = [];
      for (let lat = -80; lat <= 80; lat += 5) coords.push([lon, lat]);
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const coords: [number, number][] = [];
      for (let lon = -180; lon <= 180; lon += 5) coords.push([lon, lat]);
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
    }
    return { type: 'FeatureCollection', features };
  }

  private initBaseVectorLayers(): void {
    const emptyFC = { type: 'FeatureCollection' as const, features: [] };

    this.map.addSource('graticule-src', { type: 'geojson', data: this.buildGraticuleGeoJson() });
    this.map.addLayer({
      id: 'graticule-line',
      type: 'line',
      source: 'graticule-src',
      paint: { 'line-color': 'rgba(203, 213, 225, 0.06)', 'line-width': 0.7 },
    });

    this.map.addSource('countries-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'countries-fill',
      type: 'fill',
      source: 'countries-src',
      paint: {
        'fill-color': [
          'case',
          ['boolean', ['feature-state', 'selected'], false],
          'rgba(114, 159, 207, 0.24)',
          'rgba(23, 30, 42, 0.90)',
        ],
      },
    });
    this.map.addLayer({
      id: 'countries-outline',
      type: 'line',
      source: 'countries-src',
      paint: {
        'line-color': [
          'case',
          ['boolean', ['feature-state', 'selected'], false],
          '#729fcf',
          'rgba(165, 184, 208, 0.26)',
        ],
        'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 1.7, 0.75],
      },
    });

    // Hybrid Google-style deep-zoom labels (z1..z19) rendered above polygon wash across every basemap mode
    this.map.addLayer({
      id: 'labels-dark-ref',
      type: 'raster',
      source: 'ref-dark',
      paint: { 'raster-opacity': 0.92 },
    });
    this.map.addLayer({
      id: 'labels-light-ref',
      type: 'raster',
      source: 'ref-light',
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': 0.96 },
    });
    this.map.addLayer({
      id: 'labels-hybrid-places',
      type: 'raster',
      source: 'ref-places',
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': 0.94 },
    });
    this.map.addLayer({
      id: 'labels-hybrid-roads',
      type: 'raster',
      source: 'ref-roads',
      minzoom: 6,
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': 0.85 },
    });

    this.map.addSource('terminator-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'terminator-fill',
      type: 'fill',
      source: 'terminator-src',
      paint: { 'fill-color': 'rgba(4, 7, 13, 0.34)', 'fill-outline-color': 'rgba(212, 154, 69, 0.32)' },
    });

    this.map.addSource('cables-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'cables-line',
      type: 'line',
      source: 'cables-src',
      paint: {
        'line-color': 'rgba(114, 159, 207, 0.45)',
        'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.85, 6, 1.6],
      },
    });

    this.map.addSource('cities-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'cities-dots',
      type: 'circle',
      source: 'cities-src',
      minzoom: 1.5,
      filter: [
        '>=',
        ['coalesce', ['get', 'pop'], 0],
        ['interpolate', ['linear'], ['zoom'], 1.5, 6500000, 3.2, 2000000, 4.8, 0],
      ],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 1.5, 2.0, 6, 4.0],
        'circle-color': ['case', ['get', 'capital'], '#d49a45', '#8aa9cf'],
        'circle-stroke-color': '#080c12',
        'circle-stroke-width': 0.8,
        'circle-opacity': 0.82,
      },
    });

    this.map.addSource('proximity-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'proximity-fill',
      type: 'fill',
      source: 'proximity-src',
      paint: { 'fill-color': 'rgba(212, 154, 69, 0.08)' },
    });
    this.map.addLayer({
      id: 'proximity-line',
      type: 'line',
      source: 'proximity-src',
      paint: { 'line-color': 'rgba(212, 154, 69, 0.60)', 'line-width': 1.4, 'line-dasharray': [3, 2] },
    });
  }

  private pickCoordinateMode = false;

  setPickCoordinateMode(enabled: boolean): void {
    this.pickCoordinateMode = enabled;
    this.map.getCanvas().style.cursor = enabled ? 'crosshair' : '';
  }

  private bindMapInteractions(): void {
    this.map.on('click', (e) => {
      if ((this.pickCoordinateMode || e.originalEvent.shiftKey) && this.callbacks.onPickCoordinate) {
        this.callbacks.onPickCoordinate(e.lngLat.lat, e.lngLat.lng);
      }
    });

    this.map.on('contextmenu', (e) => {
      if (this.callbacks.onPickCoordinate) {
        e.preventDefault();
        this.callbacks.onPickCoordinate(e.lngLat.lat, e.lngLat.lng);
      }
    });

    this.map.on('click', 'cities-dots', (e) => {
      if (this.pickCoordinateMode) return;
      const f = e.features?.[0];
      if (!f || !this.callbacks.onSelectCity) return;
      const name = String(f.properties?.name || '');
      const city = this.cities.find((c) => c.name === name);
      if (city) {
        e.originalEvent.stopPropagation();
        this.callbacks.onSelectCity(city);
      }
    });

    this.map.on('click', 'countries-fill', (e) => {
      if (this.pickCoordinateMode) return;
      const cityHits = this.map.queryRenderedFeatures(e.point, { layers: ['cities-dots'] });
      if (cityHits.length > 0) return;
      const f = e.features?.[0];
      if (!f) return;
      const numId = String(f.properties?.numId || '');
      this.highlightCountry(numId);
      const c = this.countries.find((x) => x.numId === numId);
      if (c) this.callbacks.onSelectCountry(c, this.metaByNum.get(numId), e.lngLat.lat, e.lngLat.lng);
    });

    this.map.on('mousemove', (e) => {
      const cityHits = this.map.queryRenderedFeatures(e.point, { layers: ['cities-dots'] });
      if (cityHits.length > 0) {
        const cp = cityHits[0].properties;
        this.map.getCanvas().style.cursor = 'pointer';
        this.callbacks.onHover(`${cp?.name || ''} · ${e.lngLat.lat.toFixed(2)}°, ${e.lngLat.lng.toFixed(2)}°`);
        return;
      }
      const feats = this.map.queryRenderedFeatures(e.point, { layers: ['countries-fill'] });
      this.map.getCanvas().style.cursor = feats.length ? 'pointer' : '';
      const label = feats[0]?.properties?.name;
      this.callbacks.onHover(
        label
          ? `${label} · ${e.lngLat.lat.toFixed(2)}°, ${e.lngLat.lng.toFixed(2)}°`
          : `${e.lngLat.lat.toFixed(2)}°, ${e.lngLat.lng.toFixed(2)}°`,
      );
    });

    this.map.on('mousedown', () => {
      this.spinUserDragging = true;
    });
    this.map.on('touchstart', () => {
      this.spinUserDragging = true;
    });
    this.map.on('dragend', () => {
      this.spinUserDragging = false;
      this.spinPauseUntil = Date.now() + 2600;
    });
    this.map.on('mouseup', () => {
      this.spinUserDragging = false;
    });
    this.map.on('touchend', () => {
      this.spinUserDragging = false;
      this.spinPauseUntil = Date.now() + 2600;
    });
    this.map.on('wheel', () => {
      this.spinPauseUntil = Date.now() + 2600;
    });

    this.map.on('move', () => {
      const c = this.map.getCenter();
      const z = this.map.getZoom();
      const altKm = Math.max(0.2, 18000 / Math.pow(2, z));
      this.callbacks.onCameraMove({
        lat: c.lat,
        lon: c.lng,
        zoom: z,
        altKm: altKm >= 100 ? Math.round(altKm) : Number(altKm.toFixed(1)),
        pitch: Math.round(this.map.getPitch()),
        bearing: Math.round((this.map.getBearing() + 360) % 360),
      });
    });
  }

  setAutoSpin(enabled: boolean): void {
    this.autoSpin = enabled;
    if (enabled) {
      this.spinPauseUntil = 0;
      this.spinLastTs = performance.now();
    }
  }

  isAutoSpinEnabled(): boolean {
    return this.autoSpin;
  }

  private startAutoSpinLoop(): void {
    const degPerSec = 2.4;
    const step = (now: number) => {
      requestAnimationFrame(step);
      if (!this.spinLastTs) {
        this.spinLastTs = now;
        return;
      }
      const dt = Math.min(0.08, Math.max(0, (now - this.spinLastTs) / 1000));
      this.spinLastTs = now;

      if (
        !this.ready ||
        !this.autoSpin ||
        this.projectionMode !== 'globe' ||
        this.spinUserDragging ||
        document.hidden ||
        Date.now() < this.spinPauseUntil ||
        this.map.isEasing() ||
        this.map.getZoom() > 3.6
      ) {
        return;
      }

      const c = this.map.getCenter();
      // Earth rotates West -> East on its axis, moving front-facing coordinates Westward under fixed observer
      let nextLng = c.lng - degPerSec * dt;
      if (nextLng < -180) nextLng += 360;
      if (nextLng > 180) nextLng -= 360;
      this.map.setCenter([nextLng, c.lat]);
    };
    requestAnimationFrame(step);
  }

  setPerfActive(active: boolean): void {
    this.perfActive = active;
  }

  private startPerfMonitor(): void {
    let frames = 0;
    let last = performance.now();
    const tick = () => {
      if (!this.perfActive || document.hidden) {
        last = performance.now();
        frames = 0;
        setTimeout(() => requestAnimationFrame(tick), 800);
        return;
      }
      frames++;
      const now = performance.now();
      if (now - last >= 1500) {
        this.callbacks.onFpsSample(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  setCountries(countries: DecodedCountry[], metaRecord: Record<string, CountryMeta>): void {
    this.countries = countries;
    this.metaByNum.clear();
    for (const m of Object.values(metaRecord)) {
      if (m.numCode) this.metaByNum.set(m.numCode, m);
    }
    this.syncCountriesSource();
  }

  setCities(cities: CityFeatureItem[]): void {
    this.cities = cities;
    this.syncCitiesSource();
  }

  private syncCitiesSource(): void {
    if (!this.ready || !this.cities.length) return;
    this.map.getSource<maplibregl.GeoJSONSource>('cities-src')?.setData({
      type: 'FeatureCollection',
      features: this.cities.map((c) => ({
        type: 'Feature',
        properties: { name: c.name, country: c.country, iso2: c.iso2, capital: Boolean(c.capital), pop: c.pop ?? 0 },
        geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
      })),
    });
  }

  private syncCountriesSource(): void {
    if (!this.ready || !this.countries.length) return;
    this.map.getSource<maplibregl.GeoJSONSource>('countries-src')?.setData({
      type: 'FeatureCollection',
      features: this.countries.map((c) => {
        const meta = this.metaByNum.get(c.numId);
        return {
          type: 'Feature',
          id: Number(c.numId),
          properties: { numId: c.numId, name: meta?.name || c.name },
          geometry: { type: 'MultiPolygon', coordinates: c.polygons },
        };
      }),
    });
  }

  highlightCountry(numId: string): void {
    if (!this.ready) return;
    for (const c of this.countries) {
      try {
        this.map.setFeatureState({ source: 'countries-src', id: Number(c.numId) }, { selected: c.numId === numId });
      } catch {}
    }
  }

  setTheme(theme: 'dark' | 'light'): void {
    this.themeMode = theme;
    this.applyThemePaint();
  }

  setOverlayOpacity(pct: number): void {
    this.overlayOpacity = Math.max(0.2, Math.min(1, pct / 100));
    this.syncDeckLayers();
  }

  resetGlobalView(): void {
    const isCompact = typeof window !== 'undefined' && window.innerWidth <= 768;
    this.highlightCountry('');
    this.map.flyTo({ center: [10, 18], zoom: isCompact ? 1.3 : 1.9, pitch: isCompact ? 0 : 12, bearing: 0, duration: 950 });
  }

  setProjection(mode: 'globe' | 'mercator'): void {
    this.projectionMode = mode;
    try {
      this.map.setProjection({ type: mode });
    } catch {}
  }

  setCitiesVisible(visible: boolean): void {
    if (!this.ready) return;
    if (this.map.getLayer('cities-dots')) {
      this.map.setLayoutProperty('cities-dots', 'visibility', visible ? 'visible' : 'none');
    }
  }

  setBasemap(id: BasemapId): void {
    this.activeBasemap = id;
    if (!this.ready) return;
    const vis = (layerId: string, show: boolean) => {
      if (this.map.getLayer(layerId)) this.map.setLayoutProperty(layerId, 'visibility', show ? 'visible' : 'none');
    };
    vis('base-carto-dark', id === 'carto' && this.themeMode === 'dark');
    vis('base-carto-light', id === 'carto' && this.themeMode === 'light');
    vis('base-sat', id === 'sat');
    vis('base-terrain', id === 'terrain');
    vis('base-night-lights', id === 'night');
    vis('labels-dark-ref', id === 'carto' && this.themeMode === 'dark');
    vis('labels-light-ref', id === 'carto' && this.themeMode === 'light');
    vis('labels-hybrid-places', id !== 'carto');
    vis('labels-hybrid-roads', id !== 'carto');
    this.applyThemePaint();
  }

  private applyThemePaint(): void {
    if (!this.ready) return;
    const isLight = this.themeMode === 'light';
    const isCarto = this.activeBasemap === 'carto';

    const vis = (layerId: string, show: boolean) => {
      if (this.map.getLayer(layerId)) this.map.setLayoutProperty(layerId, 'visibility', show ? 'visible' : 'none');
    };
    vis('labels-dark-ref', isCarto && !isLight);
    vis('labels-light-ref', isCarto && isLight);
    vis('labels-hybrid-places', true);
    vis('labels-hybrid-roads', true);
    if (this.map.getLayer('labels-hybrid-places')) {
      this.map.setPaintProperty(
        'labels-hybrid-places',
        'raster-opacity',
        isCarto ? (['interpolate', ['linear'], ['zoom'], 13, 0, 16, 0.85] as unknown as number) : 0.94,
      );
    }
    if (this.map.getLayer('labels-hybrid-roads')) {
      this.map.setPaintProperty(
        'labels-hybrid-roads',
        'raster-opacity',
        isCarto ? (['interpolate', ['linear'], ['zoom'], 12, 0, 15, 0.55] as unknown as number) : 0.85,
      );
    }

    if (this.map.getLayer('ocean-bg')) {
      this.map.setPaintProperty('ocean-bg', 'background-color', isLight ? '#d6e2ed' : '#090e15');
    }
    try {
      this.map.setSky({
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.85, 5, 0.55, 7, 0],
        'sky-color': isLight ? '#c8d6e5' : '#06090e',
        'horizon-color': isLight ? '#e2ecf5' : '#273a52',
        'horizon-fog-blend': 0.35,
      });
    } catch {}
    if (this.map.getLayer('countries-fill')) {
      const baseFill = !isCarto
        ? 'rgba(0, 0, 0, 0.01)'
        : isLight
          ? 'rgba(238, 241, 237, 0.22)'
          : 'rgba(26, 34, 48, 0.24)';
      this.map.setPaintProperty('countries-fill', 'fill-color', [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        isLight ? 'rgba(36, 89, 156, 0.22)' : 'rgba(114, 159, 207, 0.25)',
        baseFill,
      ]);
    }
    if (this.map.getLayer('countries-outline')) {
      this.map.setPaintProperty('countries-outline', 'line-color', [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        isLight ? '#24599c' : '#729fcf',
        isLight ? 'rgba(84, 102, 125, 0.36)' : 'rgba(170, 190, 214, 0.30)',
      ]);
    }
    if (this.map.getLayer('graticule-line')) {
      this.map.setPaintProperty(
        'graticule-line',
        'line-color',
        isLight ? 'rgba(57, 70, 87, 0.08)' : 'rgba(203, 213, 225, 0.06)',
      );
    }
    if (this.map.getLayer('base-carto-dark')) {
      this.map.setLayoutProperty('base-carto-dark', 'visibility', isCarto && !isLight ? 'visible' : 'none');
    }
    if (this.map.getLayer('base-carto-light')) {
      this.map.setLayoutProperty('base-carto-light', 'visibility', isCarto && isLight ? 'visible' : 'none');
    }
  }

  setTerrain(enabled: boolean): void {
    try {
      this.map.setTerrain(enabled ? { source: 'aws-dem', exaggeration: 1.5 } : null);
    } catch {}
  }

  setRadarFrame(tileTemplateUrl: string | null, visible: boolean): void {
    if (!this.ready) return;
    if (!visible || !tileTemplateUrl) {
      if (this.map.getLayer('rainviewer-layer')) this.map.setLayoutProperty('rainviewer-layer', 'visibility', 'none');
      return;
    }
    if (this.map.getSource('rainviewer-src')) {
      this.map.removeLayer('rainviewer-layer');
      this.map.removeSource('rainviewer-src');
    }
    const before = this.map.getLayer('countries-outline') ? 'countries-outline' : undefined;
    this.map.addSource('rainviewer-src', { type: 'raster', tiles: [tileTemplateUrl], tileSize: 256, maxzoom: 7 });
    this.map.addLayer(
      { id: 'rainviewer-layer', type: 'raster', source: 'rainviewer-src', paint: { 'raster-opacity': 0.5 } },
      before,
    );
  }

  flyTo(lat: number, lon: number, zoom = 4.8, pitch = 30): void {
    this.spinPauseUntil = Date.now() + 1800;
    this.map.flyTo({ center: [lon, lat], zoom, pitch: zoom >= 11 ? 50 : pitch, duration: 1100, essential: true });
  }

  getCenter(): { lat: number; lon: number; zoom: number } {
    const c = this.map.getCenter();
    return { lat: c.lat, lon: c.lng, zoom: this.map.getZoom() };
  }

  resize(): void {
    this.map.resize();
  }

  updateState(partial: {
    layers?: Partial<GlobeWorkspace['layersCfg']>;
    data?: Partial<GlobeWorkspace['dataset']>;
  }): void {
    if (partial.layers) Object.assign(this.layersCfg, partial.layers);
    if (partial.data) Object.assign(this.dataset, partial.data);
    this.syncAll();
  }

  private buildCirclePolygon(lat: number, lon: number, km: number): [number, number][] {
    const rad = km / 6378.137;
    const lat0 = (lat * Math.PI) / 180;
    const lon0 = (lon * Math.PI) / 180;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 48; i++) {
      const b = (i / 48) * Math.PI * 2;
      const la = Math.asin(Math.sin(lat0) * Math.cos(rad) + Math.cos(lat0) * Math.sin(rad) * Math.cos(b));
      const lo = lon0 + Math.atan2(Math.sin(b) * Math.sin(rad) * Math.cos(lat0), Math.cos(rad) - Math.sin(lat0) * Math.sin(la));
      pts.push([(lo * 180) / Math.PI, (la * 180) / Math.PI]);
    }
    return pts;
  }

  syncAll(): void {
    if (!this.ready) return;

    this.map.getSource<maplibregl.GeoJSONSource>('terminator-src')?.setData({
      type: 'FeatureCollection',
      features:
        this.layersCfg.terminator && this.dataset.terminatorRing.length
          ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [this.dataset.terminatorRing] } }]
          : [],
    });

    if (this.layersCfg.cables && this.dataset.cableGeo) {
      this.map.getSource<maplibregl.GeoJSONSource>('cables-src')?.setData(
        this.dataset.cableGeo as GeoJSON.FeatureCollection,
      );
    } else {
      this.map.getSource<maplibregl.GeoJSONSource>('cables-src')?.setData({ type: 'FeatureCollection', features: [] });
    }

    const prox = this.dataset.proximityCenter;
    this.map.getSource<maplibregl.GeoJSONSource>('proximity-src')?.setData({
      type: 'FeatureCollection',
      features: prox
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [this.buildCirclePolygon(prox.lat, prox.lon, prox.radiusKm)] } }]
        : [],
    });

    this.syncDeckLayers();
  }

  private syncDeckLayers(): void {
    if (!this.overlay) return;
    const deckLayers = [];

    if (this.layersCfg.events && this.dataset.events.length) {
      deckLayers.push(
        new ScatterplotLayer<CanonicalEvent>({
          id: 'canonical-events-layer',
          data: this.dataset.events,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => Math.max(4.5, Math.min(11, d.severity / 9)),
          getFillColor: (d) =>
            d.category === 'seismic'
              ? [240, 82, 82, 210]
              : d.category === 'disaster'
                ? [245, 165, 36, 220]
                : d.category === 'wildfire'
                  ? [234, 88, 12, 200]
                  : d.category === 'spacewx'
                    ? [167, 139, 250, 210]
                    : [124, 156, 245, 195],
          stroked: true,
          getLineColor: [255, 255, 255, 160],
          lineWidthMinPixels: 1,
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`${object.title} · ${object.confidence.toUpperCase()} CONF`);
          },
          onClick: ({ object }) => {
            if (object) this.callbacks.onSelectEvent(object);
          },
        }),
      );
    }

    if (this.layersCfg.chokepoints && this.dataset.chokepoints.length) {
      deckLayers.push(
        new ScatterplotLayer<{ portid: string; name: string; country: string; lat: number; lon: number }>({
          id: 'imf-chokepoints-layer',
          data: this.dataset.chokepoints,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 5.5,
          getFillColor: [245, 165, 36, 220],
          stroked: true,
          getLineColor: [237, 241, 247, 220],
          lineWidthMinPixels: 1.3,
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`IMF PortWatch Chokepoint: ${object.name} (${object.country})`);
          },
          onClick: ({ object }) => {
            if (object) this.callbacks.onSelectChokepoint(object);
          },
        }),
      );
    }

    if (this.layersCfg.plants && this.dataset.plants.length) {
      deckLayers.push(
        new ScatterplotLayer<PowerPlantTuple>({
          id: 'wri-plants-layer',
          data: this.dataset.plants,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d[5], d[4]],
          getRadius: (d) => Math.max(2.6, Math.min(7, Math.sqrt(d[3]) / 12)),
          getFillColor: (d) =>
            d[2] === 'Nuclear'
              ? [167, 139, 250, 210]
              : d[2] === 'Hydro'
                ? [56, 189, 248, 210]
                : d[2] === 'Solar' || d[2] === 'Wind'
                  ? [52, 211, 153, 210]
                  : [148, 163, 184, 180],
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`WRI Plant: ${object[0]} (${object[2]} · ${object[3]} MW)`);
          },
          onClick: ({ object }) => {
            if (object) this.callbacks.onSelectPlant(object);
          },
        }),
      );
    }

    if (this.layersCfg.buoys && this.dataset.buoys.length) {
      deckLayers.push(
        new ScatterplotLayer<{ stn: string; lat: number; lon: number; waveM: number | null; seaTempC: number | null }>({
          id: 'ndbc-buoys-layer',
          data: this.dataset.buoys,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 3.5,
          getFillColor: [56, 189, 248, 200],
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`NOAA Buoy #${object.stn} · Wave ${object.waveM ?? '--'}m · Sea ${object.seaTempC ?? '--'}°C`);
          },
          onClick: ({ object }) => {
            if (object && this.callbacks.onSelectBuoy) this.callbacks.onSelectBuoy(object);
          },
        }),
      );
    }

    if (this.layersCfg.ais && this.dataset.ais.length) {
      deckLayers.push(
        new ScatterplotLayer<{ mmsi?: number; geometry?: { coordinates: [number, number] }; properties?: { sog?: number } }>({
          id: 'baltic-ais-layer',
          data: this.dataset.ais,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => d.geometry?.coordinates || [0, 0],
          getRadius: 3.2,
          getFillColor: [52, 211, 153, 210],
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`Baltic AIS MMSI ${object.mmsi ?? '—'} · ${object.properties?.sog ?? 0} kn`);
          },
          onClick: ({ object }) => {
            if (object && this.callbacks.onSelectAis) this.callbacks.onSelectAis(object);
          },
        }),
      );
    }

    if (this.layersCfg.flights && this.dataset.flights.length) {
      deckLayers.push(
        new ScatterplotLayer<NormalizedAirTrack>({
          id: 'civil-adsb-layer',
          data: this.dataset.flights,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => (d.gpsDegraded ? 4.8 : 3.2),
          getFillColor: (d) => (d.gpsDegraded ? [245, 165, 36, 225] : [124, 156, 245, 205]),
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`${object.callsign} · FL${Math.round(object.altFt / 100)} · ${Math.round(object.speedKt)}kt · NACp ${object.nacp}`);
          },
          onClick: ({ object }) => {
            if (object && this.callbacks.onSelectFlight) this.callbacks.onSelectFlight(object);
          },
        }),
      );
    }

    if (this.layersCfg.sats && this.dataset.sats.length) {
      deckLayers.push(
        new ScatterplotLayer<PropagatedSatellite>({
          id: 'celestrak-sats-layer',
          data: this.dataset.sats,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 4.2,
          getFillColor: [167, 139, 250, 220],
          stroked: true,
          getLineColor: [255, 255, 255, 180],
          lineWidthMinPixels: 1,
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`${object.name} (#${object.noradId}) · ${object.altKm}km`);
          },
          onClick: ({ object }) => {
            if (object && this.callbacks.onSelectSat) this.callbacks.onSelectSat(object);
          },
        }),
      );
    }

    if (this.layersCfg.cameras && this.dataset.cameras.length) {
      deckLayers.push(
        new ScatterplotLayer<VerifiedCameraRecord>({
          id: 'audited-cameras-layer',
          data: this.dataset.cameras,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 4.0,
          getFillColor: (d) => (d.status === 'verified_working' ? [78, 168, 133, 215] : [110, 122, 138, 175]),
          stroked: true,
          getLineColor: [237, 241, 247, 160],
          lineWidthMinPixels: 0.9,
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`${object.label} · ${object.category} (${object.countryIso2})`);
          },
          onClick: ({ object }) => {
            if (object && this.callbacks.onSelectCamera) this.callbacks.onSelectCamera(object);
          },
        }),
      );
    }

    if (this.dataset.infraNodes.length) {
      deckLayers.push(
        new ScatterplotLayer<{ lat: number; lon: number; kind: string; name: string }>({
          id: 'osm-infra-layer',
          data: this.dataset.infraNodes,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 4.2,
          getFillColor: [52, 211, 153, 225],
          parameters: { cullMode: 'none' },
          onHover: ({ object }) => {
            if (object) this.callbacks.onHover(`OSM ${object.kind}: ${object.name}`);
          },
        }),
      );
    }

    if (this.dataset.arcs.length) {
      deckLayers.push(
        new ArcLayer<OverlayArc>({
          id: 'investigation-links-arc',
          data: this.dataset.arcs,
          getSourcePosition: (d) => d.source,
          getTargetPosition: (d) => d.target,
          getSourceColor: [245, 165, 36, 220],
          getTargetColor: [124, 156, 245, 220],
          getWidth: 1.8,
          greatCircle: true,
          parameters: { cullMode: 'none' },
        }),
      );
    }

    if (this.map.getLayer('terminator-fill')) {
      this.map.setPaintProperty('terminator-fill', 'fill-opacity', this.overlayOpacity);
    }

    this.overlay.setProps({
      layers: deckLayers.map((layer) => layer.clone({ opacity: this.overlayOpacity })),
    });
  }
}
