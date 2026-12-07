import { renderLatticeEmblemSvg } from '../core/brand';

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

  constructor(root: HTMLElement) {
    this.root = root;
  }

  isOpen(): boolean {
    return this.visible;
  }

  updateMetrics(_patch: Partial<LandingHeroMetrics>): void {
    // Metrics remain strictly inside the workspace views so the editorial landing stays quiet and uncrowded.
  }

  open(onEnter: (startPerspective?: string) => void): void {
    if (!this.el) {
      this.createDom(onEnter);
    }
    this.visible = true;
    this.el?.removeAttribute('hidden');
    const preloader = this.el?.querySelector<HTMLElement>('#latticeBootLoader');
    if (preloader) {
      preloader.classList.remove('done');
      window.setTimeout(() => preloader.classList.add('done'), 650);
    }
  }

  close(): void {
    this.visible = false;
    this.el?.setAttribute('hidden', 'true');
  }

  private createDom(onEnter: (startPerspective?: string) => void): void {
    const hero = document.createElement('section');
    hero.className = 'lattice-hero-overlay';
    hero.id = 'latticeLandingHero';
    hero.setAttribute('aria-label', 'LATTICE Landing Experience');

    hero.innerHTML = `
      <div class="hero-boot-loader" id="latticeBootLoader" aria-hidden="true">
        <div class="boot-emblem-wrap">
          ${renderLatticeEmblemSvg(84, 'boot', true)}
          <div class="boot-wordmark">LATTICE</div>
        </div>
      </div>

      <div class="hero-parallax-bg" id="heroParallaxBg" aria-hidden="true">
        <div class="hero-orb orb-1"></div>
        <div class="hero-orb orb-2"></div>
        <div class="hero-orb orb-3"></div>
        <div class="hero-grid-plane" id="heroGridPlane"></div>
      </div>

      <header class="hero-floating-bar">
        <div class="hero-brand-lockup">
          ${renderLatticeEmblemSvg(24, 'topbar_hero', true)}
          <span>LATTICE</span>
        </div>
        <button type="button" class="util-btn neon-btn" id="btnHeroSkip">Enter Workspace &rarr;</button>
      </header>

      <div class="hero-scroll-track" id="heroScrollTrack">
        <div class="hero-band-arrival" id="heroParallaxFg">
          <div class="hero-crest-stage">
            ${renderLatticeEmblemSvg(108, 'hero_center', true)}
          </div>
          <h1 class="hero-editorial-title">LATTICE</h1>
          <p class="hero-editorial-lead">
            A calm, high-precision lens on Earth movement, deep-zoom cartography, real-time atmosphere, and verified live video.
          </p>
          <div class="hero-cta-row">
            <button type="button" class="hero-primary-btn" id="btnHeroLaunch">Open Globe</button>
          </div>
          <a href="#heroChapter1" class="hero-scroll-cue" id="heroScrollCue">
            <span>Scroll to explore</span>
            <span class="scroll-arrow">&darr;</span>
          </a>
        </div>

        <div class="hero-chapters">
          <article class="hero-chapter" id="heroChapter1" data-parallax-speed="0.18">
            <div class="chapter-index tabular">01</div>
            <div class="chapter-body">
              <h2>From orbital altitude down to neighborhood streets</h2>
              <p>Switch cleanly between Atlas, Satellite Hybrid, Terrain Relief, and Night Lights with uninterrupted deep-zoom naming.</p>
            </div>
          </article>

          <article class="hero-chapter align-right" data-parallax-speed="0.28">
            <div class="chapter-index tabular">02</div>
            <div class="chapter-body">
              <h2>Live breaking context without fabricated noise</h2>
              <p>Real-time world wire dispatches, seismic detections, commercial aviation, ocean buoys, and solar wind streams calibrated honestly to their source.</p>
            </div>
          </article>

          <article class="hero-chapter" data-parallax-speed="0.16">
            <div class="chapter-index tabular">03</div>
            <div class="chapter-body">
              <h2>Video as an analytical input</h2>
              <p>Playable public streams checked for actual live frames alongside keyless external AI interpretation — never empty thumbnail walls.</p>
            </div>
          </article>

          <div class="hero-bottom-launch">
            <button type="button" class="hero-primary-btn" id="btnHeroBottomLaunch">Enter Spatial Environment &rarr;</button>
          </div>
        </div>
      </div>
    `;

    this.root.appendChild(hero);
    this.el = hero;

    // 2-layer parallax: mouse pointer drift + vertical scroll depth separation
    hero.addEventListener('mousemove', (e) => {
      const rx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      const ry = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
      const bg = hero.querySelector<HTMLElement>('#heroParallaxBg');
      const grid = hero.querySelector<HTMLElement>('#heroGridPlane');
      const fg = hero.querySelector<HTMLElement>('#heroParallaxFg');
      if (bg) bg.style.transform = `translate3d(${(-rx * 20).toFixed(1)}px, ${(-ry * 16).toFixed(1)}px, 0)`;
      if (grid) grid.style.transform = `translate3d(${(-rx * 9).toFixed(1)}px, ${(-ry * 9).toFixed(1)}px, 0)`;
      if (fg) fg.style.transform = `translate3d(${(rx * 5).toFixed(1)}px, ${(ry * 4).toFixed(1)}px, 0)`;
    });

    hero.addEventListener('scroll', () => {
      const sy = hero.scrollTop;
      const bg = hero.querySelector<HTMLElement>('#heroParallaxBg');
      if (bg) bg.style.top = `${Math.max(-160, Math.round(-40 - sy * 0.14))}px`;
      hero.querySelectorAll<HTMLElement>('.hero-chapter').forEach((chap) => {
        const speed = Number(chap.getAttribute('data-parallax-speed') || 0.2);
        const rect = chap.getBoundingClientRect();
        const offset = Math.max(-28, Math.min(28, (rect.top - window.innerHeight * 0.5) * speed * -0.15));
        chap.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
      });
    });

    const dismiss = (persp?: string) => {
      this.close();
      try {
        sessionStorage.setItem('lattice_hero_seen', '1');
      } catch {}
      onEnter(persp);
    };

    hero.querySelector('#btnHeroLaunch')?.addEventListener('click', () => dismiss());
    hero.querySelector('#btnHeroBottomLaunch')?.addEventListener('click', () => dismiss());
    hero.querySelector('#btnHeroSkip')?.addEventListener('click', () => dismiss());
    hero.querySelector('#heroScrollCue')?.addEventListener('click', (e) => {
      e.preventDefault();
      hero.querySelector('#heroChapter1')?.scrollIntoView({ behavior: 'smooth' });
    });
  }
}
