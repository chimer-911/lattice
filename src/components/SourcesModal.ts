import { escapeHtml } from '../core/format';
import { sourceRegistry } from '../registry/sources';
import {
  filterSourceEntries,
  type SourcesFilterState,
} from '../services/sourcesService';

export class SourcesModal {
  private backdrop: HTMLElement | null = null;
  private filter: SourcesFilterState = {
    query: '',
    coverage: 'all',
    cadence: 'all',
    status: 'all',
  };

  open(): void {
    if (!this.backdrop) {
      this.createDom();
    }
    this.backdrop!.removeAttribute('hidden');
    this.renderTable();
    this.backdrop!.querySelector<HTMLInputElement>('#sourcesSearchInput')?.focus();
  }

  close(): void {
    this.backdrop?.setAttribute('hidden', 'true');
  }

  private createDom(): void {
    const el = document.createElement('div');
    el.className = 'cmd-backdrop';
    el.id = 'latticeSourcesModal';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Data Sources Registry and Known Limitations');
    el.setAttribute('hidden', 'true');

    el.innerHTML = `
      <div class="sources-dialog">
        <div class="sources-head">
          <div>
            <h2 style="margin:0;font-size:15px;font-weight:600;color:var(--text-primary);">Source Registry &amp; Known Limitations</h2>
            <p style="margin:2px 0 0;font-size:12px;color:var(--text-muted);">Upstream providers, update cadence, licensing, and regional coverage constraints.</p>
          </div>
          <button type="button" class="icon-btn-flat" id="btnCloseSourcesModal" aria-label="Close sources modal">&times;</button>
        </div>

        <div class="sources-filters">
          <input type="text" id="sourcesSearchInput" class="sources-search-inp" placeholder="Filter by provider, license, or coverage note..." />
          <select id="sourcesCovSel" class="sources-sel" aria-label="Coverage filter">
            <option value="all">All coverage</option>
            <option value="global">Global</option>
            <option value="regional">Regional</option>
          </select>
          <select id="sourcesCadSel" class="sources-sel" aria-label="Cadence filter">
            <option value="all">All cadences</option>
            <option value="realtime">Near-real-time / Periodic</option>
            <option value="delayed">Delayed</option>
            <option value="historical">Historical</option>
          </select>
          <select id="sourcesStSel" class="sources-sel" aria-label="Status filter">
            <option value="all">All states</option>
            <option value="ok">Operational</option>
            <option value="stale">Stale</option>
            <option value="unavailable">Unavailable</option>
            <option value="idle">Unqueried</option>
          </select>
        </div>

        <div class="sources-table-wrap" id="sourcesTableWrap"></div>
      </div>
    `;

    document.body.appendChild(el);
    this.backdrop = el;

    el.addEventListener('click', (e) => {
      if (e.target === el) this.close();
    });
    el.querySelector('#btnCloseSourcesModal')?.addEventListener('click', () => this.close());
    el.querySelector<HTMLInputElement>('#sourcesSearchInput')?.addEventListener('input', (e) => {
      this.filter.query = (e.target as HTMLInputElement).value;
      this.renderTable();
    });
    el.querySelector<HTMLSelectElement>('#sourcesCovSel')?.addEventListener('change', (e) => {
      this.filter.coverage = (e.target as HTMLSelectElement).value as SourcesFilterState['coverage'];
      this.renderTable();
    });
    el.querySelector<HTMLSelectElement>('#sourcesCadSel')?.addEventListener('change', (e) => {
      this.filter.cadence = (e.target as HTMLSelectElement).value as SourcesFilterState['cadence'];
      this.renderTable();
    });
    el.querySelector<HTMLSelectElement>('#sourcesStSel')?.addEventListener('change', (e) => {
      this.filter.status = (e.target as HTMLSelectElement).value as SourcesFilterState['status'];
      this.renderTable();
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close();
    });
  }

  private renderTable(): void {
    const wrap = this.backdrop?.querySelector('#sourcesTableWrap');
    if (!wrap) return;
    const all = sourceRegistry.getAll();
    const filtered = filterSourceEntries(all, this.filter);

    if (!filtered.length) {
      wrap.innerHTML = `<div class="cmd-empty">No providers match the selected filters (${all.length} total registered).</div>`;
      return;
    }

    wrap.innerHTML = `
      <table class="sources-table">
        <thead>
          <tr>
            <th>Provider</th>
            <th>Cadence</th>
            <th>Coverage &amp; Limitations</th>
            <th>License</th>
            <th>Health</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              ({ def, health }) => `
                <tr>
                  <td>
                    <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(def.name)}</div>
                    <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(def.owner)}</div>
                  </td>
                  <td class="mono-meta" style="white-space:nowrap;">${escapeHtml(def.freshness.replace(/_/g, ' '))}</td>
                  <td>
                    <div style="color:var(--text-secondary);font-size:12px;">${escapeHtml(def.coverageNote)}</div>
                    <div style="color:var(--text-muted);font-size:11px;margin-top:2px;">${escapeHtml(def.limitations)}</div>
                  </td>
                  <td style="font-size:11.5px;color:var(--text-secondary);">${escapeHtml(def.license)}</td>
                  <td>
                    <span class="src-status st-${escapeHtml(health.status)}">${escapeHtml(health.status)}</span>
                    ${
                      health.recordCount !== null
                        ? `<div class="mono-meta tabular" style="font-size:10.5px;color:var(--text-muted);margin-top:2px;">${health.recordCount} rec</div>`
                        : ''
                    }
                  </td>
                </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    `;
  }
}
