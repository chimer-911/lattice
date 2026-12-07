import { sourceRegistry } from '../registry/sources';
import { formatCacheAge } from '../data/cache';
import { formatLocalAndUtc, getEpistemicBadge } from '../core/model';
import { escapeHtml } from './HomeView';
import type { SourceDefinition, SourceHealthState } from '../types/domain';

export interface SourcesFilterState {
  query: string;
  coverage: 'all' | 'global' | 'regional';
  cadence: 'all' | 'realtime' | 'delayed' | 'historical';
  status: 'all' | 'ok' | 'stale' | 'unavailable' | 'idle';
}

export interface SourcesEntry {
  def: SourceDefinition;
  health: SourceHealthState;
}

export function filterSourceEntries(entries: SourcesEntry[], filters: SourcesFilterState): SourcesEntry[] {
  const q = filters.query.trim().toLowerCase();
  return entries.filter(({ def, health }) => {
    if (filters.coverage !== 'all' && def.coverage !== filters.coverage) return false;

    if (filters.cadence === 'realtime') {
      if (def.freshness !== 'live' && def.freshness !== 'near_realtime' && def.freshness !== 'periodic') return false;
    } else if (filters.cadence === 'delayed') {
      if (def.freshness !== 'delayed') return false;
    } else if (filters.cadence === 'historical') {
      if (def.freshness !== 'historical') return false;
    }

    if (filters.status !== 'all' && health.status !== filters.status) return false;

    if (q) {
      const hay = `${def.id} ${def.name} ${def.owner} ${def.coverageNote} ${def.license} ${def.limitations} ${def.attribution}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function buildAttributionText(entries: SourcesEntry[]): string {
  const lines = [
    'RETICLE Public Data Sources & Attribution Notice',
    `Generated: ${new Date().toISOString()}`,
    '',
  ];
  for (const { def } of entries) {
    lines.push(`- ${def.name} — ${def.attribution} (${def.license}) · ${def.url}`);
  }
  return lines.join('\n');
}

function sanitizeSourceUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {}
  return null;
}

export class SourcesView {
  private filters: SourcesFilterState = {
    query: '',
    coverage: 'all',
    cadence: 'all',
    status: 'all',
  };
  private copiedNotice = '';

  render(
    container: HTMLElement,
    caps: {
      postgresConfigured: boolean;
      persistenceMode?: string;
      persistenceNote?: string;
      aiProviders: { groqEnv: boolean; openrouterEnv: boolean };
    },
    cacheStats: { memoryEntries: number; persistedEntries: number },
    handlers: {
      onRetryAll: () => void;
      onClearCache: () => Promise<void>;
    },
  ): void {
    const activeFocused = document.activeElement?.id === 'sourcesSearchInp';
    const selStart = activeFocused ? (document.activeElement as HTMLInputElement).selectionStart : null;

    const allEntries = sourceRegistry.getAll();
    const counts = sourceRegistry.getSummaryCounts();
    const filtered = filterSourceEntries(allEntries, this.filters);

    container.innerHTML = `
      <div class="sources-page">
        <div class="sources-page-head">
          <div>
            <h1 class="sources-title">Data Sources, Licensing &amp; Coverage Limits</h1>
            <p class="sources-subtitle">
              Every dataset used across RETICLE with publisher attribution, update cadence, live availability, and known regional boundaries.
            </p>
          </div>
          <a href="#/" class="top-btn">Back to Explore</a>
        </div>

        <div class="metric-pair sources-summary-grid">
          <div>
            <div class="mp-lbl">Documented providers</div>
            <div class="mp-val">${counts.total}</div>
            <div class="mp-sub">Public keyless data sources</div>
          </div>
          <div>
            <div class="mp-lbl">Working now</div>
            <div class="mp-val" style="color:var(--sage);">${counts.ok}</div>
            <div class="mp-sub">Live responses in session</div>
          </div>
          <div>
            <div class="mp-lbl">Delayed or unavailable</div>
            <div class="mp-val" style="color:${counts.unavailable > 0 ? 'var(--vermilion)' : 'var(--ochre)'};">${counts.stale + counts.unavailable}</div>
            <div class="mp-sub">${counts.stale} cached · ${counts.unavailable} unavailable</div>
          </div>
          <div>
            <div class="mp-lbl">Browser storage</div>
            <div class="mp-val" style="font-size:15px;">IndexedDB</div>
            <div class="mp-sub">${cacheStats.persistedEntries} cached feeds · Stateless proxy</div>
          </div>
        </div>

        <div class="sources-action-strip">
          <p class="sources-cache-note">
            ${escapeHtml(
              caps.persistenceNote ||
                'Telemetry caches briefly in your browser IndexedDB so prior readings stay inspectable during upstream timeouts. Saved briefs persist independently when clearing feed cache.',
            )}
          </p>
          <div class="sources-btn-group">
            <button type="button" class="top-btn" id="btnRetryAllSources">Retry sources</button>
            <button type="button" class="top-btn" id="btnClearLocalCache">Clear feed cache</button>
            <button type="button" class="top-btn primary" id="btnCopyAllAttribution">Copy attribution notice</button>
          </div>
        </div>
        ${this.copiedNotice ? `<div class="sources-copy-toast" role="status">${escapeHtml(this.copiedNotice)}</div>` : ''}

        <section class="sources-filter-card" aria-label="Filter data sources">
          <div class="sources-search-row">
            <input
              id="sourcesSearchInp"
              class="ui-inp"
              type="search"
              placeholder="Filter providers by name, publisher, license, or coverage gap..."
              value="${escapeHtml(this.filters.query)}"
              aria-label="Filter data sources"
            />
            <span class="sources-match-count">Showing ${filtered.length} of ${allEntries.length}</span>
          </div>

          <div class="sources-filter-groups">
            <div class="filter-chip-row" role="group" aria-label="Coverage scope">
              <span class="filter-grp-lbl">Coverage:</span>
              ${(['all', 'global', 'regional'] as const)
                .map(
                  (c) => `<button type="button" class="chip ${this.filters.coverage === c ? 'active' : ''}" data-src-cov="${c}">
                    ${c === 'all' ? 'All scopes' : c === 'global' ? 'Global' : 'Regional'}
                  </button>`,
                )
                .join('')}
            </div>

            <div class="filter-chip-row" role="group" aria-label="Update cadence">
              <span class="filter-grp-lbl">Cadence:</span>
              ${(
                [
                  ['all', 'All'],
                  ['realtime', 'Live / Periodic'],
                  ['delayed', 'Delayed'],
                  ['historical', 'Historical'],
                ] as const
              )
                .map(
                  ([val, lbl]) =>
                    `<button type="button" class="chip ${this.filters.cadence === val ? 'active' : ''}" data-src-cad="${val}">${lbl}</button>`,
                )
                .join('')}
            </div>

            <div class="filter-chip-row" role="group" aria-label="Health status">
              <span class="filter-grp-lbl">Status:</span>
              ${(
                [
                  ['all', 'All'],
                  ['ok', 'Working'],
                  ['stale', 'Delayed / Cached'],
                  ['unavailable', 'Unavailable'],
                  ['idle', 'On demand'],
                ] as const
              )
                .map(
                  ([val, lbl]) =>
                    `<button type="button" class="chip ${this.filters.status === val ? 'active' : ''}" data-src-st="${val}">${lbl}</button>`,
                )
                .join('')}
            </div>
          </div>
        </section>

        <div class="sources-cards-list">
          ${
            filtered.length
              ? filtered.map((entry) => this.renderSourceCard(entry)).join('')
              : `<div class="gap-callout">No data providers match your active filters. <button type="button" class="link-btn" id="btnResetSourceFilters">Reset filters</button></div>`
          }
        </div>

        <details class="boundary-details" style="margin-top:12px;">
          <summary>Plain-language guide to classification tags &amp; attribution snippet</summary>
          <div class="boundary-grid">
            <div>
              <strong>How RETICLE labels information</strong>
              <ul>
                <li><strong>Direct observation:</strong> Measured by physical instruments, ground sensors, or active DNS/network probes.</li>
                <li><strong>Official update:</strong> Published by national geological, disaster, meteorological, or multilateral agencies.</li>
                <li><strong>Model estimate:</strong> Reanalysis weather/climate grids or SGP4 orbital propagations (not direct sensors).</li>
                <li><strong>Reported by media:</strong> Automated headline or NLP aggregation requiring secondary confirmation.</li>
                <li><strong>Historical data:</strong> Annual statistical baselines or static infrastructure catalogs.</li>
              </ul>
            </div>
            <div>
              <strong>Attribution notice preview</strong>
              <pre class="brief-box" id="sourcesAttrSnippet" style="max-height:180px;overflow:auto;">${escapeHtml(buildAttributionText(allEntries))}</pre>
            </div>
          </div>
        </details>
      </div>
    `;

    this.wire(container, allEntries, caps, cacheStats, handlers);

    if (activeFocused) {
      const inp = container.querySelector('#sourcesSearchInp') as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        if (selStart != null) inp.setSelectionRange(selStart, selStart);
      }
    }
  }

  private renderSourceCard({ def, health }: SourcesEntry): string {
    const epistemic = getEpistemicBadge(def.epistemicKind);
    const stClass =
      health.status === 'ok'
        ? 'sage'
        : health.status === 'stale'
          ? 'ochre'
          : health.status === 'unavailable'
            ? 'vermilion'
            : 'muted';
    const statusLabel =
      health.status === 'ok'
        ? 'Working'
        : health.status === 'stale'
          ? `Delayed · ${formatCacheAge(health.lastUpdatedAt ? Date.parse(health.lastUpdatedAt) : null)}`
          : health.status === 'unavailable'
            ? 'Unavailable'
            : 'On demand';

    const tsFmt = health.lastUpdatedAt ? formatLocalAndUtc(health.lastUpdatedAt) : null;
    const safeUrl = sanitizeSourceUrl(def.url);

    return `
      <article class="source-item-card" data-source-id="${escapeHtml(def.id)}">
        <div class="source-item-head">
          <div class="source-title-block">
            <h2 class="source-item-title">${escapeHtml(def.name)}</h2>
            <div class="source-item-owner">
              ${escapeHtml(def.owner)} · <span class="code-id">${escapeHtml(def.id)}</span>
            </div>
          </div>
          <div class="source-badge-cluster">
            <span class="tag ${epistemic.tone}">${escapeHtml(epistemic.label)}</span>
            <span class="tag ${stClass}">${escapeHtml(statusLabel)}</span>
          </div>
        </div>

        <div class="source-meta-grid">
          <div><strong>Coverage:</strong> ${def.coverage === 'global' ? 'Global' : 'Regional'} (${escapeHtml(def.coverageNote)})</div>
          <div><strong>Cadence:</strong> ${escapeHtml(def.frequency)}</div>
          <div><strong>License &amp; Terms:</strong> ${escapeHtml(def.license)} · Limits: ${escapeHtml(def.rateLimit)}</div>
          <div><strong>Last check:</strong> ${
            tsFmt?.valid
              ? `${escapeHtml(tsFmt.utc)}${health.latencyMs != null ? ` (${health.latencyMs}ms)` : ''}${health.recordCount != null ? ` · ${health.recordCount} records` : ''}`
              : 'Loaded on demand'
          }</div>
        </div>

        <p class="source-limit-note"><strong>Known limitation:</strong> ${escapeHtml(def.limitations)}</p>
        ${
          health.reason
            ? `<p class="source-error-note" style="color:${health.status === 'stale' ? 'var(--ochre)' : 'var(--vermilion)'};">Status note: ${escapeHtml(health.reason)}</p>`
            : ''
        }

        <div class="source-item-foot">
          ${
            safeUrl
              ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="pill-btn">Publisher &amp; terms &nearr;</a>`
              : `<span class="source-muted-note">Local verified catalog</span>`
          }
          <button type="button" class="pill-btn" data-copy-src="${escapeHtml(def.id)}">Copy citation</button>
        </div>
      </article>
    `;
  }

  private wire(
    container: HTMLElement,
    allEntries: SourcesEntry[],
    caps: {
      postgresConfigured: boolean;
      persistenceMode?: string;
      persistenceNote?: string;
      aiProviders: { groqEnv: boolean; openrouterEnv: boolean };
    },
    cacheStats: { memoryEntries: number; persistedEntries: number },
    handlers: {
      onRetryAll: () => void;
      onClearCache: () => Promise<void>;
    },
  ): void {
    const rerender = () => this.render(container, caps, cacheStats, handlers);

    container.querySelector('#sourcesSearchInp')?.addEventListener('input', (e) => {
      this.filters.query = (e.target as HTMLInputElement).value;
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-src-cov]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filters.coverage = (btn.dataset.srcCov as SourcesFilterState['coverage']) || 'all';
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-src-cad]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filters.cadence = (btn.dataset.srcCad as SourcesFilterState['cadence']) || 'all';
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-src-st]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filters.status = (btn.dataset.srcSt as SourcesFilterState['status']) || 'all';
        rerender();
      });
    });

    container.querySelector('#btnResetSourceFilters')?.addEventListener('click', () => {
      this.filters = { query: '', coverage: 'all', cadence: 'all', status: 'all' };
      rerender();
    });

    container.querySelector('#btnRetryAllSources')?.addEventListener('click', () => {
      handlers.onRetryAll();
    });

    container.querySelector('#btnClearLocalCache')?.addEventListener('click', () => {
      void handlers.onClearCache();
    });

    container.querySelector('#btnCopyAllAttribution')?.addEventListener('click', () => {
      const txt = buildAttributionText(allEntries);
      void navigator.clipboard?.writeText?.(txt).catch(() => {});
      this.copiedNotice = `Attribution notice for ${allEntries.length} providers copied (or ready in attribution preview below).`;
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-copy-src]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = allEntries.find((x) => x.def.id === btn.dataset.copySrc);
        if (!entry) return;
        const cite = `${entry.def.name} — ${entry.def.attribution} (${entry.def.license}) · ${entry.def.url}`;
        void navigator.clipboard?.writeText?.(cite).catch(() => {});
        this.copiedNotice = `Copied citation for ${entry.def.name}.`;
        rerender();
      });
    });
  }
}
