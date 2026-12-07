import { escapeHtml } from '../core/format';

export interface NewsWireItem {
  id: string;
  title: string;
  source: string;
  pubDate: string;
  link: string;
  region?: string;
}

export class NewsDropFeed {
  private items: NewsWireItem[] = [];
  private visibleQueue: NewsWireItem[] = [];
  private cursorIdx = 0;
  private paused = false;
  private collapsed = false;
  private container: HTMLElement | null = null;
  private dropTimer: number | null = null;
  private onFlyRegion?: (query: string) => void;

  setCallbacks(onFlyRegion?: (query: string) => void): void {
    this.onFlyRegion = onFlyRegion;
  }

  mountInto(el: HTMLElement): void {
    this.container = el;
    this.render();
    if (this.dropTimer === null) {
      this.dropTimer = window.setInterval(() => {
        if (!this.paused && this.items.length > 0) {
          this.dropNextItem();
        }
      }, 4200);
    }
    if (!this.items.length) {
      void this.refreshFromServer('world geopolitics maritime energy infrastructure');
    }
  }

  async refreshFromServer(query = 'world geopolitics infrastructure economy'): Promise<void> {
    try {
      const r = await fetch(`/api/v1/news?q=${encodeURIComponent(query)}`);
      if (!r.ok) return;
      const json = (await r.json()) as {
        items?: Array<{ title?: string; link?: string; pubDate?: string; source?: string }>;
        data?: { items?: Array<{ title?: string; link?: string; pubDate?: string; source?: string }> };
      };
      const raw = json.items || json.data?.items || [];
      if (!raw.length) return;
      this.items = raw
        .filter((x) => x.title)
        .map((x, idx) => ({
          id: `wire-${idx}-${(x.title || '').slice(0, 12)}`,
          title: x.title || 'Untitled wire',
          source: x.source || 'News RSS',
          pubDate: x.pubDate || '',
          link: x.link || '#',
        }));
      if (this.visibleQueue.length === 0) {
        this.visibleQueue = this.items.slice(0, 5);
        this.cursorIdx = Math.min(5, this.items.length);
      }
      this.render();
    } catch {}
  }

  private dropNextItem(): void {
    if (!this.items.length) return;
    const next = this.items[this.cursorIdx % this.items.length];
    this.cursorIdx++;
    // Place latest headline at the top of the continuous right wire with animated entrance
    this.visibleQueue = [
      { ...next, id: `${next.id}-${Date.now()}` },
      ...this.visibleQueue.slice(0, 14),
    ];
    this.render();
  }

  setCollapsed(next: boolean): void {
    this.collapsed = next;
    this.render();
  }

  private render(): void {
    if (!this.container) return;
    if (this.collapsed) {
      this.container.innerHTML = `
        <button type="button" class="wire-collapsed-tab neon-btn" id="btnExpandNewsWire" aria-label="Show continuous live news wire">
          <span class="neon-dot" aria-hidden="true"></span>
          <span>Live Wire (${this.items.length})</span>
        </button>
      `;
      this.container.querySelector('#btnExpandNewsWire')?.addEventListener('click', () => {
        this.setCollapsed(false);
      });
      return;
    }

    this.container.innerHTML = `
      <div class="news-wire-panel neon-panel" role="region" aria-label="Continuous Global News Wire">
        <div class="news-wire-head">
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="neon-dot ${this.paused ? 'paused' : ''}" aria-hidden="true"></span>
            <span style="font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;">Live News Wire</span>
          </div>
          <div style="display:flex;gap:4px;">
            <button type="button" class="icon-btn-flat" id="btnToggleWirePause" title="${this.paused ? 'Resume dropping feed' : 'Pause dropping feed'}" style="width:auto;padding:0 6px;font-size:10.5px;">
              ${this.paused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" class="icon-btn-flat" id="btnCollapseWire" title="Minimize wire">&minus;</button>
          </div>
        </div>
        <div class="news-wire-stream" id="newsWireList">
          ${
            this.visibleQueue.length
              ? this.visibleQueue
                  .map(
                    (it, idx) => `
                      <article class="news-drop-card ${idx === 0 ? 'just-dropped' : ''}">
                        <div class="news-drop-meta">
                          <span class="epistemic-pill">Media report</span>
                          <span class="tabular" style="color:var(--text-muted);font-size:10.5px;">${escapeHtml((it.pubDate || '').slice(5, 22))}</span>
                        </div>
                        <a href="${escapeHtml(it.link)}" target="_blank" rel="noopener noreferrer" class="news-drop-title">${escapeHtml(it.title)}</a>
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;font-size:10.5px;color:var(--text-muted);">
                          <span>${escapeHtml(it.source)}</span>
                          <button type="button" class="wire-jump-btn" data-wire-q="${escapeHtml(it.title)}">Locate &rarr;</button>
                        </div>
                      </article>`,
                  )
                  .join('')
              : `<div style="padding:12px;font-size:11.5px;color:var(--text-muted);">Streaming global wire headlines...</div>`
          }
        </div>
      </div>
    `;

    this.container.querySelector('#btnToggleWirePause')?.addEventListener('click', () => {
      this.paused = !this.paused;
      this.render();
    });
    this.container.querySelector('#btnCollapseWire')?.addEventListener('click', () => {
      this.setCollapsed(true);
    });
    this.container.querySelectorAll<HTMLElement>('[data-wire-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.getAttribute('data-wire-q') || '';
        this.onFlyRegion?.(q);
      });
    });
  }
}
