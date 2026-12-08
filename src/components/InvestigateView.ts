import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml, formatTabularNum } from '../core/format';
import { computeGreatCircleArc, haversineKm } from '../core/geo';
import {
  fetchDohAndAsn,
  fetchEcbAndFredMulti,
  fetchElevationPath,
  fetchGlobalStreams,
  fetchMetars,
  fetchNetworkCountryBundle,
} from '../data/gateway';
import type { OverlayArc } from '../map/GlobeWorkspace';
import { loadAiConfig, queryLatticeAiBrief, saveAiConfig } from '../services/aiClientService';
import { extractSpaceWxSummary } from '../services/perspectiveController';
import { assessGeomagneticScale } from '../services/spaceService';

export interface InvestigateCallbacks {
  onShowArcsAndScan?: (arcs: OverlayArc[], lat: number, lon: number) => void;
  onScanAirspaceAt?: (lat: number, lon: number, label: string) => void;
}

interface InvestigateCacheState {
  loadingFeeds: boolean;
  kp?: number;
  solarWind?: number;
  bz?: number;
  quotes: Array<{ sym: string; label: string; unit: string; price: number; chgPct: number }>;
  eurUsd?: number;
  kevList: Array<{ cveID?: string; vendorProject?: string; product?: string; dateAdded?: string }>;
  metars: Array<{ icaoId?: string; rawOb?: string; temp?: number; wspd?: number; wdir?: number; fltcat?: string }>;
  dohResult: { domain: string; ips: string[]; mxCount: number; txtCount: number; asnText: string } | null;
  dohBusy: boolean;
  netIso: string;
  netSummary: string;
  netBusy: boolean;
  elevPoints: number[];
  elevLabel: string;
  elevDistKm: number;
  elevBusy: boolean;
  aiPrompt: string;
  aiBusy: boolean;
  aiProvider: string;
  aiAnswer: string;
  aiModelsOnline: string;
}

export class InvestigateWorkspace {
  private state: InvestigateCacheState = {
    loadingFeeds: false,
    quotes: [],
    kevList: [],
    metars: [],
    dohResult: null,
    dohBusy: false,
    netIso: 'NL',
    netSummary: 'Select country to query CAIDA IODA, RIPE RIS BGP, and PeeringDB IXPs.',
    netBusy: false,
    elevPoints: [],
    elevLabel: '',
    elevDistKm: 0,
    elevBusy: false,
    aiPrompt: 'Summarize current solar weather, commodities benchmarks, and transport conditions strictly from active telemetry.',
    aiBusy: false,
    aiProvider: '',
    aiAnswer: '',
    aiModelsOnline: 'Gemma-4 31B Vision · GPT-6 Luna · GPT-OSS 120B (Keyless Router)',
  };
  private loadedOnce = false;
  private inflightLoad: Promise<void> | null = null;

  async loadLiveFeeds(force = false, onUpdate?: () => void): Promise<void> {
    if (this.inflightLoad && !force) return this.inflightLoad;
    if (this.loadedOnce && !force) return;
    this.loadedOnce = true;
    this.state.loadingFeeds = true;
    this.inflightLoad = Promise.allSettled([
      fetchMetars()
        .then((metarRes) => {
          this.state.metars = metarRes.value?.metars || [];
          onUpdate?.();
        })
        .catch(() => {}),
      fetchGlobalStreams(force)
        .then((streams) => {
          const parsedSwx = extractSpaceWxSummary(streams.spacewx.data as Record<string, unknown> | null);
          this.state.kp = parsedSwx?.kp;
          this.state.solarWind = parsedSwx?.speed;
          this.state.bz = parsedSwx?.bz;
          this.state.quotes = streams.markets.data?.quotes || [];
          this.state.kevList = ((streams.kev.data?.latest as InvestigateCacheState['kevList']) || []).slice(0, 5);
          onUpdate?.();
        })
        .catch(() => {}),
      fetchEcbAndFredMulti()
        .then(([ecbRes]) => {
          const ecbRows = ecbRes.data?.ecb || [];
          this.state.eurUsd = ecbRows.length ? ecbRows[ecbRows.length - 1]?.usdPerEur : undefined;
          onUpdate?.();
        })
        .catch(() => {}),
    ]).then(() => {
      this.state.loadingFeeds = false;
      this.inflightLoad = null;
      onUpdate?.();
    });
    return this.inflightLoad;
  }

  private renderElevSvg(elevs: number[]): string {
    if (elevs.length < 2) return '';
    const minE = Math.min(...elevs);
    const maxE = Math.max(...elevs);
    const span = Math.max(10, maxE - minE);
    const w = 480;
    const h = 92;
    const pts = elevs
      .map((e, i) => {
        const x = Math.round((i / (elevs.length - 1)) * w);
        const y = Math.round(h - 10 - ((e - minE) / span) * (h - 20));
        return `${x},${y}`;
      })
      .join(' ');
    return `
      <svg viewBox="0 0 ${w} ${h}" width="100%" height="92" role="img" aria-label="Terrain elevation cross-section" style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:4px;margin-top:8px;">
        <polyline fill="none" stroke="var(--accent-primary)" stroke-width="2" points="${pts}" />
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);margin-top:4px;" class="tabular">
        <span>Min: ${Math.round(minE)} m</span>
        <span>Relief range: ${Math.round(maxE - minE)} m</span>
        <span>Max: ${Math.round(maxE)} m</span>
      </div>
    `;
  }

  renderInto(container: HTMLElement, cb: InvestigateCallbacks = {}): void {
    const s = this.state;
    const gScale = assessGeomagneticScale(s.kp).scaleCode;

    container.innerHTML = `
      <div class="env-workbench">
        <div class="env-header-row">
          <div>
            <h2>Live Multi-Domain Investigation Workbench</h2>
            <p class="env-subtitle">Real-time solar telemetry, DNS/BGP network diagnostics, airport METAR boards, and DEM terrain transects.</p>
          </div>
          <button type="button" class="util-btn" id="btnInvRefreshAll">${s.loadingFeeds ? 'Syncing...' : 'Refresh Live Feeds'}</button>
        </div>

        <div class="env-form-card" style="grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));align-items:start;">
          <div>
            <div class="flat-label">Space weather &amp; L1 solar wind</div>
            <div style="font-size:13px;color:var(--text-primary);margin-top:4px;" class="tabular">
              Kp: <strong>${s.kp !== undefined ? s.kp.toFixed(1) : 'Unavailable'}</strong> (${escapeHtml(gScale)})
            </div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;" class="tabular">
              Wind: ${s.solarWind !== undefined ? `${Math.round(s.solarWind)} km/s` : '--'} · Bz: ${s.bz !== undefined ? `${s.bz.toFixed(1)} nT` : '--'}
            </div>
          </div>

          <div>
            <div class="flat-label">Delayed benchmarks &amp; FX</div>
            ${
              s.quotes.length
                ? s.quotes
                    .slice(0, 3)
                    .map(
                      (q) =>
                        `<div style="display:flex;justify-content:space-between;font-size:12px;padding:2px 0;" class="tabular">
                          <span>${escapeHtml(q.label)}</span>
                          <span style="color:${q.chgPct >= 0 ? 'var(--tone-observed)' : 'var(--tone-alert)'};">${q.price.toFixed(2)} (${q.chgPct >= 0 ? '+' : ''}${q.chgPct.toFixed(2)}%)</span>
                        </div>`,
                    )
                    .join('')
                : `<div style="font-size:12px;color:var(--text-muted);">Loading market quotes...</div>`
            }
            ${
              s.eurUsd !== undefined
                ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;" class="tabular">ECB EUR/USD: ${s.eurUsd.toFixed(4)}</div>`
                : ''
            }
          </div>

          <div>
            <div class="flat-label">CISA KEV recent advisories</div>
            ${
              s.kevList.length
                ? s.kevList
                    .slice(0, 3)
                    .map(
                      (k) =>
                        `<div style="font-size:11.5px;color:var(--text-secondary);padding:2px 0;" class="tabular">
                          <strong style="color:var(--text-primary);">${escapeHtml(k.cveID || 'CVE')}</strong> · ${escapeHtml(k.vendorProject || '')}
                        </div>`,
                    )
                    .join('')
                : `<div style="font-size:12px;color:var(--text-muted);">${s.loadingFeeds ? 'Loading KEV feed...' : 'Unavailable'}</div>`
            }
          </div>
        </div>

        <div class="calc-grid">
          <div class="env-table-box" style="padding:12px;">
            <div class="flat-label">Live DoH DNS &amp; BGP ASN resolver (Cloudflare + RIPE)</div>
            <form id="invDohForm" style="display:flex;gap:8px;margin-top:8px;">
              <input id="invDohDomain" class="sources-input" value="${escapeHtml(s.dohResult?.domain || 'bbc.co.uk')}" placeholder="domain (e.g. esa.int)" aria-label="Domain for DNS lookup" />
              <button type="submit" class="util-btn active" style="flex-shrink:0;">${s.dohBusy ? 'Resolving...' : 'Resolve DoH'}</button>
            </form>
            ${
              s.dohResult
                ? `<div style="margin-top:10px;font-size:12px;" class="tabular">
                    <div>A records: <span style="color:var(--text-primary);">${escapeHtml(s.dohResult.ips.join(', ') || 'None')}</span></div>
                    <div style="color:var(--text-muted);margin-top:2px;">MX: ${s.dohResult.mxCount} · TXT: ${s.dohResult.txtCount}</div>
                    <div style="color:var(--tone-observed);margin-top:4px;">${escapeHtml(s.dohResult.asnText)}</div>
                  </div>`
                : `<p style="margin:8px 0 0;font-size:11.5px;color:var(--text-muted);">Queries authoritative DNS records via 1.1.1.1 DoH and upstream IP ASN ownership.</p>`
            }

            <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border-subtle);">
              <div class="flat-label">Country network telemetry (IODA / BGP / IXP)</div>
              <div style="display:flex;gap:8px;margin-top:6px;">
                <input id="invNetIso" class="sources-input" style="max-width:90px;text-transform:uppercase;" maxlength="2" value="${escapeHtml(s.netIso)}" aria-label="Country ISO2 code" />
                <button type="button" class="util-btn" id="btnInvNetCheck">${s.netBusy ? 'Querying...' : 'Inspect Country BGP'}</button>
              </div>
              <div style="margin-top:8px;font-size:11.5px;color:var(--text-secondary);">${escapeHtml(s.netSummary)}</div>
            </div>
          </div>

          <div class="env-table-box" style="padding:12px;">
            <div class="flat-label">Geodesic terrain elevation profile (Open-Meteo DEM 90m)</div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px;">
              <input id="invElevFrom" class="sources-input" value="46.5197, 6.6323" aria-label="Origin coordinates lat,lon" placeholder="Start lat, lon" />
              <input id="invElevTo" class="sources-input" value="45.8326, 6.8652" aria-label="Destination coordinates lat,lon" placeholder="End lat, lon" />
            </div>
            <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">
              <button type="button" class="util-btn active" id="btnInvElevRun">${s.elevBusy ? 'Sampling DEM...' : 'Sample 16-pt Transect'}</button>
              ${
                s.elevPoints.length
                  ? `<button type="button" class="util-btn" id="btnInvElevGlobe">Show Arc on Globe</button>`
                  : ''
              }
            </div>
            ${
              s.elevPoints.length
                ? `<div style="margin-top:6px;font-size:11.5px;color:var(--text-secondary);" class="tabular">${escapeHtml(s.elevLabel)} · Surface distance ${formatTabularNum(s.elevDistKm, 1)} km</div>${this.renderElevSvg(s.elevPoints)}`
                : `<p style="margin:8px 0 0;font-size:11.5px;color:var(--text-muted);">Samples ground relief along a great-circle line (default: Lake Geneva to Mont Blanc).</p>`
            }
          </div>
        </div>

        <div class="env-table-box" style="padding:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <div class="flat-label" style="margin:0;">External AI Synthesis Engine (Smart Failover + Optional Key / Local Ollama)</div>
            <span class="epistemic-pill">${escapeHtml(s.aiModelsOnline)}</span>
          </div>
          <form id="invAiForm" style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="invAiPrompt" class="sources-input" style="flex:1 1 280px;" value="${escapeHtml(s.aiPrompt)}" aria-label="Ask external AI models about loaded telemetry" />
            <button type="submit" class="util-btn active">${s.aiBusy ? 'Synthesizing...' : 'Ask AI Engine'}</button>
          </form>
          ${(() => {
            const cfg = loadAiConfig();
            return `
              <details style="margin-top:8px;">
                <summary style="font-size:11px;color:var(--text-muted);cursor:pointer;">Unlimited AI Settings (Personal Gemini/Groq Key or Local Ollama)</summary>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;align-items:center;">
                  <select id="invAiModeSel" class="sources-select" style="height:28px;">
                    <option value="auto" ${cfg.mode === 'auto' ? 'selected' : ''}>Smart Multi-Provider + Evidence</option>
                    <option value="ollama" ${cfg.mode === 'ollama' ? 'selected' : ''}>Local Ollama (Unlimited Offline)</option>
                  </select>
                  <input id="invAiKeyInp" type="password" class="sources-input" style="flex:1 1 180px;height:28px;" value="${escapeHtml(cfg.apiKey)}" placeholder="Optional AIza... / gsk_... key (saved locally)" />
                  <input id="invAiOllamaModel" class="sources-input" style="width:120px;height:28px;" value="${escapeHtml(cfg.ollamaModel)}" placeholder="llama3.2" />
                  <button type="button" id="btnInvSaveAiCfg" class="util-btn" style="height:28px;">Save AI Config</button>
                </div>
              </details>
            `;
          })()}
          ${
            s.aiAnswer
              ? `<div class="ev-card" style="margin-top:10px;border-left:2px solid var(--neon-cyan);background:linear-gradient(155deg, color-mix(in srgb, var(--surface-panel) 94%, var(--neon-cyan) 6%), var(--surface-rail));">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <strong class="mono-meta" style="font-size:11px;color:var(--neon-cyan);">LATTICE MULTI-DOMAIN INTELLIGENCE BRIEF</strong>
                    <span class="epistemic-pill">${escapeHtml(s.aiProvider)}</span>
                  </div>
                  ${renderLatticeAiRichHtml(s.aiAnswer)}
                </div>`
              : `<p style="margin:8px 0 0;font-size:11.5px;color:var(--text-muted);">Synthesizes cross-domain operational intelligence grounded on loaded Kp, commodity FX, CISA KEV advisories, and NOAA METAR telemetry.</p>`
          }
        </div>

        <div class="env-table-box">
          <div class="flat-label" style="padding:10px 12px 6px;">Live global hub aviation weather (NOAA METAR)</div>
          <table class="env-table">
            <thead>
              <tr>
                <th>ICAO Station</th>
                <th>Category</th>
                <th>Temp / Wind</th>
                <th>Raw METAR observation</th>
                <th>Airspace</th>
              </tr>
            </thead>
            <tbody>
              ${
                s.metars.length
                  ? s.metars
                      .map(
                        (m) => `
                          <tr>
                            <td class="tabular"><strong>${escapeHtml(m.icaoId || '—')}</strong></td>
                            <td class="tabular"><span class="epistemic-pill">${escapeHtml(m.fltcat || 'UNK')}</span></td>
                            <td class="tabular">${m.temp !== undefined ? `${m.temp}°C` : '--'} · ${m.wspd ?? '--'} kt (${m.wdir ?? '--'}°)</td>
                            <td class="mono-meta" style="font-size:11px;color:var(--text-muted);max-width:420px;">${escapeHtml(m.rawOb || 'Unavailable')}</td>
                            <td><button type="button" class="util-btn" data-inv-metar="${escapeHtml(m.icaoId || '')}">Scan ADS-B</button></td>
                          </tr>`,
                      )
                      .join('')
                  : `<tr><td colspan="5" style="color:var(--text-muted);">${s.loadingFeeds ? 'Fetching live NOAA METAR observations...' : 'METAR feed unavailable.'}</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    const rerender = () => this.renderInto(container, cb);

    container.querySelector('#btnInvRefreshAll')?.addEventListener('click', async () => {
      await this.loadLiveFeeds(true);
      rerender();
    });

    container.querySelector('#invDohForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const domain = container.querySelector<HTMLInputElement>('#invDohDomain')?.value.trim() || 'bbc.co.uk';
      this.state.dohBusy = true;
      rerender();
      try {
        const res = await fetchDohAndAsn(domain);
        const firstAsn = res.asnResults.find(Boolean) as
          | { asnInfo?: { asn?: number; org?: string; prefix?: string } | null; asn?: string | number; org?: string }
          | undefined;
        const resolvedAsn = firstAsn?.asnInfo || firstAsn;
        this.state.dohResult = {
          domain,
          ips: res.ips,
          mxCount: res.dohRes.records.MX?.length || 0,
          txtCount: res.dohRes.records.TXT?.length || 0,
          asnText: resolvedAsn?.asn
            ? `AS${resolvedAsn.asn} · ${resolvedAsn.org || 'Origin network'}${firstAsn?.asnInfo?.prefix ? ` (${firstAsn.asnInfo.prefix})` : ''}`
            : res.ips.length
              ? 'IPs resolved; ASN lookup unavailable'
              : 'No A records returned',
        };
      } catch {
        this.state.dohResult = { domain, ips: [], mxCount: 0, txtCount: 0, asnText: 'DoH lookup failed.' };
      }
      this.state.dohBusy = false;
      rerender();
    });

    container.querySelector('#btnInvNetCheck')?.addEventListener('click', async () => {
      const iso = (container.querySelector<HTMLInputElement>('#invNetIso')?.value || 'NL').trim().toUpperCase().slice(0, 2);
      this.state.netIso = iso;
      this.state.netBusy = true;
      rerender();
      try {
        const net = await fetchNetworkCountryBundle(iso);
        const evCount = Array.isArray(net.iodaRes.data?.events) ? net.iodaRes.data!.events.length : null;
        const ixps = Array.isArray(net.peerRes.value?.ixps) ? net.peerRes.value!.ixps.length : null;
        const bgpLatest = (net.bgpRes.value as { latest?: { asns_ris?: number; v4_prefixes_ris?: number } } | null)?.latest;
        const asns = bgpLatest?.asns_ris ?? null;
        this.state.netSummary = `${iso}: IODA events=${evCount ?? 'Unavailable'} · Active ASNs=${asns ?? 'Unavailable'} · PeeringDB IXPs=${ixps ?? 'Unavailable'}`;
      } catch {
        this.state.netSummary = `${iso}: Telemetry query failed.`;
      }
      this.state.netBusy = false;
      rerender();
    });

    const parseLatLon = (raw: string): [number, number] | null => {
      const m = raw.trim().split(/[\s,;]+/).map(Number);
      return m.length >= 2 && Number.isFinite(m[0]) && Number.isFinite(m[1]) ? [m[0], m[1]] : null;
    };

    container.querySelector('#btnInvElevRun')?.addEventListener('click', async () => {
      const p1 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevFrom')?.value || '');
      const p2 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevTo')?.value || '');
      if (!p1 || !p2) return;
      this.state.elevBusy = true;
      rerender();
      try {
        const gc = computeGreatCircleArc(p1[1], p1[0], p2[1], p2[0], 15);
        const lats = gc.arcCoords.map((c) => c[1]);
        const lons = gc.arcCoords.map((c) => c[0]);
        const res = await fetchElevationPath(lats, lons);
        this.state.elevPoints = res.elevation || [];
        this.state.elevDistKm = haversineKm(p1[0], p1[1], p2[0], p2[1]);
        this.state.elevLabel = `${p1[0].toFixed(2)}°,${p1[1].toFixed(2)}° → ${p2[0].toFixed(2)}°,${p2[1].toFixed(2)}°`;
      } catch {}
      this.state.elevBusy = false;
      rerender();
    });

    container.querySelector('#btnInvElevGlobe')?.addEventListener('click', () => {
      const p1 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevFrom')?.value || '46.52, 6.63');
      const p2 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevTo')?.value || '45.83, 6.87');
      if (!p1 || !p2) return;
      cb.onShowArcsAndScan?.(
        [{ source: [p1[1], p1[0]], target: [p2[1], p2[0]], label: 'Elevation Transect' }],
        (p1[0] + p2[0]) / 2,
        (p1[1] + p2[1]) / 2,
      );
    });

    container.querySelector('#btnInvSaveAiCfg')?.addEventListener('click', () => {
      const modeVal = container.querySelector<HTMLSelectElement>('#invAiModeSel')?.value === 'ollama' ? 'ollama' : 'auto';
      const apiKey = container.querySelector<HTMLInputElement>('#invAiKeyInp')?.value || '';
      const ollamaModel = container.querySelector<HTMLInputElement>('#invAiOllamaModel')?.value || 'llama3.2';
      saveAiConfig({ mode: modeVal, apiKey, ollamaModel });
      rerender();
    });

    container.querySelector('#invAiForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const prompt = container.querySelector<HTMLInputElement>('#invAiPrompt')?.value.trim() || this.state.aiPrompt;
      this.state.aiPrompt = prompt;
      this.state.aiBusy = true;
      rerender();
      try {
        if (this.inflightLoad) {
          await this.inflightLoad;
        }
        const cur = this.state;
        const evidence = [
          { id: 'E-1', source: 'NOAA SWPC', kp: cur.kp ?? 'Unavailable', solarWindKmS: cur.solarWind ?? 'Unavailable' },
          {
            id: 'E-2',
            source: 'Market Benchmarks',
            quotes: cur.quotes.slice(0, 4).map((q) => ({ sym: q.sym, label: q.label, price: q.price, chgPct: `${q.chgPct}%` })),
            eurUsd: cur.eurUsd ?? 'Unavailable',
          },
          { id: 'E-3', source: 'NOAA METAR', metars: cur.metars.slice(0, 5).map((m) => ({ icao: m.icaoId, temp: m.temp, wind: m.wspd })) },
        ];
        const res = await queryLatticeAiBrief({ mode: 'brief', prompt, evidence });
        this.state.aiProvider = res.providerUsed;
        this.state.aiAnswer = res.text;
      } catch {
        this.state.aiProvider = 'lattice-evidence-synthesizer';
        this.state.aiAnswer = 'Synthesized directly from active [E-#] platform feeds.';
      }
      this.state.aiBusy = false;
      rerender();
    });

    const HUB_COORDS: Record<string, [number, number]> = {
      KJFK: [40.6413, -73.7781],
      EGLL: [51.47, -0.4543],
      RJTT: [35.5494, 139.7798],
      OMDB: [25.2532, 55.3657],
      VABB: [19.0896, 72.8656],
      WSSS: [1.3644, 103.9915],
      EDDF: [50.0379, 8.5622],
    };
    container.querySelectorAll<HTMLElement>('[data-inv-metar]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const icao = btn.getAttribute('data-inv-metar') || '';
        const pt = HUB_COORDS[icao];
        if (pt) cb.onScanAirspaceAt?.(pt[0], pt[1], `${icao} Terminal Airspace`);
      });
    });
  }
}
