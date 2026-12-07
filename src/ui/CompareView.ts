import type { AppState } from '../state/store';
import type { CountryMeta } from '../types/domain';
import {
  buildComparativeMatrix,
  type ComparativeMetricRow,
  type CountryAnalyticalBundle,
} from '../core/analytics';
import { getEpistemicBadge } from '../core/model';
import { escapeHtml } from './HomeView';
import { mountCountrySelector } from './CountrySelector';
import { renderSvgLineChart } from './Charts';

function csvCell(v: string | number | null | undefined): string {
  const s = v == null ? '' : String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function serializeComparisonCsv(
  bundles: CountryAnalyticalBundle[],
  matrix: ComparativeMetricRow[],
): string {
  const headers = [
    'Indicator',
    'Source',
    'Methodology',
    ...bundles.flatMap((b) => [`${b.meta.name} (${b.meta.iso2})`, `${b.meta.iso2} Period`]),
  ];
  const rows = [headers.map(csvCell).join(',')];
  for (const row of matrix) {
    const line: Array<string | number | null> = [row.label, row.source, row.methodologyNote];
    for (const val of row.values) {
      line.push(val.formatted, val.period);
    }
    rows.push(line.map(csvCell).join(','));
  }
  return rows.join('\n');
}

export function serializeComparisonJson(
  state: AppState,
  bundles: CountryAnalyticalBundle[],
  matrix: ComparativeMetricRow[],
): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      countries: bundles.map((b) => ({
        iso2: b.meta.iso2,
        name: b.meta.name,
        region: b.meta.region,
      })),
      indicators: matrix,
      benchmarks: {
        delayedNotice: 'Delayed EOD / Session price — not for execution',
        yahooQuotes: state.markets?.quotes || [],
        fredBrent: state.markets?.fredBrent || [],
        fredMacro: state.fredMacro,
        ecbUsdPerEur: state.ecbFx,
      },
    },
    null,
    2,
  );
}

function triggerFileDownload(filename: string, content: string, mime: string): void {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {}
}

export interface CompareViewCallbacks {
  onAddCountry: (meta: CountryMeta) => void;
  onRemoveCountry: (iso2: string) => void;
  onSelectPreset: (iso2s: string[]) => void;
  onSelectPortId: (portid: string) => Promise<void>;
  onFlyToPort: (lat: number, lon: number, portid: string, name: string) => void;
}

export class CompareView {
  private cb: CompareViewCallbacks;
  private exportNotice = '';

  constructor(cb: CompareViewCallbacks) {
    this.cb = cb;
  }

  render(
    container: HTMLElement,
    state: AppState,
    countryBundles: Map<string, CountryAnalyticalBundle>,
  ): void {
    const bundles = state.compareIso2s
      .map((iso) => countryBundles.get(iso))
      .filter((b): b is CountryAnalyticalBundle => Boolean(b));
    const missingCountries = state.compareIso2s.filter((iso) => !countryBundles.has(iso));

    const matrix = buildComparativeMatrix(bundles);
    const quotes = state.markets?.quotes || [];
    const norm = (arr: number[]) => (arr.length ? arr.map((v) => ((v - arr[0]) / Math.max(1e-6, arr[0])) * 100) : []);
    const brent = quotes.find((q) => q.sym === 'BZ=F');
    const gold = quotes.find((q) => q.sym === 'GC=F');
    const spx = quotes.find((q) => q.sym === '^GSPC');

    const selectedCp = state.chokepoints.find((c) => c.portid === state.selectedPortId) || state.chokepoints[0];
    const latestCp = state.chokepointSeries[state.chokepointSeries.length - 1];
    const delayedBadge = getEpistemicBadge('delayed_aggregate');
    const yahooUnavailable = Boolean(state.markets?.degraded || state.markets?.rateLimited || quotes.length === 0);

    container.innerHTML = `
      <div class="compare-page">
        <div class="page-head">
          <div>
            <span class="studio-kicker">Cross-country comparison · Macro, power grid &amp; trade baselines</span>
            <h1 class="page-h1">Compare Countries, Markets &amp; Trade (${state.compareIso2s.length} selected)</h1>
            <p class="sources-subtitle">
              Compare 2 to 6 countries across aligned World Bank indicators, UN Comtrade flows, WRI power mix, and central bank series.
            </p>
          </div>
          <div class="sources-btn-group">
            <button type="button" id="btnExportCompareCsv" class="top-btn">Export CSV</button>
            <button type="button" id="btnExportCompareJson" class="top-btn">Export JSON</button>
          </div>
        </div>

        ${this.exportNotice ? `<div class="sources-copy-toast" role="status">${escapeHtml(this.exportNotice)}</div>` : ''}

        <section class="compare-selector-card" aria-label="Choose countries to compare">
          <div class="compare-chips-row" id="econChips">
            ${state.compareIso2s
              .map((iso) => {
                const name = state.countriesMeta[iso]?.name || iso;
                return `
                  <span class="cmp-chip">
                    <span>${escapeHtml(name)} (<span class="code-id">${escapeHtml(iso)}</span>)</span>
                    ${
                      state.compareIso2s.length > 1
                        ? `<button type="button" class="cmp-rm-btn" data-rm-iso="${escapeHtml(iso)}" aria-label="Remove ${escapeHtml(name)}">&times;</button>`
                        : ''
                    }
                  </span>
                `;
              })
              .join('')}
          </div>

          <div class="compare-controls-row">
            <div class="compare-country-picker" id="compareCountryAddMount"></div>
            <div class="filter-chip-row" aria-label="Comparison presets">
              <span class="filter-grp-lbl">Presets:</span>
              <button type="button" class="chip" data-cmp-preset="IN,DE,BR,NG,CH">Cross-region 5 (IN, DE, BR, NG, CH)</button>
              <button type="button" class="chip" data-cmp-preset="US,DE,JP">US, Germany &amp; Japan</button>
              <button type="button" class="chip" data-cmp-preset="NO,CL,KR">Norway, Chile &amp; South Korea</button>
            </div>
          </div>
        </section>

        <section class="place-card" aria-label="Multi-country comparison indicators">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">World Bank v2, UN Comtrade, WRI Power Grid &amp; RIPE NCC</span>
              <h2 class="place-card-title">National indicators side by side</h2>
            </div>
            <span class="tag ${getEpistemicBadge('historical_data').tone}">${escapeHtml(getEpistemicBadge('historical_data').label)}</span>
          </div>

          ${
            missingCountries.length
              ? `<div class="gap-callout">Loading data for ${escapeHtml(missingCountries.join(', '))}...</div>`
              : ''
          }

          ${
            bundles.length
              ? `
                <div class="cmp-desktop-table-wrap">
                  <table class="cmp-table">
                    <thead>
                      <tr>
                        <th>Indicator &amp; source methodology</th>
                        ${bundles.map((b) => `<th>${escapeHtml(b.meta.name)} (<span class="code-id">${escapeHtml(b.meta.iso2)}</span>)</th>`).join('')}
                      </tr>
                    </thead>
                    <tbody>
                      ${matrix
                        .map(
                          (row) => `
                        <tr>
                          <td>
                            <div class="cmp-row-lbl">${escapeHtml(row.label)}</div>
                            <div class="cmp-row-meta">${escapeHtml(row.source)} · ${escapeHtml(row.methodologyNote)}</div>
                          </td>
                          ${row.values
                            .map(
                              (v) => `
                            <td>
                              <div class="cmp-cell-val ${v.formatted.startsWith('Unavailable') ? 'is-unavail' : ''}">${escapeHtml(v.formatted)}</div>
                              <div class="cmp-cell-period">${escapeHtml(v.period)}</div>
                            </td>`,
                            )
                            .join('')}
                        </tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>

                <div class="cmp-mobile-cards">
                  ${bundles
                    .map((b, bIdx) => {
                      return `
                        <article class="cmp-country-card">
                          <div class="cmp-card-head">
                            <h3 class="cmp-card-title">${escapeHtml(b.meta.name)}</h3>
                            <span class="tag muted"><span class="code-id">${escapeHtml(b.meta.iso2)}</span></span>
                          </div>
                          <div class="hair-list">
                            ${matrix
                              .map((row) => {
                                const val = row.values[bIdx];
                                return `
                                  <div class="hair-row">
                                    <div style="min-width:0;flex:1;">
                                      <div class="hr-title">${escapeHtml(row.label)}</div>
                                      <div class="hr-sub">${escapeHtml(row.source)} (${escapeHtml(val.period)})</div>
                                    </div>
                                    <div class="cmp-mobile-val ${val.formatted.startsWith('Unavailable') ? 'is-unavail' : ''}">${escapeHtml(val.formatted)}</div>
                                  </div>
                                `;
                              })
                              .join('')}
                          </div>
                        </article>
                      `;
                    })
                    .join('')}
                </div>
              `
              : `<div class="gap-callout">Fetching macro, power grid, and network indicators for chosen countries...</div>`
          }
        </section>

        <section class="place-card" aria-label="Commodities, market quotes and central bank benchmarks">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">Delayed EOD / Session price — not for execution</span>
              <h2 class="place-card-title">Commodities, exchange rates &amp; central bank series</h2>
            </div>
            <span class="tag ${delayedBadge.tone}">${escapeHtml(delayedBadge.label)}</span>
          </div>

          ${
            yahooUnavailable
              ? `<div class="degraded-banner">Yahoo Finance quote endpoint unavailable (${escapeHtml(
                  state.markets?.reason || 'rate-limited HTTP 429 or upstream timeout',
                )}). Central bank ECB exchange rates &amp; St. Louis FRED benchmarks remain available below.</div>`
              : ''
          }

          ${
            quotes.length
              ? `
                <div class="compare-quotes-grid">
                  ${quotes
                    .slice(0, 8)
                    .map(
                      (q) => `
                    <div class="cmp-quote-tile">
                      <div class="mp-lbl">${escapeHtml(q.label)} (${escapeHtml(q.unit)})</div>
                      <div class="mp-val">${q.price.toLocaleString()}</div>
                      <div class="mp-sub" style="color:${q.chgPct >= 0 ? 'var(--sage)' : 'var(--vermilion)'};">
                        ${q.chgPct >= 0 ? '+' : ''}${q.chgPct}% · 30d EOD
                      </div>
                    </div>`,
                    )
                    .join('')}
                </div>
                <div style="margin-top:8px;">
                  ${renderSvgLineChart({
                    series: [
                      ...(brent ? [{ label: 'Brent Crude % (delayed)', values: norm(brent.series), color: '#f5a524' }] : []),
                      ...(gold ? [{ label: 'Gold % (delayed)', values: norm(gold.series), color: '#7c9cf5' }] : []),
                      ...(spx ? [{ label: 'S&P 500 % (delayed)', values: norm(spx.series), color: '#34d399' }] : []),
                    ],
                    unit: '%',
                    height: 150,
                  })}
                </div>
              `
              : ''
          }

          <div class="compare-cb-grid">
            <div class="cmp-cb-box">
              <div class="section-label">European Central Bank (ECB SDMX) · USD per EUR</div>
              ${
                state.ecbFx.length >= 2
                  ? renderSvgLineChart({
                      series: [{ label: 'ECB USD/EUR', values: state.ecbFx.map((x) => x.usdPerEur), color: '#7c9cf5' }],
                      labels: state.ecbFx.map((x) => x.date),
                      height: 118,
                    })
                  : `<div class="gap-callout">Loading ECB official USD/EUR series...</div>`
              }
            </div>
            <div class="cmp-cb-box">
              <div class="section-label">St. Louis FRED · Brent Crude (DCOILBRENTEU) &amp; Macro</div>
              ${
                state.markets?.fredBrent?.length
                  ? renderSvgLineChart({
                      series: [{ label: 'FRED Brent Spot', values: state.markets.fredBrent.map((x) => x.val), color: '#a78bfa' }],
                      labels: state.markets.fredBrent.map((x) => x.date),
                      unit: 'USD',
                      height: 118,
                    })
                  : state.fredMacro.length && state.fredMacro[0].points.length >= 2
                    ? renderSvgLineChart({
                        series: [{ label: `FRED ${state.fredMacro[0].id}`, values: state.fredMacro[0].points.map((p) => p.val), color: '#a78bfa' }],
                        labels: state.fredMacro[0].points.map((p) => p.date),
                        height: 118,
                      })
                    : `<div class="gap-callout">Loading St. Louis FRED CSV macroeconomic series...</div>`
              }
            </div>
          </div>
        </section>

        <section class="place-card" aria-label="Global shipping bottlenecks">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">IMF PortWatch · Weekly Tuesday cadence (not live AIS)</span>
              <h2 class="place-card-title">${
                selectedCp ? `${escapeHtml(selectedCp.name)} maritime corridor` : 'Maritime trade corridor activity'
              }</h2>
            </div>
            <div class="compare-port-actions">
              <select id="econPortSel" class="ui-inp" aria-label="Select shipping corridor">
                ${state.chokepoints
                  .map(
                    (cp) =>
                      `<option value="${escapeHtml(cp.portid)}" ${cp.portid === state.selectedPortId ? 'selected' : ''}>${escapeHtml(cp.name)}${cp.country ? ` (${escapeHtml(cp.country)})` : ''}</option>`,
                  )
                  .join('')}
              </select>
              ${
                selectedCp
                  ? `<button type="button" id="econFlyPort" class="top-btn">Open Corridor Briefing</button>`
                  : ''
              }
            </div>
          </div>
          ${
            latestCp
              ? `<p class="place-subcopy">Latest recorded daily count (${escapeHtml(latestCp.date)}): ${latestCp.nTotal} total vessels (${latestCp.nTanker} tankers, ${latestCp.nCargo} cargo).</p>`
              : ''
          }
          ${
            state.chokepointSeries.length >= 2
              ? renderSvgLineChart({
                  series: [
                    { label: 'Total vessel calls/day', values: state.chokepointSeries.map((s) => s.nTotal), color: '#7c9cf5' },
                    { label: 'Tankers/day', values: state.chokepointSeries.map((s) => s.nTanker), color: '#f5a524' },
                    { label: 'Cargo/day', values: state.chokepointSeries.map((s) => s.nCargo), color: '#34d399' },
                  ],
                  labels: state.chokepointSeries.map((s) => s.date.slice(5)),
                  height: 145,
                })
              : '<div class="gap-callout">Loading IMF PortWatch daily transit series...</div>'
          }
        </section>
      </div>
    `;

    this.wire(container, state, countryBundles, bundles, matrix, selectedCp);
  }

  private wire(
    container: HTMLElement,
    state: AppState,
    countryBundles: Map<string, CountryAnalyticalBundle>,
    bundles: CountryAnalyticalBundle[],
    matrix: ComparativeMetricRow[],
    selectedCp: AppState['chokepoints'][number] | undefined,
  ): void {
    const pickerMount = container.querySelector('#compareCountryAddMount') as HTMLElement | null;
    if (pickerMount) {
      mountCountrySelector(pickerMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: null,
        allowGlobal: false,
        placeholder: '+ Add country to comparison (max 6)...',
        onSelect: (meta) => {
          if (meta) this.cb.onAddCountry(meta);
        },
      });
    }

    container.querySelectorAll<HTMLElement>('[data-rm-iso]').forEach((b) => {
      b.addEventListener('click', () => {
        this.cb.onRemoveCountry(b.dataset.rmIso || '');
      });
    });

    container.querySelectorAll<HTMLElement>('[data-cmp-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const list = (btn.dataset.cmpPreset || '').split(',').filter(Boolean);
        if (list.length) this.cb.onSelectPreset(list);
      });
    });

    container.querySelector('#btnExportCompareCsv')?.addEventListener('click', () => {
      const csv = serializeComparisonCsv(bundles, matrix);
      triggerFileDownload('reticle-country-comparison.csv', csv, 'text/csv;charset=utf-8');
      this.exportNotice = `Prepared CSV export (${bundles.length} countries, ${matrix.length} indicators).`;
      this.render(container, state, countryBundles);
    });

    container.querySelector('#btnExportCompareJson')?.addEventListener('click', () => {
      const json = serializeComparisonJson(state, bundles, matrix);
      triggerFileDownload('reticle-country-comparison.json', json, 'application/json');
      this.exportNotice = `Prepared JSON export (${bundles.length} countries, ${matrix.length} indicators).`;
      this.render(container, state, countryBundles);
    });

    container.querySelector('#econPortSel')?.addEventListener('change', (e) => {
      void this.cb.onSelectPortId((e.target as HTMLSelectElement).value);
    });

    container.querySelector('#econFlyPort')?.addEventListener('click', () => {
      if (selectedCp) this.cb.onFlyToPort(selectedCp.lat, selectedCp.lon, selectedCp.portid, selectedCp.name);
    });
  }
}
