import { escapeHtml } from '../core/format';
import {
  buildRankedSearchResults,
  type RankedSearchHit,
  type SearchIndexInput,
} from '../core/search';

export interface CommandPaletteCallbacks {
  onSelectHit: (hit: RankedSearchHit) => void;
  onClose?: () => void;
}

export class CommandPalette {
  private overlayEl: HTMLElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private listEl: HTMLElement | null = null;
  private hits: RankedSearchHit[] = [];
  private activeIdx = 0;
  private indexInput: SearchIndexInput;
  private callbacks: CommandPaletteCallbacks;

  constructor(indexInput: SearchIndexInput, callbacks: CommandPaletteCallbacks) {
    this.indexInput = indexInput;
    this.callbacks = callbacks;
  }

  updateIndex(patch: Partial<SearchIndexInput>): void {
    this.indexInput = { ...this.indexInput, ...patch };
    if (this.isOpen()) {
      this.refreshResults(this.inputEl?.value || '');
    }
  }

  isOpen(): boolean {
    return Boolean(this.overlayEl && !this.overlayEl.hasAttribute('hidden'));
  }

  open(initialQuery = ''): void {
    if (!this.overlayEl) {
      this.createDom();
    }
    this.overlayEl!.removeAttribute('hidden');
    if (this.inputEl) {
      this.inputEl.value = initialQuery;
      this.inputEl.focus();
      this.inputEl.setSelectionRange(initialQuery.length, initialQuery.length);
    }
    this.refreshResults(initialQuery);
  }

  close(): void {
    if (!this.overlayEl) return;
    this.overlayEl.setAttribute('hidden', 'true');
    this.callbacks.onClose?.();
  }

  private createDom(): void {
    const el = document.createElement('div');
    el.className = 'cmd-backdrop';
    el.id = 'latticeCmdPalette';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Search LATTICE places, events, infrastructure, and coordinates');
    el.setAttribute('hidden', 'true');

    el.innerHTML = `
      <div class="cmd-dialog">
        <div class="cmd-input-row">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="color:var(--text-muted);flex-shrink:0;">
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.3" />
            <line x1="10.8" y1="10.8" x2="14" y2="14" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
          </svg>
          <input
            type="text"
            id="latticeCmdInput"
            class="cmd-input"
            placeholder="Search country, city, port, plant, event, or 35.68, 139.75..."
            autocomplete="off"
            spellcheck="false"
          />
          <kbd class="kbd-chip">ESC</kbd>
        </div>
        <div class="cmd-results" id="latticeCmdResults" role="listbox" aria-label="Search suggestions"></div>
        <div class="cmd-footer">
          <span style="color:var(--text-muted);font-size:11px;">Navigate results, jump to coordinates, or ask a place/event question</span>
          <span class="cmd-shortcuts">
            <kbd class="kbd-chip">&uarr;&darr;</kbd>
            <kbd class="kbd-chip">&crarr;</kbd>
          </span>
        </div>
      </div>
    `;

    document.body.appendChild(el);
    this.overlayEl = el;
    this.inputEl = el.querySelector('#latticeCmdInput');
    this.listEl = el.querySelector('#latticeCmdResults');

    el.addEventListener('click', (e) => {
      if (e.target === el) this.close();
    });

    this.inputEl?.addEventListener('input', () => {
      this.refreshResults(this.inputEl?.value || '');
    });

    this.inputEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.hits.length) {
          this.activeIdx = (this.activeIdx + 1) % this.hits.length;
          this.renderList();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.hits.length) {
          this.activeIdx = (this.activeIdx - 1 + this.hits.length) % this.hits.length;
          this.renderList();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const selected = this.hits[this.activeIdx];
        if (selected) {
          this.selectHit(selected);
        }
      }
    });
  }

  private refreshResults(query: string): void {
    const trimmed = query.trim();
    if (!trimmed) {
      this.hits = this.buildStarterSuggestions();
    } else {
      this.hits = buildRankedSearchResults(trimmed, this.indexInput).slice(0, 14);
    }
    this.activeIdx = 0;
    this.renderList();
  }

  private buildStarterSuggestions(): RankedSearchHit[] {
    const presets: RankedSearchHit[] = [];
    for (const cp of this.indexInput.chokepoints.slice(0, 3)) {
      presets.push({
        id: `starter-cp-${cp.portid}`,
        category: 'Infrastructure & Ports',
        title: cp.name,
        matchReason: `Maritime chokepoint · ${cp.country}`,
        badgeLabel: 'PortWatch',
        badgeTone: 'ochre',
        score: 90,
        action: { kind: 'chokepoint', portid: cp.portid },
      });
    }
    for (const ev of this.indexInput.events.slice(0, 3)) {
      presets.push({
        id: `starter-ev-${ev.id}`,
        category: 'Events',
        title: ev.title,
        matchReason: `${ev.regionLabel} · Active observation window`,
        badgeLabel: ev.category,
        badgeTone: 'vermilion',
        score: 88,
        action: { kind: 'event', eventId: ev.id },
      });
    }
    for (const c of this.indexInput.cities.slice(0, 3)) {
      presets.push({
        id: `starter-city-${c.name}`,
        category: 'Places',
        title: `${c.name}, ${c.country}`,
        matchReason: `Gazetteer coordinate · ${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}°`,
        badgeLabel: c.iso2,
        badgeTone: 'accent',
        score: 80,
        action: { kind: 'city', city: c },
      });
    }
    return presets;
  }

  private selectHit(hit: RankedSearchHit): void {
    this.close();
    this.callbacks.onSelectHit(hit);
  }

  private renderList(): void {
    if (!this.listEl) return;
    if (!this.hits.length) {
      this.listEl.innerHTML = `
        <div class="cmd-empty">
          No local entities match that query. Try a country name, city, coordinate pair (e.g. 51.92, 4.48), or chokepoint.
        </div>
      `;
      return;
    }

    let lastCat = '';
    const htmlParts: string[] = [];
    this.hits.forEach((hit, idx) => {
      if (hit.category !== lastCat) {
        lastCat = hit.category;
        htmlParts.push(`<div class="cmd-group-label">${escapeHtml(lastCat)}</div>`);
      }
      htmlParts.push(`
        <button
          type="button"
          class="cmd-item ${idx === this.activeIdx ? 'active' : ''}"
          role="option"
          aria-selected="${idx === this.activeIdx}"
          data-cmd-idx="${idx}"
        >
          <div class="cmd-item-main">
            <div class="cmd-item-title">${escapeHtml(hit.title)}</div>
            <div class="cmd-item-sub">${escapeHtml(hit.matchReason)}</div>
          </div>
          <span class="cmd-badge tone-${hit.badgeTone}">${escapeHtml(hit.badgeLabel)}</span>
        </button>
      `);
    });

    this.listEl.innerHTML = htmlParts.join('');
    this.listEl.querySelectorAll<HTMLElement>('[data-cmd-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-cmd-idx'));
        if (this.hits[i]) this.selectHit(this.hits[i]);
      });
    });
  }
}
