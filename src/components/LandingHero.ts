import { escapeHtml } from '../core/format';

export interface LandingHeroMetrics {
  liveVideoFeeds: number;
  countriesWithVideo: number;
  providersCount: number;
  eventsCount: number;
  modelsSummary: string;
}

export class LandingHero {
  private root: HTMLElement;
  private el: HTMLElement | null = null;
  private visible = false;
  private metrics: LandingHeroMetrics = {
    liveVideoFeeds: 0,
    countriesWithVideo: 0,
    providersCount: 23,
    eventsCount: 0,
    modelsSummary: 'Gemma-4 31B Vision · GPT-6 Luna · GPT-OSS 120B (Keyless)',
  };

  constructor(root: HTMLElement) {
    this.root = root;
  }

  isOpen(): boolean {
    return this.visible;
  }

  updateMetrics(patch: Partial<LandingHeroMetrics>): void {
    this.metrics = { ...this.metrics, ...patch };
    if (this.visible && this.el) {
      const mVideo = this.el.querySelector('#heroStatVideo');
      const mCountries = this.el.querySelector('#heroStatCountries');
      const mEvents = this.el.querySelector('#heroStatEvents');
      const mModels = this.el.querySelector('#heroStatModels');
      if (mVideo) mVideo.textContent = String(this.metrics.liveVideoFeeds);
      if (mCountries) mCountries.textContent = String(this.metrics.countriesWithVideo);
      if (mEvents) mEvents.textContent = String(this.metrics.eventsCount);
      if (mModels) mModels.textContent = this.metrics.modelsSummary;
    }
  }

  open(onEnter: (startPerspective?: string) => void): void {
    if (!this.el) {
      this.createDom(onEnter);
    }
    this.visible = true;
    this.el?.removeAttribute('hidden');
  }

  close(): void {
    this.visible = false;
    this.el?.setAttribute('hidden', 'true');
  }

  private createDom(onEnter: (startPerspective?: string) => void): void {
    const hero = document.createElement('section');
    hero.className = 'lattice-hero-overlay';
    hero.id = 'latticeLandingHero';
    hero.setAttribute('aria-label', 'LATTICE Platform Introduction');

    hero.innerHTML = `
      <div class="hero-parallax-bg" id="heroParallaxBg" aria-hidden="true">
        <div class="hero-orb orb-1"></div>
        <div class="hero-orb orb-2"></div>
        <div class="hero-grid-plane"></div>
      </div>

      <div class="hero-scroll-shell">
        <header class="hero-topbar">
          <div class="hero-brand-pill">
            <span class="neon-dot" aria-hidden="true"></span>
            <span>LATTICE // SPATIAL &amp; LIVE VIDEO INTELLIGENCE</span>
          </div>
          <button type="button" class="util-btn neon-btn" id="btnHeroSkip">Skip to Globe &rarr;</button>
        </header>

        <div class="hero-content-grid" id="heroParallaxFg">
          <div class="hero-copy-col">
            <div class="hero-eyebrow neon-shimmer-text">VIDEO IS THE INPUT · UNDERSTANDING IS THE PRODUCT</div>
            <h1 class="hero-headline">
              Real-world geography, live orbital feeds &amp; playable video intelligence in one unified space.
            </h1>
            <p class="hero-lead">
              Explore live seismic, maritime, airspace, and meteorological dynamics on a full street-labeled hybrid globe, inspect authorized live HLS video feeds without static image fakes, and query real external Dec 2026 AI vision engines with zero API keys.
            </p>
            <div class="hero-cta-row">
              <button type="button" class="hero-primary-btn" id="btnHeroLaunch">Enter Spatial Command</button>
              <button type="button" class="hero-secondary-btn" id="btnHeroLaunchVideo">Open Stage 1 Live Video Registry</button>
            </div>
          </div>

          <div class="hero-telemetry-col">
            <div class="hero-stat-card neon-card">
              <span class="hero-stat-label">Verified Live Video (HLS Streams Only)</span>
              <strong class="hero-stat-val tabular" id="heroStatVideo">${this.metrics.liveVideoFeeds}</strong>
              <span class="hero-stat-sub">Across <span id="heroStatCountries" class="tabular">${this.metrics.countriesWithVideo}</span> jurisdictions · Zero JPG fakes</span>
            </div>
            <div class="hero-stat-card neon-card">
              <span class="hero-stat-label">Active Global Observations</span>
              <strong class="hero-stat-val tabular" id="heroStatEvents">${this.metrics.eventsCount}</strong>
              <span class="hero-stat-sub">USGS · EMSC · NASA FIRMS/EONET · UN GDACS</span>
            </div>
            <div class="hero-stat-card neon-card">
              <span class="hero-stat-label">Connected External AI Engines</span>
              <strong class="hero-stat-val" style="font-size:13.5px;line-height:1.4;" id="heroStatModels">${escapeHtml(this.metrics.modelsSummary)}</strong>
              <span class="hero-stat-sub">Smart multi-provider failover · Vision + Synthesis</span>
            </div>
          </div>
        </div>
      </div>
    `;

    this.root.appendChild(hero);
    this.el = hero;

    // Smooth GPU-composited cursor & scroll parallax
    hero.addEventListener('mousemove', (e) => {
      const rx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      const ry = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
      const bg = hero.querySelector<HTMLElement>('#heroParallaxBg');
      const fg = hero.querySelector<HTMLElement>('#heroParallaxFg');
      if (bg) bg.style.transform = `translate3d(${(-rx * 18).toFixed(1)}px, ${(-ry * 14).toFixed(1)}px, 0)`;
      if (fg) fg.style.transform = `translate3d(${(rx * 6).toFixed(1)}px, ${(ry * 5).toFixed(1)}px, 0)`;
    });

    const dismiss = (persp?: string) => {
      this.close();
      try {
        sessionStorage.setItem('lattice_hero_seen', '1');
      } catch {}
      onEnter(persp);
    };

    hero.querySelector('#btnHeroLaunch')?.addEventListener('click', () => dismiss());
    hero.querySelector('#btnHeroSkip')?.addEventListener('click', () => dismiss());
    hero.querySelector('#btnHeroLaunchVideo')?.addEventListener('click', () => dismiss('public_cameras'));
  }
}
