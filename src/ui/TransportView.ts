import type { AppState } from '../state/store';
import type { CountryMeta } from '../types/domain';
import type { NormalizedAirTrack } from '../core/mobility';
import { haversineKm } from '../core/geo';
import { formatDistance, getAnchorCoordinates } from '../core/locations';
import { getEpistemicBadge } from '../core/model';
import { escapeHtml } from './HomeView';
import { mountCountrySelector } from './CountrySelector';
import { renderSvgLineChart } from './Charts';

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

export interface TransportFocusTarget {
  label: string;
  iso2?: string;
  icao?: string;
  lat: number;
  lon: number;
}

export interface TransportViewCallbacks {
  onScanAirspace: (lat: number, lon: number, icao?: string) => Promise<void>;
  onRefreshMobility: (icao?: string) => Promise<void>;
  onSelectPortId: (portid: string) => Promise<void>;
  onToggleMapAt: (lat: number, lon: number, label: string) => void;
  onSelectCityOrCountryCenter: (target: TransportFocusTarget) => void;
}

export class TransportView {
  private cb: TransportViewCallbacks;
  private focusTarget: TransportFocusTarget | null = null;
  private scanDoneKey = '';
  private cityFilterQuery = '';

  constructor(cb: TransportViewCallbacks) {
    this.cb = cb;
  }

  markScanned(key: string): void {
    this.scanDoneKey = key;
  }

  private getEffectiveFocus(state: AppState): TransportFocusTarget | null {
    if (this.focusTarget) return this.focusTarget;
    const coords = getAnchorCoordinates(state.anchor);
    if (coords.hasCoords) {
      return {
        label: state.anchor.name,
        iso2: state.anchor.iso2,
        lat: coords.lat!,
        lon: coords.lon!,
      };
    }
    return null;
  }

  render(container: HTMLElement, state: AppState, mapOpen = false): void {
    const focus = this.getEffectiveFocus(state);
    const hasCoords = Boolean(focus);
    const centerLat = focus?.lat ?? 0;
    const centerLon = focus?.lon ?? 0;
    const baltic = focus ? checkBalticAisCoverage(centerLat, centerLon) : null;
    const degradedList = state.aircraft.filter((a) => a.gpsDegraded);
    const rangeRows = focus ? buildAirspaceRangeRows(state.aircraft, centerLat, centerLon) : [];
    const scannedHere = Boolean(focus && this.scanDoneKey === `${centerLat.toFixed(1)},${centerLon.toFixed(1)}`);

    const sortedBuoys = focus
      ? [...state.buoys]
          .filter((b) => Number.isFinite(b.lat) && Number.isFinite(b.lon))
          .map((b) => ({
            buoy: b,
            distKm: Math.round(haversineKm(centerLat, centerLon, b.lat, b.lon)),
          }))
          .sort((a, b) => a.distKm - b.distKm)
          .slice(0, 10)
      : state.buoys.slice(0, 10).map((b) => ({ buoy: b, distKm: null as number | null }));

    const selectedCp = state.chokepoints.find((c) => c.portid === state.selectedPortId) || state.chokepoints[0];
    const delayedBadge = getEpistemicBadge('delayed_aggregate');
    const obsBadge = getEpistemicBadge('direct_observation');

    const cityMatches =
      this.cityFilterQuery.trim().length >= 2
        ? state.cities
            .filter((c) => c.name.toLowerCase().includes(this.cityFilterQuery.trim().toLowerCase()))
            .slice(0, 6)
        : [];

    container.innerHTML = `
      <div class="transport-page">
        <div class="page-head">
          <div>
            <span class="studio-kicker">Aviation ADS-B, METAR weather, regional AIS &amp; weekly port estimates</span>
            <h1 class="page-h1">Transport, Airspace &amp; Maritime Scope</h1>
            <p class="sources-subtitle">
              Choose any airport, city, or country to sweep local civil ADS-B coverage (~160 nm) and verify regional maritime AIS availability.
            </p>
          </div>
          <div class="sources-btn-group">
            ${
              focus
                ? `<button type="button" id="btnToggleTransportMap" class="top-btn">${mapOpen ? 'Hide map' : 'Show transport on map'}</button>`
                : ''
            }
            <button type="button" id="mobRefreshAll" class="top-btn">Refresh METAR &amp; AIS</button>
          </div>
        </div>

        <section class="transport-focus-card" aria-label="Select global city, airport or country for flight scan">
          <div class="transport-picker-top">
            <div class="transport-picker-col">
              <label for="transCityInp" class="filter-grp-lbl" style="display:block;margin-bottom:4px;">Airport or city hub</label>
              <div class="transport-hub-row">
                <select id="transHubSel" class="ui-inp" aria-label="Choose global aviation hub">
                  <option value="">Choose airport / maritime hub...</option>
                  ${WORLD_TRANSPORT_HUBS.map(
                    (h) =>
                      `<option value="${escapeHtml(h.id)}" ${focus?.icao === h.icao ? 'selected' : ''}>${escapeHtml(h.label)} — ${escapeHtml(h.country)}</option>`,
                  ).join('')}
                </select>
                <div class="transport-city-search">
                  <input
                    id="transCityInp"
                    type="search"
                    class="ui-inp"
                    placeholder="Or search any city globally..."
                    value="${escapeHtml(this.cityFilterQuery)}"
                  />
                  ${
                    cityMatches.length
                      ? `<div class="trans-city-suggest">
                          ${cityMatches
                            .map(
                              (c) =>
                                `<button type="button" class="trans-suggest-btn" data-tcity="${escapeHtml(c.name)}" data-tcountry="${escapeHtml(c.country)}" data-tiso="${escapeHtml(c.iso2)}" data-tlat="${c.lat}" data-tlon="${c.lon}">
                                  ${escapeHtml(c.name)}, ${escapeHtml(c.country)} (${escapeHtml(c.iso2)})
                                </button>`,
                            )
                            .join('')}
                        </div>`
                      : ''
                  }
                </div>
              </div>
            </div>

            <div class="transport-picker-col">
              <span class="filter-grp-lbl" style="display:block;margin-bottom:4px;">Or switch by country</span>
              <div id="transCountryMount"></div>
            </div>
          </div>

          <div class="filter-chip-row" style="margin-top:8px;">
            <span class="filter-grp-lbl">Quick select:</span>
            ${(['hub-egll', 'hub-rjtt', 'hub-mpto', 'hub-essa', 'hub-kjfk', 'hub-wsss'] as const)
              .map((id) => {
                const h = WORLD_TRANSPORT_HUBS.find((x) => x.id === id)!;
                const active = focus?.icao === h.icao;
                return `<button type="button" class="chip ${active ? 'active' : ''}" data-quick-hub="${escapeHtml(h.id)}">${escapeHtml(h.city)}</button>`;
              })
              .join('')}
          </div>

          <div class="transport-active-strip">
            <div>
              <strong>Selected focus:</strong>
              ${
                focus
                  ? `${escapeHtml(focus.label)} (<span class="code-id">${focus.lat.toFixed(2)}, ${focus.lon.toFixed(2)}</span>)`
                  : 'No location chosen yet — select London, Tokyo, Panama, or any city above.'
              }
            </div>
            <button type="button" id="mobScanAir" class="top-btn primary" ${!hasCoords ? 'disabled' : ''}>
              ${hasCoords ? `Scan flights near ${escapeHtml(focus!.label.split('(')[0].trim())}` : 'Choose a location to scan'}
            </button>
          </div>
        </section>

        <div class="transport-grid-2">
          <!-- CARD 1: AIRSPACE RANGE TABLE (ZERO SPINNING HUD RADAR) -->
          <section class="place-card" aria-label="Local civil airspace range table">
            <div class="place-card-head">
              <div>
                <span class="place-card-kicker">Open ADS-B feeder network · Feeder-dependent <= 160 nm radius</span>
                <h2 class="place-card-title">Civil flights &amp; GNSS integrity (${state.aircraft.length} aircraft)</h2>
              </div>
              <span class="tag ${obsBadge.tone}">${escapeHtml(obsBadge.label)}</span>
            </div>
            <p class="place-subcopy">
              ${degradedList.length} GNSS integrity alert(s) · ${state.ewZones.length} affected grid cells. Oceanic &amp; low-receiver corridors have partial feeder gaps.
            </p>
            ${
              rangeRows.length
                ? `
                  <div class="cmp-desktop-table-wrap" style="max-height:360px;overflow:auto;">
                    <table class="cmp-table">
                      <thead>
                        <tr>
                          <th>Callsign</th>
                          <th>Altitude</th>
                          <th>Speed</th>
                          <th>Distance &amp; Bearing</th>
                          <th>GNSS / Phase</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${rangeRows
                          .slice(0, 40)
                          .map(
                            (r) => `
                          <tr class="clickable" data-flylat="${r.track.lat}" data-flylon="${r.track.lon}">
                            <td><strong>${escapeHtml(r.track.callsign)}</strong></td>
                            <td>FL${Math.round(r.track.altFt / 100)} (${r.track.altFt.toLocaleString()} ft)</td>
                            <td>${Math.round(r.track.speedKt)} kn · ${Math.round(r.track.heading)}°</td>
                            <td>${formatDistance(r.distKm, state.unitSystem)} · ${r.bearingDeg}°</td>
                            <td>
                              <span class="tag ${r.track.gpsDegraded ? 'ochre' : 'accent'}">
                                ${r.track.gpsDegraded ? 'GNSS degraded' : escapeHtml(r.track.phase)}
                              </span>
                            </td>
                          </tr>`,
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                  <div class="cmp-mobile-cards" style="max-height:360px;overflow-y:auto;">
                    ${rangeRows
                      .slice(0, 30)
                      .map(
                        (r) => `
                      <div class="hair-row clickable" data-flylat="${r.track.lat}" data-flylon="${r.track.lon}">
                        <div>
                          <div class="hr-title">${escapeHtml(r.track.callsign)} · FL${Math.round(r.track.altFt / 100)} · ${Math.round(r.track.speedKt)} kn</div>
                          <div class="hr-sub">${formatDistance(r.distKm, state.unitSystem)} away (${r.bearingDeg}°) · Heading ${Math.round(r.track.heading)}°</div>
                        </div>
                        <span class="tag ${r.track.gpsDegraded ? 'ochre' : 'accent'}">${r.track.gpsDegraded ? 'GNSS degraded' : escapeHtml(r.track.phase)}</span>
                      </div>`,
                      )
                      .join('')}
                  </div>
                `
                : `<div class="gap-callout">${
                    !hasCoords
                      ? 'Choose an airport, city, or country above to run an ADS-B sweep.'
                      : scannedHere
                        ? `Zero civil aircraft transponders currently reporting via public feeders within 160 nm of ${escapeHtml(focus!.label)}.`
                        : 'Click "Scan flights" above to query nearby open ADS-B feeders.'
                  }</div>`
            }
          </section>

          <!-- CARD 2: REGIONAL MARINE AIS BOUNDARY & OCEAN BUOYS -->
          <section class="place-card" aria-label="Maritime AIS boundary and NOAA ocean buoys">
            <div class="place-card-head">
              <div>
                <span class="place-card-kicker">Digitraffic Marine AIS (Regional) &amp; NOAA NDBC Buoys (Global)</span>
                <h2 class="place-card-title">Marine vessels &amp; ocean buoys</h2>
              </div>
              <span class="tag ${obsBadge.tone}">${escapeHtml(obsBadge.label)}</span>
            </div>

            ${
              baltic
                ? `<div class="${baltic.covered ? 'sources-copy-toast' : 'degraded-banner'}" id="balticCoverageNotice">
                    <strong>${baltic.covered ? 'Baltic AIS active:' : 'Regional boundary notice:'}</strong> ${escapeHtml(baltic.note)}
                  </div>`
                : `<div class="gap-callout" id="balticCoverageNotice">Select a city or port to verify whether it falls inside free Baltic AIS waters (53°–66.5°N, 9°–31°E).</div>`
            }

            <div class="hair-list" style="max-height:300px;overflow-y:auto;">
              ${
                sortedBuoys
                  .map(
                    ({ buoy, distKm }) => `
                  <div class="hair-row clickable" data-flylat="${buoy.lat}" data-flylon="${buoy.lon}">
                    <div>
                      <div class="hr-title">NOAA Ocean Buoy #${escapeHtml(buoy.stn)}${distKm != null ? ` (${formatDistance(distKm, state.unitSystem)})` : ''}</div>
                      <div class="hr-sub">Wave: ${buoy.waveM ?? '--'} m · Sea: ${buoy.seaTempC ?? '--'}°C · Pressure: ${buoy.pressHpa ?? '--'} hPa</div>
                    </div>
                    <span class="tag accent">Buoy</span>
                  </div>`,
                  )
                  .join('') || '<div class="gap-callout">Loading NOAA NDBC ocean buoy stations...</div>'
              }
              ${
                baltic?.covered && state.balticAis.length
                  ? state.balticAis
                      .slice(0, 8)
                      .map((v) => {
                        const c = v.geometry?.coordinates;
                        return c
                          ? `<div class="hair-row clickable" data-flylat="${c[1]}" data-flylon="${c[0]}">
                              <div>
                                <div class="hr-title">Baltic Vessel MMSI ${escapeHtml(String(v.mmsi ?? 'Vessel'))}</div>
                                <div class="hr-sub">SOG ${v.properties?.sog ?? 0} kn · COG ${v.properties?.cog ?? 0}°</div>
                              </div>
                              <span class="tag sage">Baltic AIS</span>
                            </div>`
                          : '';
                      })
                      .join('')
                  : ''
              }
            </div>
          </section>
        </div>

        <!-- CARD 3: AIRPORT METAR WEATHER OBSERVATIONS -->
        <section class="place-card" aria-label="Airport METAR weather observations">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">NOAA AviationWeather.gov · Synoptic hourly airfield sensors</span>
              <h2 class="place-card-title">Airport surface weather (METAR)</h2>
            </div>
            <span class="tag ${obsBadge.tone}">${escapeHtml(obsBadge.label)}</span>
          </div>
          <div class="hair-list" style="max-height:240px;overflow-y:auto;">
            ${
              state.metars
                .map(
                  (m) => `
                <div class="hair-row">
                  <div>
                    <div class="hr-title">Airport <span class="code-id">${escapeHtml(m.icaoId || 'ICAO')}</span> ${m.fltcat ? `· ${escapeHtml(m.fltcat)}` : ''}</div>
                    <div class="hr-sub code-id" style="font-size:11px;">${escapeHtml(m.rawOb || 'No METAR text')}</div>
                  </div>
                  <span class="tag sage">${m.temp != null ? `${m.temp}°C` : 'METAR'}</span>
                </div>`,
                )
                .join('') || '<div class="gap-callout">Loading AviationWeather METAR stations (KJFK, EGLL, RJTT, OMDB, VABB, WSSS, EDDF)...</div>'
            }
          </div>
        </section>

        <!-- CARD 4: DELAYED PORTWATCH MARITIME CORRIDOR THROUGHPUT -->
        <section class="place-card" aria-label="IMF PortWatch weekly shipping estimates">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">IMF PortWatch · Weekly delayed historical port-call counts (NOT live AIS)</span>
              <h2 class="place-card-title">Global shipping corridors (${state.chokepoints.length || 28} bottlenecks)</h2>
            </div>
            <div class="compare-port-actions">
              <select id="transPortSel" class="ui-inp" aria-label="Select maritime corridor">
                ${state.chokepoints
                  .map(
                    (cp) =>
                      `<option value="${escapeHtml(cp.portid)}" ${cp.portid === state.selectedPortId ? 'selected' : ''}>${escapeHtml(cp.name)}${cp.country ? ` (${escapeHtml(cp.country)})` : ''}</option>`,
                  )
                  .join('')}
              </select>
              <span class="tag ${delayedBadge.tone}">${escapeHtml(delayedBadge.label)}</span>
            </div>
          </div>
          <p class="place-subcopy">
            ${selectedCp ? `Selected corridor: ${escapeHtml(selectedCp.name)}. ` : ''}Subsea cable catalog indexes ${(state.cableGeo?.features?.length || 0).toLocaleString()} routes separately from shipping volume.
          </p>
          ${
            state.chokepointSeries.length >= 2
              ? renderSvgLineChart({
                  series: [
                    { label: 'Total vessel calls/day', values: state.chokepointSeries.map((s) => s.nTotal), color: '#7c9cf5' },
                    { label: 'Tankers/day', values: state.chokepointSeries.map((s) => s.nTanker), color: '#f5a524' },
                    { label: 'Cargo/day', values: state.chokepointSeries.map((s) => s.nCargo), color: '#34d399' },
                  ],
                  labels: state.chokepointSeries.map((s) => s.date.slice(5)),
                  height: 145,
                })
              : '<div class="gap-callout">Loading IMF PortWatch daily vessel transit history...</div>'
          }
        </section>
      </div>
    `;

    this.wire(container, state, focus);
  }

  private wire(container: HTMLElement, state: AppState, focus: TransportFocusTarget | null): void {
    const activateTarget = (target: TransportFocusTarget, portHint?: string) => {
      this.focusTarget = target;
      this.cityFilterQuery = '';
      this.cb.onSelectCityOrCountryCenter(target);
      void this.cb.onScanAirspace(target.lat, target.lon, target.icao);
      if (portHint) void this.cb.onSelectPortId(portHint);
      this.render(container, state);
    };

    const csMount = container.querySelector('#transCountryMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: focus?.iso2 || null,
        allowGlobal: false,
        placeholder: 'Select any country...',
        onSelect: (meta: CountryMeta | null) => {
          if (meta && Number.isFinite(meta.lat) && Number.isFinite(meta.lon) && !(meta.lat === 0 && meta.lon === 0)) {
            activateTarget({ label: meta.capital ? `${meta.capital}, ${meta.name}` : meta.name, iso2: meta.iso2, lat: meta.lat, lon: meta.lon });
          }
        },
      });
    }

    container.querySelector('#transHubSel')?.addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value;
      const hub = WORLD_TRANSPORT_HUBS.find((h) => h.id === id);
      if (hub) {
        activateTarget({ label: hub.label, iso2: hub.iso2, icao: hub.icao, lat: hub.lat, lon: hub.lon }, hub.portHint);
      }
    });

    container.querySelectorAll<HTMLElement>('[data-quick-hub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hub = WORLD_TRANSPORT_HUBS.find((h) => h.id === btn.dataset.quickHub);
        if (hub) {
          activateTarget({ label: hub.label, iso2: hub.iso2, icao: hub.icao, lat: hub.lat, lon: hub.lon }, hub.portHint);
        }
      });
    });

    const cityInp = container.querySelector('#transCityInp') as HTMLInputElement | null;
    cityInp?.addEventListener('input', (e) => {
      this.cityFilterQuery = (e.target as HTMLInputElement).value;
      this.render(container, state);
      const nextInp = container.querySelector('#transCityInp') as HTMLInputElement | null;
      if (nextInp) {
        nextInp.focus();
        nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
      }
    });

    container.querySelectorAll<HTMLElement>('[data-tcity]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.tcity || '';
        const country = btn.dataset.tcountry || '';
        const iso2 = btn.dataset.tiso || '';
        const lat = Number(btn.dataset.tlat);
        const lon = Number(btn.dataset.tlon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          activateTarget({ label: `${name}, ${country}`, iso2, lat, lon });
        }
      });
    });

    container.querySelector('#mobScanAir')?.addEventListener('click', async (e) => {
      if (!focus) return;
      (e.currentTarget as HTMLButtonElement).textContent = 'Scanning ADS-B...';
      await this.cb.onScanAirspace(focus.lat, focus.lon, focus.icao);
    });

    container.querySelector('#mobRefreshAll')?.addEventListener('click', () => {
      void this.cb.onRefreshMobility(focus?.icao);
    });

    container.querySelector('#transPortSel')?.addEventListener('change', (e) => {
      void this.cb.onSelectPortId((e.target as HTMLSelectElement).value);
    });

    container.querySelector('#btnToggleTransportMap')?.addEventListener('click', () => {
      if (focus) this.cb.onToggleMapAt(focus.lat, focus.lon, focus.label);
    });

    container.querySelectorAll<HTMLElement>('[data-flylat]').forEach((el) => {
      el.addEventListener('click', () => {
        this.cb.onToggleMapAt(Number(el.dataset.flylat), Number(el.dataset.flylon), focus?.label || 'Transport Track');
      });
    });
  }
}
