import type Hls from 'hls.js';
import { formatLocalAndUtc, sanitizeExternalUrl } from '../core/model';
import { escapeHtml } from './HomeView';
import type { AppState } from '../state/store';
import type { CameraRegistryDocument, VerifiedCameraRecord, VerifiedCameraStatus } from '../types/domain';
import { mountCountrySelector } from './CountrySelector';

export interface CamerasViewCallbacks {
  onEnsureCamerasLoaded: () => Promise<void>;
  onFlyToCamera: (lat: number, lon: number, label: string) => void;
  onOpenPlace?: (iso2: string, lat?: number, lon?: number, label?: string) => void;
  onOpenEvents?: () => void;
}

export interface CameraFilterOptions {
  iso2?: string;
  category?: string;
  status?: string;
  query?: string;
}

const CAMERA_CATEGORIES = ['Road/Traffic', 'Weather/Mountain', 'Port/Maritime', 'City Plaza'] as const;

export function filterVerifiedCameras(
  cams: VerifiedCameraRecord[],
  opts: CameraFilterOptions,
): VerifiedCameraRecord[] {
  const iso = (opts.iso2 || 'ALL').toUpperCase();
  const cat = opts.category || 'ALL';
  const st = opts.status || 'verified_working';
  const q = (opts.query || '').trim().toLowerCase();

  return cams.filter((c) => {
    if (iso !== 'ALL' && c.countryIso2 !== iso) return false;
    if (cat !== 'ALL' && c.category !== cat) return false;
    if (st === 'verified_working' && c.status !== 'verified_working') return false;
    if (st === 'unavailable' && c.status === 'verified_working') return false;
    if (q) {
      const hay = `${c.label} ${c.region} ${c.countryName} ${c.countryIso2} ${c.operator} ${c.purposeNote} ${c.category}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function buildCameraCoverageMessage(
  iso2: string,
  countryName: string,
  opts?: { hasNonWorkingInCountry?: boolean; query?: string },
): { title: string; body: string } {
  const cleanName = countryName || iso2 || 'this selection';
  if (opts?.query) {
    return {
      title: `No matching audited cameras for "${opts.query}"`,
      body: `No verified public agency feeds matched "${opts.query}"${iso2 !== 'ALL' ? ` inside ${cleanName}` : ''}. Clear the search filter or broaden the status filter to include temporarily unavailable feeds.`,
    };
  }
  if (opts?.hasNonWorkingInCountry) {
    return {
      title: `No currently working public feeds in ${cleanName} (${iso2})`,
      body: `Audited agency portals exist for ${cleanName}, but sampled endpoints returned temporary outages or access restrictions during verification. Switch Status to "All audited cameras" to inspect the flagged feeds or use the official agency portal links directly.`,
    };
  }
  return {
    title: `No verified public feeds currently available for ${cleanName}${iso2 !== 'ALL' ? ` (${iso2})` : ''}`,
    body: `Public transport, weather, or civic camera operators in ${cleanName} do not currently publish documented, unauthenticated open feeds tracked by Reticle. Unverified community channels and scraped YouTube streams are intentionally excluded so coverage remains truthful.`,
  };
}

export function formatCameraMediaSrc(
  cam: Pick<VerifiedCameraRecord, 'streamUrl' | 'corsPlayable' | 'accessMethod'>,
): string {
  if (cam.corsPlayable && cam.accessMethod === 'direct_https') {
    return cam.streamUrl;
  }
  return `/api/cam?url=${encodeURIComponent(cam.streamUrl)}`;
}

function statusBadge(status: VerifiedCameraStatus): { label: string; cls: string } {
  if (status === 'verified_working') return { label: 'Verified working', cls: 'sage' };
  if (status === 'access_restricted') return { label: 'Access restricted', cls: 'ochre' };
  if (status === 'unsupported_format') return { label: 'Unsupported format', cls: 'muted' };
  return { label: 'Temporarily unavailable', cls: 'vermilion' };
}

export class CamerasView {
  private selectedIso2 = 'ALL';
  private selectedCategory = 'ALL';
  private selectedStatus = 'verified_working';
  private searchQuery = '';
  private page = 0;
  private activeCamId: string | null = null;
  private activeHls: Hls | null = null;
  private jpgTimer: number | null = null;
  private verifyTimer: number | null = null;
  private sgRefreshedAt = 0;
  private loadingStarted = false;
  private callbacks: CamerasViewCallbacks;

  constructor(callbacks: CamerasViewCallbacks) {
    this.callbacks = callbacks;
  }

  setSearchFilter(iso2?: string, query?: string): void {
    this.selectedIso2 = iso2 ? iso2.toUpperCase() : 'ALL';
    this.searchQuery = query || '';
    this.page = 0;
    this.activeCamId = null;
  }

  destroy(): void {
    if (this.jpgTimer !== null) {
      window.clearTimeout(this.jpgTimer);
      this.jpgTimer = null;
    }
    if (this.verifyTimer !== null) {
      window.clearTimeout(this.verifyTimer);
      this.verifyTimer = null;
    }
    if (this.activeHls) {
      try {
        this.activeHls.destroy();
      } catch {}
      this.activeHls = null;
    }
  }

  async render(container: HTMLElement, state: AppState): Promise<void> {
    this.destroy();

    if (!state.lazyCamerasLoaded || !state.lazyCameras.length) {
      container.innerHTML = `
        <div class="workspace-inner">
          <div class="section-card">
            <h1 style="font-size:1.35rem;margin-bottom:6px;">Audited Public Cameras</h1>
            <p class="hr-sub">Loading verified public transport, road-weather, harbour, and civic camera index...</p>
          </div>
        </div>
      `;
      if (!this.loadingStarted) {
        this.loadingStarted = true;
        try {
          await this.callbacks.onEnsureCamerasLoaded();
        } finally {
          this.loadingStarted = false;
        }
        await this.render(container, state);
      }
      return;
    }

    if (!state.lazyCameras.length) {
      container.innerHTML = `
        <div class="workspace-inner">
          <div class="gap-callout">Verified camera index could not be loaded right now. Check connection and reload.</div>
        </div>
      `;
      return;
    }

    // Refresh rotating LTA Singapore DataMall image URLs on demand when viewing SG
    if (this.selectedIso2 === 'SG' && Date.now() - this.sgRefreshedAt > 90000) {
      this.sgRefreshedAt = Date.now();
      void fetch('/api/v1/sgcams')
        .then((r) => (r.ok ? r.json() : null))
        .then((res) => {
          const live = (res?.data?.cameras || res?.cameras || []) as Array<{ id: string; url: string }>;
          if (!live.length) return;
          const byId = new Map(live.map((c) => [`sg-lta-${c.id}`, c.url]));
          let changed = false;
          for (const cam of state.lazyCameras) {
            if (cam.countryIso2 === 'SG') {
              const fresh = byId.get(cam.id);
              if (fresh && fresh !== cam.streamUrl) {
                cam.streamUrl = fresh;
                changed = true;
              }
            }
          }
          if (changed && container.querySelector('#camStagePanel')) {
            void this.render(container, state);
          }
        })
        .catch(() => {});
    }

    const allCams = state.lazyCameras;
    const summary = state.cameraStats as CameraRegistryDocument['summary'] & {
      total?: number;
      countryCounts: Record<string, number>;
    };

    const filtered = filterVerifiedCameras(allCams, {
      iso2: this.selectedIso2,
      category: this.selectedCategory,
      status: this.selectedStatus,
      query: this.searchQuery,
    });

    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 960;
    const pageSize = isMobile ? 5 : 6;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (this.page >= totalPages) this.page = Math.max(0, totalPages - 1);
    const slice = filtered.slice(this.page * pageSize, (this.page + 1) * pageSize);

    let activeCam = filtered.find((c) => c.id === this.activeCamId) || slice[0] || filtered[0] || null;
    this.activeCamId = activeCam?.id || null;

    // Country quick chips sorted by working feed count
    const workingCountsByIso = new Map<string, number>();
    for (const c of allCams) {
      if (c.status === 'verified_working') {
        workingCountsByIso.set(c.countryIso2, (workingCountsByIso.get(c.countryIso2) || 0) + 1);
      }
    }
    const coveredIsos = [...workingCountsByIso.entries()].sort((a, b) => b[1] - a[1]);
    const totalWorking = allCams.filter((c) => c.status === 'verified_working').length;

    const selectedCountryMeta =
      this.selectedIso2 !== 'ALL' ? state.countriesMeta[this.selectedIso2] || null : null;
    const selectedCountryName =
      selectedCountryMeta?.name ||
      allCams.find((c) => c.countryIso2 === this.selectedIso2)?.countryName ||
      this.selectedIso2;

    const hasNonWorkingInCountry =
      this.selectedIso2 !== 'ALL' &&
      allCams.some((c) => c.countryIso2 === this.selectedIso2 && c.status !== 'verified_working');

    const emptyNotice = buildCameraCoverageMessage(this.selectedIso2, selectedCountryName, {
      hasNonWorkingInCountry: this.selectedStatus === 'verified_working' && hasNonWorkingInCountry,
      query: this.searchQuery.trim() || undefined,
    });

    container.innerHTML = `
      <div class="workspace-inner">
        <div class="section-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
            <div>
              <h1 style="font-size:1.35rem;margin-bottom:4px;">Audited Public Cameras</h1>
              <p class="hr-sub">
                ${totalWorking.toLocaleString()} verified working cameras across ${coveredIsos.length} countries from official transport, weather, and municipal portals
                ${summary.purgedYoutubeCount ? ` · ${summary.purgedYoutubeCount} YouTube and ${(summary.purgedUnverifiedCommunityCount || 0).toLocaleString()} unverified community feeds excluded` : ''}
              </p>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <a href="#/sources" class="pill-btn" style="text-decoration:none;">Coverage &amp; sources</a>
            </div>
          </div>

          <div class="cameras-filter-bar" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-top:12px;align-items:end;">
            <div>
              <label class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Country or territory (worldwide)</label>
              <div id="camCountryMount"></div>
            </div>
            <div>
              <label for="camCategoryFilter" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Purpose category</label>
              <select id="camCategoryFilter" class="ui-inp" style="width:100%;min-height:40px;">
                <option value="ALL" ${this.selectedCategory === 'ALL' ? 'selected' : ''}>All categories</option>
                ${CAMERA_CATEGORIES.map((cat) => `<option value="${cat}" ${this.selectedCategory === cat ? 'selected' : ''}>${cat}</option>`).join('')}
              </select>
            </div>
            <div>
              <label for="camStatusFilter" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Availability filter</label>
              <select id="camStatusFilter" class="ui-inp" style="width:100%;min-height:40px;">
                <option value="verified_working" ${this.selectedStatus === 'verified_working' ? 'selected' : ''}>Verified working only</option>
                <option value="all" ${this.selectedStatus === 'all' ? 'selected' : ''}>All audited cameras</option>
                <option value="unavailable" ${this.selectedStatus === 'unavailable' ? 'selected' : ''}>Unavailable / restricted audit log</option>
              </select>
            </div>
            <div>
              <label for="camSearchInput" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Road, city, or operator</label>
              <input id="camSearchInput" class="ui-inp" type="search" value="${escapeHtml(this.searchQuery)}" placeholder="Search corridor, agency, or city..." style="width:100%;min-height:40px;" />
            </div>
          </div>

          <div class="pill-strip" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;">
            <button type="button" class="pill-btn ${this.selectedIso2 === 'ALL' ? 'active' : ''}" data-iso="ALL">All covered (${totalWorking})</button>
            ${coveredIsos
              .map(
                ([iso, cnt]) =>
                  `<button type="button" class="pill-btn ${this.selectedIso2 === iso ? 'active' : ''}" data-iso="${iso}">${escapeHtml(iso)} (${cnt})</button>`,
              )
              .join('')}
          </div>
        </div>

        ${
          !activeCam
            ? `
              <div class="section-card" id="camerasUncoveredNotice">
                <h2 style="font-size:1.1rem;margin-bottom:6px;">${escapeHtml(emptyNotice.title)}</h2>
                <p class="hr-sub" style="margin-bottom:12px;">${escapeHtml(emptyNotice.body)}</p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  ${
                    this.selectedIso2 !== 'ALL'
                      ? `<button type="button" class="pill-btn active" id="btnCamOpenPlace">Open ${escapeHtml(selectedCountryName)} briefing (weather &amp; events)</button>`
                      : ''
                  }
                  <button type="button" class="pill-btn" id="btnCamOpenEvents">View active alerts</button>
                  ${
                    hasNonWorkingInCountry && this.selectedStatus === 'verified_working'
                      ? `<button type="button" class="pill-btn" id="btnCamShowAuditLog">Inspect unavailable / restricted entries</button>`
                      : ''
                  }
                  <button type="button" class="pill-btn" id="btnCamResetAll">Show covered countries (${coveredIsos.length})</button>
                </div>
              </div>
            `
            : `
              <div class="cameras-grid">
                <div class="section-card" id="camStagePanel">
                  ${this.renderStage(activeCam)}
                </div>
                <div class="section-card" id="camListPanel">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                    <div>
                      <h2 style="font-size:1rem;">Matching public feeds (${filtered.length.toLocaleString()})</h2>
                      <div class="hr-sub">Page ${this.page + 1} of ${totalPages}</div>
                    </div>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="pill-btn" id="btnCamPrev" ${this.page === 0 ? 'disabled' : ''}>Prev</button>
                      <button type="button" class="pill-btn" id="btnCamNext" ${this.page + 1 >= totalPages ? 'disabled' : ''}>Next</button>
                    </div>
                  </div>
                  <div class="cam-list-stack">
                    ${slice.map((c) => this.renderListCard(c, c.id === activeCam!.id)).join('')}
                  </div>
                </div>
              </div>
            `
        }
      </div>
    `;

    // Mount global CountrySelector inside #camCountryMount
    const csMount = container.querySelector('#camCountryMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: this.selectedIso2 === 'ALL' ? null : this.selectedIso2,
        allowGlobal: true,
        globalLabel: `All covered countries (${coveredIsos.length} audited)`,
        onSelect: (country) => {
          this.selectedIso2 = country ? country.iso2 : 'ALL';
          this.page = 0;
          this.activeCamId = null;
          void this.render(container, state);
        },
      });
    }

    this.bindEvents(container, state, filtered, activeCam);
    if (activeCam) {
      await this.attachActiveMediaVerifier(container, activeCam, state);
    }
  }

  private renderStage(cam: VerifiedCameraRecord): string {
    const src = formatCameraMediaSrc(cam);
    const ts = formatLocalAndUtc(cam.lastCheckedAt);
    const badge = statusBadge(cam.status);
    const officialSafe = sanitizeExternalUrl(cam.officialSourceUrl);

    let mediaHtml = `<img id="camActiveImg" src="${escapeHtml(src)}${src.includes('?') ? '&' : '?'}_t=${Date.now()}" alt="${escapeHtml(cam.label)}" style="width:100%;height:100%;object-fit:contain;display:block;background:#0d131a;" />`;
    if (cam.format === 'hls' || cam.format === 'mp4') {
      mediaHtml = `<video id="camActiveVideo" src="${escapeHtml(src)}" autoplay muted playsinline loop controls style="width:100%;height:100%;object-fit:contain;display:block;background:#0d131a;"></video>`;
    }

    return `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
            <span class="tag">${escapeHtml(cam.category)}</span>
            <span class="tag ${badge.cls}">${escapeHtml(badge.label)}</span>
            <span class="tag muted" id="camLiveStatePill">Checking stream...</span>
          </div>
          <h2 style="font-size:1.12rem;">${escapeHtml(cam.label)}</h2>
          <div class="hr-sub">${escapeHtml(cam.region)}${cam.countryName ? ` · ${escapeHtml(cam.countryName)} (${escapeHtml(cam.countryIso2)})` : ''}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="pill-btn" id="btnCamRefresh">Refresh</button>
          <button type="button" class="pill-btn active" id="btnCamFlyTo">Show on map</button>
          <button type="button" class="pill-btn" id="btnCamNextItem">Next feed &rsaquo;</button>
        </div>
      </div>

      <div class="cam-stage-frame" style="aspect-ratio:16/9;max-height:420px;width:100%;border-radius:10px;overflow:hidden;border:1px solid var(--hairline);background:#0d131a;">
        ${mediaHtml}
      </div>

      <div id="camProvenanceCard" style="margin-top:12px;border-top:1px solid var(--hairline);padding-top:10px;display:grid;gap:8px;">
        <p style="font-size:13.5px;color:var(--ink-1);line-height:1.45;">${escapeHtml(cam.purposeNote)}</p>
        <div class="kv-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;">
          <div class="kv-box">
            <span class="hr-sub" style="display:block;font-size:11.5px;">Operating agency</span>
            <strong style="font-size:13px;">${escapeHtml(cam.operator)}</strong>
            ${officialSafe ? `<div><a href="${escapeHtml(officialSafe)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-size:12.5px;">Official agency portal &#8599;</a></div>` : ''}
          </div>
          <div class="kv-box">
            <span class="hr-sub" style="display:block;font-size:11.5px;">Audit health &amp; timestamp</span>
            <strong style="font-size:13px;">${escapeHtml(badge.label)}${cam.httpStatus ? ` (HTTP ${cam.httpStatus})` : ''}</strong>
            <div class="hr-sub" style="font-size:12px;">Last checked: ${escapeHtml(ts.relativeAge)} · ${escapeHtml(ts.utc)}</div>
          </div>
          <div class="kv-box">
            <span class="hr-sub" style="display:block;font-size:11.5px;">Format &amp; coordinates</span>
            <strong style="font-size:13px;">${escapeHtml(cam.format.toUpperCase())} (${cam.accessMethod === 'direct_https' ? 'Direct HTTPS' : 'Agency proxy'})</strong>
            <div class="hr-sub" style="font-size:12px;">${cam.lat.toFixed(4)}, ${cam.lon.toFixed(4)}</div>
          </div>
        </div>
        <div class="hr-sub" style="font-size:12px;">Terms &amp; license: ${escapeHtml(cam.licenseTerms)}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="pill-btn" id="btnCamOpenSelectedPlace">Place weather &amp; nearby alerts</button>
          ${officialSafe ? `<a href="${escapeHtml(officialSafe)}" target="_blank" rel="noopener noreferrer" class="pill-btn" style="text-decoration:none;">Open agency source &#8599;</a>` : ''}
        </div>
      </div>
    `;
  }

  private renderListCard(cam: VerifiedCameraRecord, isActive: boolean): string {
    const badge = statusBadge(cam.status);
    return `
      <button type="button" class="cam-list-card ${isActive ? 'active' : ''}" data-cam-id="${escapeHtml(cam.id)}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="tag">${escapeHtml(cam.category)}</span>
          <span class="tag ${badge.cls}">${escapeHtml(badge.label)}</span>
        </div>
        <div style="font-weight:600;font-size:13.5px;margin-top:4px;text-align:left;color:var(--ink-1);">${escapeHtml(cam.label)}</div>
        <div class="hr-sub" style="font-size:12px;text-align:left;margin-top:2px;">${escapeHtml(cam.region)} · ${escapeHtml(cam.countryIso2)} · ${escapeHtml(cam.format.toUpperCase())}</div>
        <div class="hr-sub" style="font-size:11.5px;text-align:left;margin-top:2px;">${escapeHtml(cam.operator)}</div>
      </button>
    `;
  }

  private bindEvents(
    container: HTMLElement,
    state: AppState,
    filtered: VerifiedCameraRecord[],
    activeCam: VerifiedCameraRecord | null,
  ): void {
    container.querySelectorAll<HTMLElement>('[data-iso]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedIso2 = btn.dataset.iso || 'ALL';
        this.page = 0;
        this.activeCamId = null;
        void this.render(container, state);
      });
    });

    container.querySelector('#camCategoryFilter')?.addEventListener('change', (e) => {
      this.selectedCategory = (e.target as HTMLSelectElement).value;
      this.page = 0;
      this.activeCamId = null;
      void this.render(container, state);
    });

    container.querySelector('#camStatusFilter')?.addEventListener('change', (e) => {
      this.selectedStatus = (e.target as HTMLSelectElement).value;
      this.page = 0;
      this.activeCamId = null;
      void this.render(container, state);
    });

    container.querySelector('#camSearchInput')?.addEventListener('input', (e) => {
      const inp = e.target as HTMLInputElement;
      const selStart = inp.selectionStart ?? inp.value.length;
      this.searchQuery = inp.value;
      this.page = 0;
      this.activeCamId = null;
      void this.render(container, state).then(() => {
        const nextInp = container.querySelector('#camSearchInput') as HTMLInputElement | null;
        if (nextInp) {
          nextInp.focus();
          try { nextInp.setSelectionRange(selStart, selStart); } catch {}
        }
      });
    });

    container.querySelector('#btnCamResetAll')?.addEventListener('click', () => {
      this.selectedIso2 = 'ALL';
      this.selectedCategory = 'ALL';
      this.selectedStatus = 'verified_working';
      this.searchQuery = '';
      this.page = 0;
      this.activeCamId = null;
      void this.render(container, state);
    });

    container.querySelector('#btnCamShowAuditLog')?.addEventListener('click', () => {
      this.selectedStatus = 'all';
      this.page = 0;
      void this.render(container, state);
    });

    container.querySelector('#btnCamOpenPlace')?.addEventListener('click', () => {
      if (this.selectedIso2 !== 'ALL') this.callbacks.onOpenPlace?.(this.selectedIso2);
    });

    container.querySelector('#btnCamOpenEvents')?.addEventListener('click', () => {
      this.callbacks.onOpenEvents?.();
    });

    container.querySelector('#btnCamPrev')?.addEventListener('click', () => {
      if (this.page > 0) {
        this.page--;
        void this.render(container, state);
      }
    });

    container.querySelector('#btnCamNext')?.addEventListener('click', () => {
      this.page++;
      void this.render(container, state);
    });

    container.querySelectorAll<HTMLElement>('[data-cam-id]').forEach((card) => {
      card.addEventListener('click', () => {
        this.activeCamId = card.dataset.camId || null;
        void this.render(container, state);
      });
    });

    if (activeCam) {
      container.querySelector('#btnCamRefresh')?.addEventListener('click', () => {
        void this.render(container, state);
      });
      container.querySelector('#btnCamFlyTo')?.addEventListener('click', () => {
        this.callbacks.onFlyToCamera(activeCam.lat, activeCam.lon, activeCam.label);
      });
      container.querySelector('#btnCamOpenSelectedPlace')?.addEventListener('click', () => {
        this.callbacks.onOpenPlace?.(activeCam.countryIso2, activeCam.lat, activeCam.lon, activeCam.label);
      });
      container.querySelector('#btnCamNextItem')?.addEventListener('click', () => {
        const idx = filtered.findIndex((c) => c.id === activeCam.id);
        const next = filtered[(idx + 1) % filtered.length];
        if (next) {
          this.activeCamId = next.id;
          void this.render(container, state);
        }
      });
    }
  }

  private async attachActiveMediaVerifier(
    container: HTMLElement,
    cam: VerifiedCameraRecord,
    state: AppState,
  ): Promise<void> {
    const pill = container.querySelector('#camLiveStatePill') as HTMLElement | null;
    const setPill = (text: string, cls: string) => {
      if (!pill) return;
      pill.textContent = text;
      pill.className = `tag ${cls}`;
    };

    if (cam.format === 'hls' || cam.format === 'mp4') {
      const vid = container.querySelector('#camActiveVideo') as HTMLVideoElement | null;
      if (!vid) return;
      const src = formatCameraMediaSrc(cam);

      const markPlayable = () => {
        if (vid.readyState >= 2) {
          setPill('Live video verified', 'sage');
          if (this.verifyTimer !== null) {
            window.clearTimeout(this.verifyTimer);
            this.verifyTimer = null;
          }
        }
      };

      vid.addEventListener('loadeddata', markPlayable, { once: true });
      vid.addEventListener('canplay', markPlayable, { once: true });
      vid.addEventListener('error', () => {
        setPill('Stream unreachable in browser — see portal link', 'vermilion');
      });

      if (cam.format === 'hls') {
        try {
          const mod = await import('hls.js');
          const HlsCtor = mod.default;
          if (HlsCtor && HlsCtor.isSupported()) {
            const hls = new HlsCtor({ enableWorker: true, lowLatencyMode: true, maxBufferLength: 10 });
            hls.loadSource(src);
            hls.attachMedia(vid);
            hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
              vid.play().catch(() => {});
            });
            hls.on(HlsCtor.Events.ERROR, (_ev, data) => {
              if (data?.fatal) setPill('HLS manifest failed — use official portal link', 'vermilion');
            });
            this.activeHls = hls;
          } else if (vid.canPlayType('application/vnd.apple.mpegurl')) {
            vid.src = src;
          }
        } catch {
          setPill('HLS player unavailable — use official portal link', 'ochre');
        }
      }

      this.verifyTimer = window.setTimeout(() => {
        if (vid.readyState < 2) {
          setPill('Stream timed out in browser — open Official Portal', 'ochre');
        }
      }, 8000);
      return;
    }

    const img = container.querySelector('#camActiveImg') as HTMLImageElement | null;
    if (!img) return;
    const onImgLoad = () => {
      if (img.complete && img.naturalWidth > 0) {
        setPill('Snapshot frame verified', 'sage');
        if (this.verifyTimer !== null) {
          window.clearTimeout(this.verifyTimer);
          this.verifyTimer = null;
        }
      }
    };
    if (img.complete && img.naturalWidth > 0) {
      onImgLoad();
    } else {
      img.addEventListener('load', onImgLoad, { once: true });
      img.addEventListener('error', () => {
        setPill('Snapshot unavailable — use Official Portal', 'vermilion');
      });
      this.verifyTimer = window.setTimeout(() => {
        if (!img.complete || img.naturalWidth === 0) {
          setPill('Snapshot slow/unavailable — open Official Portal', 'ochre');
        }
      }, 7500);
    }

    // Gentle auto-refresh for still jpg snapshots every 30s without flicker
    if (cam.format === 'jpg' && state.activeTab === 'cctv') {
      const baseSrc = formatCameraMediaSrc(cam);
      this.jpgTimer = window.setTimeout(() => {
        const sep = baseSrc.includes('?') ? '&' : '?';
        img.src = `${baseSrc}${sep}_t=${Date.now()}`;
      }, 30000);
    }
  }
}
