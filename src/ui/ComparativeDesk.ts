import type { AppState } from '../state/store';
import { buildComparativeMatrix, type CountryAnalyticalBundle } from '../core/analytics';
import { renderSvgLineChart } from './Charts';

export function renderComparativeDeskHtml(
  state: AppState,
  countryBundles: Map<string, CountryAnalyticalBundle>,
): string {
  const bundles = state.compareIso2s
    .map((iso) => countryBundles.get(iso))
    .filter((b): b is CountryAnalyticalBundle => Boolean(b));

  const matrix = buildComparativeMatrix(bundles);
  const quotes = state.markets?.quotes || [];
  const norm = (arr: number[]) => (arr.length ? arr.map((v) => ((v - arr[0]) / Math.max(1e-6, arr[0])) * 100) : []);
  const brent = quotes.find((q) => q.sym === 'BZ=F');
  const gold = quotes.find((q) => q.sym === 'GC=F');
  const spx = quotes.find((q) => q.sym === '^GSPC');

  return `
    <div>
      <div class="section-label mono">COMMODITIES, EQUITY INDICES &amp; MACRO SERIES (DELAYED / EOD — YAHOO FINANCE, FRED CSV &amp; ECB SDMX)</div>
      <div class="metric-pair" style="grid-template-columns: repeat(4, 1fr); margin-bottom:14px;">
        ${quotes
          .slice(0, 8)
          .map(
            (q) => `
          <div style="border:none;border-right:1px solid var(--hairline);border-bottom:1px solid var(--hairline);">
            <div class="mp-lbl mono">${q.label} (${q.unit})</div>
            <div class="mp-val">${q.price.toLocaleString()}</div>
            <div class="mp-sub" style="color:${q.chgPct >= 0 ? 'var(--sage)' : 'var(--vermilion)'};">${q.chgPct >= 0 ? '+' : ''}${q.chgPct}% · 30d</div>
          </div>`,
          )
          .join('') || '<div class="gap-callout">Syncing Yahoo Finance benchmarks...</div>'}
      </div>

      ${renderSvgLineChart({
        series: [
          ...(brent ? [{ label: 'Brent Crude %', values: norm(brent.series), color: '#f5a524' }] : []),
          ...(gold ? [{ label: 'Gold %', values: norm(gold.series), color: '#7c9cf5' }] : []),
          ...(spx ? [{ label: 'S&P 500 %', values: norm(spx.series), color: '#34d399' }] : []),
        ],
        unit: '%',
        height: 155,
      })}

      ${
        state.ecbFx.length >= 2 || state.fredMacro.length
          ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-top:14px;">
              ${
                state.ecbFx.length >= 2
                  ? renderSvgLineChart({
                      series: [{ label: 'ECB USD per EUR', values: state.ecbFx.map((x) => x.usdPerEur), color: '#7c9cf5' }],
                      labels: state.ecbFx.map((x) => x.date),
                      height: 112,
                    })
                  : ''
              }
              ${
                state.markets?.fredBrent?.length
                  ? renderSvgLineChart({
                      series: [{ label: 'FRED DCOILBRENTEU', values: state.markets.fredBrent.map((x) => x.val), color: '#a78bfa' }],
                      labels: state.markets.fredBrent.map((x) => x.date),
                      unit: 'USD',
                      height: 112,
                    })
                  : ''
              }
            </div>`
          : ''
      }
    </div>

    <div>
      <div class="section-label mono">NORMALIZED MULTI-COUNTRY MATRIX (EXPLICIT METHODOLOGY &amp; REFERENCE YEARS)</div>
      ${
        bundles.length
          ? `<table class="cmp-table">
              <thead>
                <tr>
                  <th>INDICATOR &amp; SOURCE</th>
                  ${bundles.map((b) => `<th>${b.meta.name.toUpperCase()} (${b.meta.iso2})</th>`).join('')}
                </tr>
              </thead>
              <tbody>
                ${matrix
                  .map(
                    (row) => `
                  <tr>
                    <td>
                      <div>${row.label}</div>
                      <div class="mono" style="font-size:10px;color:var(--muted);">${row.source} · ${row.methodologyNote}</div>
                    </td>
                    ${row.values
                      .map(
                        (v) => `
                      <td>
                        <div class="mono" style="color:${v.formatted === 'Unavailable' ? 'var(--muted)' : 'var(--ink)'};">${v.formatted}</div>
                        <div class="mono" style="font-size:10px;color:var(--muted);">${v.period}</div>
                      </td>`,
                      )
                      .join('')}
                  </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>`
          : '<div class="gap-callout">Loading World Bank, UN Comtrade &amp; WRI records for comparison countries...</div>'
      }
    </div>
  `;
}
