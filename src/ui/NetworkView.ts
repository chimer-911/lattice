import type { AppState } from '../state/store';
import { getEpistemicBadge } from '../core/model';
import { escapeHtml } from './HomeView';
import { mountCountrySelector } from './CountrySelector';
import { renderSvgLineChart } from './Charts';
import { drawAsnMeshCanvas } from './TelemetryCanvases';

export interface DohReconResult {
  ips: string[];
  asnLabels: string[];
  txt: string[];
  mx: string[];
}

export function normalizeArxivHttpsUrl(raw?: string | null): string {
  if (!raw) return 'https://arxiv.org/';
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return 'https://arxiv.org/';
  return trimmed.replace(/^http:\/\//i, 'https://');
}

export interface NetworkViewCallbacks {
  onRunDohRecon: (domain: string) => Promise<DohReconResult>;
  onSelectNetworkCountry: (iso2: string | null) => Promise<void>;
  onSearchArxiv: (topic: string) => Promise<void>;
  onRefreshSignals: () => Promise<void>;
}

export class NetworkView {
  private cb: NetworkViewCallbacks;
  private dohDomain = 'cloudflare.com';
  private dohLast: DohReconResult = { ips: [], asnLabels: [], txt: [], mx: [] };
  private dohBusy = false;

  constructor(cb: NetworkViewCallbacks) {
    this.cb = cb;
  }

  hasDohResult(): boolean {
    return this.dohLast.ips.length > 0 || this.dohLast.asnLabels.length > 0;
  }

  async runDefaultDoh(container: HTMLElement, state: AppState): Promise<void> {
    if (this.dohBusy) return;
    this.dohBusy = true;
    try {
      const res = await this.cb.onRunDohRecon(this.dohDomain);
      if (res.ips.length || res.asnLabels.length || res.txt.length || res.mx.length) {
        this.dohLast = res;
        if (state.activeTab === 'signals') this.render(container, state);
      }
    } catch {
      // keep silent on initial auto recon
    } finally {
      this.dohBusy = false;
    }
  }

  async traceDomainNow(container: HTMLElement, state: AppState, domain: string): Promise<void> {
    this.dohDomain = domain.trim().replace(/^https?:\/\//i, '').split('/')[0] || 'cloudflare.com';
    this.dohLast = { ips: [], asnLabels: [], txt: [], mx: [] };
    this.dohBusy = true;
    if (state.activeTab === 'signals') this.render(container, state);
    try {
      this.dohLast = await this.cb.onRunDohRecon(this.dohDomain);
    } finally {
      this.dohBusy = false;
      if (state.activeTab === 'signals') this.render(container, state);
    }
  }

  render(container: HTMLElement, state: AppState): void {
    const netIso2 = state.networkCountryIso2;
    const netMeta = netIso2 ? state.countriesMeta[netIso2] : null;
    const nd = state.networkDossier;
    const sigArr = (netIso2 && !nd.loading ? (nd.ioda?.signals as Array<{ datasource?: string; values?: number[] }> | undefined) : undefined) || [];
    const bgp = (netIso2 && !nd.loading ? nd.bgp || {} : {}) as {
      asns_ris?: number;
      v4_prefixes_ris?: number;
      v6_prefixes_ris?: number;
    };
    const ixps = netIso2 && !nd.loading ? nd.ixps : [];
    const regionHeading = netMeta ? `${netMeta.name} (${netMeta.iso2})` : 'Worldwide DNS (no country selected)';

    const obsBadge = getEpistemicBadge('direct_observation');
    const offBadge = getEpistemicBadge('official_update');

    container.innerHTML = `
      <div class="network-page">
        <div class="page-head">
          <div>
            <span class="studio-kicker">Global DoH DNS/ASN lookup · Independent country IODA &amp; PeeringDB · CISA KEV · HTTPS arXiv</span>
            <h1 class="page-h1">Network Health, DNS Context &amp; Cyber Advisories</h1>
            <p class="sources-subtitle">
              Look up public DNS and Autonomous System ownership globally, and independently inspect any country's routing prefixes, IXPs, and 72-hour outage signals.
            </p>
          </div>
          <div class="sources-btn-group">
            <button type="button" id="sigRefreshAll" class="top-btn">Sync advisories &amp; papers</button>
          </div>
        </div>

        <!-- DOMAIN LOOKUP & COUNTRY PEERING CONTROLS -->
        <section class="transport-focus-card" aria-label="Domain DNS lookup and country peering selector">
          <div class="transport-picker-top">
            <div class="transport-picker-col">
              <label for="sigDohInp" class="filter-grp-lbl" style="display:block;margin-bottom:4px;">Domain to inspect (global DNS &amp; ASN)</label>
              <form id="sigDohForm" class="network-domain-form">
                <input
                  id="sigDohInp"
                  type="text"
                  class="ui-inp"
                  value="${escapeHtml(this.dohDomain)}"
                  placeholder="Enter domain (e.g. cloudflare.com, facebook.com)..."
                  aria-label="Domain name"
                />
                <button type="submit" id="sigRunDoh" class="top-btn primary" ${this.dohBusy ? 'disabled' : ''}>
                  ${this.dohBusy ? 'Resolving...' : 'Inspect DNS & ASN'}
                </button>
              </form>
              <div class="filter-chip-row" style="margin-top:8px;">
                <span class="filter-grp-lbl">Examples:</span>
                ${(['cloudflare.com', 'facebook.com', 'chatgpt.com', 'wikipedia.org'] as const)
                  .map(
                    (dom) =>
                      `<button type="button" class="chip ${this.dohDomain === dom ? 'active' : ''}" data-quick-dom="${dom}">${dom}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="transport-picker-col">
              <span class="filter-grp-lbl" style="display:block;margin-bottom:4px;">Country peering &amp; outage selector (independent of domain)</span>
              <div id="sigCountrySelectorMount"></div>
              <div class="filter-chip-row" style="margin-top:8px;">
                <span class="filter-grp-lbl">Quick ISO:</span>
                ${(['US', 'DE', 'JP', 'BR', 'GB', 'IN'] as const)
                  .map(
                    (iso) =>
                      `<button type="button" class="chip ${netIso2 === iso ? 'active' : ''}" data-quick-netiso="${iso}">${iso}</button>`,
                  )
                  .join('')}
              </div>
            </div>
          </div>
        </section>

        <!-- STRICT HONESTY DISCLAIMERS (WHAT DNS/ASN CANNOT PROVE + AUTHORIZED USE) -->
        <div class="network-disclaimers-grid">
          <div class="gap-callout" id="netLimitationsBanner">
            <strong>What DNS &amp; ASN records do NOT prove:</strong> Shows public Cloudflare DNS (<span class="code-id">A/MX/TXT</span>) answers and IP Autonomous System ownership only. This is <em>not</em> a physical packet traceroute, submarine fiber hop map, or end-user geolocation.
          </div>
          <div class="degraded-banner" id="netUsageDisclaimer">
            <strong>Authorized defensive &amp; research use only:</strong> Vulnerability disclosures (CISA KEV, Ransomware.live) and routing data are for resilience assessment and research. Unauthorized scanning or exploitation is prohibited.
          </div>
        </div>

        <div class="transport-grid-2">
          <!-- LEFT PANEL: DNS & SELECTED COUNTRY PEERING CONTEXT -->
          <section class="place-card" aria-label="DNS Resolution and Selected Country Peering Context">
            <div class="place-card-head">
              <div>
                <span class="place-card-kicker">Domain: ${escapeHtml(this.dohDomain)} · Peering context: ${escapeHtml(regionHeading)}</span>
                <h2 class="place-card-title">DNS Resolution &amp; Selected Country Peering Context — Not a physical packet trace</h2>
              </div>
              <span class="tag ${obsBadge.tone}">${
                !netIso2
                  ? 'Worldwide DNS only'
                  : nd.loading
                    ? 'Loading country stats...'
                    : `${bgp.asns_ris != null ? bgp.asns_ris.toLocaleString() : 'Unavailable'} ASNs · ${bgp.v4_prefixes_ris ?? '—'} IPv4`
              }</span>
            </div>

            <canvas id="sigAsnCanvas" style="width:100%;height:240px;display:block;border-radius:8px;border:1px solid var(--hairline);background:#05080d;"></canvas>

            <div class="place-card" style="background:var(--surface-alt);">
              <h3 class="place-card-title" style="font-size:14px;">Resolved DNS &amp; ASN answers for ${escapeHtml(this.dohDomain)}</h3>
              ${
                this.dohLast.ips.length || this.dohLast.asnLabels.length || this.dohLast.mx.length || this.dohLast.txt.length
                  ? `<div class="source-meta-grid">
                      <div><strong>A records:</strong> <span class="code-id">${escapeHtml(this.dohLast.ips.slice(0, 6).join(', ') || 'None')}</span></div>
                      <div><strong>IP ASN owner:</strong> ${escapeHtml(this.dohLast.asnLabels.slice(0, 3).join(', ') || 'Unresolved')}</div>
                      <div><strong>MX records:</strong> <span class="code-id">${escapeHtml(this.dohLast.mx.slice(0, 3).join(', ') || 'None')}</span></div>
                      <div><strong>TXT records:</strong> <span class="code-id">${escapeHtml(this.dohLast.txt.slice(0, 2).join(' | ').slice(0, 140) || 'None')}</span></div>
                    </div>`
                  : `<div class="gap-callout">${this.dohBusy ? `Querying Cloudflare 1.1.1.1 DoH & RIPEstat for ${escapeHtml(this.dohDomain)}...` : 'Enter a domain above and click Inspect DNS & ASN.'}</div>`
              }
            </div>

            <div class="place-card" id="netCountryTelemetryPanel" style="background:var(--surface-alt);">
              <h3 class="place-card-title" style="font-size:14px;">Selected country telemetry: ${escapeHtml(regionHeading)}</h3>
              ${
                !netIso2
                  ? `<div class="gap-callout">No country selected — showing pure global DNS/ASN without country-specific IXPs. Select US, DE, JP, BR, GB, or any country above to inspect its PeeringDB IXPs, BGP ASN count, and 72-hour CAIDA IODA health.</div>`
                  : nd.loading
                    ? `<div class="gap-callout">Fetching BGP stats (RIPE RIS), PeeringDB exchanges, and 72h CAIDA IODA health for ${escapeHtml(regionHeading)}...</div>`
                    : `
                      ${
                        nd.ixpUnavailable
                          ? `<div class="degraded-banner">PeeringDB facilities unavailable for ${escapeHtml(netMeta?.name || netIso2)} (${escapeHtml(nd.ixpReason || 'API rate-limited')}).</div>`
                          : ixps.length
                            ? `<div class="hair-list" style="max-height:175px;overflow-y:auto;">
                                ${ixps
                                  .slice(0, 10)
                                  .map(
                                    (x) => `
                                  <div class="hair-row">
                                    <div>
                                      <div class="hr-title">${escapeHtml(x.name)}</div>
                                      <div class="hr-sub">${escapeHtml(x.city || netMeta?.name || netIso2)} (${escapeHtml(x.country || netIso2)})</div>
                                    </div>
                                    <span class="tag sage">${x.netCount} networks</span>
                                  </div>`,
                                  )
                                  .join('')}
                              </div>`
                            : `<div class="gap-callout">No public PeeringDB IXPs indexed in ${escapeHtml(netMeta?.name || netIso2)}.</div>`
                      }
                      <div style="margin-top:8px;">
                        ${
                          sigArr.length
                            ? renderSvgLineChart({
                                series: sigArr.slice(0, 2).map((s, i) => ({
                                  label: s.datasource || `IODA-${i + 1}`,
                                  values: (s.values || []).filter((n) => typeof n === 'number'),
                                  color: i === 0 ? '#7c9cf5' : '#f5a524',
                                })),
                                height: 120,
                              })
                            : `<div class="gap-callout">${escapeHtml(nd.iodaReason || `No 72-hour CAIDA IODA time-series returned for ${netMeta?.name || netIso2}.`)}</div>`
                        }
                      </div>
                    `
              }
            </div>
          </section>

          <!-- RIGHT PANEL: CISA KEV, PUBLIC DISCLOSURES & HTTPS ARXIV -->
          <section class="place-card" aria-label="Cyber advisories and security research">
            <div class="place-card-head">
              <div>
                <span class="place-card-kicker">CISA KEV Catalog &amp; Ransomware.live disclosures</span>
                <h2 class="place-card-title">Known Exploited Vulnerabilities (${state.kevs.length} KEV · ${state.ransomware.length} disclosures)</h2>
              </div>
              <span class="tag ${offBadge.tone}">${escapeHtml(offBadge.label)}</span>
            </div>

            <div class="hair-list" style="max-height:260px;overflow-y:auto;">
              ${state.kevs
                .slice(0, 10)
                .map(
                  (k) => `
                <div class="hair-row">
                  <div>
                    <div class="hr-title"><span class="code-id">${escapeHtml(k.cveID)}</span> · ${escapeHtml(k.vendorProject)}</div>
                    <div class="hr-sub">${escapeHtml(k.vulnerabilityName)}</div>
                  </div>
                  <span class="tag ochre">CISA KEV</span>
                </div>`,
                )
                .join('') || '<div class="gap-callout">Loading CISA Known Exploited Vulnerabilities...</div>'}
              ${state.ransomware
                .slice(0, 6)
                .map(
                  (r) => `
                <div class="hair-row">
                  <div>
                    <div class="hr-title">${escapeHtml(r.group_name || 'Advisory')} · ${escapeHtml(r.victim || r.post_title || 'Public Disclosure')}</div>
                    <div class="hr-sub">${escapeHtml(r.country || '')} ${escapeHtml(r.activity || '')} · ${escapeHtml(String(r.discovered || r.published || '').slice(0, 10))}</div>
                  </div>
                  <span class="tag vermilion">Disclosure</span>
                </div>`,
                )
                .join('')}
            </div>

            <div class="place-card-head" style="margin-top:8px;">
              <div>
                <span class="place-card-kicker">Cornell arXiv API (HTTPS only)</span>
                <h3 class="place-card-title" style="font-size:15px;">Research &amp; infrastructure preprints</h3>
              </div>
            </div>
            <form id="sigArxivForm" class="network-domain-form">
              <input id="sigArxivInp" class="ui-inp" value="${escapeHtml(state.arxivTopic)}" placeholder="arXiv query (e.g. cat:cs.CR)..." aria-label="arXiv search topic" />
              <button type="submit" id="sigRunArxiv" class="top-btn">Search arXiv</button>
            </form>
            <div class="hair-list" id="netArxivList" style="max-height:220px;overflow-y:auto;">
              ${state.arxivPapers
                .slice(0, 10)
                .map((p) => {
                  const httpsUrl = normalizeArxivHttpsUrl(p.link);
                  return `
                <a class="hair-row clickable" href="${escapeHtml(httpsUrl)}" target="_blank" rel="noopener noreferrer">
                  <div>
                    <div class="hr-title">${escapeHtml(p.title)}</div>
                    <div class="hr-sub">${escapeHtml(p.category)} · ${escapeHtml(String(p.published || '').slice(0, 10))}</div>
                  </div>
                  <span class="tag violet">arXiv HTTPS &nearr;</span>
                </a>`;
                })
                .join('') || '<div class="gap-callout">Loading arXiv research preprints...</div>'}
            </div>
          </section>
        </div>
      </div>
    `;

    const csMount = container.querySelector('#sigCountrySelectorMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: state.networkCountryIso2,
        allowGlobal: true,
        globalLabel: 'Worldwide (no country selected)',
        onSelect: (meta) => {
          void this.cb.onSelectNetworkCountry(meta?.iso2 || null);
        },
      });
    }

    const asnCvs = container.querySelector('#sigAsnCanvas') as HTMLCanvasElement | null;
    if (asnCvs) {
      requestAnimationFrame(() =>
        drawAsnMeshCanvas(asnCvs, this.dohDomain, this.dohLast.ips, this.dohLast.asnLabels, ixps),
      );
    }

    container.querySelector('#sigDohForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const dom = (container.querySelector('#sigDohInp') as HTMLInputElement).value.trim() || 'cloudflare.com';
      void this.traceDomainNow(container, state, dom);
    });

    container.querySelectorAll<HTMLElement>('[data-quick-dom]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dom = btn.dataset.quickDom || 'cloudflare.com';
        void this.traceDomainNow(container, state, dom);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-quick-netiso]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.cb.onSelectNetworkCountry(btn.dataset.quickNetiso || null);
      });
    });

    container.querySelector('#sigRefreshAll')?.addEventListener('click', () => void this.cb.onRefreshSignals());

    container.querySelector('#sigArxivForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = (container.querySelector('#sigArxivInp') as HTMLInputElement).value.trim();
      void this.cb.onSearchArxiv(q || 'cat:cs.CR');
    });
  }
}
