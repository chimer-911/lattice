import type { LatticeEnvironmentId, LatticePerspectiveId } from '../core/entities';
import { renderLatticeEmblemSvg } from '../core/brand';
import { escapeHtml } from '../core/format';
import { formatLocalAndUtc } from '../core/model';
import type { BasemapId } from '../map/GlobeWorkspace';
import { LATTICE_PERSPECTIVES, getPerspectiveDef } from './perspectives';

export type InspectorSectionId = 'overview' | 'chronology' | 'relationships' | 'evidence';
export type MobilePaneId = 'map' | 'perspectives' | 'inspector';

export interface EnvironmentTabDef {
  id: LatticeEnvironmentId;
  label: string;
  shortcut: string;
}

export const LATTICE_ENVIRONMENTS: EnvironmentTabDef[] = [
  { id: 'explore', label: 'Explore', shortcut: '1' },
  { id: 'investigate', label: 'Investigate', shortcut: '2' },
  { id: 'compare', label: 'Compare', shortcut: '3' },
  { id: 'markets', label: 'Markets', shortcut: '4' },
  { id: 'monitor', label: 'Monitor', shortcut: '5' },
  { id: 'threat', label: 'Counter-Terror', shortcut: '6' },
  { id: 'saved', label: 'Saved Work', shortcut: '7' },
];

export interface LayerToggleItem {
  key: string;
  label: string;
  enabled: boolean;
}

export interface LatticeShellState {
  theme: 'dark' | 'light';
  environment: LatticeEnvironmentId;
  perspective: LatticePerspectiveId;
  basemap: BasemapId;
  projection: 'globe' | 'mercator';
  inspectorTab: InspectorSectionId;
  railCollapsed: boolean;
  inspectorCollapsed: boolean;
  legendOpen: boolean;
  mobilePane: MobilePaneId;
  timeWindowHours: 24 | 168 | 720;
  timelineOffsetPct: number;
  placeLabel: string;
  placeSubtitle: string;
  cursorTelemetry: string;
  layerOpacityPct: number;
  layerToggles: LayerToggleItem[];
  inspectorCustomHtml: string | null;
  timelineCaption: string;
  cameraCategoryFilter: string;
  cameraStatusFilter: string;
  liveSyncEnabled: boolean;
  probeCoordActive: boolean;
  radarPlaying: boolean;
  globeSpinning: boolean;
  liveHudNote: string;
  monitorAlertCount: number;
}

export interface LatticeShellCallbacks {
  onEnvironmentChange?: (env: LatticeEnvironmentId) => void;
  onPerspectiveChange?: (persp: LatticePerspectiveId) => void;
  onBasemapChange?: (basemap: BasemapId) => void;
  onProjectionChange?: (proj: 'globe' | 'mercator') => void;
  onLayerToggle?: (key: string, enabled: boolean) => void;
  onCameraFilterChange?: (category: string, status: string) => void;
  onOpacityChange?: (pct: number) => void;
  onResetGlobal?: () => void;
  onCloseInspector?: () => void;
  onInspectorTabChange?: (tab: InspectorSectionId) => void;
  onOpenSearch?: () => void;
  onOpenSources?: () => void;
  onTimeWindowChange?: (hours: 24 | 168 | 720, offsetPct: number) => void;
  onTimelineScrub?: (offsetPct: number, hours: 24 | 168 | 720) => void;
  onThemeChange?: (theme: 'dark' | 'light') => void;
  onLiveSyncToggle?: (enabled: boolean) => void;
  onSyncNow?: () => void;
  onProbeModeChange?: (enabled: boolean) => void;
  onRadarPlayToggle?: (playing: boolean) => void;
  onGlobeSpinToggle?: (spinning: boolean) => void;
  onReturnWorkspaceHome?: () => void;
  onOpenVideoExplorer?: () => void;
}

const DEFAULT_LAYER_LABELS: Record<string, string> = {
  events: 'Seismic & hazards',
  chokepoints: 'Maritime chokepoints',
  terminator: 'Solar terminator',
  cities: 'World cities',
  plants: 'Power plants (WRI)',
  cables: 'Subsea cables',
  firms: 'Thermal anomalies',
  gdacs: 'Official disaster bulletins',
  ais: 'Baltic open AIS',
  buoys: 'Marine buoys',
  cameras: 'Audited public cameras',
};

export class LatticeShell {
  private root: HTMLElement;
  private state: LatticeShellState;
  private callbacks: LatticeShellCallbacks;
  private clockTimer: number | null = null;
  private boundShortcuts = false;

  constructor(
    root: HTMLElement,
    initial: Partial<LatticeShellState> = {},
    callbacks: LatticeShellCallbacks = {},
  ) {
    this.root = root;
    this.callbacks = callbacks;
    const initPersp = initial.perspective ?? 'global_overview';
    this.state = {
      theme: initial.theme ?? 'dark',
      environment: initial.environment ?? 'explore',
      perspective: initPersp,
      basemap: initial.basemap ?? 'carto',
      projection: initial.projection ?? 'globe',
      inspectorTab: initial.inspectorTab ?? 'overview',
      railCollapsed: initial.railCollapsed ?? false,
      inspectorCollapsed: initial.inspectorCollapsed ?? true,
      legendOpen: initial.legendOpen ?? false,
      mobilePane: initial.mobilePane ?? 'map',
      timeWindowHours: initial.timeWindowHours ?? 168,
      timelineOffsetPct: initial.timelineOffsetPct ?? 100,
      placeLabel: initial.placeLabel ?? '',
      placeSubtitle: initial.placeSubtitle ?? '',
      cursorTelemetry: initial.cursorTelemetry ?? 'Hover globe to inspect coordinates',
      layerOpacityPct: initial.layerOpacityPct ?? 90,
      layerToggles: initial.layerToggles ?? this.buildTogglesForPerspective(initPersp),
      inspectorCustomHtml: initial.inspectorCustomHtml ?? null,
      timelineCaption: initial.timelineCaption ?? '',
      cameraCategoryFilter: initial.cameraCategoryFilter ?? 'ALL',
      cameraStatusFilter: initial.cameraStatusFilter ?? 'verified_working',
      liveSyncEnabled: initial.liveSyncEnabled ?? true,
      probeCoordActive: initial.probeCoordActive ?? false,
      radarPlaying: initial.radarPlaying ?? false,
      globeSpinning: initial.globeSpinning ?? true,
      liveHudNote: initial.liveHudNote ?? '',
      monitorAlertCount: initial.monitorAlertCount ?? 0,
    };
    document.documentElement.setAttribute('data-theme', this.state.theme);
  }

  private buildTogglesForPerspective(perspId: LatticePerspectiveId): LayerToggleItem[] {
    const def = getPerspectiveDef(perspId);
    const items: LayerToggleItem[] = [
      { key: 'cities', label: 'World cities', enabled: true },
    ];
    for (const key of def.layers) {
      if (!items.some((x) => x.key === key)) {
        items.push({ key, label: DEFAULT_LAYER_LABELS[key] || key, enabled: true });
      }
    }
    return items;
  }

  getState(): LatticeShellState {
    return { ...this.state };
  }

  setState(patch: Partial<LatticeShellState>): void {
    const needsStructuralRender =
      patch.theme !== undefined ||
      patch.environment !== undefined ||
      patch.perspective !== undefined ||
      patch.basemap !== undefined ||
      patch.projection !== undefined ||
      patch.inspectorTab !== undefined ||
      patch.railCollapsed !== undefined ||
      patch.inspectorCollapsed !== undefined ||
      patch.legendOpen !== undefined ||
      patch.mobilePane !== undefined ||
      patch.timeWindowHours !== undefined ||
      patch.placeLabel !== undefined ||
      patch.placeSubtitle !== undefined ||
      patch.layerToggles !== undefined ||
      patch.inspectorCustomHtml !== undefined ||
      patch.cameraCategoryFilter !== undefined ||
      patch.cameraStatusFilter !== undefined ||
      patch.liveSyncEnabled !== undefined ||
      patch.probeCoordActive !== undefined ||
      patch.radarPlaying !== undefined;

    if (patch.perspective && patch.perspective !== this.state.perspective && !patch.layerToggles) {
      patch = { ...patch, layerToggles: this.buildTogglesForPerspective(patch.perspective) };
    }

    const prevEnv = this.state.environment;
    this.state = { ...this.state, ...patch };
    if (patch.theme) {
      document.documentElement.setAttribute('data-theme', this.state.theme);
      this.callbacks.onThemeChange?.(this.state.theme);
    }

    if (needsStructuralRender) {
      const keepExistingEnv = patch.environment === undefined || patch.environment === prevEnv;
      this.patchDomPreservingMap(keepExistingEnv);
    } else {
      if (patch.cursorTelemetry !== undefined) {
        const pill = this.root.querySelector('#latticeCursorPill');
        if (pill) pill.textContent = this.state.cursorTelemetry;
      }
      if (patch.liveHudNote !== undefined) {
        const hudEl = this.root.querySelector('#latticeHudLiveText');
        if (hudEl) hudEl.textContent = this.state.liveHudNote || getPerspectiveDef(this.state.perspective).sourceNote;
      }
      if (patch.monitorAlertCount !== undefined) {
        const monEl = this.root.querySelector('#latticeMonitorBadge');
        if (monEl) monEl.textContent = this.state.monitorAlertCount > 0 ? ` (${this.state.monitorAlertCount})` : '';
      }
      if (patch.globeSpinning !== undefined) {
        const spinBtn = this.root.querySelector<HTMLButtonElement>('#btnGlobeSpin');
        if (spinBtn) {
          spinBtn.classList.toggle('active', this.state.globeSpinning);
          spinBtn.setAttribute('aria-pressed', String(this.state.globeSpinning));
          spinBtn.textContent = this.state.globeSpinning ? 'Stop Spin' : 'Rotate Earth';
        }
      }
      if (patch.timelineCaption !== undefined) {
        const tl = this.root.querySelector('#latticeTimelineCaptionText');
        if (tl) tl.textContent = this.state.timelineCaption;
      }
    }
  }

  mount(): void {
    this.renderInitialShell();
    this.wireKeyboardShortcuts();
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = window.setInterval(() => {
      const el = this.root.querySelector('#latticeUtcClock');
      if (el) el.textContent = formatLocalAndUtc(new Date()).utc;
    }, 15000);
  }

  getMapContainer(): HTMLElement | null {
    return this.root.querySelector('#latticeMapCanvas');
  }

  getInspectorBody(): HTMLElement | null {
    return this.root.querySelector('#latticeInspectorBody');
  }

  getEnvironmentOverlay(): HTMLElement | null {
    return this.root.querySelector('#latticeEnvOverlay');
  }

  getNewsWireMount(): HTMLElement | null {
    return this.root.querySelector('#latticeNewsWireMount');
  }

  /** Preserves #latticeMapCanvas WebGL context and continuous right news wire across UI state updates! */
  private patchDomPreservingMap(preserveEnv = true): void {
    const canvasHost = this.root.querySelector('#latticeMapCanvas');
    const wireHost = this.root.querySelector('#latticeNewsWireMount');
    const existingEnvOverlay =
      preserveEnv && this.state.environment !== 'explore'
        ? this.root.querySelector('#latticeEnvOverlay')
        : null;
    const focusedId = (document.activeElement as HTMLElement | null)?.id;
    this.renderChromeKeepingHost(canvasHost, wireHost, existingEnvOverlay);
    if (focusedId) {
      const el = this.root.querySelector<HTMLElement>(`#${focusedId}`);
      el?.focus();
    }
  }

  private renderInitialShell(): void {
    this.renderChromeKeepingHost(null, null, null);
  }

  private renderChromeKeepingHost(
    existingCanvasHost: Element | null,
    existingWireHost: Element | null,
    existingEnvOverlay: Element | null,
  ): void {
    const persp = getPerspectiveDef(this.state.perspective);
    const utcNow = formatLocalAndUtc(new Date()).utc;
    const wsClasses = [
      'lattice-workspace',
      this.state.railCollapsed ? 'rail-collapsed' : '',
      this.state.inspectorCollapsed ? 'inspector-collapsed' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const shellMarkup = `
      <div class="lattice-shell" id="latticeShellRoot">
        <header class="lattice-topbar" role="banner">
          <div class="tb-left">
            <a href="#/" class="brand-mark" id="btnLatticeBrand" aria-label="LATTICE Spatial Workspace">
              ${renderLatticeEmblemSvg(22, 'nav', true)}
              <span>LATTICE</span>
            </a>

            <nav class="env-tabs" aria-label="Working Environments">
              ${LATTICE_ENVIRONMENTS.map(
                (env) => `
                  <button
                    type="button"
                    class="env-tab ${this.state.environment === env.id ? 'active' : ''}"
                    data-env="${env.id}"
                    aria-current="${this.state.environment === env.id ? 'page' : 'false'}"
                  >${escapeHtml(env.label)}${env.id === 'monitor' ? `<span id="latticeMonitorBadge" class="tabular" style="font-size:10.5px;color:var(--tone-alert);">${this.state.monitorAlertCount > 0 ? ` (${this.state.monitorAlertCount})` : ''}</span>` : ''}</button>`,
              ).join('')}
            </nav>
          </div>

          <div class="tb-center">
            <button type="button" class="cmd-trigger" id="latticeSearchBtn" aria-label="Search places, events, infrastructure, or coordinates">
              <span class="cmd-trigger-text">Search country, city, port, event, coordinate...</span>
              <kbd class="kbd-chip">/</kbd>
            </button>
          </div>

          <div class="tb-right">
            ${
              this.state.placeLabel
                ? `<span class="context-chip desktop-only" id="latticeContextPill">${escapeHtml(this.state.placeLabel)}</span>`
                : ''
            }
            <button type="button" class="util-btn desktop-only ${!this.state.railCollapsed ? 'active' : ''}" id="btnToggleRail" aria-pressed="${!this.state.railCollapsed}">
              Layers
            </button>
            <button type="button" class="util-btn desktop-only ${!this.state.inspectorCollapsed ? 'active' : ''}" id="btnToggleInspector" aria-pressed="${!this.state.inspectorCollapsed}">
              Inspector
            </button>
            <button type="button" class="util-btn desktop-only" id="btnTopVideoExplorer" title="Open International Live Video Explorer">Video</button>
            <button type="button" class="util-btn desktop-only" id="btnLatticeSources">Sources</button>
            <button type="button" class="util-btn mobile-only" id="btnMobSources" style="padding:0 7px;font-size:11px;border-color:var(--neon-yellow);color:var(--neon-yellow);">Data</button>
            <button type="button" class="util-btn" id="btnLatticeTheme" aria-label="Switch color theme">
              ${this.state.theme === 'dark' ? 'Light' : 'Dark'}
            </button>
          </div>
        </header>

        <nav class="mobile-env-strip mobile-only" aria-label="Mobile Working Environments">
          ${LATTICE_ENVIRONMENTS.map(
            (env) => `
              <button
                type="button"
                class="env-tab ${this.state.environment === env.id ? 'active' : ''}"
                data-env="${env.id}"
              >${escapeHtml(env.label)}</button>`,
          ).join('')}
        </nav>

        <div class="${wsClasses}" data-mobile-pane="${this.state.mobilePane}">
          <aside class="perspective-rail" id="latticePerspectiveRail" aria-label="Analytical Perspectives &amp; Layers">
            <div class="panel-header-strip">
              <span>Perspectives (${LATTICE_PERSPECTIVES.length})</span>
              <button type="button" class="icon-btn-flat desktop-only" id="btnCollapseRailInner" title="Hide rail ([)">&times;</button>
            </div>
            <div class="perspective-list" role="listbox" aria-label="Analytical Perspectives">
              ${LATTICE_PERSPECTIVES.map(
                (p) => `
                  <button
                    type="button"
                    role="option"
                    aria-selected="${this.state.perspective === p.id}"
                    class="persp-item ${this.state.perspective === p.id ? 'active' : ''}"
                    data-persp="${p.id}"
                  >
                    <span>${escapeHtml(p.label)}</span>
                    <span class="persp-dot" style="background:${p.accentColor};" aria-hidden="true"></span>
                  </button>`,
              ).join('')}
            </div>

            <div class="rail-section">
              <div class="flat-label" style="margin:0;">Active layers</div>
              ${this.state.layerToggles
                .map(
                  (lt) => `
                    <label class="layer-toggle-row">
                      <span>${escapeHtml(lt.label)}</span>
                      <input type="checkbox" data-layer-toggle="${escapeHtml(lt.key)}" ${lt.enabled ? 'checked' : ''} />
                      <span class="switch-track" aria-hidden="true"></span>
                    </label>`,
                )
                .join('')}
              ${
                this.state.perspective === 'public_cameras'
                  ? `
                    <div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:5px;">
                      <select id="camCatFilterSel" class="sources-sel" style="height:26px;font-size:11.5px;" aria-label="Camera category filter">
                        ${(['ALL', 'Road/Traffic', 'Weather/Mountain', 'Port/Maritime', 'City Plaza'] as const)
                          .map((cat) => `<option value="${cat}" ${this.state.cameraCategoryFilter === cat ? 'selected' : ''}>${cat === 'ALL' ? 'All camera types' : cat}</option>`)
                          .join('')}
                      </select>
                      <select id="camStFilterSel" class="sources-sel" style="height:26px;font-size:11.5px;" aria-label="Camera status filter">
                        <option value="verified_working" ${this.state.cameraStatusFilter === 'verified_working' ? 'selected' : ''}>Active live feeds only</option>
                        <option value="ALL" ${this.state.cameraStatusFilter === 'ALL' ? 'selected' : ''}>Include unavailable endpoints</option>
                      </select>
                      <button type="button" class="util-btn active" id="btnOpenVideoExplorer" style="width:100%;font-size:11.5px;">Browse Geo Video Explorer</button>
                    </div>`
                  : ''
              }
            </div>

            <div class="rail-section">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="flat-label" style="margin:0;">Basemap &amp; view</span>
                <span class="mono-meta tabular" id="latticeOpacityVal" style="font-size:10.5px;color:var(--text-muted);">${this.state.layerOpacityPct}%</span>
              </div>
              <div class="seg-row" role="group" aria-label="Basemap style">
                ${(['carto', 'sat', 'terrain', 'night'] as const)
                  .map(
                    (b) => `
                      <button type="button" class="seg-btn ${this.state.basemap === b ? 'active' : ''}" data-basemap="${b}">
                        ${b === 'carto' ? 'Atlas' : b === 'sat' ? 'Sat' : b === 'terrain' ? 'Relief' : 'Night'}
                      </button>`,
                  )
                  .join('')}
              </div>
              <div class="seg-row two-col" role="group" aria-label="Projection">
                <button type="button" class="seg-btn ${this.state.projection === 'globe' ? 'active' : ''}" data-proj="globe">Globe</button>
                <button type="button" class="seg-btn ${this.state.projection === 'mercator' ? 'active' : ''}" data-proj="mercator">Flat</button>
              </div>
              <input id="layerOpacitySlider" class="mono-range" type="range" min="20" max="100" value="${this.state.layerOpacityPct}" aria-label="Overlay opacity" />
            </div>
          </aside>

          <main class="spatial-canvas-zone" aria-label="Spatial Canvas">
            <div class="map-viewport" id="latticeMapContainer">
              ${existingCanvasHost ? '<div id="latticeMapPlaceholder"></div>' : '<div id="latticeMapCanvas" class="map-gl-host"></div>'}
              ${existingWireHost ? '<div id="latticeWirePlaceholder"></div>' : '<div id="latticeNewsWireMount" class="news-wire-dock desktop-only"></div>'}
              <div class="map-overlay-top">
                <div class="map-hud-group">
                  <button type="button" class="util-btn ${this.state.globeSpinning ? 'active' : ''}" id="btnGlobeSpin" aria-pressed="${this.state.globeSpinning}" title="Toggle continuous Earth rotation">
                    ${this.state.globeSpinning ? 'Stop Spin' : 'Rotate Earth'}
                  </button>
                  <div class="map-pill" id="latticeActivePerspBadge">
                    <span class="persp-dot" style="background:${persp.accentColor};" aria-hidden="true"></span>
                    <strong>${escapeHtml(persp.label)}</strong>
                    <span class="desktop-only" id="latticeHudLiveText" style="color:var(--text-muted);">${escapeHtml(this.state.liveHudNote || persp.sourceNote)}</span>
                  </div>
                  <button type="button" class="util-btn" id="btnLegendToggle" aria-expanded="${this.state.legendOpen}">
                    Legend
                  </button>
                  ${
                    this.state.perspective === 'climate_hazards'
                      ? `<button type="button" class="util-btn ${this.state.radarPlaying ? 'active' : ''}" id="btnRadarAnim">${this.state.radarPlaying ? 'Pause radar' : 'Play radar'}</button>`
                      : this.state.perspective === 'public_cameras'
                        ? `<button type="button" class="util-btn active" id="btnHudVideoExplorer">Browse Countries &amp; List</button>`
                        : ''
                  }
                </div>
                <div class="map-hud-group">
                  <button type="button" class="util-btn desktop-only ${this.state.probeCoordActive ? 'active' : ''}" id="btnProbeCoord" aria-pressed="${this.state.probeCoordActive}" title="Click map to inspect exact coordinates">
                    Probe
                  </button>
                  <button type="button" class="util-btn desktop-only ${this.state.liveSyncEnabled ? 'active' : ''}" id="btnLiveSyncToggle" aria-pressed="${this.state.liveSyncEnabled}" title="Auto-refresh live spatial streams every 60s">
                    ${this.state.liveSyncEnabled ? 'Live' : 'Paused'}
                  </button>
                  <button type="button" class="util-btn desktop-only" id="btnManualSync" title="Sync all feeds now">Sync</button>
                  <button type="button" class="util-btn" id="btnResetGlobal">Global view</button>
                </div>
              </div>

              ${
                this.state.legendOpen
                  ? `
                    <div class="legend-popover" id="latticeLegendPopover" style="position:absolute;top:44px;left:10px;z-index:12;">
                      <div class="flat-label">${escapeHtml(persp.label)} key</div>
                      ${persp.legend
                        .map(
                          (item) => `
                            <div class="legend-row">
                              <span style="display:inline-flex;align-items:center;gap:6px;">
                                <span class="persp-dot" style="background:${item.color};"></span>
                                ${escapeHtml(item.label)}
                              </span>
                              <span class="mono-meta" style="font-size:11px;color:var(--text-muted);">${escapeHtml(item.freshness)}</span>
                            </div>`,
                        )
                        .join('')}
                    </div>`
                  : ''
              }

              <div class="map-overlay-bottom">
                <div class="map-pill tabular desktop-only" id="latticeScalePill">
                  Boundaries: Natural Earth 110m (2024)
                </div>
                <div class="map-pill tabular" id="latticeCursorPill">
                  ${escapeHtml(this.state.cursorTelemetry)}
                </div>
              </div>
            </div>

            ${
              this.state.environment === 'investigate' ||
              this.state.environment === 'compare' ||
              this.state.environment === 'markets' ||
              this.state.environment === 'monitor' ||
              this.state.environment === 'threat' ||
              this.state.environment === 'saved'
                ? existingEnvOverlay
                  ? `<div id="latticeEnvOverlayPlaceholder"></div>`
                  : `<section class="env-surface-overlay" id="latticeEnvOverlay" aria-label="${escapeHtml(this.state.environment)} workspace">
                      ${this.renderEnvironmentBody(persp.label)}
                    </section>`
                : ''
            }
          </main>

          <aside class="contextual-inspector" id="latticeInspector" aria-label="Contextual Inspector">
            <div class="inspector-head">
              <div class="inspector-title-row">
                <div>
                  <h1 class="inspector-title">${escapeHtml(this.state.placeLabel || 'No entity selected')}</h1>
                  <p class="inspector-subtitle">${escapeHtml(this.state.placeSubtitle || persp.label)}</p>
                </div>
                <button type="button" class="icon-btn-flat" id="btnCloseInspector" aria-label="Close inspector" title="Close (Esc)">&times;</button>
              </div>
            </div>

            <div class="inspector-tabs" role="tablist" aria-label="Inspector sections">
              ${(
                [
                  ['overview', 'Overview'],
                  ['chronology', 'Chronology'],
                  ['relationships', 'Links'],
                  ['evidence', 'Evidence'],
                ] as Array<[InspectorSectionId, string]>
              )
                .map(
                  ([id, label]) => `
                    <button
                      type="button"
                      role="tab"
                      aria-selected="${this.state.inspectorTab === id}"
                      class="insp-tab ${this.state.inspectorTab === id ? 'active' : ''}"
                      data-insp-tab="${id}"
                    >${label}</button>`,
                )
                .join('')}
            </div>

            <div class="inspector-body" id="latticeInspectorBody">
              ${this.state.inspectorCustomHtml || this.renderInspectorDefaultContent(persp)}
            </div>
          </aside>
        </div>

        <footer class="lattice-timebar" aria-label="Global Timeline Control">
          <div class="time-controls">
            <div class="range-seg" role="group" aria-label="Time Window">
              ${([24, 168, 720] as const)
                .map(
                  (hrs) => `
                    <button
                      type="button"
                      class="range-btn ${this.state.timeWindowHours === hrs ? 'active' : ''}"
                      data-window="${hrs}"
                    >${hrs === 24 ? '24h' : hrs === 168 ? '7d' : '30d'}</button>`,
                )
                .join('')}
            </div>
          </div>
          <div class="ruler-wrap">
            <div class="ruler-track">
              <div class="ruler-ticks" aria-hidden="true"></div>
              <div class="ruler-fill" id="latticeRulerFill" style="width:${this.state.timelineOffsetPct}%;"></div>
              <input
                type="range"
                id="latticeTimelineRange"
                class="ruler-range-overlay"
                min="0"
                max="100"
                value="${this.state.timelineOffsetPct}"
                aria-label="Chronology scrubber"
              />
            </div>
            <span class="mono-meta tabular" id="latticeTimelineLabel" style="font-size:11.5px;color:var(--text-secondary);white-space:nowrap;">
              <span id="latticeTimelineCaptionText">${escapeHtml(this.state.timelineCaption || `${this.state.timeWindowHours === 24 ? '24h' : this.state.timeWindowHours === 168 ? '7d' : '30d'} window`)}</span> &middot; <span id="latticeUtcClock">${escapeHtml(utcNow)}</span>
            </span>
          </div>
        </footer>

        <nav class="mobile-view-bar mobile-only" aria-label="Mobile Panel Switcher">
          <button type="button" class="mob-pane-btn ${this.state.environment === 'explore' && this.state.mobilePane === 'map' ? 'active' : ''}" data-mob-pane="map">Map</button>
          <button type="button" class="mob-pane-btn ${this.state.environment === 'explore' && this.state.mobilePane === 'perspectives' ? 'active' : ''}" data-mob-pane="perspectives">Layers</button>
          <button type="button" class="mob-pane-btn ${this.state.environment === 'explore' && this.state.mobilePane === 'inspector' ? 'active' : ''}" data-mob-pane="inspector">Inspector</button>
          <button type="button" class="mob-pane-btn" id="btnMobVideoExplorer" data-mob-action="video">Live Video</button>
        </nav>
      </div>
    `;

    this.root.innerHTML = shellMarkup;
    if (existingCanvasHost) {
      const placeholder = this.root.querySelector('#latticeMapPlaceholder');
      placeholder?.replaceWith(existingCanvasHost);
    }
    if (existingWireHost) {
      const wirePh = this.root.querySelector('#latticeWirePlaceholder');
      wirePh?.replaceWith(existingWireHost);
    }
    if (existingEnvOverlay) {
      const envPh = this.root.querySelector('#latticeEnvOverlayPlaceholder');
      envPh?.replaceWith(existingEnvOverlay);
    }
    const wireMount = this.root.querySelector<HTMLElement>('#latticeNewsWireMount');
    if (wireMount) {
      const showWire = this.state.inspectorCollapsed && this.state.environment === 'explore';
      wireMount.classList.toggle('wire-hidden', !showWire);
    }
    this.bindEvents();
  }

  private renderInspectorDefaultContent(persp: ReturnType<typeof getPerspectiveDef>): string {
    if (!this.state.placeLabel) {
      return `
        <div class="flat-section">
          <div class="flat-label">Select an entity on the globe</div>
          <p style="margin:0;color:var(--text-secondary);font-size:12.5px;">Click any country boundary, city marker, maritime corridor, or hazard incident to inspect its chronology, connected infrastructure, and supporting records.</p>
        </div>
      `;
    }
    if (this.state.inspectorTab === 'chronology') {
      return `
        <div class="flat-section">
          <div class="flat-label">Observation window</div>
          <p style="margin:0;color:var(--text-secondary);font-size:12.5px;">Active ${this.state.timeWindowHours}h window. No time-stamped incidents loaded yet for ${escapeHtml(this.state.placeLabel)}.</p>
        </div>
      `;
    }
    if (this.state.inspectorTab === 'relationships') {
      return `
        <div class="flat-section">
          <div class="flat-label">Connected entities</div>
          <p style="margin:0;color:var(--text-secondary);font-size:12.5px;">Geographic neighbours, power infrastructure, and maritime links appear here when entity graph queries execute.</p>
        </div>
      `;
    }
    if (this.state.inspectorTab === 'evidence') {
      return `
        <div class="flat-section">
          <div class="flat-label">Source provenance</div>
          <p style="margin:0;color:var(--text-secondary);font-size:12.5px;">${escapeHtml(persp.sourceNote)}</p>
        </div>
      `;
    }
    return `
      <div class="flat-section">
        <div class="flat-label">${escapeHtml(persp.label)}</div>
        <p style="margin:0;color:var(--text-secondary);font-size:12.5px;">${escapeHtml(persp.description)}</p>
      </div>
    `;
  }

  private renderEnvironmentBody(_perspLabel: string): string {
    const context = this.state.placeLabel || 'No place selected';
    if (this.state.environment === 'investigate') {
      return `<h2 style="margin:0 0 6px;font-size:16px;">Multi-Domain Investigation Workbench</h2><p style="margin:0;color:var(--text-muted);">Loading live diagnostics across space weather, METAR, DNS/BGP, and DEM relief...</p>`;
    }
    if (this.state.environment === 'compare') {
      return `<h2 style="margin:0 0 6px;font-size:16px;">Compare Places &amp; Indicators</h2><p style="margin:0;color:var(--text-muted);">Active context: ${escapeHtml(context)} &middot; Window: ${this.state.timeWindowHours}h.</p>`;
    }
    if (this.state.environment === 'markets') {
      return `<h2 style="margin:0 0 6px;font-size:16px;">Markets Terminal</h2><p style="margin:0;color:var(--text-muted);">Syncing live OHLCV candlesticks, Kraken L2 orderbook &amp; FRED macro spreads...</p>`;
    }
    if (this.state.environment === 'monitor') {
      return `<div class="env-workbench"><h2 style="margin:0 0 6px;font-size:16px;">AI Alert Triage &amp; Action Center</h2><p style="margin:0;color:var(--text-muted);">Loading active watch alerts, first-responder corridors, and external telemetry...</p></div>`;
    }
    if (this.state.environment === 'threat') {
      return `<div class="env-workbench"><h2 style="margin:0 0 6px;font-size:16px;">Counter-Terror &amp; Pre-Incident Multi-Sensor Threat Matrix</h2><p style="margin:0;color:var(--text-muted);">Fusing UN/Interpol designations, GNSS jamming, recon satellites, Hawkes contagion &amp; market stress...</p></div>`;
    }
    return `<h2 style="margin:0 0 6px;font-size:16px;">Saved Views, Briefs &amp; Investigations</h2><p style="margin:0;color:var(--text-muted);">Local client storage ready for saved viewpoints and cited briefs.</p>`;
  }

  private bindEvents(): void {
    this.root.querySelectorAll<HTMLElement>('[data-env]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const env = btn.getAttribute('data-env') as LatticeEnvironmentId;
        this.setState({
          environment: env,
          mobilePane: 'map',
        });
        this.callbacks.onEnvironmentChange?.(env);
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-persp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.getAttribute('data-persp') as LatticePerspectiveId;
        this.setState({ perspective: p });
        this.callbacks.onPerspectiveChange?.(p);
      });
    });

    this.root.querySelectorAll<HTMLInputElement>('[data-layer-toggle]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.getAttribute('data-layer-toggle') || '';
        const nextToggles = this.state.layerToggles.map((item) =>
          item.key === key ? { ...item, enabled: inp.checked } : item,
        );
        this.setState({ layerToggles: nextToggles });
        this.callbacks.onLayerToggle?.(key, inp.checked);
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-basemap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const basemap = btn.getAttribute('data-basemap') as BasemapId;
        this.setState({ basemap });
        this.callbacks.onBasemapChange?.(basemap);
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-proj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const projection = btn.getAttribute('data-proj') as 'globe' | 'mercator';
        this.setState({ projection });
        this.callbacks.onProjectionChange?.(projection);
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-insp-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inspectorTab = btn.getAttribute('data-insp-tab') as InspectorSectionId;
        this.setState({ inspectorTab });
        this.callbacks.onInspectorTabChange?.(inspectorTab);
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-mob-pane]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mobilePane = btn.getAttribute('data-mob-pane') as MobilePaneId;
        const wasNonExplore = this.state.environment !== 'explore';
        this.setState({
          environment: 'explore',
          mobilePane,
          inspectorCollapsed: mobilePane === 'inspector' ? false : this.state.inspectorCollapsed,
        });
        if (wasNonExplore) this.callbacks.onEnvironmentChange?.('explore');
      });
    });

    this.root.querySelector('#btnMobVideoExplorer')?.addEventListener('click', () => {
      this.callbacks.onOpenVideoExplorer?.();
    });

    this.root.querySelector('#btnMobSources')?.addEventListener('click', () => {
      this.callbacks.onOpenSources?.();
    });

    this.root.querySelectorAll<HTMLElement>('[data-window]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hrs = Number(btn.getAttribute('data-window')) as 24 | 168 | 720;
        this.setState({ timeWindowHours: hrs });
        this.callbacks.onTimeWindowChange?.(hrs, this.state.timelineOffsetPct);
      });
    });

    this.root.querySelector('#btnToggleRail')?.addEventListener('click', () => {
      this.setState({ railCollapsed: !this.state.railCollapsed });
    });

    this.root.querySelector('#btnCollapseRailInner')?.addEventListener('click', () => {
      this.setState({ railCollapsed: true });
    });

    this.root.querySelector('#btnToggleInspector')?.addEventListener('click', () => {
      this.setState({ inspectorCollapsed: !this.state.inspectorCollapsed });
    });

    this.root.querySelector('#btnCloseInspector')?.addEventListener('click', () => {
      this.setState({ inspectorCollapsed: true });
      this.callbacks.onCloseInspector?.();
    });

    this.root.querySelector('#btnLatticeTheme')?.addEventListener('click', () => {
      this.setState({ theme: this.state.theme === 'dark' ? 'light' : 'dark' });
    });

    this.root.querySelector('#btnLegendToggle')?.addEventListener('click', () => {
      this.setState({ legendOpen: !this.state.legendOpen });
    });

    this.root.querySelector('#btnResetGlobal')?.addEventListener('click', () => {
      this.setState({ placeLabel: '', placeSubtitle: '', inspectorCollapsed: true, inspectorCustomHtml: null });
      this.callbacks.onResetGlobal?.();
    });

    this.root.querySelector('#btnProbeCoord')?.addEventListener('click', () => {
      const next = !this.state.probeCoordActive;
      this.setState({ probeCoordActive: next });
      this.callbacks.onProbeModeChange?.(next);
    });

    this.root.querySelector('#btnLiveSyncToggle')?.addEventListener('click', () => {
      const next = !this.state.liveSyncEnabled;
      this.setState({ liveSyncEnabled: next });
      this.callbacks.onLiveSyncToggle?.(next);
    });

    this.root.querySelector('#btnManualSync')?.addEventListener('click', () => {
      this.callbacks.onSyncNow?.();
    });

    this.root.querySelector('#btnRadarAnim')?.addEventListener('click', () => {
      const next = !this.state.radarPlaying;
      this.setState({ radarPlaying: next });
      this.callbacks.onRadarPlayToggle?.(next);
    });

    this.root.querySelector('#btnGlobeSpin')?.addEventListener('click', () => {
      const next = !this.state.globeSpinning;
      this.setState({ globeSpinning: next });
      this.callbacks.onGlobeSpinToggle?.(next);
    });

    this.root.querySelector('#camCatFilterSel')?.addEventListener('change', (e) => {
      const cat = (e.target as HTMLSelectElement).value;
      this.setState({ cameraCategoryFilter: cat });
      this.callbacks.onCameraFilterChange?.(cat, this.state.cameraStatusFilter);
    });

    this.root.querySelector('#camStFilterSel')?.addEventListener('change', (e) => {
      const st = (e.target as HTMLSelectElement).value;
      this.setState({ cameraStatusFilter: st });
      this.callbacks.onCameraFilterChange?.(this.state.cameraCategoryFilter, st);
    });

    this.root.querySelector('#layerOpacitySlider')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.state.layerOpacityPct = val;
      const lbl = this.root.querySelector('#latticeOpacityVal');
      if (lbl) lbl.textContent = `${val}%`;
      this.callbacks.onOpacityChange?.(val);
    });

    this.root.querySelector('#latticeTimelineRange')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.state.timelineOffsetPct = val;
      const fill = this.root.querySelector<HTMLElement>('#latticeRulerFill');
      if (fill) fill.style.width = `${val}%`;
      this.callbacks.onTimelineScrub?.(val, this.state.timeWindowHours);
    });

    this.root.querySelector('#latticeSearchBtn')?.addEventListener('click', () => {
      this.callbacks.onOpenSearch?.();
    });

    this.root.querySelector('#btnLatticeSources')?.addEventListener('click', () => {
      this.callbacks.onOpenSources?.();
    });

    this.root.querySelector('#btnLatticeBrand')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.callbacks.onReturnWorkspaceHome?.();
    });

    ['#btnTopVideoExplorer', '#btnOpenVideoExplorer', '#btnHudVideoExplorer'].forEach((sel) => {
      this.root.querySelector(sel)?.addEventListener('click', () => {
        this.callbacks.onOpenVideoExplorer?.();
      });
    });

    const shellRootEl = this.root.querySelector<HTMLElement>('#latticeShellRoot');
    const envOverlayEl = this.root.querySelector<HTMLElement>('#latticeEnvOverlay');
    let parallaxRaf = 0;
    shellRootEl?.addEventListener('mousemove', (e) => {
      if (parallaxRaf) return;
      const cx = e.clientX;
      const cy = e.clientY;
      parallaxRaf = window.requestAnimationFrame(() => {
        parallaxRaf = 0;
        const rx = ((cx / Math.max(1, window.innerWidth)) - 0.5) * 14;
        const ry = ((cy / Math.max(1, window.innerHeight)) - 0.5) * 10;
        shellRootEl.style.setProperty('--shell-px', `${(-rx).toFixed(1)}px`);
        shellRootEl.style.setProperty('--shell-py', `${(-ry).toFixed(1)}px`);
      });
    });
    let scrollRaf = 0;
    envOverlayEl?.addEventListener('scroll', () => {
      if (scrollRaf) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = 0;
        shellRootEl?.style.setProperty('--env-sy', `${Math.round(-envOverlayEl.scrollTop * 0.14)}px`);
      });
    }, { passive: true });
  }

  private wireKeyboardShortcuts(): void {
    if (this.boundShortcuts) return;
    this.boundShortcuts = true;
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        this.callbacks.onOpenSearch?.();
      } else if (e.key === '[') {
        this.setState({ railCollapsed: !this.state.railCollapsed });
      } else if (e.key === ']') {
        this.setState({ inspectorCollapsed: !this.state.inspectorCollapsed });
      } else if (e.key === 'Escape' && !this.state.inspectorCollapsed) {
        this.setState({ inspectorCollapsed: true });
        this.callbacks.onCloseInspector?.();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < LATTICE_ENVIRONMENTS.length) {
          const env = LATTICE_ENVIRONMENTS[idx].id;
          this.setState({ environment: env, mobilePane: 'map' });
          this.callbacks.onEnvironmentChange?.(env);
        }
      }
    });
  }
}
