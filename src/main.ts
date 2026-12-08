import './styles/lattice-shell.css';
import { decodeWorldTopology, haversineKm, type DecodedCountry } from './core/geo';
import { computeSolarTerminatorPolygon } from './core/solar';
import { escapeHtml, formatTabularNum } from './core/format';
import { normalizeGlobalEvents, type RawQuakeItem } from './core/events';
import { detectGnssIntegrityZones, normalizeAircraftTrack } from './core/mobility';
import { findOverpasses } from './core/orbital';
import type { RankedSearchHit } from './core/search';
import {
  fetchChokepointSeries,
  fetchCountryIntelBundle,
  fetchElevationPath,
  fetchStacFootprints,
  fetchTacticalRecon,
  loadSourceRegistryFromServer,
} from './data/gateway';
import type { BasemapId, CityFeatureItem, GlobeWorkspace as GlobeWorkspaceType } from './map/GlobeWorkspace';
import { CommandPalette } from './components/CommandPalette';
import {
  getEntityLatLon,
  renderEntityInspectorTab,
  renderLiveSpatialReconSection,
  renderLiveVideoIntelBody,
  type EntityContextData,
  type LiveLocationTelemetry,
  type RelatedJumpTarget,
  type SelectedLatticeEntity,
} from './components/EntityInspector';
import { LiveHlsPlayerController, preloadHlsRuntime } from './components/LiveVideoPlayer';
import { SourcesModal } from './components/SourcesModal';
import { VideoExplorerDrawer } from './components/VideoExplorerDrawer';
import { NewsDropFeed } from './components/NewsDropFeed';
import { InvestigateWorkspace } from './components/InvestigateView';
import { CompareWorkspace } from './components/CompareView';
import { MonitorWorkspace } from './components/MonitorView';
import { CounterTerrorWorkspace } from './components/CounterTerrorView';
import { QuantMarketsWorkspace } from './components/QuantMarketsView';
import { SavedWorkWorkspace, saveInvestigationEntry } from './components/SavedWorkView';
import { liveSourceToCameraRecord } from './core/liveVideo';
import { filterVerifiedCameras, formatCameraMediaSrc } from './services/camerasService';
import { queryLatticeAiBrief } from './services/aiClientService';
import { analyzeAuthorizedLiveFeed, isFeedProcessingAuthorized } from './services/videoIntelligenceService';
import { loadLiveVideoRegistry, verifyLiveStreamManifest } from './services/videoRegistryService';
import {
  appendDeduplicatedIncidents,
  evaluateWatchedVideoConditions,
  isCameraWatched,
  loadWatchedVideoFeeds,
  toggleWatchedCamera,
} from './services/videoWatchlistService';
import { LatticeShell, type InspectorSectionId } from './shell/LatticeShell';
import type { LatticePerspectiveId } from './core/entities';
import {
  activatePerspectiveFeeds,
  formatLiveHudNote,
  loadSatelliteOmms,
  refreshAirspaceAt,
  refreshGlobalLiveStreams,
  stepOrbitalPropagation,
  stepRadarAnimationFrame,
  type PerspectiveFeedCache,
} from './services/perspectiveController';
import type { CityGazetteerEntry, CountryMeta, PowerPlantTuple } from './types/domain';

interface PowerPlantsPayload {
  byCountryFuel?: Record<string, { totalMw: number; count: number; fuels: Record<string, number> }>;
  rows?: PowerPlantTuple[];
}

async function fetchJsonSafe<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: 'default' });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function bootLattice(): Promise<void> {
  const root = document.getElementById('latticeRoot');
  if (!root) return;

  let countries: DecodedCountry[] = [];
  let metaRecord: Record<string, CountryMeta> = {};
  let citiesList: CityGazetteerEntry[] = [];
  let powerData: PowerPlantsPayload | null = null;
  let globe: GlobeWorkspaceType | null = null;
  let selectedEntity: SelectedLatticeEntity | null = null;
  let activeJumpTargets = new Map<string, RelatedJumpTarget>();
  let activeBriefMd = '';
  let lastAdsbScan: { lat: number; lon: number; ts: number } | null = null;
  let activeHlsPlayer: LiveHlsPlayerController | null = null;
  let activeHlsStreamId: string | null = null;

  const destroyActiveHlsPlayer = () => {
    if (activeHlsPlayer) {
      activeHlsPlayer.destroy();
      activeHlsPlayer = null;
    }
    activeHlsStreamId = null;
  };

  const feedCache: PerspectiveFeedCache = {
    allEvents: [],
    cameras: [],
    liveVideoSources: [],
    buoys: [],
    ais: [],
    flights: [],
    satOmms: [],
    sats: [],
    cableGeo: null,
    chokepoints: [],
    rainHost: '',
    rainFrames: [],
    rainFrameIdx: 0,
    spaceWxInfo: null,
    marketsInfo: [],
    kevCount: null,
    metarsInfo: [],
    loadedGlobals: false,
    loadedAis: false,
    loadedFlights: false,
    loadedSats: false,
    loadedCameras: false,
    loadedMetars: false,
  };

  let asyncCountryDetail: EntityContextData['asyncCountryDetail'] | undefined;
  let asyncPortSeries: EntityContextData['asyncPortSeries'] | undefined;
  let liveTelemetry: LiveLocationTelemetry | undefined;
  let aiBriefState: EntityContextData['aiBrief'] | undefined;

  const sourcesModal = new SourcesModal();
  const videoExplorer = new VideoExplorerDrawer();
  const newsWire = new NewsDropFeed();
  const investigateWs = new InvestigateWorkspace();
  const compareWs = new CompareWorkspace();
  const quantMarketsWs = new QuantMarketsWorkspace();
  const monitorWs = new MonitorWorkspace();
  const counterTerrorWs = new CounterTerrorWorkspace();
  const savedWs = new SavedWorkWorkspace();

  const VIBGYOR_PALETTE = ['#ff4fa3', '#22e58b', '#facc15', '#a855f7', '#fb923c'];
  let rippleIdx = 0;
  if (typeof window !== 'undefined' && !(window as unknown as { __latticeRippleBound?: boolean }).__latticeRippleBound) {
    (window as unknown as { __latticeRippleBound?: boolean }).__latticeRippleBound = true;
    document.addEventListener('pointerdown', (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest(
        'button, .util-btn, .env-tab, .persp-item, .mob-pane-btn, .hero-primary-btn, .op-trigger-btn, .cmd-item, .seg-btn',
      );
      if (!target || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
      const dot = document.createElement('span');
      dot.className = 'lattice-click-ripple';
      dot.style.left = `${ev.clientX}px`;
      dot.style.top = `${ev.clientY}px`;
      dot.style.setProperty('--ripple-color', VIBGYOR_PALETTE[rippleIdx++ % VIBGYOR_PALETTE.length]);
      document.body.appendChild(dot);
      window.setTimeout(() => dot.remove(), 480);
    });
  }

  const updateHudAndBadges = () => {
    const persp = shell.getState().perspective;
    const note = formatLiveHudNote(persp, feedCache);
    const alertCount = monitorWs.getAlertCount(feedCache.allEvents);
    shell.setState({
      liveHudNote: note,
      monitorAlertCount: alertCount,
    });
  };

  const renderActiveEnvironment = async () => {
    const env = shell.getState().environment;
    if (env !== 'markets') quantMarketsWs.stopLiveStream();
    if (env !== 'threat') counterTerrorWs.stopTimers();
    const overlay = shell.getEnvironmentOverlay();
    if (!overlay) return;

    if (env === 'investigate') {
      const invOpts = {
        onShowArcsAndScan: (arcs: Array<{ source: [number, number]; target: [number, number]; label: string }>, lat: number, lon: number) => {
          globe?.updateState({ data: { arcs } });
          globe?.flyTo(lat, lon, 5.2, 24);
          shell.setState({ environment: 'explore', mobilePane: 'map' });
          window.setTimeout(() => globe?.resize(), 40);
        },
        onScanAirspaceAt: async (lat: number, lon: number, label: string) => {
          shell.setState({ environment: 'explore', perspective: 'aviation', mobilePane: 'map' });
          await refreshAirspaceAt(lat, lon, 160, feedCache, globe);
          globe?.updateState({ layers: { flights: true } });
          selectEntity({ kind: 'coord', label, lat, lon });
        },
        onPlotMilSorties: (sorties: Array<{ hex: string; flight: string; lat: number; lon: number; altFt: number | null; gsKt: number | null; track: number | null; squawk: string; nic: number | null; nacp: number | null }>) => {
          feedCache.flights = sorties.map((s) =>
            normalizeAircraftTrack({
              hex: s.hex,
              flight: s.flight,
              lat: s.lat,
              lon: s.lon,
              alt_baro: s.altFt ?? 0,
              gs: s.gsKt ?? 0,
              track: s.track ?? 0,
              squawk: s.squawk || '',
              nic: s.nic ?? 8,
              nac_p: s.nacp ?? 11,
            }),
          );
          feedCache.loadedFlights = true;
          shell.setState({ environment: 'explore', perspective: 'aviation', mobilePane: 'map' });
          globe?.updateState({ layers: { flights: true }, data: { flights: feedCache.flights } });
          if (sorties[0]) globe?.flyTo(sorties[0].lat, sorties[0].lon, 3.2, 18);
          window.setTimeout(() => globe?.resize(), 40);
          updateHudAndBadges();
        },
        onFlyTo: (lat: number, lon: number, label: string) => {
          shell.setState({ environment: 'explore', mobilePane: 'map' });
          globe?.flyTo(lat, lon, 5.2, 22);
          selectEntity({ kind: 'coord', label, lat, lon });
          window.setTimeout(() => globe?.resize(), 40);
        },
      };
      investigateWs.renderInto(overlay, invOpts);
      await investigateWs.loadLiveFeeds(false, () => {
        if (shell.getState().environment === 'investigate') {
          const freshOverlay = shell.getEnvironmentOverlay();
          if (freshOverlay) investigateWs.renderInto(freshOverlay, invOpts);
        }
      });
    } else if (env === 'compare') {
      const cmpOpts = {
        onShowArcsOnGlobe: (arcs: Array<{ source: [number, number]; target: [number, number]; label: string }>, lat: number, lon: number) => {
          globe?.updateState({ data: { arcs } });
          globe?.flyTo(lat, lon, 2.5, 16);
          shell.setState({ environment: 'explore', mobilePane: 'map' });
          window.setTimeout(() => globe?.resize(), 40);
        },
        onSaveComparison: (title: string, summary: string, lat: number, lon: number) => {
          saveInvestigationEntry({
            label: title,
            lat,
            lon,
            savedAt: new Date().toISOString(),
            perspective: shell.getState().perspective,
            notes: summary,
          });
        },
      };
      compareWs.renderInto(overlay, metaRecord, citiesList, powerData?.byCountryFuel, cmpOpts);
      await compareWs.loadCountries(metaRecord, powerData?.byCountryFuel);
      if (shell.getState().environment === 'compare') {
        const freshOverlay = shell.getEnvironmentOverlay();
        if (freshOverlay) compareWs.renderInto(freshOverlay, metaRecord, citiesList, powerData?.byCountryFuel, cmpOpts);
      }
    } else if (env === 'markets') {
      const geoCtx = {
        eventsCount: feedCache.allEvents.length,
        highSeverityCount: feedCache.allEvents.filter((ev) => ev.severity >= 60).length,
      };
      quantMarketsWs.renderInto(overlay, geoCtx);
      await quantMarketsWs.loadData(false, () => {
        if (shell.getState().environment === 'markets') {
          const freshOverlay = shell.getEnvironmentOverlay();
          if (freshOverlay) {
            quantMarketsWs.renderInto(freshOverlay, {
              eventsCount: feedCache.allEvents.length,
              highSeverityCount: feedCache.allEvents.filter((ev) => ev.severity >= 60).length,
            });
          }
        }
      });
    } else if (env === 'monitor') {
      monitorWs.renderInto(
        overlay,
        metaRecord,
        feedCache.allEvents,
        (ev) => {
          shell.setState({ environment: 'explore' });
          selectEntity({ kind: 'event', event: ev });
        },
        (feed) => {
          const matchSrc = feedCache.liveVideoSources.find((s) => s.sourceId === feed.sourceId);
          shell.setState({ environment: 'explore', perspective: 'public_cameras', mobilePane: 'map' });
          if (matchSrc) {
            selectEntity({ kind: 'camera', camera: liveSourceToCameraRecord(matchSrc) });
          } else {
            selectEntity({
              kind: 'camera',
              camera: {
                id: feed.sourceId,
                label: feed.label,
                region: feed.countryName,
                countryIso2: feed.countryIso2,
                countryName: feed.countryName,
                lat: feed.lat,
                lon: feed.lon,
                category: feed.category as 'Road/Traffic',
                purposeNote: `${feed.label} (${feed.countryName})`,
                operator: feed.operator,
                officialSourceUrl: '',
                licenseTerms: feed.authorizedAnalysis ? 'Open Government / Public Feed' : 'Public Civic Broadcast',
                accessMethod: 'direct_https',
                format: 'hls',
                streamUrl: feed.streamUrl,
                corsPlayable: true,
                status: 'verified_working',
                lastCheckedAt: feed.lastCheckedAt || new Date().toISOString(),
              },
            });
          }
        },
      );
    } else if (env === 'threat') {
      const ctCallbacks = {
        onFlyTo: (lat: number, lon: number, label: string) => {
          shell.setState({ environment: 'explore', mobilePane: 'map' });
          globe?.flyTo(lat, lon, 4.4, 20);
          selectEntity({ kind: 'coord', label, lat, lon });
          window.setTimeout(() => globe?.resize(), 40);
        },
        onPlotHotspots: (hotspots: Array<{ lat: number; lon: number; label: string; severity: number }>) => {
          shell.setState({ environment: 'explore', perspective: 'events_crises', mobilePane: 'map' });
          const nowIso = new Date().toISOString();
          const threatEvents = hotspots.map((h, idx) => ({
            id: `ct-hotspot-${idx}`,
            title: h.label,
            category: 'geopolitics' as const,
            status: 'advisory' as const,
            severity: h.severity,
            confidence: 'high' as const,
            epistemicKind: 'derived_calc' as const,
            freshness: 'near_realtime' as const,
            firstObservedAt: nowIso,
            lastUpdatedAt: nowIso,
            lat: h.lat,
            lon: h.lon,
            radiusKm: 220,
            regionLabel: h.label,
            sourceIds: ['lattice_threat_fusion'],
            evidenceIds: [],
            uncertainties: ['Derived multi-sensor convergence score'],
            metrics: { threatScore: h.severity },
          }));
          globe?.updateState({ layers: { events: true }, data: { events: [...feedCache.allEvents, ...threatEvents] } });
          if (hotspots[0]) globe?.flyTo(hotspots[0].lat, hotspots[0].lon, 2.8, 16);
          window.setTimeout(() => globe?.resize(), 40);
        },
        onJumpToMarkets: () => {
          shell.setState({ environment: 'markets', mobilePane: 'map' });
          void renderActiveEnvironment();
        },
      };
      counterTerrorWs.renderInto(overlay, feedCache.allEvents, ctCallbacks);
      await counterTerrorWs.loadData(false, () => {
        if (shell.getState().environment === 'threat') {
          const freshOverlay = shell.getEnvironmentOverlay();
          if (freshOverlay) counterTerrorWs.renderInto(freshOverlay, feedCache.allEvents, ctCallbacks);
        }
      });
    } else if (env === 'saved') {
      savedWs.renderInto(overlay, (item) => {
        shell.setState({
          environment: 'explore',
          perspective: (item.perspective as LatticePerspectiveId) || 'global_overview',
          mobilePane: 'map',
        });
        selectEntity({ kind: 'coord', label: item.label, lat: item.lat, lon: item.lon });
      });
    }
  };

  const mountHlsStageIfNeeded = () => {
    if (shell.getState().inspectorTab !== 'overview' || selectedEntity?.kind !== 'camera' || selectedEntity.camera.format !== 'hls') {
      destroyActiveHlsPlayer();
      return;
    }
    const cam = selectedEntity.camera;
    const stageEl = shell.getInspectorBody()?.querySelector<HTMLElement>('#latticeHlsStage');
    if (!stageEl) return;
    if (activeHlsPlayer && activeHlsStreamId === cam.id) return;
    destroyActiveHlsPlayer();
    activeHlsStreamId = cam.id;
    activeHlsPlayer = new LiveHlsPlayerController(stageEl, {
      streamId: cam.id,
      sourceUrl: cam.streamUrl,
      proxiedUrl: `/api/cam?url=${encodeURIComponent(cam.streamUrl)}`,
      preferProxy: true,
    });
  };

  const renderCurrentInspector = (tab: InspectorSectionId = shell.getState().inspectorTab) => {
    if (!selectedEntity) return;
    const pos = getEntityLatLon(selectedEntity);
    const bodyEl = shell.getInspectorBody();
    const curCam = selectedEntity.kind === 'camera' ? selectedEntity.camera : null;
    const isSamePlayingHls =
      tab === 'overview' &&
      curCam !== null &&
      curCam.format === 'hls' &&
      activeHlsPlayer !== null &&
      activeHlsStreamId === curCam.id &&
      Boolean(bodyEl?.querySelector('#latticeHlsStage'));

    if (isSamePlayingHls && bodyEl && curCam) {
      const reconHost = bodyEl.querySelector('#inspectorReconSlot');
      if (reconHost) {
        reconHost.outerHTML = renderLiveSpatialReconSection(liveTelemetry, pos);
        wireReconActionButtons(bodyEl);
      }
      const probe = liveTelemetry?.hlsProbe?.streamId === curCam.id ? liveTelemetry.hlsProbe : undefined;
      const probeBtn = bodyEl.querySelector<HTMLButtonElement>('#btnVerifyHlsHealth');
      const badgeEl = bodyEl.querySelector<HTMLElement>('#hlsHealthBadge');
      const summaryEl = bodyEl.querySelector<HTMLElement>('#hlsProbeSummaryText');
      const auditEl = bodyEl.querySelector<HTMLElement>('#hlsLastAuditCell');
      if (probeBtn) {
        probeBtn.disabled = Boolean(probe?.loading);
        probeBtn.textContent = probe?.loading ? 'Probing...' : 'Verify Manifest Health';
      }
      if (badgeEl && probe) {
        badgeEl.textContent = probe.loading
          ? 'PROBING UPSTREAM .M3U8...'
          : probe.result
            ? `HEALTH: ${probe.result.playbackHealth}`
            : 'STREAM: ADAPTIVE HLS';
        const clr = probe.result
          ? probe.result.playbackHealth === 'LIVE'
            ? '#34d399'
            : probe.result.playbackHealth === 'ACCESS RESTRICTED'
              ? 'var(--tone-amber)'
              : 'var(--tone-alert)'
          : 'var(--neon-cyan)';
        badgeEl.style.color = clr;
        badgeEl.style.borderColor = clr;
      }
      if (summaryEl && probe?.result) {
        summaryEl.innerHTML = `<strong>${escapeHtml(probe.result.reason)}</strong> · ${probe.result.isMasterPlaylist ? `${probe.result.variantCount} variant(s)` : `${probe.result.segmentCount} active segment(s)`} · ${probe.result.latencyMs}ms upstream RTT.`;
      }
      if (auditEl && probe?.result?.checkedAt) {
        auditEl.textContent = `${probe.result.checkedAt.replace('T', ' ').slice(0, 19)} UTC`;
      }
      const vIntel = liveTelemetry?.videoIntel?.streamId === curCam.id ? liveTelemetry.videoIntel : undefined;
      const auth = isFeedProcessingAuthorized(curCam);
      const intelSlot = bodyEl.querySelector<HTMLElement>('#hlsIntelResultSlot');
      const analyzeBtn = bodyEl.querySelector<HTMLButtonElement>('#btnAnalyzeLiveFrame');
      const askBtn = bodyEl.querySelector<HTMLButtonElement>('#btnAskLiveFeed');
      if (analyzeBtn) {
        analyzeBtn.disabled = !auth || Boolean(vIntel?.loading);
        analyzeBtn.textContent = !auth ? 'HUD View' : vIntel?.loading ? 'Analyzing...' : 'Analyze Live Frame';
      }
      if (askBtn) {
        askBtn.disabled = !auth || Boolean(vIntel?.loading);
      }
      if (intelSlot) {
        intelSlot.innerHTML = renderLiveVideoIntelBody(auth, Boolean(vIntel?.loading), vIntel?.result);
      }
      return;
    }

    destroyActiveHlsPlayer();
    const rendered = renderEntityInspectorTab(selectedEntity, tab, {
      powerByCountryFuel: powerData?.byCountryFuel,
      allCities: citiesList,
      allPlants: powerData?.rows || [],
      allChokepoints: feedCache.chokepoints,
      allEvents: feedCache.allEvents,
      allCameras: feedCache.cameras,
      asyncCountryDetail,
      asyncPortSeries,
      liveTelemetry,
      liveVideoSources: feedCache.liveVideoSources,
      aiBrief: aiBriefState,
    });
    activeJumpTargets = rendered.jumpTargets;
    activeBriefMd = rendered.briefMarkdown;
    shell.setState({
      placeLabel: pos.label,
      placeSubtitle: pos.subtitle,
      inspectorCollapsed: false,
      inspectorCustomHtml: rendered.html,
      mobilePane: window.innerWidth <= 900 ? 'inspector' : shell.getState().mobilePane,
    });
    wireInspectorDynamicButtons();
    mountHlsStageIfNeeded();
  };

  const wireReconActionButtons = (body: HTMLElement) => {
    body.querySelector('#btnScanAirspace')?.addEventListener('click', async () => {
      if (!selectedEntity) return;
      const targetEntity = selectedEntity;
      const pos = getEntityLatLon(targetEntity);
      liveTelemetry = { ...(liveTelemetry || {}), airspaceLoading: true };
      renderCurrentInspector('overview');
      const tracks = await refreshAirspaceAt(pos.lat, pos.lon, 150, feedCache, globe);
      if (selectedEntity !== targetEntity) return;
      const zones = detectGnssIntegrityZones(tracks);
      const degCount = zones.reduce((acc, z) => acc + z.degradedAc, 0);
      globe?.updateState({
        layers: { flights: true },
        data: { flights: tracks, proximityCenter: { lat: pos.lat, lon: pos.lon, radiusKm: 278 } },
      });
      liveTelemetry = {
        ...(liveTelemetry || {}),
        airspaceLoading: false,
        localFlights: tracks,
        gnssDegradedCount: degCount,
      };
      renderCurrentInspector('overview');
    });

    body.querySelector('#btnFetchStac')?.addEventListener('click', async () => {
      if (!selectedEntity) return;
      const targetEntity = selectedEntity;
      const pos = getEntityLatLon(targetEntity);
      liveTelemetry = { ...(liveTelemetry || {}), stacLoading: true };
      renderCurrentInspector('overview');
      try {
        const res = await fetchStacFootprints(pos.lat, pos.lon);
        if (selectedEntity !== targetEntity) return;
        liveTelemetry = {
          ...(liveTelemetry || {}),
          stacLoading: false,
          stacScenes: res.value?.items || [],
        };
      } catch {
        liveTelemetry = { ...(liveTelemetry || {}), stacLoading: false, stacScenes: [] };
      }
      renderCurrentInspector('overview');
    });
  };

  const wireInspectorDynamicButtons = () => {
    const body = shell.getInspectorBody();
    if (!body) return;
    body.querySelectorAll<HTMLElement>('[data-rel-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-rel-jump') || '';
        const target = activeJumpTargets.get(id);
        if (!target) return;
        if (target.kind === 'city') selectEntity({ kind: 'city', city: target.city });
        else if (target.kind === 'plant') selectEntity({ kind: 'plant', plant: target.plant });
        else if (target.kind === 'chokepoint') selectEntity({ kind: 'chokepoint', ...target.cp });
        else if (target.kind === 'event') selectEntity({ kind: 'event', event: target.event });
      });
    });

    body.querySelector('#btnCopyBriefMd')?.addEventListener('click', async () => {
      const msgEl = body.querySelector('#inspectorActionMsg');
      try {
        await navigator.clipboard.writeText(activeBriefMd);
        if (msgEl) msgEl.textContent = 'Markdown brief copied to clipboard.';
      } catch {
        if (msgEl) msgEl.textContent = 'Brief generated cleanly (clipboard unavailable in headless mode).';
      }
    });

    body.querySelector('#btnSaveEntityView')?.addEventListener('click', () => {
      const msgEl = body.querySelector('#inspectorActionMsg');
      if (!selectedEntity) return;
      const pos = getEntityLatLon(selectedEntity);
      saveInvestigationEntry({
        label: pos.label,
        lat: pos.lat,
        lon: pos.lon,
        savedAt: new Date().toISOString(),
        perspective: shell.getState().perspective,
      });
      if (msgEl) msgEl.textContent = `Saved "${pos.label}" to Saved Work.`;
    });

    body.querySelector('#btnRunAiBrief')?.addEventListener('click', async () => {
      if (!selectedEntity) return;
      const targetEntity = selectedEntity;
      const pos = getEntityLatLon(targetEntity);
      aiBriefState = { loading: true };
      renderCurrentInspector('evidence');
      try {
        const evidence = [
          { id: 'E-1', entity: pos.label, coords: `${pos.lat.toFixed(3)}, ${pos.lon.toFixed(3)}`, weather: liveTelemetry?.weatherText || 'Unavailable' },
          { id: 'E-2', newsCount: liveTelemetry?.newsItems?.length || 0, aqi: liveTelemetry?.aqiText || 'Unavailable' },
        ];
        const aiRes = await queryLatticeAiBrief({
          mode: 'qa',
          prompt: `Provide situational context and environmental background for ${pos.label}.`,
          evidence,
        });
        if (selectedEntity !== targetEntity) return;
        aiBriefState = {
          loading: false,
          providerUsed: aiRes.providerUsed,
          text: aiRes.text,
        };
      } catch {
        aiBriefState = { loading: false, providerUsed: 'offline', text: 'Failed to reach external AI router.' };
      }
      renderCurrentInspector('evidence');
    });

    body.querySelector('#btnWatchHlsFeed')?.addEventListener('click', () => {
      if (selectedEntity?.kind !== 'camera' || selectedEntity.camera.format !== 'hls') return;
      const res = toggleWatchedCamera(selectedEntity.camera);
      const btn = body.querySelector<HTMLButtonElement>('#btnWatchHlsFeed');
      if (btn) {
        btn.classList.toggle('active', res.watched);
        btn.textContent = res.watched ? 'Watching' : 'Watch Feed';
      }
      updateHudAndBadges();
    });

    body.querySelector('#btnVerifyHlsHealth')?.addEventListener('click', async () => {
      if (selectedEntity?.kind !== 'camera' || selectedEntity.camera.format !== 'hls') return;
      const targetEntity = selectedEntity;
      const cam = selectedEntity.camera;
      liveTelemetry = {
        ...(liveTelemetry || {}),
        hlsProbe: { streamId: cam.id, loading: true },
      };
      renderCurrentInspector('overview');
      const res = await verifyLiveStreamManifest({ streamUrl: cam.streamUrl });
      if (selectedEntity !== targetEntity) return;
      liveTelemetry = {
        ...(liveTelemetry || {}),
        hlsProbe: { streamId: cam.id, loading: false, result: res },
      };
      renderCurrentInspector('overview');
    });

    const runStage5VideoAnalysis = async (customQuestion?: string) => {
      if (selectedEntity?.kind !== 'camera' || selectedEntity.camera.format !== 'hls') return;
      const targetEntity = selectedEntity;
      const cam = selectedEntity.camera;
      liveTelemetry = {
        ...(liveTelemetry || {}),
        videoIntel: { streamId: cam.id, loading: true },
      };
      renderCurrentInspector('overview');
      const res = await analyzeAuthorizedLiveFeed({
        videoEl: activeHlsPlayer?.getVideoElement() || null,
        frameDataUrl: activeHlsPlayer?.captureFrameDataUrl() || null,
        camera: cam,
        weatherText: liveTelemetry?.weatherText,
        aqiText: liveTelemetry?.aqiText,
        question: customQuestion,
      });
      if (selectedEntity !== targetEntity) return;
      if (isCameraWatched(cam.id)) {
        const watchedEntry = loadWatchedVideoFeeds().find((f) => f.sourceId === cam.id);
        if (watchedEntry) {
          const foundInc = evaluateWatchedVideoConditions({
            feed: watchedEntry,
            pixelMetrics: res.pixelMetrics,
            events: feedCache.allEvents,
          });
          if (foundInc.length) {
            appendDeduplicatedIncidents(foundInc);
            updateHudAndBadges();
          }
        }
      }
      liveTelemetry = {
        ...(liveTelemetry || {}),
        videoIntel: { streamId: cam.id, loading: false, result: res },
      };
      renderCurrentInspector('overview');
    };

    body.querySelectorAll<HTMLElement>('[data-vintel-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const promptText = btn.getAttribute('data-vintel-preset') || '';
        const inp = body.querySelector<HTMLInputElement>('#hlsQaInput');
        if (inp) inp.value = promptText;
        void runStage5VideoAnalysis(promptText);
      });
    });

    body.querySelector('#btnAnalyzeLiveFrame')?.addEventListener('click', () => {
      const q = body.querySelector<HTMLInputElement>('#hlsQaInput')?.value || '';
      void runStage5VideoAnalysis(q);
    });
    body.querySelector('#btnAskLiveFeed')?.addEventListener('click', () => {
      const q = body.querySelector<HTMLInputElement>('#hlsQaInput')?.value || '';
      void runStage5VideoAnalysis(q);
    });
    body.querySelector<HTMLInputElement>('#hlsQaInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void runStage5VideoAnalysis((e.target as HTMLInputElement).value);
      }
    });

    body.querySelector('#btnRefreshCamera')?.addEventListener('click', () => {
      if (selectedEntity?.kind !== 'camera') return;
      const baseSrc = formatCameraMediaSrc(selectedEntity.camera);
      const sep = baseSrc.includes('?') ? '&' : '?';
      const img = body.querySelector<HTMLImageElement>('#latticeCamPreviewImg');
      const stamp = body.querySelector('#camRefreshStamp');
      if (img) {
        img.style.display = 'block';
        const err = img.nextElementSibling;
        if (err) err.setAttribute('hidden', 'true');
        img.src = `${baseSrc}${sep}_t=${Date.now()}`;
      }
      if (stamp) stamp.textContent = `Refreshed ${new Date().toISOString().slice(11, 19)} UTC`;
    });

    wireReconActionButtons(body);
  };

  const loadLocationLiveTelemetry = async (target: SelectedLatticeEntity, lat: number, lon: number, newsQuery: string) => {
    liveTelemetry = { ...(liveTelemetry || {}), loading: true };
    if (shell.getState().inspectorTab === 'overview') renderCurrentInspector('overview');

    const [wxJson, elevRes, newsJson, omms, tacRecon] = await Promise.all([
      fetchJsonSafe<{
        weather?: { temperature_2m?: number; wind_speed_10m?: number; cloud_cover?: number };
        air?: { us_aqi?: number; pm2_5?: number };
      }>(`/api/v1/weather?lat=${lat}&lon=${lon}`),
      fetchElevationPath([lat], [lon]).catch(() => ({ elevation: [] as number[] })),
      newsQuery
        ? fetchJsonSafe<{ items?: Array<{ title: string; link: string; pubDate: string; source: string }> }>(
            `/api/v1/news?q=${encodeURIComponent(newsQuery)}`,
          )
        : Promise.resolve(null),
      loadSatelliteOmms(feedCache),
      fetchTacticalRecon(lat, lon).catch(() => null),
    ]);

    if (selectedEntity !== target) return;

    const cur = wxJson?.weather;
    const weatherText =
      cur?.temperature_2m !== undefined
        ? `${cur.temperature_2m}°C · Wind ${cur.wind_speed_10m ?? '--'} km/h · Cloud ${cur.cloud_cover ?? '--'}%`
        : 'Unavailable';
    const aqiText =
      wxJson?.air?.us_aqi !== undefined
        ? `US AQI ${wxJson.air.us_aqi} (PM2.5 ${wxJson.air.pm2_5 ?? '--'})`
        : 'Unavailable';
    const elevationM = Array.isArray(elevRes?.elevation) && typeof elevRes.elevation[0] === 'number' ? elevRes.elevation[0] : null;
    const overpasses = omms.length ? findOverpasses(omms, lat, lon, 1600, 3, new Date()) : [];

    liveTelemetry = {
      ...(liveTelemetry || {}),
      loading: false,
      weatherText,
      aqiText,
      elevationM,
      overpasses: overpasses.map((op) => ({ name: op.name, noradId: op.noradId, etaMin: op.etaMin, distKm: op.distKm })),
      newsItems: newsJson?.items || [],
      tacticalRecon: tacRecon,
    };
    renderCurrentInspector(shell.getState().inspectorTab);
  };

  const selectEntity = (ent: SelectedLatticeEntity) => {
    destroyActiveHlsPlayer();
    selectedEntity = ent;
    asyncCountryDetail = undefined;
    asyncPortSeries = undefined;
    liveTelemetry = undefined;
    aiBriefState = undefined;
    const pos = getEntityLatLon(ent);
    const zoomTarget =
      ent.kind === 'country'
        ? 4.2
        : ent.kind === 'plant' || ent.kind === 'camera'
          ? 7.8
          : ent.kind === 'city' || ent.kind === 'flight'
            ? 6.6
            : ent.kind === 'coord'
              ? 13.5
              : ent.kind === 'sat'
                ? 2.8
                : 5.5;

    if (ent.kind === 'country' && ent.country) {
      globe?.highlightCountry(ent.country.numId);
      globe?.updateState({ data: { proximityCenter: null } });
    } else if (ent.kind === 'sat') {
      globe?.highlightCountry('');
      globe?.updateState({
        data: { proximityCenter: { lat: pos.lat, lon: pos.lon, radiusKm: Math.min(2600, ent.sat.swathRadiusKm) } },
      });
    } else {
      globe?.highlightCountry('');
      globe?.updateState({
        data: { proximityCenter: { lat: pos.lat, lon: pos.lon, radiusKm: 120 } },
      });
    }
    globe?.flyTo(pos.lat, pos.lon, zoomTarget, ent.kind === 'country' || ent.kind === 'sat' ? 16 : 24);

    if (ent.kind === 'sat') {
      renderCurrentInspector('overview');
      return;
    }

    const newsQ =
      ent.kind === 'country'
        ? ent.meta?.name || pos.label
        : ent.kind === 'city'
          ? `${ent.city.name} ${ent.city.country}`
          : ent.kind === 'chokepoint'
            ? ent.name
            : '';

    void loadLocationLiveTelemetry(ent, pos.lat, pos.lon, newsQ);

    if (ent.kind === 'country' && ent.meta) {
      const targetMeta = ent.meta;
      asyncCountryDetail = { loading: true };
      renderCurrentInspector('overview');
      void fetchCountryIntelBundle(targetMeta)
        .then((bundle) => {
          if (bundle.cancelled || selectedEntity?.kind !== 'country' || selectedEntity.meta?.iso2 !== targetMeta.iso2) return;
          const mData = bundle.macroRes.data as { gdpPerCap?: number; inflation?: number } | null;
          const wxData = bundle.weatherRes.data as {
            weather?: { temperature_2m?: number; wind_speed_10m?: number };
            current?: { temperature_2m?: number; wind_speed_10m?: number };
          } | null;
          const wxCur = wxData?.weather || wxData?.current;
          const iodaData = bundle.iodaRes.data as { events?: unknown[] } | null;
          asyncCountryDetail = {
            loading: false,
            gdpPerCap: mData?.gdpPerCap ? `$${formatTabularNum(mData.gdpPerCap, 0)}` : 'Unavailable',
            inflation: mData?.inflation !== undefined ? `${mData.inflation.toFixed(1)}%` : 'Unavailable',
            weatherSummary:
              wxCur?.temperature_2m !== undefined
                ? `${wxCur.temperature_2m}°C · Wind ${wxCur.wind_speed_10m ?? '--'} km/h`
                : 'Unavailable',
            iodaEventsCount: Array.isArray(iodaData?.events) ? iodaData.events.length : null,
          };
          if (shell.getState().inspectorTab === 'overview') renderCurrentInspector('overview');
        })
        .catch(() => {
          asyncCountryDetail = { loading: false };
          if (shell.getState().inspectorTab === 'overview') renderCurrentInspector('overview');
        });
      return;
    }

    if (ent.kind === 'chokepoint') {
      const targetPortId = ent.portid;
      asyncPortSeries = { loading: true };
      renderCurrentInspector('overview');
      void fetchChokepointSeries(targetPortId)
        .then((res) => {
          if (selectedEntity?.kind !== 'chokepoint' || selectedEntity.portid !== targetPortId) return;
          const series = res.value?.series || [];
          const latest = series[series.length - 1];
          asyncPortSeries = {
            loading: false,
            latestDate: latest?.date,
            nTotal: latest?.nTotal,
            nCargo: latest?.nCargo,
            nTanker: latest?.nTanker,
          };
          if (shell.getState().inspectorTab === 'overview') renderCurrentInspector('overview');
        })
        .catch(() => {
          asyncPortSeries = { loading: false };
          if (shell.getState().inspectorTab === 'overview') renderCurrentInspector('overview');
        });
      return;
    }

    renderCurrentInspector('overview');
  };

  const applyTimelineWindow = (windowHours: 24 | 168 | 720, offsetPct: number) => {
    const nowMs = Date.now();
    const spanMs = windowHours * 3_600_000;
    const cutoffMs = nowMs - ((100 - offsetPct) / 100) * spanMs;
    const startMs = cutoffMs - spanMs;

    const filtered = feedCache.allEvents.filter((ev) => {
      const t = Date.parse(ev.firstObservedAt);
      if (!Number.isFinite(t)) return true;
      return t >= startMs && t <= cutoffMs;
    });

    globe?.updateState({
      data: {
        terminatorRing: computeSolarTerminatorPolygon(new Date(cutoffMs)).ring,
        events: filtered,
      },
    });

    const hoursAgo = Math.round((nowMs - cutoffMs) / 3_600_000);
    const winTag = windowHours === 24 ? '24h' : windowHours === 168 ? '7d' : '30d';
    const offsetNote = hoursAgo > 0 ? `-${hoursAgo}h cutoff` : `${winTag} live window`;
    shell.setState({
      timelineCaption: `${offsetNote} · ${filtered.length} events`,
    });
  };

  const runLivePulseSync = async (force = false) => {
    try {
      const persp = shell.getState().perspective;
      await refreshGlobalLiveStreams(feedCache, persp, globe, force);
      if (persp === 'aviation' && globe) {
        const c = globe.getCenter();
        await refreshAirspaceAt(c.lat, c.lon, 240, feedCache, globe);
      }
      palette.updateIndex({ events: feedCache.allEvents, chokepoints: feedCache.chokepoints });
      const st = shell.getState();
      applyTimelineWindow(st.timeWindowHours, st.timelineOffsetPct);
      updateHudAndBadges();
    } catch {}
  };

  const palette = new CommandPalette(
    { countriesMeta: {}, cities: [], chokepoints: [], powerPlants: [], events: [] },
    {
      onSelectHit: (hit: RankedSearchHit) => {
        const a = hit.action;
        if (a.kind === 'country') {
          const c = countries.find((x) => x.numId === a.country.numCode);
          selectEntity({ kind: 'country', country: c, meta: a.country, lat: a.country.lat, lon: a.country.lon });
        } else if (a.kind === 'city') {
          selectEntity({ kind: 'city', city: a.city });
        } else if (a.kind === 'chokepoint') {
          const cp = feedCache.chokepoints.find((x) => x.portid === a.portid);
          if (cp) selectEntity({ kind: 'chokepoint', ...cp });
        } else if (a.kind === 'event') {
          const ev = feedCache.allEvents.find((x) => x.id === a.eventId);
          if (ev) selectEntity({ kind: 'event', event: ev });
        } else if (a.kind === 'coord') {
          selectEntity({ kind: 'coord', label: a.label, lat: a.lat, lon: a.lon });
        }
      },
      onExecuteSpatialCommand: (dossier) => {
        shell.setState({
          environment: 'explore',
          perspective: dossier.recommendedPerspective,
          mobilePane: 'map',
        });
        triggerPerspective(dossier.recommendedPerspective);
        const layerPatch: Record<string, boolean> = {};
        for (const k of dossier.recommendedLayers) layerPatch[k] = true;
        globe?.updateState({ layers: layerPatch });
        if (dossier.targetPlace) {
          selectEntity({
            kind: 'coord',
            label: dossier.targetPlace.label,
            lat: dossier.targetPlace.lat,
            lon: dossier.targetPlace.lon,
          });
        } else if (dossier.metrics.peakEvent) {
          selectEntity({ kind: 'event', event: dossier.metrics.peakEvent });
        }
      },
      onInspectLiveVideo: (src) => {
        shell.setState({ environment: 'explore', perspective: 'public_cameras', mobilePane: 'map' });
        triggerPerspective('public_cameras');
        selectEntity({ kind: 'camera', camera: liveSourceToCameraRecord(src) });
      },
    },
  );

  const triggerPerspective = (perspId: LatticePerspectiveId) => {
    shell.setState({ radarPlaying: false });
    void activatePerspectiveFeeds(
      perspId,
      globe,
      feedCache,
      () => {
        palette.updateIndex({ events: feedCache.allEvents, chokepoints: feedCache.chokepoints });
        const st = shell.getState();
        applyTimelineWindow(st.timeWindowHours, st.timelineOffsetPct);
        updateHudAndBadges();
      },
      (cams) => {
        const st = shell.getState();
        const filteredCams = filterVerifiedCameras(cams, {
          category: st.cameraCategoryFilter,
          status: st.cameraStatusFilter,
        });
        globe?.updateState({ data: { cameras: filteredCams } });
        updateHudAndBadges();
      },
      metaRecord,
    ).then((hudText) => {
      shell.setState({ liveHudNote: hudText });
    });
  };

  const openWorkspaceHome = () => {
    shell.setState({ environment: 'explore', mobilePane: 'map' });
    window.setTimeout(() => globe?.resize(), 40);
  };

  const shell = new LatticeShell(
    root,
    {
      environment: 'explore',
      perspective: 'global_overview',
      basemap: 'carto',
      projection: 'globe',
      inspectorCollapsed: true,
      railCollapsed: false,
      timeWindowHours: 168,
    },
    {
      onOpenSearch: () => palette.open(),
      onOpenSources: () => sourcesModal.open(),
      onInspectorTabChange: (tab) => renderCurrentInspector(tab),
      onPerspectiveChange: triggerPerspective,
      onCameraFilterChange: (category, status) => {
        const filteredCams = filterVerifiedCameras(feedCache.cameras, { category, status });
        globe?.updateState({ data: { cameras: filteredCams } });
      },
      onBasemapChange: (basemap: BasemapId) => globe?.setBasemap(basemap),
      onProjectionChange: (proj) => globe?.setProjection(proj),
      onLayerToggle: (key, enabled) => {
        if (key === 'cities') {
          globe?.setCitiesVisible(enabled);
          return;
        }
        const patch: Record<string, boolean> = {};
        if (
          key === 'events' ||
          key === 'chokepoints' ||
          key === 'plants' ||
          key === 'cables' ||
          key === 'terminator' ||
          key === 'ais' ||
          key === 'buoys' ||
          key === 'flights' ||
          key === 'sats' ||
          key === 'cameras'
        ) {
          patch[key] = enabled;
          globe?.updateState({ layers: patch });
        }
      },
      onOpacityChange: (pct) => globe?.setOverlayOpacity(pct),
      onThemeChange: (theme) => globe?.setTheme(theme),
      onTimeWindowChange: (hours, offsetPct) => applyTimelineWindow(hours, offsetPct),
      onTimelineScrub: (offsetPct, hours) => applyTimelineWindow(hours, offsetPct),
      onProbeModeChange: (enabled) => globe?.setPickCoordinateMode(enabled),
      onGlobeSpinToggle: (spinning) => globe?.setAutoSpin(spinning),
      onSyncNow: () => void runLivePulseSync(true),
      onResetGlobal: () => {
        destroyActiveHlsPlayer();
        selectedEntity = null;
        globe?.updateState({ data: { proximityCenter: null, arcs: [] } });
        globe?.resetGlobalView();
      },
      onCloseInspector: () => {
        destroyActiveHlsPlayer();
        selectedEntity = null;
        globe?.highlightCountry('');
        globe?.updateState({ data: { proximityCenter: null } });
      },
      onEnvironmentChange: (env) => {
        if (env === 'explore') {
          window.setTimeout(() => globe?.resize(), 40);
        } else {
          void renderActiveEnvironment();
        }
      },
      onReturnWorkspaceHome: openWorkspaceHome,
      onOpenVideoExplorer: async () => {
        if (!feedCache.liveVideoSources.length) {
          feedCache.liveVideoSources = await loadLiveVideoRegistry(metaRecord);
        }
        const iso = selectedEntity?.kind === 'country' ? selectedEntity.meta?.iso2 || 'ALL' : 'ALL';
        videoExplorer.setCallbacks({
          onInspectSource: (src) => selectEntity({ kind: 'camera', camera: liveSourceToCameraRecord(src) }),
          onLocateOnGlobe: (src) => {
            shell.setState({ environment: 'explore', perspective: 'public_cameras', mobilePane: 'map' });
            triggerPerspective('public_cameras');
            selectEntity({ kind: 'camera', camera: liveSourceToCameraRecord(src) });
          },
        });
        videoExplorer.open(feedCache.liveVideoSources, metaRecord, iso);
      },
    },
  );

  shell.mount();

  const wireHost = shell.getNewsWireMount();
  if (wireHost) {
    newsWire.setCallbacks((headlineQuery) => {
      const cleanToken = headlineQuery
        .split(/[\s\-:]+/)
        .find((w) => w.length >= 4 && /^[A-Z]/.test(w)) || '';
      palette.open(cleanToken);
    });
    newsWire.mountInto(wireHost);
  }

  const mapHost = shell.getMapContainer();
  if (!mapHost) return;

  const { GlobeWorkspace } = await import('./map/GlobeWorkspace');
  globe = new GlobeWorkspace(mapHost, {
    onHover: (txt) => shell.setState({ cursorTelemetry: txt }),
    onCameraMove: (cam) => {
      shell.setState({
        cursorTelemetry: `${cam.lat.toFixed(2)}°, ${cam.lon.toFixed(2)}° · Alt ${formatTabularNum(cam.altKm, 0)} km`,
      });
      if (shell.getState().perspective === 'aviation' && globe) {
        const now = Date.now();
        const farEnough =
          !lastAdsbScan || haversineKm(lastAdsbScan.lat, lastAdsbScan.lon, cam.lat, cam.lon) > 180;
        if (farEnough && (!lastAdsbScan || now - lastAdsbScan.ts > 6500)) {
          lastAdsbScan = { lat: cam.lat, lon: cam.lon, ts: now };
          void refreshAirspaceAt(cam.lat, cam.lon, 240, feedCache, globe).then(() => updateHudAndBadges());
        }
      }
    },
    onSelectCountry: (country, meta, clickLat, clickLon) =>
      selectEntity({ kind: 'country', country, meta, lat: clickLat, lon: clickLon }),
    onSelectCity: (city: CityFeatureItem) =>
      selectEntity({
        kind: 'city',
        city: { name: city.name, country: city.country, iso2: city.iso2, lat: city.lat, lon: city.lon, pop: city.pop ?? 0, capital: city.capital },
      }),
    onSelectEvent: (ev) => selectEntity({ kind: 'event', event: ev }),
    onSelectChokepoint: (cp) => selectEntity({ kind: 'chokepoint', ...cp }),
    onSelectPlant: (p) => selectEntity({ kind: 'plant', plant: p }),
    onSelectCamera: (cam) => selectEntity({ kind: 'camera', camera: cam }),
    onSelectFlight: (flight) => selectEntity({ kind: 'flight', flight }),
    onSelectSat: (sat) => selectEntity({ kind: 'sat', sat }),
    onSelectBuoy: (buoy) => selectEntity({ kind: 'buoy', buoy }),
    onSelectAis: (ais) => selectEntity({ kind: 'ais', ais }),
    onPickCoordinate: (lat, lon) =>
      selectEntity({
        kind: 'coord',
        label: `Anchor ${lat.toFixed(3)}°, ${lon.toFixed(3)}°`,
        lat,
        lon,
      }),
    onFpsSample: () => {},
  });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => globe?.resize());
    ro.observe(mapHost);
  }

  void loadSourceRegistryFromServer().catch(() => []);

  const [topoJson, metaJson, citiesJson, plantsJson, quakesJson, portwatchJson] = await Promise.all([
    fetchJsonSafe<Parameters<typeof decodeWorldTopology>[0]>('/data/world_topology.json'),
    fetchJsonSafe<Record<string, CountryMeta>>('/data/countries_meta.json'),
    fetchJsonSafe<CityGazetteerEntry[]>('/data/cities_gazetteer.json'),
    fetchJsonSafe<PowerPlantsPayload>('/data/power_plants.json'),
    fetchJsonSafe<{ usgs?: RawQuakeItem[]; emsc?: RawQuakeItem[] }>('/api/v1/quakes'),
    fetchJsonSafe<{ chokepoints?: Array<{ portid: string; name: string; country: string; lat: number; lon: number }> }>('/api/v1/portwatch'),
  ]);

  if (topoJson && metaJson) {
    metaRecord = metaJson;
    countries = decodeWorldTopology(topoJson);
    globe.setCountries(countries, metaRecord);
  }

  if (citiesJson) {
    citiesList = citiesJson;
    const capitalSet = new Set(
      Object.values(metaRecord)
        .map((m) => `${m.iso2}:${(m.capital || '').toLowerCase()}`)
        .filter((x) => !x.endsWith(':')),
    );
    globe.setCities(
      citiesJson.map((c) => ({
        name: c.name,
        country: c.country,
        iso2: c.iso2,
        lat: c.lat,
        lon: c.lon,
        pop: c.pop,
        capital: capitalSet.has(`${c.iso2}:${c.name.toLowerCase()}`),
      })),
    );
  }

  if (plantsJson) powerData = plantsJson;
  feedCache.chokepoints = portwatchJson?.chokepoints || [];
  feedCache.allEvents = quakesJson
    ? normalizeGlobalEvents({ usgs: quakesJson.usgs || [], emsc: quakesJson.emsc || [] }).events
    : [];

  palette.updateIndex({
    countriesMeta: metaRecord,
    cities: citiesList,
    chokepoints: feedCache.chokepoints,
    powerPlants: plantsJson?.rows || [],
    events: feedCache.allEvents,
  });

  globe.updateState({
    data: {
      plants: plantsJson?.rows || [],
      chokepoints: feedCache.chokepoints,
    },
  });
  applyTimelineWindow(shell.getState().timeWindowHours, shell.getState().timelineOffsetPct);
  updateHudAndBadges();

  // Pre-warm HLS runtime cleanly in idle slice + preload live video registry
  window.setTimeout(() => {
    void preloadHlsRuntime();
  }, 1500);
  void loadLiveVideoRegistry(metaRecord).then((hlsFeeds) => {
    feedCache.liveVideoSources = hlsFeeds;
    palette.updateVideoSources(hlsFeeds);
  });

  // Real-time background telemetry heartbeat (60s), 2s J2 orbital propagation tick & radar frame animation
  window.setInterval(() => {
    if (shell.getState().liveSyncEnabled) {
      void runLivePulseSync(false);
    }
  }, 60_000);

  window.setInterval(() => {
    if (shell.getState().perspective === 'space_earth_obs' && feedCache.satOmms.length > 0) {
      stepOrbitalPropagation(feedCache, globe);
    }
  }, 2000);

  window.setInterval(() => {
    if (shell.getState().radarPlaying && shell.getState().perspective === 'climate_hazards') {
      const utcTick = stepRadarAnimationFrame(feedCache, globe);
      if (utcTick) {
        shell.setState({ liveHudNote: `RainViewer radar loop · ${utcTick} UTC` });
      }
    }
  }, 1100);
}

if (typeof document !== 'undefined') {
  void bootLattice();
}
