import {
  TERRITORY_REGIONS,
  assessTerritoryCoverage,
  searchCountriesAndTerritories,
  type TerritoryRegion,
} from '../core/locations';
import type { CountryMeta } from '../types/domain';

export interface CountrySelectorOptions {
  countriesMeta: Record<string, CountryMeta>;
  selectedIso2: string | null;
  allowGlobal?: boolean;
  globalLabel?: string;
  placeholder?: string;
  onSelect: (country: CountryMeta | null) => void;
}

/**
 * Reusable accessible worldwide Country & Territory selector across ~249 ISO entities.
 * Works cleanly on touch phones and desktop keyboards without hardcoding any region.
 */
export function mountCountrySelector(container: HTMLElement, opts: CountrySelectorOptions): void {
  let open = false;
  let query = '';
  let regionFilter: TerritoryRegion = 'All';

  const selectedMeta = opts.selectedIso2 ? opts.countriesMeta[opts.selectedIso2.toUpperCase()] || null : null;
  const triggerText = selectedMeta
    ? `${selectedMeta.name} (${selectedMeta.iso2})`
    : opts.allowGlobal
      ? opts.globalLabel || 'Worldwide (choose country or territory...)'
      : opts.placeholder || 'Select country or territory...';

  const renderPanelList = (): string => {
    const matches = searchCountriesAndTerritories(opts.countriesMeta, query, regionFilter).slice(0, 80);
    return `
      ${
        opts.allowGlobal && !query.trim() && regionFilter === 'All'
          ? `<button type="button" class="cs-opt ${!selectedMeta ? 'active' : ''}" data-cs-iso="">
              <span><strong>${opts.globalLabel || 'Worldwide (clear country filter)'}</strong></span>
              <span class="tag muted">Global</span>
            </button>`
          : ''
      }
      ${
        matches.length
          ? matches
              .map((m) => {
                const cov = assessTerritoryCoverage(m);
                const isSel = selectedMeta?.iso2 === m.iso2;
                return `
              <button type="button" class="cs-opt ${isSel ? 'active' : ''}" data-cs-iso="${m.iso2}">
                <span>
                  <strong>${m.name}</strong> <span class="code-id" style="font-size:11px;color:var(--muted);">(${m.iso2})</span>
                  <div style="font-size:11.5px;color:var(--muted);">${m.region || 'Global'}${m.capital ? ` · ${m.capital}` : ''}</div>
                </span>
                ${cov.coverageNote ? '<span class="tag ochre">Limited data</span>' : ''}
              </button>`;
              })
              .join('')
          : '<div class="gap-callout" style="margin:6px;">No matching country or territory found. Try name, ISO-2 (e.g. JP, DE, BR), or capital.</div>'
      }
    `;
  };

  container.innerHTML = `
    <div class="cs-wrap" style="position:relative;min-width:220px;max-width:360px;">
      <button type="button" class="top-btn cs-trigger" aria-expanded="false" style="width:100%;justify-content:space-between;min-height:40px;">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${triggerText}</span>
        <span aria-hidden="true">&#9662;</span>
      </button>
      <div class="cs-panel hidden">
        <input type="search" class="ui-inp cs-search" value="" placeholder="Filter ~249 countries &amp; territories..." style="width:100%;min-height:40px;font-size:14px;margin-bottom:6px;" />
        <div class="cs-regions" style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">
          ${TERRITORY_REGIONS.map(
            (reg) => `<button type="button" class="win-btn ${reg === regionFilter ? 'active' : ''}" data-cs-reg="${reg}">${reg}</button>`,
          ).join('')}
        </div>
        <div class="cs-list" style="max-height:260px;overflow-y:auto;display:grid;gap:4px;">${renderPanelList()}</div>
      </div>
    </div>
  `;

  const triggerBtn = container.querySelector('.cs-trigger') as HTMLButtonElement;
  const panelEl = container.querySelector('.cs-panel') as HTMLElement;
  const searchInp = container.querySelector('.cs-search') as HTMLInputElement;
  const listEl = container.querySelector('.cs-list') as HTMLElement;

  const setOpen = (next: boolean) => {
    open = next;
    panelEl.classList.toggle('hidden', !open);
    triggerBtn.setAttribute('aria-expanded', String(open));
    if (open) setTimeout(() => searchInp.focus(), 10);
  };

  const wireOptions = () => {
    listEl.querySelectorAll<HTMLElement>('[data-cs-iso]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const iso = btn.dataset.csIso || '';
        setOpen(false);
        opts.onSelect(iso ? opts.countriesMeta[iso] || null : null);
      });
    });
  };

  wireOptions();

  triggerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(!open);
  });

  searchInp.addEventListener('input', () => {
    query = searchInp.value;
    listEl.innerHTML = renderPanelList();
    wireOptions();
  });

  searchInp.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      setOpen(false);
      triggerBtn.focus();
    } else if (e.key === 'Enter') {
      const first = listEl.querySelector<HTMLElement>('[data-cs-iso]');
      first?.click();
    }
  });

  container.querySelectorAll<HTMLElement>('[data-cs-reg]').forEach((rb) => {
    rb.addEventListener('click', (e) => {
      e.stopPropagation();
      regionFilter = (rb.dataset.csReg as TerritoryRegion) || 'All';
      container.querySelectorAll('[data-cs-reg]').forEach((b) => b.classList.toggle('active', b === rb));
      listEl.innerHTML = renderPanelList();
      wireOptions();
    });
  });

  const onDocClick = (ev: MouseEvent) => {
    if (!container.isConnected) {
      document.removeEventListener('click', onDocClick);
      return;
    }
    if (!container.contains(ev.target as Node)) setOpen(false);
  };
  document.addEventListener('click', onDocClick);
}
