import { formatLocalAndUtc, getEpistemicBadge } from '../core/model';
import { escapeHtml } from './HomeView';
import { mountCountrySelector } from './CountrySelector';
import type { AppState } from '../state/store';
import type { CanonicalEvent, WatchCadence, WatchRule, WatchRuleMatch } from '../types/domain';

export interface MonitorViewCallbacks {
  onSelectEvent: (ev: CanonicalEvent) => void;
  onSaveWatchRules: (rules: WatchRule[]) => Promise<void>;
  onRefreshFeedsNow?: () => Promise<void>;
  onNavigate?: (hash: string) => void;
}

export interface KevWatchInput {
  cveID?: string;
  vendorProject?: string;
  vulnerabilityName?: string;
}

export function evaluateWatchRule(
  rule: WatchRule,
  events: CanonicalEvent[],
  kevs: KevWatchInput[] = [],
): WatchRuleMatch[] {
  if (rule.paused) return [];

  const isoFilter = (rule.countryIso2 || 'ALL').toUpperCase();
  const kw = (rule.keyword || '').trim().toLowerCase();
  const catFilter = rule.category || 'all';
  const minSev = Number(rule.minSeverity || 0);

  const seenIds = new Set<string>();
  const matches: WatchRuleMatch[] = [];

  for (const ev of events) {
    if (seenIds.has(ev.id)) continue;
    if (isoFilter !== 'ALL' && (ev.countryIso2 || '').toUpperCase() !== isoFilter) continue;
    if (catFilter !== 'all' && ev.category !== catFilter) continue;
    if (ev.severity < minSev) continue;
    if (kw) {
      const hay = `${ev.title} ${ev.regionLabel} ${ev.countryIso2 || ''} ${ev.sourceIds.join(' ')}`.toLowerCase();
      if (!hay.includes(kw)) continue;
    }
    seenIds.add(ev.id);
    matches.push({
      id: ev.id,
      ruleId: rule.id,
      title: ev.title,
      detail: `${ev.regionLabel} · Severity ${ev.severity} · ${ev.sourceIds.join('+')}`,
      observedAt: ev.lastUpdatedAt,
      epistemicKind: ev.epistemicKind,
      severity: ev.severity,
      event: ev,
    });
  }

  // Match CISA KEV advisories when watching 'all' or 'cyber' without a restrictive country code
  if ((catFilter === 'all' || catFilter === 'cyber') && isoFilter === 'ALL') {
    for (const kev of kevs.slice(0, 30)) {
      const id = `kev-${kev.cveID || kev.vulnerabilityName || ''}`;
      if (!id || seenIds.has(id)) continue;
      const title = `${kev.cveID || 'KEV'}: ${kev.vendorProject || ''} ${kev.vulnerabilityName || ''}`.trim();
      if (kw && !title.toLowerCase().includes(kw)) continue;
      seenIds.add(id);
      matches.push({
        id,
        ruleId: rule.id,
        title,
        detail: `CISA Known Exploited Vulnerability advisory`,
        observedAt: new Date().toISOString(),
        epistemicKind: 'official_report',
        severity: 70,
      });
    }
  }

  return matches.sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
}

export function shouldAutoEvaluateWatchRules(rules: WatchRule[], autoSyncPaused: boolean): boolean {
  if (autoSyncPaused) return false;
  return rules.some((r) => !r.paused && r.cadence !== 'manual');
}

export function summarizeActiveWatches(
  rules: WatchRule[],
  events: CanonicalEvent[],
  kevs: KevWatchInput[] = [],
): {
  perRule: Map<string, WatchRuleMatch[]>;
  deduplicatedMatches: WatchRuleMatch[];
  activeCount: number;
  pausedCount: number;
} {
  const perRule = new Map<string, WatchRuleMatch[]>();
  const dedup = new Map<string, WatchRuleMatch>();
  let activeCount = 0;
  let pausedCount = 0;

  for (const rule of rules) {
    if (rule.paused) {
      pausedCount++;
      perRule.set(rule.id, []);
      continue;
    }
    activeCount++;
    const hits = evaluateWatchRule(rule, events, kevs);
    perRule.set(rule.id, hits);
    for (const m of hits) {
      if (!dedup.has(m.id)) dedup.set(m.id, m);
    }
  }

  const deduplicatedMatches = [...dedup.values()].sort(
    (a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt),
  );
  return { perRule, deduplicatedMatches, activeCount, pausedCount };
}

export class MonitorView {
  private callbacks: MonitorViewCallbacks;
  private draftIso2 = 'ALL';
  private draftName = '';
  private draftCategory: WatchRule['category'] = 'all';
  private draftMinSeverity = 0;
  private draftCadence: WatchCadence = 'manual';
  private draftKeyword = '';
  private recentlyDeleted: { rule: WatchRule; index: number } | null = null;
  private statusNotice = '';

  constructor(callbacks: MonitorViewCallbacks) {
    this.callbacks = callbacks;
  }

  render(container: HTMLElement, state: AppState): void {
    const summary = summarizeActiveWatches(state.watchRules, state.events, state.kevs);
    const hasPolling = shouldAutoEvaluateWatchRules(state.watchRules, state.autoSyncPaused);

    container.innerHTML = `
      <div class="section-card" id="watchMonitorRoot">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
          <div>
            <h1 style="font-size:1.35rem;margin-bottom:4px;">Topic &amp; Place Watch Monitor</h1>
            <p class="hr-sub">
              Create quiet rules for places, hazard severity thresholds, or topics stored locally in your browser IndexedDB.
              ${hasPolling ? 'Scheduled active rules sync calmly without popups.' : 'Paused or manual rules perform zero background polling.'}
            </p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <span class="tag">${summary.activeCount} active · ${summary.pausedCount} paused</span>
            <button type="button" class="pill-btn" id="btnWatchCheckAll">Check active rules now</button>
          </div>
        </div>

        ${
          this.statusNotice
            ? `<div class="gap-callout" id="watchStatusNotice" style="margin-top:10px;">${escapeHtml(this.statusNotice)}</div>`
            : ''
        }

        ${
          this.recentlyDeleted
            ? `<div class="gap-callout" id="watchUndoBar" style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <span>Deleted watch rule <strong>${escapeHtml(this.recentlyDeleted.rule.name)}</strong>.</span>
                <button type="button" class="pill-btn active" id="btnUndoDeleteWatch">Undo delete</button>
              </div>`
            : ''
        }

        <form id="watchCreateForm" style="margin-top:14px;padding:12px;border-radius:10px;border:1px solid var(--hairline-soft);background:var(--surface-alt);display:grid;gap:10px;">
          <div style="font-weight:600;font-size:14px;">Create new watch rule</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;align-items:end;">
            <div>
              <label for="watchNameInp" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Rule label</label>
              <input id="watchNameInp" class="ui-inp" type="text" value="${escapeHtml(this.draftName)}" placeholder="e.g. Ring of Fire M5.5+, North Sea storms" style="width:100%;min-height:40px;" />
            </div>
            <div>
              <label class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Country or region scope</label>
              <div id="watchCountryMount"></div>
            </div>
            <div>
              <label for="watchCategorySel" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Topic</label>
              <select id="watchCategorySel" class="ui-inp" style="width:100%;min-height:40px;">
                <option value="all" ${this.draftCategory === 'all' ? 'selected' : ''}>All events &amp; advisories</option>
                <option value="seismic" ${this.draftCategory === 'seismic' ? 'selected' : ''}>Earthquakes</option>
                <option value="disaster" ${this.draftCategory === 'disaster' ? 'selected' : ''}>Disasters (GDACS / EONET)</option>
                <option value="wildfire" ${this.draftCategory === 'wildfire' ? 'selected' : ''}>Wildfires</option>
                <option value="cyber" ${this.draftCategory === 'cyber' ? 'selected' : ''}>Cyber advisories (KEV)</option>
                <option value="spacewx" ${this.draftCategory === 'spacewx' ? 'selected' : ''}>Space weather</option>
              </select>
            </div>
            <div>
              <label for="watchSeveritySel" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Minimum severity</label>
              <select id="watchSeveritySel" class="ui-inp" style="width:100%;min-height:40px;">
                <option value="0" ${this.draftMinSeverity === 0 ? 'selected' : ''}>Any matching update</option>
                <option value="55" ${this.draftMinSeverity === 55 ? 'selected' : ''}>Elevated (&ge; 55)</option>
                <option value="75" ${this.draftMinSeverity === 75 ? 'selected' : ''}>Critical (&ge; 75)</option>
              </select>
            </div>
            <div>
              <label for="watchCadenceSel" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Check schedule</label>
              <select id="watchCadenceSel" class="ui-inp" style="width:100%;min-height:40px;">
                <option value="manual" ${this.draftCadence === 'manual' ? 'selected' : ''}>Manual check only</option>
                <option value="15m" ${this.draftCadence === '15m' ? 'selected' : ''}>Every 15 minutes</option>
                <option value="hourly" ${this.draftCadence === 'hourly' ? 'selected' : ''}>Hourly summary</option>
              </select>
            </div>
            <div>
              <label for="watchKeywordInp" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Keyword (optional)</label>
              <input id="watchKeywordInp" class="ui-inp" type="text" value="${escapeHtml(this.draftKeyword)}" placeholder="e.g. tsunami, port, volcano, openssl" style="width:100%;min-height:40px;" />
            </div>
          </div>
          <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">
            <button type="submit" class="pill-btn active" id="btnAddWatchRule">+ Add watch rule</button>
          </div>
        </form>

        <div id="watchRulesList" style="margin-top:14px;display:grid;gap:10px;">
          ${
            state.watchRules.length
              ? state.watchRules.map((rule) => this.renderRuleCard(rule, summary.perRule.get(rule.id) || [], state)).join('')
              : '<div class="gap-callout">No watch rules saved yet. Create one above to monitor a specific country, hazard threshold, or topic quietly.</div>'
          }
        </div>

        <div style="margin-top:16px;border-top:1px solid var(--hairline);padding-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <h2 style="font-size:1.05rem;">Deduplicated Active Rule Matches (${summary.deduplicatedMatches.length})</h2>
            <span class="hr-sub">${state.events.length ? `Evaluated against ${state.events.length} active feed updates` : 'Upstream feeds still syncing...'}</span>
          </div>
          <div id="watchMatchesFeed" class="hair-list">
            ${
              summary.deduplicatedMatches.length
                ? summary.deduplicatedMatches.slice(0, 15).map((m) => this.renderMatchRow(m)).join('')
                : '<div class="gap-callout">No active unpaused watch rules currently match incoming updates.</div>'
            }
          </div>
        </div>
      </div>
    `;

    const csMount = container.querySelector('#watchCountryMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: this.draftIso2 === 'ALL' ? null : this.draftIso2,
        allowGlobal: true,
        globalLabel: 'Worldwide (all regions)',
        onSelect: (c) => {
          this.draftIso2 = c ? c.iso2 : 'ALL';
        },
      });
    }

    this.bindEvents(container, state, summary.deduplicatedMatches);
  }

  private renderRuleCard(rule: WatchRule, matches: WatchRuleMatch[], state: AppState): string {
    const scopeLabel =
      rule.countryIso2 === 'ALL'
        ? 'Worldwide'
        : state.countriesMeta[rule.countryIso2]?.name
          ? `${state.countriesMeta[rule.countryIso2].name} (${rule.countryIso2})`
          : rule.countryIso2;
    const statusCls = rule.paused ? 'muted' : matches.length > 0 ? 'ochre' : 'sage';
    const statusLabel = rule.paused ? 'Paused (no polling)' : matches.length > 0 ? `${matches.length} matching` : 'Watching';
    const evalTs = rule.lastEvaluatedAt ? formatLocalAndUtc(rule.lastEvaluatedAt).relativeAge : 'not yet checked';

    return `
      <div class="kv-box" data-rule-id="${escapeHtml(rule.id)}" style="display:grid;gap:8px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
          <div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
              <span class="tag ${statusCls}">${escapeHtml(statusLabel)}</span>
              <span class="tag">${escapeHtml(scopeLabel)}</span>
              <span class="tag muted">${escapeHtml(rule.category)} &middot; sev &ge; ${rule.minSeverity}</span>
              ${rule.keyword ? `<span class="tag muted">keyword: "${escapeHtml(rule.keyword)}"</span>` : ''}
            </div>
            <div style="font-weight:600;font-size:14px;">${escapeHtml(rule.name)}</div>
            <div class="hr-sub" style="font-size:12px;">Schedule: ${escapeHtml(rule.cadence)} &middot; Last checked: ${escapeHtml(evalTs)}</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <select class="ui-inp" data-rule-cadence="${escapeHtml(rule.id)}" aria-label="Rule schedule" style="min-height:40px;font-size:12.5px;">
              <option value="manual" ${rule.cadence === 'manual' ? 'selected' : ''}>Manual</option>
              <option value="15m" ${rule.cadence === '15m' ? 'selected' : ''}>15 min</option>
              <option value="hourly" ${rule.cadence === 'hourly' ? 'selected' : ''}>Hourly</option>
            </select>
            <button type="button" class="pill-btn" data-toggle-pause="${escapeHtml(rule.id)}">${rule.paused ? 'Resume' : 'Pause'}</button>
            <button type="button" class="pill-btn" data-check-rule="${escapeHtml(rule.id)}" ${rule.paused ? 'disabled' : ''}>Check now</button>
            <button type="button" class="pill-btn" data-delete-rule="${escapeHtml(rule.id)}">Delete</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderMatchRow(m: WatchRuleMatch): string {
    const badge = getEpistemicBadge(m.epistemicKind);
    const ts = formatLocalAndUtc(m.observedAt);
    return `
      <div class="hair-row" style="align-items:center;">
        <div style="flex:1;min-width:0;">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:3px;">
            <span class="tag ${badge.tone || ''}">${escapeHtml(badge.label)}</span>
            <span class="hr-sub" style="font-size:11.5px;">${escapeHtml(ts.relativeAge)} &middot; ${escapeHtml(ts.utc)}</span>
          </div>
          <div class="hr-title">${escapeHtml(m.title)}</div>
          <div class="hr-sub">${escapeHtml(m.detail)}</div>
        </div>
        ${
          m.event
            ? `<button type="button" class="pill-btn" data-watch-open-event="${escapeHtml(m.event.id)}">Open event</button>`
            : ''
        }
      </div>
    `;
  }

  private bindEvents(container: HTMLElement, state: AppState, matches: WatchRuleMatch[]): void {
    container.querySelector('#watchNameInp')?.addEventListener('input', (e) => {
      this.draftName = (e.target as HTMLInputElement).value;
    });
    container.querySelector('#watchCategorySel')?.addEventListener('change', (e) => {
      this.draftCategory = (e.target as HTMLSelectElement).value as WatchRule['category'];
    });
    container.querySelector('#watchSeveritySel')?.addEventListener('change', (e) => {
      this.draftMinSeverity = Number((e.target as HTMLSelectElement).value || 0);
    });
    container.querySelector('#watchCadenceSel')?.addEventListener('change', (e) => {
      this.draftCadence = (e.target as HTMLSelectElement).value as WatchCadence;
    });
    container.querySelector('#watchKeywordInp')?.addEventListener('input', (e) => {
      this.draftKeyword = (e.target as HTMLInputElement).value;
    });

    container.querySelector('#watchCreateForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const scopeName =
        this.draftIso2 === 'ALL'
          ? 'Global'
          : state.countriesMeta[this.draftIso2]?.name || this.draftIso2;
      const autoLabel =
        this.draftName.trim() ||
        `${scopeName} · ${this.draftCategory === 'all' ? 'All updates' : this.draftCategory}${this.draftKeyword.trim() ? ` (${this.draftKeyword.trim()})` : ''}`;

      const newRule: WatchRule = {
        id: `watch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: autoLabel,
        countryIso2: this.draftIso2,
        keyword: this.draftKeyword.trim(),
        category: this.draftCategory,
        minSeverity: this.draftMinSeverity,
        cadence: this.draftCadence,
        paused: false,
        createdAt: new Date().toISOString(),
        lastEvaluatedAt: new Date().toISOString(),
      };

      state.watchRules = [newRule, ...state.watchRules];
      this.draftName = '';
      this.draftKeyword = '';
      this.statusNotice = `Watch rule "${newRule.name}" saved locally.`;
      await this.callbacks.onSaveWatchRules(state.watchRules);
      this.render(container, state);
    });

    container.querySelector('#btnWatchCheckAll')?.addEventListener('click', async () => {
      const now = new Date().toISOString();
      let updated = false;
      for (const r of state.watchRules) {
        if (!r.paused) {
          r.lastEvaluatedAt = now;
          updated = true;
        }
      }
      if (this.callbacks.onRefreshFeedsNow && shouldAutoEvaluateWatchRules(state.watchRules, false)) {
        await this.callbacks.onRefreshFeedsNow();
      }
      if (updated) await this.callbacks.onSaveWatchRules(state.watchRules);
      this.statusNotice = updated
        ? `Evaluated active watch rules at ${formatLocalAndUtc(now).utc}.`
        : 'All rules are paused or none created yet.';
      this.render(container, state);
    });

    container.querySelectorAll<HTMLSelectElement>('[data-rule-cadence]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const id = sel.dataset.ruleCadence;
        const rule = state.watchRules.find((r) => r.id === id);
        if (!rule) return;
        rule.cadence = sel.value as WatchCadence;
        await this.callbacks.onSaveWatchRules(state.watchRules);
        this.render(container, state);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-toggle-pause]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.togglePause;
        const rule = state.watchRules.find((r) => r.id === id);
        if (!rule) return;
        rule.paused = !rule.paused;
        this.statusNotice = rule.paused
          ? `Paused "${rule.name}". Zero background checks will run while paused.`
          : `Resumed "${rule.name}".`;
        await this.callbacks.onSaveWatchRules(state.watchRules);
        this.render(container, state);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-check-rule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.checkRule;
        const rule = state.watchRules.find((r) => r.id === id);
        if (!rule || rule.paused) return;
        rule.lastEvaluatedAt = new Date().toISOString();
        const hits = evaluateWatchRule(rule, state.events, state.kevs);
        this.statusNotice = `Checked "${rule.name}": ${hits.length} matching update(s) in current buffer.`;
        await this.callbacks.onSaveWatchRules(state.watchRules);
        this.render(container, state);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-delete-rule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.deleteRule;
        const idx = state.watchRules.findIndex((r) => r.id === id);
        if (idx === -1) return;
        const [removed] = state.watchRules.splice(idx, 1);
        this.recentlyDeleted = { rule: removed, index: idx };
        this.statusNotice = '';
        await this.callbacks.onSaveWatchRules(state.watchRules);
        this.render(container, state);
      });
    });

    container.querySelector('#btnUndoDeleteWatch')?.addEventListener('click', async () => {
      if (!this.recentlyDeleted) return;
      const { rule, index } = this.recentlyDeleted;
      state.watchRules.splice(Math.min(index, state.watchRules.length), 0, rule);
      this.recentlyDeleted = null;
      this.statusNotice = `Restored watch rule "${rule.name}".`;
      await this.callbacks.onSaveWatchRules(state.watchRules);
      this.render(container, state);
    });

    container.querySelectorAll<HTMLElement>('[data-watch-open-event]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.watchOpenEvent;
        const hit = matches.find((m) => m.event?.id === id)?.event;
        if (hit) this.callbacks.onSelectEvent(hit);
      });
    });
  }
}
