import type { AppState } from '../state/store';
import type { CanonicalEvent, CountryMeta, OntologyNode, TopTabId } from '../types/domain';
import { buildInvestigationGraph } from '../core/ontology';
import { getAnchorCoordinates } from '../core/locations';
import type { CountryAnalyticalBundle } from '../core/analytics';
import { BriefsView } from './BriefsView';
import { CompareView } from './CompareView';
import { EventsView } from './EventsView';
import { NetworkView } from './NetworkView';
import { MonitorView } from './MonitorView';
import { SpaceView } from './SpaceView';
import { TechnicalToolsPanel } from './TechnicalToolsPanel';
import { TransportView, type TransportFocusTarget } from './TransportView';

export interface WorkspacePageCallbacks {
  onSelectEvent: (ev: CanonicalEvent) => void;
  onToggleEventMap?: (ev: CanonicalEvent) => void;
  isMapOpen?: () => boolean;
  onSelectGraphNode: (node: OntologyNode) => void;
  onFlyTo: (lat: number, lon: number, zoom?: number) => void;
  onSelectPortId: (portid: string) => Promise<void>;
  onAddCompareCountry: () => void;
  onAddCountryDirect?: (meta: CountryMeta) => void;
  onComparePreset?: (iso2s: string[]) => void;
  onOpenChokepointPlace?: (portid: string) => void;
  onRemoveCompareCountry: (iso2: string) => void;
  onScanAirspace: (lat: number, lon: number, icao?: string) => Promise<void>;
  onRefreshMobility: (icao?: string) => Promise<void>;
  onToggleTransportMap?: (lat: number, lon: number, label: string) => void;
  onSelectTransportCenter?: (target: TransportFocusTarget) => void;
  onSwitchSatGroup: (group: 'stations' | 'visual' | 'resource' | 'active') => Promise<void>;
  onSearchStac: (lat: number, lon: number) => Promise<void>;
  onRefreshSpace: () => Promise<void>;
  onToggleSpaceMap?: (lat: number, lon: number) => void;
  onRunDohRecon: (domain: string) => Promise<{ ips: string[]; asnLabels: string[]; txt: string[]; mx: string[] }>;
  onSelectNetworkCountry: (iso2: string | null) => Promise<void>;
  onSearchArxiv: (topic: string) => Promise<void>;
  onRefreshSignals: () => Promise<void>;
  onStartPickRf: (which: 'a' | 'b') => void;
  onComputeRfProfile: (freqGhz: number, hTxM: number, hRxM: number) => Promise<void>;
  onSynthesizeBrief: (
    prompt: string,
    byoKey: string,
  ) => Promise<{
    provider: string;
    text: string;
    attempts?: Array<{ provider: string; status: string }>;
    degraded?: boolean;
    reason?: string;
  }>;
  onSubmitBriefFeedback?: (entry: import('../types/domain').BriefFeedbackEntry) => Promise<void>;
  onSaveWatchRules?: (rules: import('../types/domain').WatchRule[]) => Promise<void>;
  onRefreshMonitorFeeds?: () => Promise<void>;
  onUpdateNotes: (notes: string) => void;
  onSwitchTab: (tab: TopTabId) => void;
}

export class WorkspacePages {
  private eventsView: EventsView;
  private compareView: CompareView;
  private transportView: TransportView;
  private spaceView: SpaceView;
  private networkView: NetworkView;
  private monitorView: MonitorView;
  private briefsView: BriefsView;
  private technicalToolsPanel: TechnicalToolsPanel;
  private autoBriefKey = '';
  private autoBriefBusy = false;
  private callbacks: WorkspacePageCallbacks;

  constructor(callbacks: WorkspacePageCallbacks) {
    this.callbacks = callbacks;
    this.eventsView = new EventsView({
      onSelectEventPlace: (ev) => this.callbacks.onSelectEvent(ev),
      onToggleMapForEvent: (ev) => {
        if (this.callbacks.onToggleEventMap) this.callbacks.onToggleEventMap(ev);
        else this.callbacks.onFlyTo(ev.lat, ev.lon, 5.2);
      },
    });
    this.compareView = new CompareView({
      onAddCountry: (meta) => {
        if (this.callbacks.onAddCountryDirect) this.callbacks.onAddCountryDirect(meta);
        else this.callbacks.onAddCompareCountry();
      },
      onRemoveCountry: (iso2) => this.callbacks.onRemoveCompareCountry(iso2),
      onSelectPreset: (iso2s) => this.callbacks.onComparePreset?.(iso2s),
      onSelectPortId: (portid) => this.callbacks.onSelectPortId(portid),
      onFlyToPort: (_lat, _lon, portid) => {
        if (this.callbacks.onOpenChokepointPlace) this.callbacks.onOpenChokepointPlace(portid);
      },
    });
    this.transportView = new TransportView({
      onScanAirspace: (lat, lon, icao) => this.callbacks.onScanAirspace(lat, lon, icao),
      onRefreshMobility: (icao) => this.callbacks.onRefreshMobility(icao),
      onSelectPortId: (portid) => this.callbacks.onSelectPortId(portid),
      onToggleMapAt: (lat, lon, label) => {
        if (this.callbacks.onToggleTransportMap) this.callbacks.onToggleTransportMap(lat, lon, label);
        else this.callbacks.onFlyTo(lat, lon, 6);
      },
      onSelectCityOrCountryCenter: (target) => this.callbacks.onSelectTransportCenter?.(target),
    });
    this.spaceView = new SpaceView({
      onSwitchSatGroup: (group) => this.callbacks.onSwitchSatGroup(group),
      onSearchStac: (lat, lon) => this.callbacks.onSearchStac(lat, lon),
      onRefreshSpace: () => this.callbacks.onRefreshSpace(),
      onToggleSpaceMap: (lat, lon) => {
        if (this.callbacks.onToggleSpaceMap) this.callbacks.onToggleSpaceMap(lat, lon);
        else this.callbacks.onFlyTo(lat, lon, 3.8);
      },
    });
    this.networkView = new NetworkView({
      onRunDohRecon: (domain) => this.callbacks.onRunDohRecon(domain),
      onSelectNetworkCountry: (iso2) => this.callbacks.onSelectNetworkCountry(iso2),
      onSearchArxiv: (topic) => this.callbacks.onSearchArxiv(topic),
      onRefreshSignals: () => this.callbacks.onRefreshSignals(),
    });
    this.monitorView = new MonitorView({
      onSelectEvent: (ev) => this.callbacks.onSelectEvent(ev),
      onSaveWatchRules: async (rules) => {
        if (this.callbacks.onSaveWatchRules) await this.callbacks.onSaveWatchRules(rules);
      },
      onRefreshFeedsNow: () => this.callbacks.onRefreshMonitorFeeds?.() || Promise.resolve(),
    });
    this.briefsView = new BriefsView({
      onSynthesizeBrief: (prompt, key) => this.callbacks.onSynthesizeBrief(prompt, key),
      onUpdateNotes: (notes) => this.callbacks.onUpdateNotes(notes),
      onSubmitFeedback: async (entry) => {
        if (this.callbacks.onSubmitBriefFeedback) await this.callbacks.onSubmitBriefFeedback(entry);
      },
    });
    this.technicalToolsPanel = new TechnicalToolsPanel({
      onSelectGraphNode: (n) => this.callbacks.onSelectGraphNode(n),
      onStartPickRf: (which) => this.callbacks.onStartPickRf(which),
      onComputeRfProfile: (freqGhz, hTxM, hRxM) => this.callbacks.onComputeRfProfile(freqGhz, hTxM, hRxM),
    });
  }

  markMobilityScanned(key: string): void {
    this.transportView.markScanned(key);
  }

  setEventCategoryFilter(cat: string): void {
    this.eventsView.setCategoryFilter(cat || 'all');
  }

  hasDohResult(): boolean {
    return this.networkView.hasDohResult();
  }

  async runDefaultDoh(container: HTMLElement, state: AppState): Promise<void> {
    await this.networkView.runDefaultDoh(container, state);
  }

  async traceDomainNow(container: HTMLElement, state: AppState, domain: string): Promise<void> {
    await this.networkView.traceDomainNow(container, state, domain);
  }

  async ensureAutoBrief(container: HTMLElement, state: AppState): Promise<void> {
    const coords = getAnchorCoordinates(state.anchor);
    const coordKey = coords.hasCoords ? `${coords.lat!.toFixed(1)},${coords.lon!.toFixed(1)}` : 'global';
    const key = `${state.selectedEvent?.id || state.anchor.name}|${coordKey}|${state.events.length}`;
    if (this.autoBriefKey === key && this.briefsView.hasGeneratedText()) return;
    if (this.autoBriefBusy) return;
    this.autoBriefBusy = true;
    this.autoBriefKey = key;
    try {
      const res = await this.callbacks.onSynthesizeBrief(
        `Give a concise plain-English summary of what is happening right now, key nearby infrastructure, and recommended checks around ${state.selectedEvent?.title || state.anchor.name}.`,
        '',
      );
      this.briefsView.setSynthesisResult(res);
      if (state.activeTab === 'ontology') {
        this.renderOntology(container, state);
      } else if (state.activeTab === 'events') {
        this.renderEvents(container, state);
      }
    } catch {
      // deterministic offline brief already displayed
    } finally {
      this.autoBriefBusy = false;
    }
  }

  render(
    container: HTMLElement,
    tab: TopTabId,
    state: AppState,
    countryBundles: Map<string, CountryAnalyticalBundle>,
  ): void {
    if (tab === 'events') this.renderEvents(container, state);
    else if (tab === 'economy') this.renderEconomy(container, state, countryBundles);
    else if (tab === 'mobility') this.renderMobility(container, state);
    else if (tab === 'space') this.renderSpace(container, state);
    else if (tab === 'signals') this.renderSignals(container, state);
    else if (tab === 'ontology') this.renderOntology(container, state);
  }

  private renderEvents(container: HTMLElement, state: AppState): void {
    this.eventsView.render(container, state, this.callbacks.isMapOpen?.() ?? false);
  }

  private renderEconomy(
    container: HTMLElement,
    state: AppState,
    countryBundles: Map<string, CountryAnalyticalBundle>,
  ): void {
    this.compareView.render(container, state, countryBundles);
  }

  private renderMobility(container: HTMLElement, state: AppState): void {
    this.transportView.render(container, state, this.callbacks.isMapOpen?.() ?? false);
  }

  private renderSpace(container: HTMLElement, state: AppState): void {
    this.spaceView.render(container, state, this.callbacks.isMapOpen?.() ?? false);
  }

  private renderSignals(container: HTMLElement, state: AppState): void {
    this.networkView.render(container, state);
  }

  private renderOntology(container: HTMLElement, state: AppState): void {
    const graph = buildInvestigationGraph(
      { event: state.selectedEvent, anchor: state.anchor },
      {
        cities: state.cities,
        powerPlants: state.powerPlants,
        cables: [],
        chokepoints: state.chokepoints,
        events: state.events,
        evidenceMap: state.evidenceMap,
        tracks: state.aircraft,
        macro: (state.countryDossier.macro as { gdp?: { year: string; usdB: number } | null; comtrade?: { period: string; exportsUsdB: number; importsUsdB: number } | null } | null) ?? null,
        marketBrent: state.markets?.quotes?.[0] ? { price: state.markets.quotes[0].price, chgPct: state.markets.quotes[0].chgPct } : null,
        countriesMeta: state.countriesMeta,
      },
    );

    container.innerHTML = `
      <div class="workspace-inner">
        <div class="section-card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <div>
            <h1 style="font-size:1.35rem;margin-bottom:2px;">Watch Rules, Cited Briefs &amp; Tools</h1>
            <p class="hr-sub">Manage personal watch triggers, inspect cited situation briefs, or expand optional physics calculators.</p>
          </div>
          <button id="ontoReturnEarth" class="pill-btn">Open explore home</button>
        </div>

        <div id="monitorViewSection"></div>
        <div id="briefsViewSection"></div>
        <div id="technicalToolsSection"></div>
      </div>
    `;

    const monitorMount = container.querySelector('#monitorViewSection') as HTMLElement | null;
    if (monitorMount) {
      this.monitorView.render(monitorMount, state);
    }

    const briefsMount = container.querySelector('#briefsViewSection') as HTMLElement | null;
    if (briefsMount) {
      this.briefsView.render(briefsMount, state, {
        citedEvidence: graph.citedEvidence,
        events: state.events,
      });
    }

    const techMount = container.querySelector('#technicalToolsSection') as HTMLElement | null;
    if (techMount) {
      this.technicalToolsPanel.render(techMount, state, graph);
    }

    container.querySelector('#ontoReturnEarth')?.addEventListener('click', () => this.callbacks.onSwitchTab('earth'));
  }
}
