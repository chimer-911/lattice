import { escapeHtml } from '../core/format';
import { summarizeActiveWatches } from '../services/monitorService';
import type { CanonicalEvent, CountryMeta, WatchRule } from '../types/domain';

const WATCH_STORAGE_KEY = 'lattice_watch_rules';

export class MonitorWorkspace {
  private rules: WatchRule[] = [];

  constructor() {
    this.rules = this.loadRules();
  }

  private loadRules(): WatchRule[] {
    try {
      const raw = JSON.parse(localStorage.getItem(WATCH_STORAGE_KEY) || '[]') as WatchRule[];
      if (Array.isArray(raw) && raw.length) return raw;
    } catch {}
    return [
      {
        id: 'watch-seismic-5',
        name: 'Significant global seismicity (M5.0+)',
        countryIso2: 'ALL',
        category: 'seismic',
        minSeverity: 50,
        keyword: '',
        cadence: '15m',
        paused: false,
        createdAt: new Date().toISOString(),
        lastEvaluatedAt: null,
      },
    ];
  }

  private persist(): void {
    try {
      localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(this.rules));
    } catch {}
  }

  getAlertCount(events: CanonicalEvent[]): number {
    return summarizeActiveWatches(this.rules, events, []).deduplicatedMatches.length;
  }

  renderInto(
    container: HTMLElement,
    metaRecord: Record<string, CountryMeta>,
    events: CanonicalEvent[],
    onInspectEvent: (ev: CanonicalEvent) => void,
  ): void {
    const summary = summarizeActiveWatches(this.rules, events, []);
    const allCountries = Object.values(metaRecord)
      .filter((m) => m.name)
      .sort((a, b) => a.name.localeCompare(b.name));

    container.innerHTML = `
      <div class="env-panel-wrap">
        <div class="env-header-row">
          <div>
            <h2 style="margin:0;font-size:17px;font-weight:600;">Geographic Monitoring &amp; Watch Rules</h2>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--text-muted);">
              ${summary.activeCount} active rule(s), ${summary.pausedCount} paused &middot; Evaluated strictly against loaded observation feeds (paused rules perform zero polling).
            </p>
          </div>
        </div>

        <form class="env-toolbar" id="monitorCreateForm">
          <input type="text" id="monRuleLabel" class="sources-search-inp" placeholder="Watch title (e.g. Aegean seismic activity)" required style="max-width:250px;" />
          <select id="monRuleIso" class="sources-sel" aria-label="Jurisdiction scope">
            <option value="ALL">Global scope</option>
            ${allCountries.map((c) => `<option value="${escapeHtml(c.iso2)}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select id="monRuleCat" class="sources-sel" aria-label="Category">
            <option value="all">All supported hazard classes</option>
            <option value="seismic">Seismic (USGS / EMSC)</option>
            <option value="disaster">Official disasters (GDACS / EONET)</option>
            <option value="wildfire">Thermal anomalies (FIRMS)</option>
          </select>
          <input type="number" id="monRuleMinSev" class="sources-sel" value="40" min="0" max="100" style="width:82px;" title="Minimum severity (0-100)" />
          <button type="submit" class="util-btn">Add Watch</button>
        </form>

        <div class="env-table-box" style="margin-bottom:16px;">
          <table class="sources-table">
            <thead>
              <tr>
                <th>Watch Rule</th>
                <th>Scope</th>
                <th>Threshold</th>
                <th>Matches</th>
                <th>Control</th>
              </tr>
            </thead>
            <tbody>
              ${this.rules
                .map((r) => {
                  const hits = summary.perRule.get(r.id) || [];
                  return `
                    <tr>
                      <td>
                        <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(r.name)}</div>
                        <div style="font-size:11px;color:var(--text-muted);">Category: ${escapeHtml(r.category)}</div>
                      </td>
                      <td class="mono-meta">${escapeHtml(r.countryIso2 || 'ALL')}</td>
                      <td class="mono-meta tabular">Severity &ge; ${r.minSeverity}</td>
                      <td class="tabular">${r.paused ? 'Paused' : `${hits.length} matched`}</td>
                      <td>
                        <div style="display:flex;gap:6px;">
                          <button type="button" class="util-btn" data-mon-toggle="${escapeHtml(r.id)}">${r.paused ? 'Resume' : 'Mute'}</button>
                          <button type="button" class="util-btn" data-mon-del="${escapeHtml(r.id)}">Remove</button>
                        </div>
                      </td>
                    </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="flat-label">Triggered Alerts (${summary.deduplicatedMatches.length})</div>
        ${
          summary.deduplicatedMatches.length
            ? summary.deduplicatedMatches
                .slice(0, 20)
                .map(
                  (m, idx) => `
                    <div class="ev-card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                      <div>
                        <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(m.title)}</div>
                        <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
                          Reason: ${escapeHtml(m.detail)} &middot; ${escapeHtml(m.observedAt.replace('T', ' ').slice(0, 16))} UTC
                        </div>
                      </div>
                      ${m.event ? `<button type="button" class="util-btn" data-mon-jump="${idx}">Inspect on Globe</button>` : ''}
                    </div>`,
                )
                .join('')
            : `<div class="cmd-empty">No loaded records currently exceed active watch thresholds.</div>`
        }
      </div>
    `;

    container.querySelector('#monitorCreateForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = container.querySelector<HTMLInputElement>('#monRuleLabel')?.value.trim() || 'Region Watch';
      const countryIso2 = container.querySelector<HTMLSelectElement>('#monRuleIso')?.value || 'ALL';
      const category = (container.querySelector<HTMLSelectElement>('#monRuleCat')?.value || 'all') as WatchRule['category'];
      const minSeverity = Number(container.querySelector<HTMLInputElement>('#monRuleMinSev')?.value || 40);
      this.rules.unshift({
        id: `watch-${Date.now()}`,
        name,
        countryIso2,
        category,
        minSeverity: Number.isFinite(minSeverity) ? minSeverity : 40,
        keyword: '',
        cadence: '15m',
        paused: false,
        createdAt: new Date().toISOString(),
        lastEvaluatedAt: null,
      });
      this.persist();
      this.renderInto(container, metaRecord, events, onInspectEvent);
    });

    container.querySelectorAll<HTMLElement>('[data-mon-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-mon-toggle');
        this.rules = this.rules.map((r) => (r.id === id ? { ...r, paused: !r.paused } : r));
        this.persist();
        this.renderInto(container, metaRecord, events, onInspectEvent);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-mon-del');
        this.rules = this.rules.filter((r) => r.id !== id);
        this.persist();
        this.renderInto(container, metaRecord, events, onInspectEvent);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-mon-jump'));
        const ev = summary.deduplicatedMatches[idx]?.event;
        if (ev) onInspectEvent(ev);
      });
    });
  }
}
