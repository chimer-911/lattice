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

  updateMetrics(_patch: Partial<LandingHeroMetrics>): void {}

  open(onEnter: (startPerspective?: string) => void): void {
    if (!this.el) {
      this.createDom(onEnter);
    }
    this.visible = true;
    this.el?.removeAttribute('hidden');
    const preloader = this.el?.querySelector<HTMLElement>('#latticeBootLoader');
    if (preloader) {
      preloader.classList.remove('done');
      window.setTimeout(() => preloader.classList.add('done'), 620);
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
    hero.setAttribute('aria-label', 'LATTICE');

    hero.innerHTML = `
      <div class="hero-boot-loader" id="latticeBootLoader" aria-hidden="true">
        <div class="boot-emblem-wrap">
          ${renderLatticeEmblemSvg(78, 'boot', true)}
          <div class="boot-wordmark">LATTICE</div>
        </div>
      </div>

      <div class="hero-parallax-bg" id="heroParallaxBg" aria-hidden="true">
        <div class="hero-orb orb-1"></div>
        <div class="hero-orb orb-2"></div>
        <div class="hero-grid-3d" id="heroGridPlane"></div>
      </div>

      <div class="hero-minimal-stage" id="heroParallaxFg">
        <div class="hero-3d-rig" id="hero3dRig" aria-hidden="true">
          <div class="rig-ring rig-ring-outer"></div>
          <div class="rig-ring rig-ring-mid"></div>
          <div class="rig-ring rig-ring-inner"></div>
          <div class="rig-emblem-plane">
            ${renderLatticeEmblemSvg(132, 'hero_center', true)}
          </div>
        </div>

        <h1 class="hero-editorial-title">LATTICE</h1>

        <button type="button" class="hero-primary-btn" id="btnHeroLaunch">Enter</button>
      </div>
    `;

    this.root.appendChild(hero);
    this.el = hero;

    // Responsive 3D tilt + multi-plane parallax across pointer motion
    hero.addEventListener('mousemove', (e) => {
      const rx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      const ry = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
      const bg = hero.querySelector<HTMLElement>('#heroParallaxBg');
      const grid = hero.querySelector<HTMLElement>('#heroGridPlane');
      const rig = hero.querySelector<HTMLElement>('#hero3dRig');
      if (bg) bg.style.transform = `translate3d(${(-rx * 22).toFixed(1)}px, ${(-ry * 18).toFixed(1)}px, 0)`;
      if (grid) grid.style.transform = `perspective(900px) rotateX(62deg) translate3d(${(-rx * 16).toFixed(1)}px, ${(-ry * 10).toFixed(1)}px, 0)`;
      if (rig) rig.style.transform = `rotateY(${(rx * 18).toFixed(1)}deg) rotateX(${(-ry * 16).toFixed(1)}deg)`;
    });

    const dismiss = () => {
      this.close();
      try {
        sessionStorage.setItem('lattice_hero_seen', '1');
      } catch {}
      onEnter();
    };

    hero.querySelector('#btnHeroLaunch')?.addEventListener('click', dismiss);
  }
}
