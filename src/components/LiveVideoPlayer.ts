import { escapeHtml } from '../core/format';
import type { LivePlaybackHealth } from '../core/liveVideo';
import { TacticalHudController, type TacticalCvMetrics, type TacticalVisionMode } from '../services/cctvTacticalEngine';

let hlsModulePromise: Promise<typeof import('hls.js')> | null = null;
export function preloadHlsRuntime(): Promise<typeof import('hls.js')> {
  if (!hlsModulePromise) hlsModulePromise = import('hls.js');
  return hlsModulePromise;
}

export interface LiveHlsPlayerOptions {
  streamId: string;
  sourceUrl: string;
  proxiedUrl: string;
  preferProxy?: boolean;
  onHealthChange?: (health: LivePlaybackHealth, detail: string) => void;
}

export function classifyPlaybackFailureHealth(httpStatus: number, fatal: boolean): LivePlaybackHealth {
  if (httpStatus === 401 || httpStatus === 403) return 'ACCESS RESTRICTED';
  if (httpStatus === 404 || httpStatus === 410) return 'OFFLINE';
  if (httpStatus >= 500) return 'PROVIDER ERROR';
  return fatal ? 'OFFLINE' : 'RECONNECTING';
}

export class LiveHlsPlayerController {
  private container: HTMLElement;
  private opts: LiveHlsPlayerOptions;
  private videoEl: HTMLVideoElement | null = null;
  private overlayEl: HTMLElement | null = null;
  private statusTextEl: HTMLElement | null = null;
  private badgeEl: HTMLElement | null = null;
  private metaEl: HTMLElement | null = null;
  private qualitySel: HTMLSelectElement | null = null;
  private playBtn: HTMLButtonElement | null = null;
  private muteBtn: HTMLButtonElement | null = null;
  private cvTelemetryEl: HTMLElement | null = null;
  private hudCtrl: TacticalHudController | null = null;
  private lastCvMetrics: TacticalCvMetrics | null = null;

  private hlsInstance: import('hls.js').default | null = null;
  private destroyed = false;
  private retryCount = 0;
  private retryTimer: number | null = null;
  private bufferMonitorTimer: number | null = null;
  private health: LivePlaybackHealth = 'CONNECTING';
  private activeUrl: string;
  private triedProxyFallback = false;
  private bufferingDebounceTimer: number | null = null;
  private lastPlayheadTime = -1;
  private stalledTicks = 0;
  private hasRenderedFirstFrame = false;

  constructor(container: HTMLElement, opts: LiveHlsPlayerOptions) {
    this.container = container;
    this.opts = opts;
    this.activeUrl = opts.preferProxy !== false ? opts.proxiedUrl : opts.sourceUrl;
    this.triedProxyFallback = opts.preferProxy !== false;
    this.renderShell();
    void this.startPlayback();
  }

  getHealth(): LivePlaybackHealth {
    return this.health;
  }

  getVideoElement(): HTMLVideoElement | null {
    return this.videoEl;
  }

  captureFrameDataUrl(maxWidth = 960): string | null {
    const v = this.videoEl;
    if (!v || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) {
      return null;
    }
    try {
      const scale = Math.min(1, maxWidth / v.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.85);
    } catch {
      return null;
    }
  }

  retry(): void {
    if (this.destroyed) return;
    this.retryCount = 0;
    this.hasRenderedFirstFrame = false;
    this.activeUrl = this.opts.proxiedUrl;
    this.triedProxyFallback = true;
    this.clearTimers();
    this.teardownHls();
    this.setHealth('CONNECTING', 'Re-establishing live HLS stream...');
    void this.startPlayback();
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
    this.teardownHls();
    this.hudCtrl?.destroy();
    this.hudCtrl = null;
    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.removeAttribute('src');
        this.videoEl.load();
      } catch {}
    }
  }

  getLatestCvMetrics(): TacticalCvMetrics | null {
    return this.lastCvMetrics;
  }

  private renderShell(): void {
    this.container.innerHTML = `
      <div class="hls-player-frame" data-hls-id="${escapeHtml(this.opts.streamId)}">
        <div class="hls-viewport">
          <video
            id="latticeHlsVideo"
            class="hls-video-el"
            playsinline
            muted
            autoplay
            crossorigin="anonymous"
          ></video>
          <canvas id="hlsHudCanvas" class="hls-hud-canvas" aria-hidden="true"></canvas>
          <div class="hls-overlay" id="hlsLiveStatusOverlay">
            <span class="hls-overlay-dot"></span>
            <span class="hls-overlay-msg" id="hlsOverlayMsg">Connecting to live HLS playlist...</span>
          </div>
          <div class="hls-corner-tag">
            <span class="epistemic-pill" id="hlsPlayerHealthBadge">CONNECTING</span>
          </div>
        </div>
        <div class="hls-controls-bar" style="flex-wrap:wrap;gap:4px;">
          <div class="hls-ctrl-left">
            <button type="button" class="util-btn" id="btnHlsPlayPause" style="height:24px;padding:0 8px;font-size:11px;">Pause</button>
            <button type="button" class="util-btn" id="btnHlsMute" style="height:24px;padding:0 8px;font-size:11px;">Unmute</button>
            <button type="button" class="util-btn" id="btnHlsRetry" style="height:24px;padding:0 8px;font-size:11px;">Sync</button>
          </div>
          <div class="hls-ctrl-right">
            <div class="range-seg" role="group" aria-label="JARVIS HUD Vision Optics" style="height:24px;">
              <button type="button" class="range-btn active" data-hud-mode="cv_track" style="padding:0 6px;font-size:10px;" title="Real-time Motion & Target Tracking">CV</button>
              <button type="button" class="range-btn" data-hud-mode="sobel_edge" style="padding:0 6px;font-size:10px;" title="Sobel Structural Edge Map">EDGE</button>
              <button type="button" class="range-btn" data-hud-mode="thermal" style="padding:0 6px;font-size:10px;" title="Night Gain / False Thermal IR">IR</button>
              <button type="button" class="range-btn" data-hud-mode="off" style="padding:0 6px;font-size:10px;">RAW</button>
            </div>
            <select id="hlsLevelSel" class="hls-quality-sel" aria-label="Stream quality" hidden>
              <option value="-1">Auto ABR</option>
            </select>
            <button type="button" class="util-btn" id="btnHlsFullscreen" style="height:24px;padding:0 8px;font-size:11px;">Full</button>
          </div>
        </div>
        <div class="hls-telemetry-bar tabular" id="hlsTelemetryBar">
          Initializing low-latency HLS buffer...
        </div>
        <div class="hls-telemetry-bar tabular" id="hlsCvTelemetryBar" style="color:var(--neon-green);border-top-color:rgba(34,229,139,0.18);">
          HUD STANDBY · Awaiting live pixels for Sobel/Motion analysis...
        </div>
      </div>
    `;

    this.videoEl = this.container.querySelector('#latticeHlsVideo');
    this.overlayEl = this.container.querySelector('#hlsLiveStatusOverlay');
    this.statusTextEl = this.container.querySelector('#hlsOverlayMsg');
    this.badgeEl = this.container.querySelector('#hlsPlayerHealthBadge');
    this.metaEl = this.container.querySelector('#hlsTelemetryBar');
    this.cvTelemetryEl = this.container.querySelector('#hlsCvTelemetryBar');
    this.qualitySel = this.container.querySelector('#hlsLevelSel');
    this.playBtn = this.container.querySelector('#btnHlsPlayPause');
    this.muteBtn = this.container.querySelector('#btnHlsMute');

    const hudCanvas = this.container.querySelector<HTMLCanvasElement>('#hlsHudCanvas');
    if (this.videoEl && hudCanvas) {
      this.hudCtrl = new TacticalHudController(this.videoEl, hudCanvas, (m) => {
        this.lastCvMetrics = m;
        if (!this.cvTelemetryEl || this.destroyed) return;
        this.cvTelemetryEl.textContent = m.corsReadable
          ? `${m.congestionLabel} · Clarity ${m.clarityPct}% · Motion ${m.motionPct}% · Targets ${m.trackedTargets} · Luma ${m.lumaPct}%`
          : 'HUD RETICLE · Upstream cross-origin pixels restricted (telemetry active)';
      });
    }

    this.bindControls();
  }

  private bindControls(): void {
    const v = this.videoEl;
    if (!v) return;

    this.playBtn?.addEventListener('click', () => {
      if (!this.videoEl) return;
      if (this.videoEl.paused) {
        void this.videoEl.play().catch(() => {});
      } else {
        this.videoEl.pause();
      }
    });

    this.muteBtn?.addEventListener('click', () => {
      if (!this.videoEl) return;
      this.videoEl.muted = !this.videoEl.muted;
      if (this.muteBtn) this.muteBtn.textContent = this.videoEl.muted ? 'Unmute' : 'Mute';
    });

    this.container.querySelector('#btnHlsRetry')?.addEventListener('click', () => {
      this.retry();
    });

    this.container.querySelectorAll<HTMLElement>('[data-hud-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn.getAttribute('data-hud-mode') as TacticalVisionMode) || 'cv_track';
        this.container.querySelectorAll<HTMLElement>('[data-hud-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.hudCtrl?.setMode(mode);
      });
    });

    this.container.querySelector('#btnHlsFullscreen')?.addEventListener('click', () => {
      const vp = this.container.querySelector<HTMLElement>('.hls-viewport');
      if (!vp) return;
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      } else {
        void vp.requestFullscreen?.().catch(() => {});
      }
    });

    this.qualitySel?.addEventListener('change', () => {
      if (!this.hlsInstance || !this.qualitySel) return;
      this.hlsInstance.currentLevel = Number(this.qualitySel.value);
    });

    const markPlayingIfReady = () => {
      if (this.destroyed || !this.videoEl) return;
      if (this.bufferingDebounceTimer !== null) {
        window.clearTimeout(this.bufferingDebounceTimer);
        this.bufferingDebounceTimer = null;
      }
      if (this.videoEl.videoWidth > 0 && this.videoEl.readyState >= 2) {
        this.hasRenderedFirstFrame = true;
      }
      this.retryCount = 0;
      this.stalledTicks = 0;
      if (this.playBtn) this.playBtn.textContent = 'Pause';
      if (this.health !== 'LIVE') {
        this.setHealth('LIVE', 'Playing live video stream');
      }
    };

    v.addEventListener('playing', markPlayingIfReady);
    v.addEventListener('canplay', () => {
      if (v.readyState >= 3 && !v.paused) markPlayingIfReady();
    });
    v.addEventListener('timeupdate', () => {
      if (v.currentTime !== this.lastPlayheadTime && v.readyState >= 3 && !v.paused) {
        this.lastPlayheadTime = v.currentTime;
        markPlayingIfReady();
      }
    });

    v.addEventListener('pause', () => {
      if (this.playBtn) this.playBtn.textContent = 'Play';
    });

    const scheduleBufferingOverlay = (msg: string) => {
      if (this.destroyed || this.health !== 'LIVE') return;
      if (this.bufferingDebounceTimer !== null) return;
      this.bufferingDebounceTimer = window.setTimeout(() => {
        this.bufferingDebounceTimer = null;
        if (!this.destroyed && this.videoEl && !this.videoEl.paused && this.videoEl.readyState < 3) {
          this.setHealth('BUFFERING', msg);
        }
      }, 1500);
    };

    v.addEventListener('waiting', () => {
      scheduleBufferingOverlay('Buffering incoming live video segments...');
    });

    v.addEventListener('stalled', () => {
      scheduleBufferingOverlay('Waiting for next upstream HLS chunk...');
    });
  }

  private async startPlayback(): Promise<void> {
    if (this.destroyed || !this.videoEl) return;
    this.setHealth('CONNECTING', 'Loading live HLS (.m3u8) manifest...');

    try {
      const mod = await preloadHlsRuntime();
      if (this.destroyed || !this.videoEl) return;
      const Hls = mod.default;

      if (Hls.isSupported()) {
        this.mountHlsJs(Hls);
        return;
      }
    } catch {}

    // Native Apple / WebKit HLS fallback
    if (this.videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      this.videoEl.src = this.activeUrl;
      this.videoEl.addEventListener(
        'error',
        () => {
          if (!this.destroyed) {
            this.setHealth('OFFLINE', 'Native HLS playback failed or stream unavailable.');
          }
        },
        { once: true },
      );
      void this.videoEl.play().catch(() => {});
      this.startTelemetryLoop();
      return;
    }

    this.setHealth('UNAVAILABLE', 'This browser does not support HLS adaptive video playback.');
  }

  private mountHlsJs(Hls: typeof import('hls.js').default): void {
    if (this.destroyed || !this.videoEl) return;
    this.teardownHls();

    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 6,
      capLevelToPlayerSize: true,
      startLevel: -1,
      abrEwmaDefaultEstimate: 1_200_000,
      startFragPrefetch: true,
      backBufferLength: 15,
      maxBufferLength: 24,
      maxMaxBufferLength: 45,
      nudgeOffset: 0.25,
      nudgeMaxRetry: 6,
      manifestLoadingTimeOut: 8000,
      manifestLoadingMaxRetry: 3,
      levelLoadingTimeOut: 8000,
      levelLoadingMaxRetry: 4,
      fragLoadingTimeOut: 12000,
      fragLoadingMaxRetry: 4,
    });
    this.hlsInstance = hls;

    hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
      if (this.destroyed || !this.videoEl) return;
      if (this.qualitySel && data.levels && data.levels.length > 1) {
        this.qualitySel.innerHTML = [
          `<option value="-1">Auto ABR</option>`,
          ...data.levels.map(
            (lvl, idx) =>
              `<option value="${idx}">${lvl.height ? `${lvl.height}p` : `${Math.round((lvl.bitrate || 0) / 1000)}kbps`}</option>`,
          ),
        ].join('');
        this.qualitySel.removeAttribute('hidden');
      }
      void this.videoEl.play().catch(() => {
        if (this.playBtn) this.playBtn.textContent = 'Play';
      });
      this.startTelemetryLoop();
    });

    hls.on(Hls.Events.LEVEL_SWITCHED, () => {
      this.updateTelemetryText();
    });

    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      if (!this.destroyed && this.videoEl && !this.videoEl.paused && this.videoEl.readyState >= 3) {
        if (this.bufferingDebounceTimer !== null) {
          window.clearTimeout(this.bufferingDebounceTimer);
          this.bufferingDebounceTimer = null;
        }
        if (this.health === 'BUFFERING' || this.health === 'RECONNECTING') {
          this.setHealth('LIVE', 'Playing live video stream');
        }
      }
    });

    hls.on(Hls.Events.ERROR, (_ev, data) => {
      if (this.destroyed) return;
      const httpStatus = Number(data?.response?.code || 0);
      if (!data.fatal) {
        if (data.details === 'bufferStalledError' && this.health === 'LIVE') {
          this.setHealth('BUFFERING', 'Recovering live segment buffer...');
        }
        return;
      }

      if (httpStatus === 401 || httpStatus === 403) {
        this.setHealth('ACCESS RESTRICTED', `Upstream provider denied stream access (HTTP ${httpStatus}).`);
        this.teardownHls();
        return;
      }

      if (!this.triedProxyFallback && this.activeUrl !== this.opts.proxiedUrl) {
        this.triedProxyFallback = true;
        this.activeUrl = this.opts.proxiedUrl;
        this.setHealth('RECONNECTING', 'Switching to LATTICE CORS-safe HLS proxy...');
        this.teardownHls();
        this.mountHlsJs(Hls);
        return;
      }

      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && this.retryCount < 2) {
        this.retryCount++;
        this.setHealth('RECONNECTING', `Recovering media decoder (${this.retryCount}/3)...`);
        hls.recoverMediaError();
        return;
      }

      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && this.retryCount < 3 && httpStatus !== 404 && httpStatus !== 410) {
        this.retryCount++;
        const backoff = this.retryCount === 1 ? 1200 : this.retryCount === 2 ? 2600 : 4800;
        this.setHealth('RECONNECTING', `Stream interrupted — reconnecting (${this.retryCount}/3)...`);
        this.retryTimer = window.setTimeout(() => {
          if (!this.destroyed && this.hlsInstance) {
            this.hlsInstance.startLoad();
          }
        }, backoff);
        return;
      }

      const terminal = classifyPlaybackFailureHealth(httpStatus, true);
      const reason =
        httpStatus >= 400
          ? `Upstream returned HTTP ${httpStatus} — stream unavailable.`
          : 'Live video stream interrupted after reconnect attempts.';
      this.setHealth(terminal, reason);
      this.teardownHls();
    });

    hls.loadSource(this.activeUrl);
    hls.attachMedia(this.videoEl);
  }

  private startTelemetryLoop(): void {
    if (this.bufferMonitorTimer !== null) window.clearInterval(this.bufferMonitorTimer);
    this.updateTelemetryText();
    this.bufferMonitorTimer = window.setInterval(() => {
      this.updateTelemetryText();
      const v = this.videoEl;
      if (!this.destroyed && v && !v.paused && this.hlsInstance) {
        if (v.videoWidth > 0 && v.readyState >= 2) this.hasRenderedFirstFrame = true;
        if (v.currentTime === this.lastPlayheadTime && v.currentTime > 0) {
          this.stalledTicks++;
          if (this.stalledTicks >= 3) {
            this.stalledTicks = 0;
            const livePos = this.hlsInstance.liveSyncPosition;
            if (typeof livePos === 'number' && Number.isFinite(livePos) && Math.abs(livePos - v.currentTime) > 1.5) {
              v.currentTime = livePos;
            }
            this.hlsInstance.startLoad();
            void v.play().catch(() => {});
          }
        } else {
          this.stalledTicks = 0;
          this.lastPlayheadTime = v.currentTime;
        }
      }
    }, 1000);
  }

  private updateTelemetryText(): void {
    if (this.destroyed || !this.metaEl || !this.videoEl) return;
    const v = this.videoEl;
    const res = v.videoWidth > 0 ? `${v.videoWidth}×${v.videoHeight}` : 'Negotiating';
    let bufSec = 0;
    try {
      if (v.buffered.length > 0) {
        bufSec = Math.max(0, v.buffered.end(v.buffered.length - 1) - v.currentTime);
      }
    } catch {}
    const hls = this.hlsInstance;
    const lvl = hls && hls.currentLevel >= 0 ? hls.levels?.[hls.currentLevel] : undefined;
    const kbps = lvl?.bitrate ? `${Math.round(lvl.bitrate / 1000)} kbps` : 'ABR';
    this.metaEl.textContent = `${res} · ${kbps} · Buffer ${bufSec.toFixed(1)}s · Elapsed ${v.currentTime.toFixed(0)}s`;
  }

  private setHealth(next: LivePlaybackHealth, message: string): void {
    this.health = next;
    if (this.badgeEl) {
      this.badgeEl.textContent = next;
      const color =
        next === 'LIVE'
          ? '#34d399'
          : next === 'CONNECTING' || next === 'BUFFERING' || next === 'RECONNECTING'
            ? 'var(--tone-amber)'
            : 'var(--tone-alert)';
      this.badgeEl.style.color = color;
      this.badgeEl.style.borderColor = color;
    }
    if (this.statusTextEl) {
      this.statusTextEl.textContent = message;
    }
    if (this.overlayEl) {
      const isTerminal = next === 'OFFLINE' || next === 'ACCESS RESTRICTED' || next === 'UNAVAILABLE';
      const hideOverlay = next === 'LIVE' || (this.hasRenderedFirstFrame && !isTerminal);
      if (hideOverlay) {
        this.overlayEl.setAttribute('hidden', 'true');
      } else {
        this.overlayEl.removeAttribute('hidden');
      }
    }
    this.opts.onHealthChange?.(next, message);
  }

  private clearTimers(): void {
    if (this.bufferingDebounceTimer !== null) {
      window.clearTimeout(this.bufferingDebounceTimer);
      this.bufferingDebounceTimer = null;
    }
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.bufferMonitorTimer !== null) {
      window.clearInterval(this.bufferMonitorTimer);
      this.bufferMonitorTimer = null;
    }
  }

  private teardownHls(): void {
    if (this.hlsInstance) {
      try {
        this.hlsInstance.destroy();
      } catch {}
      this.hlsInstance = null;
    }
  }
}
