import { sourceRegistry } from '../registry/sources';
import { formatCacheAge } from '../data/cache';
import { formatLocalAndUtc, sanitizeExternalUrl } from '../core/model';
import { escapeHtml } from './HomeView';

export function renderSourceRegistryHtml(
  caps: {
    postgresConfigured: boolean;
    persistenceMode?: string;
    persistenceNote?: string;
    aiProviders: { groqEnv: boolean; openrouterEnv: boolean };
  },
  cacheStats?: { memoryEntries: number; persistedEntries: number },
): string {
  const rows = sourceRegistry.getAll();
  const counts = sourceRegistry.getSummaryCounts();

  return `
    <div class="metric-pair" style="grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));">
      <div><div class="mp-lbl">Catalog sources</div><div class="mp-val">${counts.total}</div><div class="mp-sub">Public keyless standards</div></div>
      <div><div class="mp-lbl">Working now</div><div class="mp-val" style="color:var(--sage);">${counts.ok}</div><div class="mp-sub">Verified fresh responses</div></div>
      <div><div class="mp-lbl">Stale or offline</div><div class="mp-val" style="color:${counts.unavailable > 0 ? 'var(--vermilion)' : 'var(--ochre)'};">${counts.stale + counts.unavailable}</div><div class="mp-sub">${counts.stale} cached · ${counts.unavailable} unavailable</div></div>
      <div>
        <div class="mp-lbl">Storage &amp; cache</div>
        <div class="mp-val" style="font-size:14px;">Browser IndexedDB</div>
        <div class="mp-sub">${cacheStats ? `${cacheStats.persistedEntries} cached items · stateless proxy` : 'Stateless API proxy (no remote DB)'}</div>
      </div>
    </div>

    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;margin-bottom:10px;border:1px solid var(--hairline);border-radius:8px;background:var(--surface-alt);">
      <div class="hr-sub" style="margin:0;">
        ${caps.persistenceNote || 'Telemetry responses cache temporarily in your browser IndexedDB so stale snapshots stay readable if an upstream provider times out. Saved briefs remain stored even if you clear the feed cache.'}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="top-btn" id="btnRetryAllSources">Retry sources</button>
        <button type="button" class="top-btn" id="btnClearLocalCache">Clear feed cache</button>
      </div>
    </div>

    <div class="hair-list">
      ${rows
        .map(({ def, health }) => {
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
                ? `Stale · ${formatCacheAge(health.lastUpdatedAt ? Date.parse(health.lastUpdatedAt) : null)}`
                : health.status === 'unavailable'
                  ? 'Unavailable'
                  : 'On demand';
          const tsFmt = health.lastUpdatedAt ? formatLocalAndUtc(health.lastUpdatedAt) : null;
          return `
            <div class="hair-row">
              <div style="flex:1;min-width:0;">
                <div class="hr-title">${def.name} <span style="font-size:12px;color:var(--muted);font-weight:400;">· ${def.owner}</span></div>
                <div class="hr-sub">
                  Coverage: <strong>${def.coverage === 'global' ? 'Global' : 'Regional'}</strong> (${def.coverageNote}) · Cadence: ${def.frequency} · Freshness: ${def.freshness}
                </div>
                <div class="hr-sub" style="color:var(--muted);">
                  License: ${escapeHtml(def.license)} · Auth: ${def.authRequired ? 'Required' : 'None (Open)'} · Limit: ${escapeHtml(def.rateLimit)}${(() => { const safeDefUrl = sanitizeExternalUrl(def.url); return safeDefUrl ? ` · <a href="${escapeHtml(safeDefUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">Terms &amp; source &nearr;</a>` : ''; })()}
                </div>
                <div class="hr-sub" style="color:var(--ochre);">Limitation: ${def.limitations}</div>
                ${health.reason ? `<div class="hr-sub" style="color:${health.status === 'stale' ? 'var(--ochre)' : 'var(--vermilion)'};">Status detail: ${health.reason}</div>` : ''}
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <span class="tag ${stClass}">${statusLabel}</span>
                <div style="font-size:11px;color:var(--muted);margin-top:4px;">
                  ${tsFmt?.valid ? tsFmt.utc : 'Not yet requested'}
                  ${health.latencyMs != null ? ` · ${health.latencyMs}ms` : ''}
                  ${health.recordCount != null ? ` · ${health.recordCount} rec` : ''}
                </div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}
