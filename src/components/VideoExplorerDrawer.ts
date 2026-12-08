import { escapeHtml } from '../core/format';
import {
  NO_LIVE_VIDEO_MESSAGE,
  buildGeoVideoHierarchy,
  getCountryLiveVideoCoverage,
  type LiveVideoSource,
} from '../core/liveVideo';
import { queryLiveVideoSources, verifyLiveStreamManifest } from '../services/videoRegistryService';
import type { CountryMeta } from '../types/domain';

export interface VideoExplorerCallbacks {
  onInspectSource: (source: LiveVideoSource) => void;
  onLocateOnGlobe: (source: LiveVideoSource) => void;
}

export class VideoExplorerDrawer {
  private overlayEl: HTMLElement | null = null;
  private sources: LiveVideoSource[] = [];
  private metaByIso2: Record<string, CountryMeta> = {};
  private callbacks: VideoExplorerCallbacks = {
    onInspectSource: () => {},
    onLocateOnGlobe: () => {},
  };

  private selectedCountry = 'ALL';
  private selectedContinent = 'ALL';
  private selectedRegion = 'ALL';
  private selectedCategory = 'ALL';
  private selectedProvider = 'ALL';
  private searchQuery = '';
  private showLimit = 50;

  setCallbacks(cb: VideoExplorerCallbacks): void {
    this.callbacks = cb;
  }

  open(sources: LiveVideoSource[], metaByIso2: Record<string, CountryMeta>, initialCountry = 'ALL'): void {
    this.sources = sources;
    this.metaByIso2 = metaByIso2;
    this.selectedCountry = initialCountry || 'ALL';
    this.selectedContinent = 'ALL';
    this.selectedRegion = 'ALL';
    this.showLimit = 50;
    if (!this.overlayEl) {
      this.createDom();
    }
    this.overlayEl!.removeAttribute('hidden');
    this.render();
    this.overlayEl!.querySelector<HTMLInputElement>('#vxSearchInp')?.focus();
  }

  close(): void {
    this.overlayEl?.setAttribute('hidden', 'true');
  }

  isOpen(): boolean {
    return Boolean(this.overlayEl && !this.overlayEl.hasAttribute('hidden'));
  }

  private createDom(): void {
    const el = document.createElement('div');
    el.className = 'cmd-backdrop';
    el.id = 'latticeVideoExplorerModal';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'International Live Video Explorer');
    el.setAttribute('hidden', 'true');
    el.style.paddingTop = 'min(5vh, 42px)';

    el.innerHTML = `<div class="vx-dialog" id="vxDialogBox"></div>`;
    document.body.appendChild(el);
    this.overlayEl = el;

    el.addEventListener('click', (e) => {
      if (e.target === el) this.close();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen()) {
        this.close();
      }
    });
  }

  private render(): void {
    const box = this.overlayEl?.querySelector<HTMLElement>('#vxDialogBox');
    if (!box) return;

    const hierarchy = buildGeoVideoHierarchy(this.sources);
    const allCountries = Object.values(this.metaByIso2)
      .filter((c) => c.iso2 && c.name)
      .sort((a, b) => a.name.localeCompare(b.name));

    const providers = Array.from(new Set(this.sources.map((s) => s.providerName))).sort((a, b) => a.localeCompare(b));
    const categories = Array.from(new Set(this.sources.map((s) => s.category))).sort((a, b) => a.localeCompare(b));

    let filtered = queryLiveVideoSources(this.sources, {
      countryCode: this.selectedCountry,
      category: this.selectedCategory,
      query: this.searchQuery,
    });
    if (this.selectedContinent !== 'ALL') {
      filtered = filtered.filter((s) => s.continent === this.selectedContinent);
    }
    if (this.selectedRegion !== 'ALL') {
      filtered = filtered.filter((s) => s.administrativeRegion === this.selectedRegion);
    }
    if (this.selectedProvider !== 'ALL') {
      filtered = filtered.filter((s) => s.providerName === this.selectedProvider);
    }

    // Prioritize ultra-fast direct CORS CDN streams (Vegvesen, DOT, Baikal) first for instant playback
    const scoreSourceSpeed = (s: LiveVideoSource): number => {
      let sc = s.permittedProcessingUsage !== 'display_only' ? 2 : 0;
      const u = s.playbackEndpoint.toLowerCase();
      if (u.startsWith('http') && /vegvesen\.no|caltrans|ca\.gov|dot\.|wsdot|511|baikal/.test(u)) sc += 5;
      else if (u.startsWith('http') && !/1000eyes|webcam|streamlock/.test(u)) sc += 2;
      if (u.startsWith('/api/cam')) sc -= 2;
      return sc;
    };
    filtered = [...filtered].sort((a, b) => scoreSourceSpeed(b) - scoreSourceSpeed(a));

    const countryMeta = this.selectedCountry !== 'ALL' ? this.metaByIso2[this.selectedCountry] : undefined;
    const countryCoverage =
      this.selectedCountry !== 'ALL'
        ? getCountryLiveVideoCoverage(this.selectedCountry, countryMeta?.name || this.selectedCountry, this.sources)
        : null;

    const displayed = filtered.slice(0, this.showLimit);

    box.innerHTML = `
      <div class="sources-head">
        <div>
          <h2 style="margin:0;font-size:16px;font-weight:600;">International Live Video Explorer</h2>
          <p style="margin:2px 0 0;font-size:12px;color:var(--text-muted);" class="tabular">
            ${this.sources.length} verified playable HLS feeds across ${new Set(this.sources.map((s) => s.countryCode)).size} jurisdictions &middot; All ${allCountries.length} territories searchable independently
          </p>
        </div>
        <button type="button" class="icon-btn-flat" id="btnVxClose" aria-label="Close video explorer">&times;</button>
      </div>

      <div class="sources-filters">
        <select id="vxCountrySel" class="sources-sel" aria-label="Filter by country or territory">
          <option value="ALL" ${this.selectedCountry === 'ALL' ? 'selected' : ''}>All Covered Jurisdictions (${this.sources.length} HLS feeds)</option>
          ${allCountries
            .map((c) => {
              const cnt = this.sources.filter((s) => s.countryCode === c.iso2).length;
              return `<option value="${escapeHtml(c.iso2)}" ${this.selectedCountry === c.iso2 ? 'selected' : ''}>${escapeHtml(c.name)} (${c.iso2}) — ${cnt > 0 ? `${cnt} HLS` : 'No feeds'}</option>`;
            })
            .join('')}
        </select>

        <input id="vxSearchInp" class="sources-search-inp" type="text" value="${escapeHtml(this.searchQuery)}" placeholder="Search city, district, region, or provider..." aria-label="Search live video locations" />

        <select id="vxCatSel" class="sources-sel" aria-label="Filter by category">
          <option value="ALL">All categories</option>
          ${categories.map((cat) => `<option value="${escapeHtml(cat)}" ${this.selectedCategory === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`).join('')}
        </select>

        <select id="vxProvSel" class="sources-sel" aria-label="Filter by provider">
          <option value="ALL">All providers</option>
          ${providers.map((p) => `<option value="${escapeHtml(p)}" ${this.selectedProvider === p ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
        </select>
      </div>

      <div class="vx-body-grid">
        <aside class="vx-hierarchy-pane" aria-label="Geographical Hierarchy">
          <div class="flat-label" style="margin-bottom:8px;">Geography Tree (WORLD &rarr; CITY)</div>
          <button type="button" class="vx-tree-btn ${this.selectedContinent === 'ALL' && this.selectedCountry === 'ALL' ? 'active' : ''}" data-vx-reset="1">
            <span>Earth (All verified)</span>
            <span class="tabular">${this.sources.length}</span>
          </button>
          ${hierarchy.continents
            .map(
              (cont) => `
                <div class="vx-tree-group">
                  <button type="button" class="vx-tree-btn ${this.selectedContinent === cont.name && this.selectedCountry === 'ALL' ? 'active' : ''}" data-vx-cont="${escapeHtml(cont.name)}">
                    <span>${escapeHtml(cont.name)}</span>
                    <span class="tabular">${cont.feedCount}</span>
                  </button>
                  ${cont.countries
                    .map(
                      (c) => `
                        <button type="button" class="vx-tree-sub ${this.selectedCountry === c.countryCode && this.selectedRegion === 'ALL' ? 'active' : ''}" data-vx-cc="${escapeHtml(c.countryCode)}">
                          <span>${escapeHtml(c.countryName)}</span>
                          <span class="tabular">${c.feedCount}</span>
                        </button>
                        ${
                          this.selectedCountry === c.countryCode
                            ? c.regions
                                .slice(0, 12)
                                .map(
                                  (reg) => `
                                    <button type="button" class="vx-tree-leaf ${this.selectedRegion === reg.name ? 'active' : ''}" data-vx-reg="${escapeHtml(reg.name)}">
                                      <span>${escapeHtml(reg.name)}</span>
                                      <span class="tabular">${reg.feedCount}</span>
                                    </button>`,
                                )
                                .join('')
                            : ''
                        }`,
                    )
                    .join('')}
                </div>`,
            )
            .join('')}
        </aside>

        <section class="vx-list-pane" aria-label="Authorized Live Video Results">
          ${
            countryCoverage && !countryCoverage.hasCoverage
              ? `<div class="vx-empty-card" id="vxNoCoverageBanner">
                  <div class="epistemic-pill" style="margin-bottom:8px;color:var(--tone-unavailable);">COVERAGE GAP</div>
                  <h3 style="margin:0 0 6px;font-size:15px;">${escapeHtml(NO_LIVE_VIDEO_MESSAGE)}</h3>
                  <p style="margin:0;font-size:12.5px;color:var(--text-secondary);line-height:1.5;">
                    No public live HLS stream is currently listed for <strong>${escapeHtml(countryMeta?.name || this.selectedCountry)}</strong>. Select another country or search global feeds above.
                  </p>
                </div>`
              : displayed.length
                ? `<div class="vx-cards-grid">
                    ${displayed
                      .map((src) => {
                        const isUnprobed = src.playbackHealth === 'UNAVAILABLE';
                        const badgeText = isUnprobed ? 'READY · HLS' : src.playbackHealth;
                        const badgeColor =
                          isUnprobed || src.playbackHealth === 'LIVE'
                            ? '#22e58b'
                            : src.playbackHealth === 'ACCESS RESTRICTED'
                              ? 'var(--neon-yellow)'
                              : 'var(--tone-alert)';
                        const cvLabel = src.permittedProcessingUsage !== 'display_only' ? 'CV Enabled' : 'Live Feed';
                        return `
                          <article class="vx-feed-card">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
                              <span class="epistemic-pill">HLS &middot; ${escapeHtml(src.countryCode)}</span>
                              <span class="mono-meta" data-vx-health="${escapeHtml(src.sourceId)}" style="font-size:10.5px;font-weight:600;color:${badgeColor};">${escapeHtml(badgeText)}</span>
                            </div>
                            <div style="font-weight:600;font-size:13px;color:var(--text-primary);margin-bottom:2px;">${escapeHtml(src.locationName)}</div>
                            <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:6px;">
                              ${escapeHtml(src.city)}${src.administrativeRegion !== src.city ? ` &middot; ${escapeHtml(src.administrativeRegion)}` : ''} &middot; ${escapeHtml(src.category)}
                            </div>
                            <div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">
                              Provider: <strong style="color:var(--text-primary);">${escapeHtml(src.providerName)}</strong><br/>
                              ${cvLabel} &middot; Checked ${escapeHtml((src.lastVerifiedAt || '').slice(0, 10))}
                            </div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                              <button type="button" class="util-btn active" data-vx-inspect="${escapeHtml(src.sourceId)}">Inspect</button>
                              <button type="button" class="util-btn" data-vx-probe="${escapeHtml(src.sourceId)}">Verify Health</button>
                              <button type="button" class="util-btn" data-vx-locate="${escapeHtml(src.sourceId)}">Locate</button>
                            </div>
                          </article>`;
                      })
                      .join('')}
                  </div>
                  ${
                    filtered.length > displayed.length
                      ? `<div style="margin-top:12px;text-align:center;">
                          <button type="button" class="util-btn" id="btnVxShowMore">Show more (${filtered.length - displayed.length} remaining)</button>
                        </div>`
                      : ''
                  }`
                : `<div class="vx-empty-card">
                    <h3 style="margin:0 0 6px;font-size:14.5px;">No matching verified live video sources</h3>
                    <p style="margin:0;font-size:12px;color:var(--text-muted);">Adjust your city, category, or provider filters above.</p>
                  </div>`
          }
        </section>
      </div>
    `;

    box.querySelector('#btnVxClose')?.addEventListener('click', () => this.close());

    box.querySelector<HTMLSelectElement>('#vxCountrySel')?.addEventListener('change', (e) => {
      this.selectedCountry = (e.target as HTMLSelectElement).value;
      this.selectedContinent = 'ALL';
      this.selectedRegion = 'ALL';
      this.showLimit = 50;
      this.render();
    });

    box.querySelector<HTMLInputElement>('#vxSearchInp')?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.showLimit = 50;
      this.render();
      const restored = box.querySelector<HTMLInputElement>('#vxSearchInp');
      restored?.focus();
      restored?.setSelectionRange(this.searchQuery.length, this.searchQuery.length);
    });

    box.querySelector<HTMLSelectElement>('#vxCatSel')?.addEventListener('change', (e) => {
      this.selectedCategory = (e.target as HTMLSelectElement).value;
      this.showLimit = 50;
      this.render();
    });

    box.querySelector<HTMLSelectElement>('#vxProvSel')?.addEventListener('change', (e) => {
      this.selectedProvider = (e.target as HTMLSelectElement).value;
      this.showLimit = 50;
      this.render();
    });

    box.querySelector('[data-vx-reset]')?.addEventListener('click', () => {
      this.selectedContinent = 'ALL';
      this.selectedCountry = 'ALL';
      this.selectedRegion = 'ALL';
      this.render();
    });

    box.querySelectorAll<HTMLElement>('[data-vx-cont]').forEach((b) => {
      b.addEventListener('click', () => {
        this.selectedContinent = b.getAttribute('data-vx-cont') || 'ALL';
        this.selectedCountry = 'ALL';
        this.selectedRegion = 'ALL';
        this.render();
      });
    });

    box.querySelectorAll<HTMLElement>('[data-vx-cc]').forEach((b) => {
      b.addEventListener('click', () => {
        this.selectedCountry = b.getAttribute('data-vx-cc') || 'ALL';
        this.selectedContinent = 'ALL';
        this.selectedRegion = 'ALL';
        this.render();
      });
    });

    box.querySelectorAll<HTMLElement>('[data-vx-reg]').forEach((b) => {
      b.addEventListener('click', () => {
        this.selectedRegion = b.getAttribute('data-vx-reg') || 'ALL';
        this.render();
      });
    });

    box.querySelector('#btnVxShowMore')?.addEventListener('click', () => {
      this.showLimit += 50;
      this.render();
    });

    box.querySelectorAll<HTMLElement>('[data-vx-inspect]').forEach((b) => {
      const warmStream = () => {
        const id = b.getAttribute('data-vx-inspect');
        const found = this.sources.find((s) => s.sourceId === id);
        if (found?.playbackEndpoint && found.permittedProcessingUsage !== 'display_only') {
          void fetch(found.playbackEndpoint, { mode: 'cors' }).catch(() => {});
        }
      };
      b.addEventListener('pointerdown', warmStream, { once: true });
      b.addEventListener('pointerenter', warmStream, { once: true });
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-vx-inspect');
        const found = this.sources.find((s) => s.sourceId === id);
        if (found) {
          this.close();
          this.callbacks.onInspectSource(found);
        }
      });
    });

    box.querySelectorAll<HTMLElement>('[data-vx-probe]').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.getAttribute('data-vx-probe');
        const found = this.sources.find((s) => s.sourceId === id);
        if (!found) return;
        const btn = b as HTMLButtonElement;
        btn.disabled = true;
        btn.textContent = 'Probing...';
        const res = await verifyLiveStreamManifest(found);
        found.playbackHealth = res.playbackHealth;
        found.lastVerifiedAt = res.checkedAt;
        const badge = box.querySelector<HTMLElement>(`[data-vx-health="${CSS.escape(found.sourceId)}"]`);
        if (badge) {
          badge.textContent = `${res.playbackHealth} · ${res.latencyMs}ms`;
          badge.style.color =
            res.playbackHealth === 'LIVE'
              ? '#34d399'
              : res.playbackHealth === 'ACCESS RESTRICTED'
                ? 'var(--tone-amber)'
                : 'var(--tone-alert)';
        }
        btn.disabled = false;
        btn.textContent = 'Re-verify';
      });
    });

    box.querySelectorAll<HTMLElement>('[data-vx-locate]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-vx-locate');
        const found = this.sources.find((s) => s.sourceId === id);
        if (found) {
          this.close();
          this.callbacks.onLocateOnGlobe(found);
        }
      });
    });
  }
}
