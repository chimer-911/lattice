import type { AppState } from '../state/store';
import type { CanonicalEvent, CountryMeta, EvidenceRecord } from '../types/domain';
import { computeGreatCircleArc, haversineKm } from '../core/geo';
import { formatDistance, assessTerritoryCoverage, getAnchorCoordinates } from '../core/locations';
import { formatLocalAndUtc, getEpistemicBadge, normalizeEpistemicKind } from '../core/model';
import { escapeHtml } from './HomeView';
import { mountCountrySelector } from './CountrySelector';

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

function sanitizeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {}
  return null;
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

export interface EventsViewCallbacks {
  onSelectEventPlace: (ev: CanonicalEvent) => void;
  onToggleMapForEvent: (ev: CanonicalEvent) => void;
}

export class EventsView {
  private cb: EventsViewCallbacks;
  private filters: EventsFilterState = {
    category: 'all',
    verification: 'all',
    status: 'all',
    regionQuery: '',
    countryIso2: null,
  };
  private previewEventId: string | null = null;
  private listScrollTop = 0;
  private savedListWindowY = 0;
  private mobileDetailView = false;

  constructor(cb: EventsViewCallbacks) {
    this.cb = cb;
  }

  setCategoryFilter(category: string): void {
    this.filters.category = category || 'all';
    this.previewEventId = null;
    this.mobileDetailView = false;
  }

  setCountryFilter(iso2: string | null): void {
    this.filters.countryIso2 = iso2;
    this.previewEventId = null;
  }

  getActiveCategory(): string {
    return this.filters.category;
  }

  render(container: HTMLElement, state: AppState, mapOpen = false): void {
    const searchWasFocused = document.activeElement?.id === 'eventsSearchInp';
    const selStart = searchWasFocused ? (document.activeElement as HTMLInputElement).selectionStart : null;

    const existingListEl = container.querySelector('.events-list-scroll') as HTMLElement | null;
    if (existingListEl) this.listScrollTop = existingListEl.scrollTop;

    const grouped = filterAndGroupEvents(state.events, this.filters, state.countriesMeta);
    const preview =
      grouped.filtered.find((e) => e.id === this.previewEventId) ||
      grouped.directObservations[0] ||
      grouped.officialUpdates[0] ||
      grouped.filtered[0] ||
      null;
    if (preview) this.previewEventId = preview.id;

    const ancCoords = getAnchorCoordinates(state.anchor);
    const cats: Array<[string, string]> = [
      ['all', 'All categories'],
      ['seismic', 'Seismic'],
      ['wildfire', 'Wildfire'],
      ['disaster', 'Disaster'],
      ['maritime', 'Maritime'],
      ['spacewx', 'Space weather'],
      ['geopolitics', 'Media / Geopolitics'],
    ];

    const renderGroupSection = (heading: string, desc: string, items: CanonicalEvent[]) => {
      if (!items.length) return '';
      return `
        <div class="events-group-block">
          <div class="events-group-head">
            <h3 class="events-group-title">${escapeHtml(heading)} (${items.length})</h3>
            <span class="events-group-desc">${escapeHtml(desc)}</span>
          </div>
          <div class="hair-list">
            ${items
              .slice(0, 35)
              .map((ev) => {
                const badge = getEpistemicBadge(ev.epistemicKind);
                const selected = preview?.id === ev.id;
                const ts = formatLocalAndUtc(ev.lastUpdatedAt);
                return `
                  <div class="hair-row clickable ${selected ? 'ev-row-selected' : ''}" data-pick-ev="${escapeHtml(ev.id)}">
                    <div style="min-width:0;flex:1;">
                      <div class="hr-title">${escapeHtml(ev.title)}</div>
                      <div class="hr-sub">
                        ${escapeHtml(ev.regionLabel)} · Sources: ${escapeHtml(ev.sourceIds.join(' + '))} · ${escapeHtml(ts.relativeAge || ts.utc)}
                      </div>
                    </div>
                    <div class="ev-row-badges">
                      <span class="tag ${badge.tone}">${escapeHtml(badge.label)}</span>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
    };

    const previewCitations: EvidenceRecord[] = preview
      ? preview.evidenceIds
          .map((id) => state.evidenceMap.get(id))
          .filter((x): x is EvidenceRecord => Boolean(x))
      : [];

    const nearbyAssets = preview
      ? [
          ...state.cities.map((c) => ({
            kind: 'City',
            name: c.name,
            distKm: Math.round(computeGreatCircleArc(preview.lat, preview.lon, c.lat, c.lon).distanceKm),
            sub: `${(c.pop / 1e6).toFixed(1)}M pop`,
          })),
          ...state.powerPlants.map((p) => ({
            kind: 'Power plant',
            name: p[0],
            distKm: Math.round(computeGreatCircleArc(preview.lat, preview.lon, p[4], p[5]).distanceKm),
            sub: `${p[2]} · ${Math.round(p[3]).toLocaleString()} MW`,
          })),
        ]
          .filter((x) => x.distKm <= 450)
          .sort((a, b) => a.distKm - b.distKm)
          .slice(0, 5)
      : [];

    const statusCounts = {
      verified: grouped.directObservations.length + grouped.officialUpdates.length,
      media: grouped.mediaReports.length,
    };

    container.innerHTML = `
      <div class="events-page ${this.mobileDetailView ? 'mobile-detail-active' : ''}">
        <div class="page-head">
          <div>
            <span class="studio-kicker">Worldwide hazards, official alerts &amp; media separation</span>
            <h1 class="page-h1">Events, Hazards &amp; Alerts (${grouped.filtered.length} matching)</h1>
            <p class="sources-subtitle">
              ${statusCounts.verified} sensor measurements &amp; official advisories strictly separated from ${statusCounts.media} media-reported items.
              ${ancCoords.hasCoords && state.anchor.kind !== 'global' ? ` Reference focus: ${escapeHtml(state.anchor.name)}.` : ''}
            </p>
          </div>
          <div class="events-head-actions">
            ${
              preview
                ? `<button type="button" id="btnToggleEventsMap" class="top-btn">${mapOpen ? 'Hide map' : 'Show events on map'}</button>`
                : ''
            }
          </div>
        </div>

        <section class="events-filter-bar" aria-label="Filter events">
          <div class="events-filter-top">
            <input
              id="eventsSearchInp"
              type="search"
              class="ui-inp"
              placeholder="Filter by place, source (USGS, EMSC, GDACS, EONET, GDELT), or keyword..."
              value="${escapeHtml(this.filters.regionQuery)}"
              aria-label="Search events by place or source"
            />
            <div class="events-country-wrap" id="eventsCountrySelectorMount"></div>
          </div>

          <div class="filter-chip-row" role="group" aria-label="Hazard categories">
            <span class="filter-grp-lbl">Category:</span>
            ${cats
              .map(
                ([cat, lbl]) =>
                  `<button type="button" class="chip ${this.filters.category === cat ? 'active' : ''}" data-evcat="${cat}">${lbl}</button>`,
              )
              .join('')}
          </div>

          <div class="events-subfilter-row">
            <div class="filter-chip-row" role="group" aria-label="Source verification type">
              <span class="filter-grp-lbl">Source basis:</span>
              ${(
                [
                  ['all', 'All sources'],
                  ['verified', 'Official & direct sensors'],
                  ['media', 'Media reports only'],
                ] as const
              )
                .map(
                  ([val, lbl]) =>
                    `<button type="button" class="chip ${this.filters.verification === val ? 'active' : ''}" data-evver="${val}">${lbl}</button>`,
                )
                .join('')}
            </div>

            <div class="filter-chip-row" role="group" aria-label="Event lifecycle status">
              <span class="filter-grp-lbl">Status:</span>
              ${(
                [
                  ['all', 'Any status'],
                  ['ongoing', 'Ongoing'],
                  ['advisory', 'Advisory'],
                  ['historical', 'Historical'],
                ] as const
              )
                .map(
                  ([val, lbl]) =>
                    `<button type="button" class="chip ${this.filters.status === val ? 'active' : ''}" data-evstatus="${val}">${lbl}</button>`,
                )
                .join('')}
            </div>
          </div>
        </section>

        <div class="events-workspace-grid">
          <section class="page-panel events-list-panel" aria-label="Grouped events list">
            <div class="events-list-scroll" id="eventsListScroll">
              ${
                grouped.filtered.length
                  ? [
                      renderGroupSection(
                        'Official updates',
                        'UN GDACS disaster advisories & NASA EONET Earth Observatory notices',
                        grouped.officialUpdates,
                      ),
                      renderGroupSection(
                        'Direct observations',
                        'USGS/EMSC seismic stations, NASA FIRMS thermal passes, NOAA solar telemetry',
                        grouped.directObservations,
                      ),
                      renderGroupSection(
                        'Reported by media (unverified)',
                        'GDELT automated news clusters — reflects press coverage rather than confirmed physical sensor readings',
                        grouped.mediaReports,
                      ),
                    ].join('')
                  : `<div class="gap-callout">No events match the active filters. <button type="button" class="link-btn" id="btnResetEventsFilters">Reset filters</button></div>`
              }
            </div>
          </section>

          <section class="page-panel events-detail-panel" id="eventsDetailPanel" aria-label="Selected event details">
            ${
              this.mobileDetailView
                ? `<div class="mobile-back-row"><button type="button" class="pill-btn" id="btnEventsBackToList">&larr; Back to event list</button></div>`
                : ''
            }
            ${
              preview
                ? (() => {
                    const badge = getEpistemicBadge(preview.epistemicKind);
                    const startedFmt = formatLocalAndUtc(preview.firstObservedAt);
                    const updatedFmt = formatLocalAndUtc(preview.lastUpdatedAt);
                    const prepLinks = getPreparednessResources(preview.category);
                    const statusLabel = preview.status.charAt(0).toUpperCase() + preview.status.slice(1);
                    return `
                      <div class="ev-detail-head">
                        <div>
                          <div class="ev-detail-badges">
                            <span class="tag ${badge.tone}">${escapeHtml(badge.label)}</span>
                            <span class="tag muted">${escapeHtml(statusLabel)}</span>
                            <span class="tag muted">${escapeHtml(preview.confidence)} confidence</span>
                          </div>
                          <h2 class="ev-detail-title">${escapeHtml(preview.title)}</h2>
                        </div>
                        <div class="ev-detail-actions">
                          <button type="button" id="evPreviewMapFocus" class="top-btn">${mapOpen ? 'Center on map' : 'Show on map'}</button>
                          <button type="button" id="evPreviewOpenPlace" class="top-btn primary">Full Place Briefing &rarr;</button>
                        </div>
                      </div>

                      <div class="metric-pair" style="margin-top:10px;">
                        <div>
                          <div class="mp-lbl">Started &amp; Last updated</div>
                          <div class="mp-val" style="font-size:14px;">${escapeHtml(updatedFmt.combined)}</div>
                          <div class="mp-sub">First observed: ${escapeHtml(startedFmt.combined)}</div>
                        </div>
                        <div>
                          <div class="mp-lbl">Spatial scope &amp; location</div>
                          <div class="mp-val" style="font-size:14px;">${escapeHtml(preview.regionLabel)}</div>
                          <div class="mp-sub">
                            Scope radius: ${formatDistance(preview.radiusKm, state.unitSystem)} · Coordinates: <span class="code-id">${preview.lat.toFixed(2)}, ${preview.lon.toFixed(2)}</span>
                          </div>
                        </div>
                      </div>

                      <div class="place-card" style="margin-top:10px;">
                        <h3 class="place-card-title" style="font-size:14px;">Corroborating sources (${previewCitations.length || preview.sourceIds.length})</h3>
                        <p class="place-subcopy">${escapeHtml(badge.shortDescription)}</p>
                        <div class="hair-list">
                          ${
                            previewCitations.length
                              ? previewCitations
                                  .map((cit) => {
                                    const safeUrl = sanitizeExternalUrl(cit.url);
                                    const obs = formatLocalAndUtc(cit.observedAt);
                                    return `
                                  <div class="hair-row">
                                    <div>
                                      <div class="hr-title">[${escapeHtml(cit.id)}] ${escapeHtml(cit.sourceName)}</div>
                                      <div class="hr-sub">${escapeHtml(cit.summary)} · Observed: ${escapeHtml(obs.utc)}${cit.license ? ` · ${escapeHtml(cit.license)}` : ''}</div>
                                    </div>
                                    ${
                                      safeUrl
                                        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="pill-btn" style="flex-shrink:0;">Verify source &nearr;</a>`
                                        : ''
                                    }
                                  </div>`;
                                  })
                                  .join('')
                              : `<div class="hr-sub">Reported source IDs: ${escapeHtml(preview.sourceIds.join(', '))}</div>`
                          }
                        </div>
                      </div>

                      ${
                        preview.uncertainties.length
                          ? `<div class="gap-callout" style="margin-top:10px;"><strong>Limitations &amp; uncertainties:</strong> ${escapeHtml(preview.uncertainties.join(' '))}</div>`
                          : ''
                      }

                      ${
                        nearbyAssets.length
                          ? `<div style="margin-top:10px;">
                              <div class="section-label">Populated centers &amp; power infrastructure within ${formatDistance(450, state.unitSystem)}</div>
                              <div class="filter-chip-row">
                                ${nearbyAssets
                                  .map(
                                    (a) =>
                                      `<span class="tag muted">${escapeHtml(a.kind)}: ${escapeHtml(a.name)} (${formatDistance(a.distKm, state.unitSystem)} · ${escapeHtml(a.sub)})</span>`,
                                  )
                                  .join('')}
                              </div>
                            </div>`
                          : ''
                      }

                      <div class="place-card" style="margin-top:10px;">
                        <h3 class="place-card-title" style="font-size:14px;">Authoritative safety &amp; agency portals</h3>
                        <p class="place-subcopy">Official emergency agencies govern public safety alerts and response procedures.</p>
                        <div class="place-actions-bar">
                          ${prepLinks
                            .map((lnk) => {
                              const safeHref = sanitizeExternalUrl(lnk.url) || '#';
                              return `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" class="pill-btn">${escapeHtml(lnk.label)} (${escapeHtml(lnk.authority)}) &nearr;</a>`;
                            })
                            .join('')}
                        </div>
                      </div>
                    `;
                  })()
                : `<div class="gap-callout">Select an event from the list to inspect source records, timestamps, spatial scope, and official safety portals.</div>`
            }
          </section>
        </div>
      </div>
    `;

    this.wire(container, state, preview, mapOpen);

    // Restore list scroll and search focus cleanly
    requestAnimationFrame(() => {
      const nextListEl = container.querySelector('.events-list-scroll') as HTMLElement | null;
      if (nextListEl) nextListEl.scrollTop = this.listScrollTop;
    });
    if (searchWasFocused) {
      const inp = container.querySelector('#eventsSearchInp') as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        if (selStart != null) inp.setSelectionRange(selStart, selStart);
      }
    }
  }

  private wire(
    container: HTMLElement,
    state: AppState,
    preview: CanonicalEvent | null,
    mapOpen: boolean,
  ): void {
    const rerender = () => this.render(container, state, mapOpen);

    const csMount = container.querySelector('#eventsCountrySelectorMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: this.filters.countryIso2,
        allowGlobal: true,
        globalLabel: 'All countries & regions',
        onSelect: (meta) => {
          this.filters.countryIso2 = meta ? meta.iso2 : null;
          this.previewEventId = null;
          rerender();
        },
      });
    }

    container.querySelector('#eventsSearchInp')?.addEventListener('input', (e) => {
      this.filters.regionQuery = (e.target as HTMLInputElement).value;
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-evcat]').forEach((b) => {
      b.addEventListener('click', () => {
        this.filters.category = b.dataset.evcat || 'all';
        this.previewEventId = null;
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-evver]').forEach((b) => {
      b.addEventListener('click', () => {
        this.filters.verification = (b.dataset.evver as EventsFilterState['verification']) || 'all';
        this.previewEventId = null;
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-evstatus]').forEach((b) => {
      b.addEventListener('click', () => {
        this.filters.status = (b.dataset.evstatus as EventsFilterState['status']) || 'all';
        this.previewEventId = null;
        rerender();
      });
    });

    container.querySelector('#btnResetEventsFilters')?.addEventListener('click', () => {
      this.filters = { category: 'all', verification: 'all', status: 'all', regionQuery: '', countryIso2: null };
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-pick-ev]').forEach((row) => {
      row.addEventListener('click', () => {
        const listEl = container.querySelector('.events-list-scroll') as HTMLElement | null;
        if (listEl) this.listScrollTop = listEl.scrollTop;
        this.savedListWindowY = window.scrollY;
        this.previewEventId = row.dataset.pickEv || null;
        if (window.innerWidth < 900) {
          this.mobileDetailView = true;
        }
        rerender();
        if (window.innerWidth < 900) {
          window.scrollTo({ top: 0, behavior: 'auto' });
        }
      });
    });

    container.querySelector('#btnEventsBackToList')?.addEventListener('click', () => {
      const restoreY = this.savedListWindowY;
      this.mobileDetailView = false;
      rerender();
      requestAnimationFrame(() => {
        window.scrollTo(0, restoreY);
      });
    });

    container.querySelector('#btnToggleEventsMap')?.addEventListener('click', () => {
      if (preview) this.cb.onToggleMapForEvent(preview);
    });

    container.querySelector('#evPreviewMapFocus')?.addEventListener('click', () => {
      if (preview) this.cb.onToggleMapForEvent(preview);
    });

    container.querySelector('#evPreviewOpenPlace')?.addEventListener('click', () => {
      if (preview) this.cb.onSelectEventPlace(preview);
    });
  }
}
