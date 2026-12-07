import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import { ArcLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { DecodedCountry } from '../core/geo';
import type { CanonicalEvent, CountryMeta, PowerPlantTuple } from '../types/domain';
import type { NormalizedAirTrack } from '../core/mobility';
import type { PropagatedSatellite } from '../core/orbital';

export interface GlobeCallbacks {
  onHover: (txt: string, clientPos?: { x: number; y: number } | null) => void;
  onCameraMove: (cam: { lat: number; lon: number; zoom: number; altKm: number; pitch: number; bearing: number }) => void;
  onSelectCountry: (c: DecodedCountry, meta: CountryMeta | undefined, lat: number, lon: number) => void;
  onSelectEvent: (ev: CanonicalEvent) => void;
  onSelectChokepoint: (cp: { portid: string; name: string; country: string; lat: number; lon: number }) => void;
  onSelectPlant: (p: PowerPlantTuple) => void;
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
  private callbacks: GlobeCallbacks;
  private countries: DecodedCountry[] = [];
  private metaByNum = new Map<string, CountryMeta>();
  private layersCfg = {
    events: true,
    chokepoints: true,
    cables: true,
    plants: false,
    buoys: false,
    ais: false,
    flights: false,
    sats: false,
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
      center: [32, 24],
      zoom: 2.35,
      minZoom: 1.75,
      maxZoom: 20,
      pitch: isCompact ? 0 : 24,
      bearing: 0,
      attributionControl: false,
      pixelRatio: isCompact ? Math.min(window.devicePixelRatio || 1, 1.35) : Math.min(window.devicePixelRatio || 1, 2),
      fadeDuration: isCompact ? 0 : 180,
      canvasContextAttributes: { antialias: !isCompact, preserveDrawingBuffer: false },
      style: {
        version: 8,
        projection: { type: 'globe' },
        sources: {
          sat: {
            type: 'raster',
            tiles: [
              'https://mt0.google.com/vt/lyrs=y&hl=en&x={x}&y={y}&z={z}',
              'https://mt1.google.com/vt/lyrs=y&hl=en&x={x}&y={y}&z={z}',
            ],
            tileSize: 256,
            maxzoom: 20,
            attribution: 'Satellite &amp; Place Labels',
          },
          'sat-clean': {
            type: 'raster',
            tiles: [
              'https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
              'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
            ],
            tileSize: 256,
            maxzoom: 20,
            attribution: 'Satellite Orthophoto',
          },
          'hyb-labels': {
            type: 'raster',
            tiles: [
              'https://mt0.google.com/vt/lyrs=h&hl=en&x={x}&y={y}&z={z}',
              'https://mt1.google.com/vt/lyrs=h&hl=en&x={x}&y={y}&z={z}',
            ],
            tileSize: 256,
            maxzoom: 20,
            attribution: 'Place &amp; Border Labels',
          },
          normal: {
            type: 'raster',
            tiles: [
              'https://mt0.google.com/vt/lyrs=m&hl=en&x={x}&y={y}&z={z}',
              'https://mt1.google.com/vt/lyrs=m&hl=en&x={x}&y={y}&z={z}',
            ],
            tileSize: 256,
            maxzoom: 20,
            attribution: 'Streets &amp; Political Map',
          },
          'dark-base': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 12,
            attribution: 'Esri Dark Gray Canvas',
          },
          'dark-ref': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 12,
            attribution: 'Esri Reference Labels',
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
            tiles: ['https://mt0.google.com/vt/lyrs=p&hl=en&x={x}&y={y}&z={z}'],
            tileSize: 256,
            maxzoom: 17,
            attribution: 'Terrain Shaded Relief',
          },
          'gibs-viirs': {
            type: 'raster',
            tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg'],
            tileSize: 256,
            maxzoom: 9,
            attribution: 'NASA GIBS VIIRS Corrected Reflectance',
          },
          'gibs-himawari': {
            type: 'raster',
            tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Himawari_AHI_Band13_Clean_Infrared/default/default/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png'],
            tileSize: 256,
            maxzoom: 6,
            attribution: 'JMA Himawari-9 AHI Clean IR (NASA GIBS)',
          },
          'gibs-goes-e': {
            type: 'raster',
            tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_Band13_Clean_Infrared/default/default/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png'],
            tileSize: 256,
            maxzoom: 6,
            attribution: 'NOAA GOES-East ABI Clean IR (NASA GIBS)',
          },
          'gibs-goes-w': {
            type: 'raster',
            tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-West_ABI_Band13_Clean_Infrared/default/default/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png'],
            tileSize: 256,
            maxzoom: 6,
            attribution: 'NOAA GOES-West ABI Clean IR (NASA GIBS)',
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
          { id: 'base-sat', type: 'raster', source: 'sat', paint: { 'raster-brightness-max': 0.92 } },
          { id: 'base-normal', type: 'raster', source: 'normal', layout: { visibility: 'none' } },
          { id: 'base-night-base', type: 'raster', source: 'dark-base', layout: { visibility: 'none' } },
          { id: 'base-night-lights', type: 'raster', source: 'night-lights', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.72 } },
          { id: 'base-night-ref', type: 'raster', source: 'dark-ref', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.85 } },
          { id: 'base-terrain', type: 'raster', source: 'terrain', layout: { visibility: 'none' } },
          { id: 'base-livesat-under', type: 'raster', source: 'sat-clean', layout: { visibility: 'none' }, paint: { 'raster-brightness-max': 0.92 } },
          { id: 'base-livesat-viirs', type: 'raster', source: 'gibs-viirs', layout: { visibility: 'none' }, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.86, 9.5, 0] } },
          { id: 'base-livesat-h9', type: 'raster', source: 'gibs-himawari', layout: { visibility: 'none' }, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.58, 8.2, 0] } },
          { id: 'base-livesat-ge', type: 'raster', source: 'gibs-goes-e', layout: { visibility: 'none' }, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.58, 8.2, 0] } },
          { id: 'base-livesat-gw', type: 'raster', source: 'gibs-goes-w', layout: { visibility: 'none' }, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.58, 8.2, 0] } },
          { id: 'base-livesat-labels', type: 'raster', source: 'hyb-labels', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.85 } },
        ],
        sky: {
          'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.72, 7, 0],
          'sky-color': '#06080b',
          'horizon-color': '#2e5194',
          'horizon-fog-blend': 0.42,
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
      this.syncAll();
    });

    this.bindMapInteractions();
    this.startPerfMonitor();
  }

  private initBaseVectorLayers(): void {
    const emptyFC = { type: 'FeatureCollection' as const, features: [] };

    this.map.addSource('countries-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'countries-fill',
      type: 'fill',
      source: 'countries-src',
      paint: {
        'fill-color': ['case', ['boolean', ['feature-state', 'selected'], false], 'rgba(124, 156, 245, 0.16)', 'rgba(0,0,0,0.01)'],
      },
    });
    this.map.addLayer({
      id: 'countries-outline',
      type: 'line',
      source: 'countries-src',
      paint: {
        'line-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#7c9cf5', 'rgba(255,255,255,0.16)'],
        'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 1.8, 0.55],
      },
    });

    this.map.addSource('terminator-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'terminator-fill',
      type: 'fill',
      source: 'terminator-src',
      paint: { 'fill-color': 'rgba(2, 4, 10, 0.38)', 'fill-outline-color': 'rgba(245, 165, 36, 0.28)' },
    });

    this.map.addSource('cables-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'cables-line',
      type: 'line',
      source: 'cables-src',
      paint: {
        'line-color': 'rgba(124, 156, 245, 0.4)',
        'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.85, 6, 1.6],
      },
    });

    this.map.addSource('proximity-src', { type: 'geojson', data: emptyFC });
    this.map.addLayer({
      id: 'proximity-fill',
      type: 'fill',
      source: 'proximity-src',
      paint: { 'fill-color': 'rgba(245, 165, 36, 0.08)' },
    });
    this.map.addLayer({
      id: 'proximity-line',
      type: 'line',
      source: 'proximity-src',
      paint: { 'line-color': 'rgba(245, 165, 36, 0.58)', 'line-width': 1.4, 'line-dasharray': [3, 2] },
    });
  }

  private pickCoordinateMode = false;

  setPickCoordinateMode(enabled: boolean): void {
    this.pickCoordinateMode = enabled;
    this.map.getCanvas().style.cursor = enabled ? 'crosshair' : '';
  }

  private bindMapInteractions(): void {
    this.map.on('click', (e) => {
      if (this.pickCoordinateMode && this.callbacks.onPickCoordinate) {
        this.callbacks.onPickCoordinate(e.lngLat.lat, e.lngLat.lng);
        return;
      }
    });

    this.map.on('click', 'countries-fill', (e) => {
      if (this.pickCoordinateMode) return;
      const f = e.features?.[0];
      if (!f) return;
      const numId = String(f.properties?.numId || '');
      this.highlightCountry(numId);
      const c = this.countries.find((x) => x.numId === numId);
      if (c) this.callbacks.onSelectCountry(c, this.metaByNum.get(numId), e.lngLat.lat, e.lngLat.lng);
    });

    this.map.on('mousemove', (e) => {
      const feats = this.map.queryRenderedFeatures(e.point, { layers: ['countries-fill'] });
      const label = feats[0]?.properties?.name;
      this.callbacks.onHover(
        label
          ? `${label} · ${e.lngLat.lat.toFixed(2)}°, ${e.lngLat.lng.toFixed(2)}°`
          : `${e.lngLat.lat.toFixed(2)}°, ${e.lngLat.lng.toFixed(2)}°`,
      );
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

  setProjection(mode: 'globe' | 'mercator'): void {
    try {
      this.map.setProjection({ type: mode });
    } catch {}
  }

  setBasemap(id: 'normal' | 'night' | 'sat' | 'terrain' | 'livesat'): void {
    if (!this.ready) return;
    const vis = (layerId: string, show: boolean) => {
      if (this.map.getLayer(layerId)) this.map.setLayoutProperty(layerId, 'visibility', show ? 'visible' : 'none');
    };
    vis('base-sat', id === 'sat');
    vis('base-normal', id === 'normal');
    vis('base-night-base', id === 'night');
    vis('base-night-lights', id === 'night');
    vis('base-night-ref', id === 'night');
    vis('base-terrain', id === 'terrain');
    vis('base-livesat-under', id === 'livesat');
    vis('base-livesat-viirs', id === 'livesat');
    vis('base-livesat-h9', id === 'livesat');
    vis('base-livesat-ge', id === 'livesat');
    vis('base-livesat-gw', id === 'livesat');
    vis('base-livesat-labels', id === 'livesat');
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

    this.overlay.setProps({ layers: deckLayers });
  }
}
