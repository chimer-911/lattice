import { summarizeActiveWatches } from './MonitorView';
import { escapeHtml } from './HomeView';
import type { AppState } from '../state/store';
import type { SavedInvestigation } from '../types/domain';

export function evaluateThresholds(state: AppState): Array<{ title: string; detail: string; severity: 'vermilion' | 'ochre' }> {
  const alerts: Array<{ title: string; detail: string; severity: 'vermilion' | 'ochre' }> = [];
  const watchSummary = summarizeActiveWatches(state.watchRules, state.events, state.kevs);
  for (const m of watchSummary.deduplicatedMatches.slice(0, 4)) {
    alerts.push({
      title: `Watch match: ${m.title}`,
      detail: m.detail,
      severity: m.severity >= 75 ? 'vermilion' : 'ochre',
    });
  }
  for (const ev of state.events) {
    if (alerts.length >= 6) break;
    if (ev.category === 'seismic' && ev.severity >= 75) {
      alerts.push({ title: ev.title, detail: `Severity ${ev.severity} · ${ev.sourceIds.join('+')}`, severity: 'vermilion' });
    } else if (ev.category === 'disaster' && ev.severity >= 85) {
      alerts.push({ title: ev.title, detail: `UN GDACS Critical Advisory`, severity: 'vermilion' });
    } else if (ev.category === 'spacewx' && ev.severity >= 55) {
      alerts.push({ title: ev.title, detail: `Elevated Geomagnetic Kp Activity`, severity: 'ochre' });
    }
  }
  return alerts.slice(0, 6);
}

export function renderInvestigationsHtml(state: AppState): string {
  const alerts = evaluateThresholds(state);
  const invs: SavedInvestigation[] = state.savedInvestigations;

  return `
    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
        <span class="section-label">Active Watch Matches &amp; High-Severity Alerts</span>
        <button class="top-btn primary" id="btnSaveCurrentInv">+ Save current snapshot</button>
      </div>
      <div class="hair-list">
        ${
          alerts.length
            ? alerts
                .map(
                  (a) =>
                    `<div class="hair-row"><div><div class="hr-title">${escapeHtml(a.title)}</div><div class="hr-sub">${escapeHtml(a.detail)}</div></div><span class="tag ${a.severity}">${a.severity === 'vermilion' ? 'High' : 'Elevated'}</span></div>`,
                )
                .join('')
            : '<div class="gap-callout">No active watch rule matches or critical seismic/hazard alerts right now.</div>'
        }
      </div>
    </div>

    <div>
      <div class="section-label">Saved Briefs &amp; Workspaces (Browser IndexedDB)</div>
      <div class="hair-list">
        ${
          invs.length
            ? invs
                .map(
                  (inv) => `
            <div class="hair-row">
              <div style="flex:1;">
                <div class="hr-title">${escapeHtml(inv.title)}</div>
                <div class="hr-sub">${escapeHtml(inv.activeLens)} &middot; ${inv.camera.lat.toFixed(2)}&deg;, ${inv.camera.lon.toFixed(2)}&deg; &middot; Updated ${escapeHtml(inv.updatedAt.slice(0, 16))}Z</div>
                ${inv.notes ? `<div class="hr-sub">${escapeHtml(inv.notes.slice(0, 120))}</div>` : ''}
              </div>
              <div style="display:flex;gap:6px;">
                <button class="top-btn" data-restore-inv="${escapeHtml(inv.id)}">Restore</button>
                <button class="top-btn" data-delete-inv="${escapeHtml(inv.id)}">Delete</button>
              </div>
            </div>`,
                )
                .join('')
            : '<div class="gap-callout">No saved investigation snapshots yet. Click "+ Save current snapshot" to persist view state, evidence, and notes.</div>'
        }
      </div>
    </div>
  `;
}
