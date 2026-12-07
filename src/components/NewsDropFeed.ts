import { escapeHtml } from '../core/format';

export interface NewsWireItem {
  id: string;
  title: string;
  source: string;
  pubDate: string;
  ts: number;
  link: string;
}

function formatRelativeAge(ts: number, pubDate: string): string {
  if (!Number.isFinite(ts) || ts <= 0) return pubDate.slice(5, 22);
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 2) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return new Date(ts).toISOString().slice(5, 16).replace('T', ' ') + ' UTC';
}

export class NewsDropFeed {
  private items: NewsWireItem[] = [];
  private visibleQueue: NewsWireItem[] = [];
  private seenKeys = new Set<string>();
  private paused = false;
  private collapsed = false;
  private container: HTMLElement | null = null;
  private pollTimer: number | null = null;
  private dripTimer: number | null = null;
  private pendingBatch: NewsWireItem[] = [];
  private onFlyRegion?: (query: string) => void;

  setCallbacks(onFlyRegion?: (query: string) => void): void {
    this.onFlyRegion = onFlyRegion;
  }

  mountInto(el: HTMLElement): void {
    this.container = el;
    this.render();
    if (this.pollTimer === null) {
      this.pollTimer = window.setInterval(() => {
        if (!this.paused) {
          void this.refreshFromServer();
        }
      }, 25_000);
    }
    if (this.dripTimer === null) {
      this.dripTimer = window.setInterval(() => {
        if (!this.paused && this.pendingBatch.length > 0) {
          const next = this.pendingBatch.shift()!;
          this.visibleQueue = [next, ...this.visibleQueue.slice(0, 19)];
          this.render();
        }
      }, 2400);
    }
    if (!this.items.length) {
      void this.refreshFromServer();
    }
  }

  async refreshFromServer(): Promise<void> {
    try {
      const r = await fetch(`/api/v1/news?mode=live_wire&_=${Math.floor(Date.now() / 30000)}`);
      if (!r.ok) return;
      const json = (await r.json()) as {
        items?: Array<{ title?: string; link?: string; pubDate?: string; ts?: number; source?: string }>;
        data?: { items?: Array<{ title?: string; link?: string; pubDate?: string; ts?: number; source?: string }> };
      };
      const raw = json.items || json.data?.items || [];
      if (!raw.length) return;

      const parsed: NewsWireItem[] = raw
        .filter((x) => x.title && x.link)
        .map((x) => {
          const ts = typeof x.ts === 'number' && x.ts > 0 ? x.ts : Date.parse(x.pubDate || '') || 0;
          const title = x.title!.trim();
          return {
            id: `${ts}-${title.slice(0, 18)}`,
            title,
            source: x.source || 'World Wire',
            pubDate: x.pubDate || '',
            ts,
            link: x.link!,
          };
        })
        .sort((a, b) => b.ts - a.ts);

      this.items = parsed;

      if (this.visibleQueue.length === 0) {
        const seed = parsed.slice(0, 7);
        seed.forEach((it) => this.seenKeys.add(it.title.toLowerCase()));
        this.visibleQueue = seed;
        // Drip remaining newest headlines progressively so user watches live wire drop in
        for (const rem of parsed.slice(7, 14).reverse()) {
          const k = rem.title.toLowerCase();
          if (!this.seenKeys.has(k)) {
            this.seenKeys.add(k);
            this.pendingBatch.push(rem);
          }
        }
        this.render();
        return;
      }

      // Queue only genuinely new breaking headlines not previously seen
      const freshNew = parsed
        .filter((it) => !this.seenKeys.has(it.title.toLowerCase()))
        .reverse();
      for (const f of freshNew) {
        this.seenKeys.add(f.title.toLowerCase());
        this.pendingBatch.push(f);
      }
      this.render();
    } catch {}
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
          <span>Live Wire (${this.visibleQueue.length})</span>
        </button>
      `;
      this.container.querySelector('#btnExpandNewsWire')?.addEventListener('click', () => {
        this.setCollapsed(false);
      });
      return;
    }

    this.container.innerHTML = `
      <div class="news-wire-panel neon-panel" role="region" aria-label="Real-Time Global News Wire">
        <div class="news-wire-head">
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="neon-dot ${this.paused ? 'paused' : ''}" aria-hidden="true"></span>
            <span style="font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;">Live News Wire</span>
          </div>
          <div style="display:flex;gap:4px;">
            <button type="button" class="icon-btn-flat" id="btnRefreshWireNow" title="Poll latest headlines now" style="width:auto;padding:0 6px;font-size:10.5px;">Sync</button>
            <button type="button" class="icon-btn-flat" id="btnToggleWirePause" title="${this.paused ? 'Resume live news feed' : 'Pause live news feed'}" style="width:auto;padding:0 6px;font-size:10.5px;">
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
                          <span class="tabular" style="color:var(--neon-cyan);font-size:10.5px;">${escapeHtml(formatRelativeAge(it.ts, it.pubDate))}</span>
                        </div>
                        <a href="${escapeHtml(it.link)}" target="_blank" rel="noopener noreferrer" class="news-drop-title">${escapeHtml(it.title)}</a>
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;font-size:10.5px;color:var(--text-muted);">
                          <span>${escapeHtml(it.source)}</span>
                          <button type="button" class="wire-jump-btn" data-wire-q="${escapeHtml(it.title)}">Locate &rarr;</button>
                        </div>
                      </article>`,
                  )
                  .join('')
              : `<div style="padding:12px;font-size:11.5px;color:var(--text-muted);">Fetching latest breaking world wire...</div>`
          }
        </div>
      </div>
    `;

    this.container.querySelector('#btnRefreshWireNow')?.addEventListener('click', () => {
      void this.refreshFromServer();
    });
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
