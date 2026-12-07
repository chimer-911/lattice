import type { AppState } from '../state/store';
import type { CountryMeta } from '../types/domain';
import { computeSolarPosition } from '../core/solar';
import { computeTopocentricPass, findOverpasses } from '../core/orbital';
import { getAnchorCoordinates } from '../core/locations';
import { formatLocalAndUtc, getEpistemicBadge } from '../core/model';
import { escapeHtml } from './HomeView';
import { mountCountrySelector } from './CountrySelector';
import { drawOrbitalSkyDomeCanvas } from './TelemetryCanvases';

export interface SpaceObserverTarget {
  label: string;
  iso2?: string;
  lat: number;
  lon: number;
}

export const WORLD_SPACE_CITIES: SpaceObserverTarget[] = [
  { label: 'Tromso, Norway (Aurora zone)', iso2: 'NO', lat: 69.649, lon: 18.955 },
  { label: 'Reykjavik, Iceland', iso2: 'IS', lat: 64.147, lon: -21.943 },
  { label: 'Tokyo, Japan', iso2: 'JP', lat: 35.687, lon: 139.75 },
  { label: 'San Francisco, United States', iso2: 'US', lat: 37.775, lon: -122.419 },
  { label: 'Santiago, Chile', iso2: 'CL', lat: -33.44, lon: -70.651 },
  { label: 'Cape Town, South Africa', iso2: 'ZA', lat: -33.925, lon: 18.424 },
  { label: 'Nairobi, Kenya', iso2: 'KE', lat: -1.292, lon: 36.822 },
  { label: 'Sydney, Australia', iso2: 'AU', lat: -33.869, lon: 151.209 },
];

export interface GeomagneticScaleSummary {
  scaleCode: string;
  label: string;
  riskLevel: 'quiet' | 'active' | 'storm';
  summary: string;
}

export function assessGeomagneticScale(kpRaw: number | string | null | undefined): GeomagneticScaleSummary {
  const kp = kpRaw != null && kpRaw !== '' ? Number(kpRaw) : NaN;
  if (!Number.isFinite(kp)) {
    return {
      scaleCode: 'Unavailable',
      label: 'NOAA Kp syncing',
      riskLevel: 'quiet',
      summary: 'Awaiting latest planetary K-index reading from NOAA SWPC.',
    };
  }
  if (kp >= 9) return { scaleCode: 'G5', label: 'G5 Extreme Storm', riskLevel: 'storm', summary: 'Widespread power grid voltage alarms and blackout HF/GNSS risk.' };
  if (kp >= 8) return { scaleCode: 'G4', label: 'G4 Severe Storm', riskLevel: 'storm', summary: 'Aurora visible to mid-latitudes; precision GPS phase lock degraded.' };
  if (kp >= 7) return { scaleCode: 'G3', label: 'G3 Strong Storm', riskLevel: 'storm', summary: 'Intermittent satellite surface charging and low-frequency radio interference.' };
  if (kp >= 6) return { scaleCode: 'G2', label: 'G2 Moderate Storm', riskLevel: 'storm', summary: 'High-latitude aurora possible; transformer alerts near 55° geomagnetic.' };
  if (kp >= 5) return { scaleCode: 'G1', label: 'G1 Minor Storm', riskLevel: 'storm', summary: 'Weak power grid fluctuations possible; aurora visible at high latitudes.' };
  if (kp >= 4) return { scaleCode: 'G0', label: 'Active Conditions', riskLevel: 'active', summary: 'Elevated solar wind coupling; high-latitude aurora possible under clear skies.' };
  return { scaleCode: 'Quiet', label: 'Quiet Geomagnetic State', riskLevel: 'quiet', summary: 'Nominal solar-terrestrial coupling (Kp < 4).' };
}

function sanitizePreviewUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {}
  return null;
}

export interface SpaceViewCallbacks {
  onSwitchSatGroup: (group: AppState['satGroup']) => Promise<void>;
  onSearchStac: (lat: number, lon: number) => Promise<void>;
  onRefreshSpace: () => Promise<void>;
  onToggleSpaceMap: (lat: number, lon: number) => void;
}

export class SpaceView {
  private cb: SpaceViewCallbacks;
  private observer: SpaceObserverTarget | null = null;
  private citySearchQuery = '';
  private stacBusy = false;

  constructor(cb: SpaceViewCallbacks) {
    this.cb = cb;
  }

  private getObserver(state: AppState): SpaceObserverTarget | null {
    if (this.observer) return this.observer;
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
    const obs = this.getObserver(state);
    const hasCoords = Boolean(obs);
    const obsLat = obs?.lat ?? 0;
    const obsLon = obs?.lon ?? 0;

    const now = new Date();
    const sunPos = computeSolarPosition(now, obsLat, obsLon);
    const passes = hasCoords ? findOverpasses(state.satOmms, obsLat, obsLon, 2500, 16, now) : [];
    const skyPoints = hasCoords
      ? state.satOmms
          .slice(0, 45)
          .map((o) => computeTopocentricPass(o, obsLat, obsLon, now))
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
      : [];

    const sw = (state.spacewx || {}) as {
      wind?: { proton_speed?: number; time_tag?: string };
      mag?: { bt?: number; bz_gsm?: number };
      kp?: Array<{ kp_index?: number } | [string, string]>;
      cmes?: Array<{ id?: string; time?: string; speed?: number | null; note?: string }>;
      degradedFeeds?: Array<{ source?: string; reason?: string; rateLimited?: boolean }>;
    };
    const latestKpRaw = sw.kp?.[sw.kp.length - 1];
    const kpVal = Array.isArray(latestKpRaw)
      ? latestKpRaw[1]
      : (latestKpRaw as { kp_index?: number } | undefined)?.kp_index;
    const gScale = assessGeomagneticScale(kpVal);
    const donkiNotice = sw.degradedFeeds?.find((f) => /DONKI/i.test(f.source || ''));

    const obsBadge = getEpistemicBadge('direct_observation');
    const modelBadge = getEpistemicBadge('model_estimate');
    const officialBadge = getEpistemicBadge('official_update');
    const histBadge = getEpistemicBadge('historical_data');

    const cityMatches =
      this.citySearchQuery.trim().length >= 2
        ? state.cities
            .filter((c) => c.name.toLowerCase().includes(this.citySearchQuery.trim().toLowerCase()))
            .slice(0, 6)
        : [];

    container.innerHTML = `
      <div class="space-page">
        <div class="page-head">
          <div>
            <span class="studio-kicker">Separated cadences: 1-min NOAA SWPC · Keplerian OMM passes · ~5-day Sentinel-2 imagery</span>
            <h1 class="page-h1">Space Weather, Satellite Overpasses &amp; Imagery</h1>
            <p class="sources-subtitle">
              Real-time geomagnetic telemetry (NOAA SWPC), predicted satellite passes for any city worldwide, upcoming launches, and Copernicus Sentinel-2 previews.
            </p>
          </div>
          <div class="sources-btn-group">
            ${
              obs
                ? `<button type="button" id="btnToggleSpaceMap" class="top-btn">${mapOpen ? 'Hide map' : 'Show satellites on map'}</button>`
                : ''
            }
            <button type="button" id="spaceRefresh" class="top-btn">Sync satellites &amp; launches</button>
          </div>
        </div>

        <!-- OBSERVER CITY / COUNTRY SELECTOR -->
        <section class="transport-focus-card" aria-label="Select observer city or country">
          <div class="transport-picker-top">
            <div class="transport-picker-col">
              <label for="spaceCityInp" class="filter-grp-lbl" style="display:block;margin-bottom:4px;">Observer location for passes &amp; imagery</label>
              <div class="transport-hub-row">
                <select id="spacePresetSel" class="ui-inp" aria-label="Choose global observation city">
                  <option value="">Choose a benchmark latitude city...</option>
                  ${WORLD_SPACE_CITIES.map(
                    (c, idx) =>
                      `<option value="${idx}" ${obs && Math.abs(obs.lat - c.lat) < 0.05 && Math.abs(obs.lon - c.lon) < 0.05 ? 'selected' : ''}>${escapeHtml(c.label)}</option>`,
                  ).join('')}
                </select>
                <div class="transport-city-search">
                  <input
                    id="spaceCityInp"
                    type="search"
                    class="ui-inp"
                    placeholder="Or type any world city..."
                    value="${escapeHtml(this.citySearchQuery)}"
                  />
                  ${
                    cityMatches.length
                      ? `<div class="trans-city-suggest">
                          ${cityMatches
                            .map(
                              (c) =>
                                `<button type="button" class="trans-suggest-btn" data-scity="${escapeHtml(c.name)}" data-scountry="${escapeHtml(c.country)}" data-siso="${escapeHtml(c.iso2)}" data-slat="${c.lat}" data-slon="${c.lon}">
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
              <div id="spaceCountryMount"></div>
            </div>
          </div>

          <div class="filter-chip-row" style="margin-top:8px;">
            <span class="filter-grp-lbl">Quick latitudes:</span>
            ${WORLD_SPACE_CITIES.slice(0, 6)
              .map(
                (c, i) =>
                  `<button type="button" class="chip ${obs && Math.abs(obs.lat - c.lat) < 0.05 ? 'active' : ''}" data-quick-space="${i}">${escapeHtml(c.label.split(',')[0])}</button>`,
              )
              .join('')}
          </div>

          <div class="transport-active-strip">
            <div>
              <strong>Observer location:</strong>
              ${
                obs
                  ? `${escapeHtml(obs.label)} (<span class="code-id">${obs.lat.toFixed(2)}, ${obs.lon.toFixed(2)}</span>)`
                  : 'None selected yet — choose any city or country above to compute satellite passes & Sentinel-2 footprints.'
              }
            </div>
            <button type="button" id="spaceRunStac" class="top-btn primary" ${!hasCoords || this.stacBusy ? 'disabled' : ''}>
              ${this.stacBusy ? 'Querying Sentinel-2...' : hasCoords ? 'Refresh Sentinel-2 scenes' : 'Select location for imagery'}
            </button>
          </div>
        </section>

        <!-- SECTION 1: LIVE SPACE WEATHER (1-MINUTE NOAA SWPC + NASA DONKI) -->
        <section class="place-card" aria-label="Space weather and geomagnetic storm risk">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">NOAA SWPC (1-min live solar wind &amp; Kp) · NASA DONKI CME catalog</span>
              <h2 class="place-card-title">Geomagnetic storm &amp; solar telemetry</h2>
            </div>
            <div class="source-badge-cluster">
              <span class="tag ${gScale.riskLevel === 'storm' ? 'vermilion' : gScale.riskLevel === 'active' ? 'ochre' : 'sage'}">${escapeHtml(gScale.label)}</span>
              <span class="tag ${obsBadge.tone}">${escapeHtml(obsBadge.label)}</span>
            </div>
          </div>
          <p class="place-subcopy">${escapeHtml(gScale.summary)}</p>

          <div class="metric-pair space-metrics-grid">
            <div>
              <div class="mp-lbl">Solar wind speed (NOAA L1)</div>
              <div class="mp-val">${sw.wind?.proton_speed != null ? `${sw.wind.proton_speed} km/s` : 'Unavailable'}</div>
              <div class="mp-sub">${sw.wind?.time_tag ? escapeHtml(formatLocalAndUtc(sw.wind.time_tag).utc) : '1-minute live feed'}</div>
            </div>
            <div>
              <div class="mp-lbl">Interplanetary Bz / Bt</div>
              <div class="mp-val">${sw.mag?.bz_gsm != null ? `${sw.mag.bz_gsm} / ${sw.mag.bt ?? '--'} nT` : 'Unavailable'}</div>
              <div class="mp-sub">Southward Bz &lt; -5 nT drives storms</div>
            </div>
            <div>
              <div class="mp-lbl">Planetary Kp index</div>
              <div class="mp-val">${kpVal != null ? `${kpVal} (${gScale.scaleCode})` : 'Unavailable'}</div>
              <div class="mp-sub">3-hour official planetary estimate</div>
            </div>
            <div>
              <div class="mp-lbl">Cataloged orbits loaded</div>
              <div class="mp-val">${state.satPositions.length}</div>
              <div class="mp-sub">Active CelesTrak OMM group: ${escapeHtml(state.satGroup)}</div>
            </div>
          </div>

          ${
            donkiNotice
              ? `<div class="degraded-banner" id="spaceDonkiNotice">
                  <strong>NASA DONKI rate-limit / unavailability notice:</strong> ${escapeHtml(
                    donkiNotice.reason || 'NASA DEMO_KEY HTTP 429 limit or timeout',
                  )}. Core NOAA SWPC solar wind, magnetic field, Kp, and Sentinel-2 feeds remain active.
                </div>`
              : ''
          }
        </section>

        <div class="transport-grid-2">
          <!-- SECTION 2: OVERHEAD SKY DOME & SATELLITE PASS PREDICTOR (MODEL ESTIMATE) -->
          <section class="place-card" aria-label="Satellite overhead pass predictions">
            <div class="place-card-head">
              <div>
                <span class="place-card-kicker">CelesTrak OMM · Keplerian/J2 orbital propagation (NOT optical sighting confirmation)</span>
                <h2 class="place-card-title">Predicted satellite passes</h2>
              </div>
              <div class="source-badge-cluster">
                <select id="spaceGroupSel" class="ui-inp" style="width:auto;min-height:36px;" aria-label="Select satellite catalog">
                  <option value="stations" ${state.satGroup === 'stations' ? 'selected' : ''}>Space Stations (ISS, CSS)</option>
                  <option value="visual" ${state.satGroup === 'visual' ? 'selected' : ''}>100 Brightest Visual</option>
                  <option value="resource" ${state.satGroup === 'resource' ? 'selected' : ''}>Earth Resources (Sentinel / Landsat)</option>
                  <option value="active" ${state.satGroup === 'active' ? 'selected' : ''}>Active Satellites Catalog</option>
                </select>
                <span class="tag ${modelBadge.tone}">${escapeHtml(modelBadge.label)}</span>
              </div>
            </div>

            ${
              hasCoords
                ? `
                  <canvas id="spaceSkyDomeCanvas" style="width:100%;height:280px;display:block;border-radius:8px;border:1px solid var(--hairline);background:#05080d;"></canvas>
                  <div class="hair-list" style="max-height:260px;overflow-y:auto;">
                    ${
                      passes
                        .map(
                          (p) => `
                        <div class="hair-row clickable" data-flylat="${p.lat}" data-flylon="${p.lon}">
                          <div>
                            <div class="hr-title">${escapeHtml(p.name)} (<span class="code-id">#${p.noradId}</span>)</div>
                            <div class="hr-sub">Altitude ${p.altKm} km · Speed ${p.velKms} km/s · Ground distance ${p.distKm} km</div>
                          </div>
                          <span class="tag violet">${p.etaMin === 0 ? 'Overhead now' : `T+${p.etaMin}m`}</span>
                        </div>`,
                        )
                        .join('') || '<div class="gap-callout">Syncing CelesTrak OMM ephemerides for pass calculations...</div>'
                    }
                  </div>
                `
                : `<div class="gap-callout">Select an observer city or country above to compute overhead satellite Azimuth/Elevation pass windows.</div>`
            }
          </section>

          <!-- SECTION 3: SENTINEL-2 EARTH OBSERVATION IMAGERY & ATTRIBUTION -->
          <section class="place-card" aria-label="ESA Copernicus Sentinel-2 Earth Observation">
            <div class="place-card-head">
              <div>
                <span class="place-card-kicker">Element84 AWS Earth Search STAC · ~5-day optical revisit (delayed)</span>
                <h2 class="place-card-title">Sentinel-2 Earth imagery</h2>
              </div>
              <span class="tag ${histBadge.tone}">${escapeHtml(histBadge.label)}</span>
            </div>

            <div id="spaceStacGrid">
              ${
                !hasCoords
                  ? `<div class="gap-callout">Choose any city or country above to inspect recent Copernicus Sentinel-2 scenes, acquisition timestamps, and cloud cover.</div>`
                  : state.stacItems.length
                    ? `<div class="stac-grid">
                        ${state.stacItems
                          .slice(0, 4)
                          .map((s) => {
                            const preview = sanitizePreviewUrl(s.preview);
                            const dtFmt = s.datetime ? formatLocalAndUtc(s.datetime) : null;
                            const cloudPct = s.cloudCover != null ? `${s.cloudCover}% cloud cover` : 'Cloud % unlisted';
                            return `
                              <article class="stac-card">
                                ${preview ? `<img src="${escapeHtml(preview)}" alt="Sentinel-2 preview ${escapeHtml(s.id || '')}" />` : ''}
                                <div class="stac-meta">
                                  <div><strong>Acquired:</strong> ${escapeHtml(dtFmt?.valid ? dtFmt.combined : String(s.datetime || 'Unknown date'))}</div>
                                  <div><strong>Cloud limit:</strong> ${escapeHtml(cloudPct)} · Res: 10m nominal RGB preview</div>
                                  <div><strong>Attribution:</strong> ESA Copernicus Open / AWS Element84 STAC${s.mgrs ? ` (<span class="code-id">${escapeHtml(s.mgrs)}</span>)` : ''}</div>
                                </div>
                              </article>
                            `;
                          })
                          .join('')}
                      </div>`
                    : `<div class="gap-callout">No cloudless Sentinel-2 L2A scenes returned yet for ${escapeHtml(obs!.label)}. Optical radar/cloud limitations apply; click "Refresh Sentinel-2 scenes" to query Element84 STAC.</div>`
              }
            </div>
          </section>
        </div>

        <!-- SECTION 4: ROCKET LAUNCH MANIFEST & CME NOTES -->
        <section class="place-card" aria-label="Upcoming launches and CME events">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">SpaceDevs Launch Library 2 · Schedule subject to orbital scrub / delays</span>
              <h2 class="place-card-title">Upcoming rocket launches &amp; solar events</h2>
            </div>
            <span class="tag ${officialBadge.tone}">${escapeHtml(officialBadge.label)}</span>
          </div>

          <div class="hair-list" style="max-height:280px;overflow-y:auto;">
            ${
              state.launches
                .slice(0, 8)
                .map((l) => {
                  const netIso = String(l.net || l.window_start || '');
                  const netFmt = netIso ? formatLocalAndUtc(netIso) : null;
                  return `
                  <div class="hair-row">
                    <div>
                      <div class="hr-title">${escapeHtml(l.name || 'Scheduled Launch')}</div>
                      <div class="hr-sub">${escapeHtml(netFmt?.valid ? netFmt.combined : netIso.slice(0, 16))} · ${escapeHtml(l.pad?.location?.name || 'Launch Complex')}</div>
                    </div>
                    <span class="tag ochre">${escapeHtml(l.status?.name || 'Scheduled')}</span>
                  </div>`;
                })
                .join('') || '<div class="gap-callout">Loading upcoming orbital launch manifest from SpaceDevs...</div>'
            }
            ${(sw.cmes || [])
              .slice(0, 4)
              .map(
                (c) => `
              <div class="hair-row">
                <div>
                  <div class="hr-title">Solar CME ${escapeHtml(c.id || '')}</div>
                  <div class="hr-sub">${escapeHtml(String(c.time || '').slice(0, 16))}Z · ${escapeHtml((c.note || '').slice(0, 100))}</div>
                </div>
                <span class="tag vermilion">${c.speed ? `${c.speed} km/s` : 'CME'}</span>
              </div>`,
              )
              .join('')}
          </div>
        </section>
      </div>
    `;

    const skyCvs = container.querySelector('#spaceSkyDomeCanvas') as HTMLCanvasElement | null;
    if (skyCvs && hasCoords) {
      requestAnimationFrame(() => drawOrbitalSkyDomeCanvas(skyCvs, skyPoints, sunPos));
    }

    this.wire(container, state, obs);
  }

  private wire(container: HTMLElement, state: AppState, obs: SpaceObserverTarget | null): void {
    const runStacWithBusy = async (lat: number, lon: number) => {
      this.stacBusy = true;
      this.render(container, state);
      try {
        await this.cb.onSearchStac(lat, lon);
      } finally {
        this.stacBusy = false;
        if (document.body.contains(container)) this.render(container, state);
      }
    };

    const activateObserver = (target: SpaceObserverTarget) => {
      this.observer = target;
      this.citySearchQuery = '';
      void runStacWithBusy(target.lat, target.lon);
    };

    const csMount = container.querySelector('#spaceCountryMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: obs?.iso2 || null,
        allowGlobal: false,
        placeholder: 'Choose any country...',
        onSelect: (meta: CountryMeta | null) => {
          if (meta && Number.isFinite(meta.lat) && Number.isFinite(meta.lon) && !(meta.lat === 0 && meta.lon === 0)) {
            activateObserver({ label: meta.capital ? `${meta.capital}, ${meta.name}` : meta.name, iso2: meta.iso2, lat: meta.lat, lon: meta.lon });
          }
        },
      });
    }

    container.querySelector('#spacePresetSel')?.addEventListener('change', (e) => {
      const idx = Number((e.target as HTMLSelectElement).value);
      const picked = WORLD_SPACE_CITIES[idx];
      if (picked) activateObserver(picked);
    });

    container.querySelectorAll<HTMLElement>('[data-quick-space]').forEach((b) => {
      b.addEventListener('click', () => {
        const picked = WORLD_SPACE_CITIES[Number(b.dataset.quickSpace)];
        if (picked) activateObserver(picked);
      });
    });

    const cityInp = container.querySelector('#spaceCityInp') as HTMLInputElement | null;
    cityInp?.addEventListener('input', (e) => {
      this.citySearchQuery = (e.target as HTMLInputElement).value;
      this.render(container, state);
      const nextInp = container.querySelector('#spaceCityInp') as HTMLInputElement | null;
      if (nextInp) {
        nextInp.focus();
        nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
      }
    });

    container.querySelectorAll<HTMLElement>('[data-scity]').forEach((b) => {
      b.addEventListener('click', () => {
        const lat = Number(b.dataset.slat);
        const lon = Number(b.dataset.slon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          activateObserver({
            label: `${b.dataset.scity || ''}, ${b.dataset.scountry || ''}`,
            iso2: b.dataset.siso,
            lat,
            lon,
          });
        }
      });
    });

    container.querySelector('#spaceGroupSel')?.addEventListener('change', (e) => {
      void this.cb.onSwitchSatGroup((e.target as HTMLSelectElement).value as AppState['satGroup']);
    });

    container.querySelector('#spaceRunStac')?.addEventListener('click', () => {
      if (!obs) return;
      void runStacWithBusy(obs.lat, obs.lon);
    });

    container.querySelector('#spaceRefresh')?.addEventListener('click', () => {
      void this.cb.onRefreshSpace();
    });

    container.querySelector('#btnToggleSpaceMap')?.addEventListener('click', () => {
      if (obs) this.cb.onToggleSpaceMap(obs.lat, obs.lon);
    });

    container.querySelectorAll<HTMLElement>('.hair-row.clickable[data-flylat]').forEach((row) => {
      row.addEventListener('click', () => {
        this.cb.onToggleSpaceMap(Number(row.dataset.flylat), Number(row.dataset.flylon));
      });
    });
  }
}
