import {
  buildComparativeMatrix,
  type ComparativeMetricRow,
  type CountryAnalyticalBundle,
} from '../core/analytics';
import { escapeHtml, formatTabularNum } from '../core/format';
import { haversineKm } from '../core/geo';
import { fetchCompareCountryBundle } from '../data/gateway';
import type { OverlayArc } from '../map/GlobeWorkspace';
import { serializeComparisonCsv } from '../services/briefsService';
import type { CityGazetteerEntry, CountryMeta } from '../types/domain';

export interface CompareCallbacks {
  onShowArcsOnGlobe: (arcs: OverlayArc[], centerLat: number, centerLon: number) => void;
  onSaveComparison: (title: string, summary: string, lat: number, lon: number) => void;
}

export class CompareWorkspace {
  private selectedIso2s: string[] = ['NL', 'JP'];
  private selectedCities: string[] = ['Rotterdam', 'Tokyo'];
  private mode: 'countries' | 'cities' = 'countries';
  private bundles: CountryAnalyticalBundle[] = [];
  private loading = false;
  private statusNote = '';

  async loadCountries(
    metaRecord: Record<string, CountryMeta>,
    powerByCountryFuel: Record<string, { totalMw: number; count: number; fuels: Record<string, number> }> | undefined,
  ): Promise<void> {
    this.loading = true;
    const targets = this.selectedIso2s.map((iso) => metaRecord[iso]).filter(Boolean);
    const results = await Promise.all(
      targets.map(async (m) => {
        try {
          const res = await fetchCompareCountryBundle(m);
          return {
            meta: m,
            macro: (res.macroRes.data as CountryAnalyticalBundle['macro']) ?? null,
            powerMix: m.iso3 && powerByCountryFuel ? powerByCountryFuel[m.iso3] ?? null : null,
            ixpCount: (res.peerRes.value?.ixps?.length as number | undefined) ?? null,
            bgpAsns: ((res.bgpRes.value as { asnsCount?: number } | null)?.asnsCount as number | undefined) ?? null,
          } satisfies CountryAnalyticalBundle;
        } catch {
          return {
            meta: m,
            macro: null,
            powerMix: m.iso3 && powerByCountryFuel ? powerByCountryFuel[m.iso3] ?? null : null,
          } satisfies CountryAnalyticalBundle;
        }
      }),
    );
    this.bundles = results;
    this.loading = false;
  }

  renderInto(
    container: HTMLElement,
    metaRecord: Record<string, CountryMeta>,
    cities: CityGazetteerEntry[],
    powerByCountryFuel: Record<string, { totalMw: number; count: number; fuels: Record<string, number> }> | undefined,
    callbacks: CompareCallbacks,
  ): void {
    const allCountries = Object.values(metaRecord)
      .filter((m) => m.name && m.lat !== 0)
      .sort((a, b) => a.name.localeCompare(b.name));

    const topCities = cities.slice(0, 140).sort((a, b) => a.name.localeCompare(b.name));

    const countryMatrix: ComparativeMetricRow[] =
      this.mode === 'countries' && this.bundles.length
        ? buildComparativeMatrix(this.bundles)
        : [];

    container.innerHTML = `
      <div class="env-panel-wrap">
        <div class="env-header-row">
          <div>
            <h2 style="margin:0;font-size:17px;font-weight:600;">Comparative Analysis</h2>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--text-muted);">
              Unit-checked comparisons with explicit reporting periods and missing-data transparency.
            </p>
          </div>
          <div class="seg-row two-col" style="width:200px;">
            <button type="button" class="seg-btn ${this.mode === 'countries' ? 'active' : ''}" data-cmp-mode="countries">Countries</button>
            <button type="button" class="seg-btn ${this.mode === 'cities' ? 'active' : ''}" data-cmp-mode="cities">Cities</button>
          </div>
        </div>

        ${
          this.mode === 'countries'
            ? this.renderCountriesSection(allCountries, countryMatrix)
            : this.renderCitiesSection(topCities, cities, powerByCountryFuel)
        }
        ${this.statusNote ? `<p style="margin:8px 0 0;font-size:12px;color:var(--tone-observed);">${escapeHtml(this.statusNote)}</p>` : ''}
      </div>
    `;

    container.querySelectorAll<HTMLElement>('[data-cmp-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        this.mode = btn.getAttribute('data-cmp-mode') as 'countries' | 'cities';
        this.statusNote = '';
        if (this.mode === 'countries' && !this.bundles.length) {
          await this.loadCountries(metaRecord, powerByCountryFuel);
        }
        this.renderInto(container, metaRecord, cities, powerByCountryFuel, callbacks);
      });
    });

    if (this.mode === 'countries') {
      const selA = container.querySelector<HTMLSelectElement>('#cmpSelA');
      const selB = container.querySelector<HTMLSelectElement>('#cmpSelB');
      container.querySelector('#btnRunCompare')?.addEventListener('click', async () => {
        this.selectedIso2s = [selA?.value || 'NL', selB?.value || 'JP'].filter((v, i, a) => a.indexOf(v) === i);
        await this.loadCountries(metaRecord, powerByCountryFuel);
        this.renderInto(container, metaRecord, cities, powerByCountryFuel, callbacks);
      });
      container.querySelector('#btnCmpExportCsv')?.addEventListener('click', () => {
        const csv = serializeComparisonCsv(this.bundles, countryMatrix);
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `lattice-compare-${this.selectedIso2s.join('-')}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        this.statusNote = `Exported ${this.selectedIso2s.join(' vs ')} CSV comparison.`;
        this.renderInto(container, metaRecord, cities, powerByCountryFuel, callbacks);
      });
      container.querySelector('#btnCmpGlobe')?.addEventListener('click', () => {
        if (this.bundles.length >= 2) {
          const [b0, b1] = this.bundles;
          callbacks.onShowArcsOnGlobe(
            [{ source: [b0.meta.lon, b0.meta.lat], target: [b1.meta.lon, b1.meta.lat], label: `${b0.meta.iso2} ↔ ${b1.meta.iso2}` }],
            (b0.meta.lat + b1.meta.lat) / 2,
            (b0.meta.lon + b1.meta.lon) / 2,
          );
        }
      });
      container.querySelector('#btnCmpSave')?.addEventListener('click', () => {
        const names = this.bundles.map((b) => b.meta.name).join(' vs ');
        const first = this.bundles[0];
        if (first) {
          callbacks.onSaveComparison(`Compare: ${names}`, 'Macroeconomic and energy grid comparison saved.', first.meta.lat, first.meta.lon);
          this.statusNote = `Saved "${names}" to Saved Work.`;
          this.renderInto(container, metaRecord, cities, powerByCountryFuel, callbacks);
        }
      });
    } else {
      const cA = container.querySelector<HTMLSelectElement>('#cmpCityA');
      const cB = container.querySelector<HTMLSelectElement>('#cmpCityB');
      const updateCities = () => {
        this.selectedCities = [cA?.value || 'Amsterdam', cB?.value || 'Tokyo'];
        this.renderInto(container, metaRecord, cities, powerByCountryFuel, callbacks);
      };
      cA?.addEventListener('change', updateCities);
      cB?.addEventListener('change', updateCities);

      const cityObjA = cities.find((c) => c.name === this.selectedCities[0]) || cities[0];
      const cityObjB = cities.find((c) => c.name === this.selectedCities[1]) || cities[1];
      container.querySelector('#btnCmpCitiesGlobe')?.addEventListener('click', () => {
        if (cityObjA && cityObjB) {
          callbacks.onShowArcsOnGlobe(
            [{ source: [cityObjA.lon, cityObjA.lat], target: [cityObjB.lon, cityObjB.lat], label: `${cityObjA.name} ↔ ${cityObjB.name}` }],
            (cityObjA.lat + cityObjB.lat) / 2,
            (cityObjA.lon + cityObjB.lon) / 2,
          );
        }
      });
      container.querySelector('#btnCmpCitiesSave')?.addEventListener('click', () => {
        if (cityObjA && cityObjB) {
          callbacks.onSaveComparison(
            `Cities: ${cityObjA.name} vs ${cityObjB.name}`,
            `Distance ${Math.round(haversineKm(cityObjA.lat, cityObjA.lon, cityObjB.lat, cityObjB.lon))} km`,
            cityObjA.lat,
            cityObjA.lon,
          );
          this.statusNote = `Saved "${cityObjA.name} vs ${cityObjB.name}" to Saved Work.`;
          this.renderInto(container, metaRecord, cities, powerByCountryFuel, callbacks);
        }
      });
    }
  }

  private renderCountriesSection(allCountries: CountryMeta[], matrix: ComparativeMetricRow[]): string {
    const optHtml = (selected: string) =>
      allCountries
        .map((c) => `<option value="${escapeHtml(c.iso2)}" ${c.iso2 === selected ? 'selected' : ''}>${escapeHtml(c.name)} (${escapeHtml(c.iso2)})</option>`)
        .join('');

    return `
      <div class="env-toolbar">
        <select id="cmpSelA" class="sources-sel" aria-label="First country">${optHtml(this.selectedIso2s[0] || 'NL')}</select>
        <span style="color:var(--text-muted);font-size:12px;">vs</span>
        <select id="cmpSelB" class="sources-sel" aria-label="Second country">${optHtml(this.selectedIso2s[1] || 'JP')}</select>
        <button type="button" class="util-btn" id="btnRunCompare">${this.loading ? 'Loading...' : 'Compare'}</button>
        ${
          this.bundles.length
            ? `<button type="button" class="util-btn" id="btnCmpGlobe">Link on Globe</button>
               <button type="button" class="util-btn" id="btnCmpExportCsv">Export CSV</button>
               <button type="button" class="util-btn" id="btnCmpSave">Save Comparison</button>`
            : ''
        }
      </div>

      ${
        matrix.length
          ? `
            <div class="env-table-box">
              <table class="sources-table">
                <thead>
                  <tr>
                    <th>Indicator &amp; Source</th>
                    ${this.bundles.map((b) => `<th>${escapeHtml(b.meta.name)} (${escapeHtml(b.meta.iso2)})</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${matrix
                    .map(
                      (row) => `
                        <tr>
                          <td>
                            <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(row.label)}</div>
                            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(row.source)}</div>
                          </td>
                          ${row.values
                            .map(
                              (v) => `
                                <td class="tabular">
                                  <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(v.formatted)}</div>
                                  <div style="font-size:10.5px;color:var(--text-muted);">Period: ${escapeHtml(v.period)}</div>
                                </td>`,
                            )
                            .join('')}
                        </tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `
          : `<div class="cmd-empty">Select two countries and click Compare to inspect comparable macro and infrastructure series.</div>`
      }
    `;
  }

  private renderCitiesSection(
    topCities: CityGazetteerEntry[],
    allCities: CityGazetteerEntry[],
    _powerByCountryFuel?: Record<string, { totalMw: number; count: number; fuels: Record<string, number> }>,
  ): string {
    const a = allCities.find((c) => c.name === this.selectedCities[0]) || allCities.find((c) => c.name === 'Amsterdam') || allCities[0];
    const b = allCities.find((c) => c.name === this.selectedCities[1]) || allCities.find((c) => c.name === 'Tokyo') || allCities[1];
    if (!a || !b) return `<div class="cmd-empty">City gazetteer loading...</div>`;

    const distKm = Math.round(haversineKm(a.lat, a.lon, b.lat, b.lon));
    const optHtml = (selName: string) =>
      topCities
        .map((c) => `<option value="${escapeHtml(c.name)}" ${c.name === selName ? 'selected' : ''}>${escapeHtml(c.name)} (${escapeHtml(c.iso2)})</option>`)
        .join('');

    return `
      <div class="env-toolbar">
        <select id="cmpCityA" class="sources-sel" aria-label="First city">${optHtml(a.name)}</select>
        <span style="color:var(--text-muted);font-size:12px;">vs</span>
        <select id="cmpCityB" class="sources-sel" aria-label="Second city">${optHtml(b.name)}</select>
        <button type="button" class="util-btn" id="btnCmpCitiesGlobe">Link on Globe</button>
        <button type="button" class="util-btn" id="btnCmpCitiesSave">Save Comparison</button>
      </div>
      <div class="env-table-box">
        <table class="sources-table">
          <thead>
            <tr>
              <th>Dimension</th>
              <th>${escapeHtml(a.name)} (${escapeHtml(a.iso2)})</th>
              <th>${escapeHtml(b.name)} (${escapeHtml(b.iso2)})</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Country / Jurisdiction</td><td>${escapeHtml(a.country)}</td><td>${escapeHtml(b.country)}</td></tr>
            <tr><td>Coordinates</td><td class="tabular">${a.lat.toFixed(3)}°, ${a.lon.toFixed(3)}°</td><td class="tabular">${b.lat.toFixed(3)}°, ${b.lon.toFixed(3)}°</td></tr>
            <tr><td>Agglomeration Population (NE 50m)</td><td class="tabular">${a.pop ? formatTabularNum(a.pop, 0) : 'No data'}</td><td class="tabular">${b.pop ? formatTabularNum(b.pop, 0) : 'No data'}</td></tr>
            <tr><td>Great-circle Separation</td><td colspan="2" class="tabular">${formatTabularNum(distKm, 0)} km (geodesic)</td></tr>
          </tbody>
        </table>
      </div>
    `;
  }
}
