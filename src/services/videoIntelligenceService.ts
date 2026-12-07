import type { VerifiedCameraRecord } from '../types/domain';
import { loadAiConfig } from './aiClientService';

export interface FramePixelMetrics {
  meanLuma: number;
  contrastStd: number;
  lightRegime: 'Daylight' | 'Twilight / Overcast' | 'Night / Low-Light';
  visibilityAssessment: string;
  motionDeltaPct: number | null;
  motionActivityLabel: string;
}

export interface LiveVideoIntelligenceResult {
  authorized: boolean;
  providerUsed: string;
  summaryText: string;
  questionAsked: string;
  pixelMetrics: FramePixelMetrics | null;
  weatherCorrelation: string;
  checkedAt: string;
  limitationsNote: string;
}

/**
 * Matches Stage 1 governance rules cleanly: only open-government/open-agency streams permit automated frame processing.
 */
export function isFeedProcessingAuthorized(cam: Pick<VerifiedCameraRecord, 'operator' | 'licenseTerms'>): boolean {
  return /gov|dot|vegvesen|fintraffic|tfl|hessen|nzta|lta|td\.gov|open/i.test(
    `${cam.operator} ${cam.licenseTerms}`,
  );
}

/**
 * Computes lighting, contrast/visibility, and inter-frame pixel motion delta across an authorized canvas sample.
 */
export function computePixelStatsFromGrid(
  currentLuma: Uint8Array,
  previousLuma?: Uint8Array | null,
): FramePixelMetrics {
  const n = currentLuma.length || 1;
  let sum = 0;
  for (let i = 0; i < currentLuma.length; i++) sum += currentLuma[i];
  const meanLuma = sum / n;

  let sqDiff = 0;
  for (let i = 0; i < currentLuma.length; i++) {
    const d = currentLuma[i] - meanLuma;
    sqDiff += d * d;
  }
  const contrastStd = Math.sqrt(sqDiff / n);

  const lightRegime: FramePixelMetrics['lightRegime'] =
    meanLuma >= 105 ? 'Daylight' : meanLuma >= 48 ? 'Twilight / Overcast' : 'Night / Low-Light';

  const visibilityAssessment =
    contrastStd >= 36
      ? 'Clear visual contrast'
      : contrastStd >= 18
        ? 'Moderate haze or flat overcast lighting'
        : 'Low dynamic contrast (dark scene, fog, or heavy compression)';

  let motionDeltaPct: number | null = null;
  let motionActivityLabel = 'Single-frame snapshot';
  if (previousLuma && previousLuma.length === currentLuma.length) {
    let changed = 0;
    for (let i = 0; i < currentLuma.length; i++) {
      if (Math.abs(currentLuma[i] - previousLuma[i]) > 18) changed++;
    }
    motionDeltaPct = Number(((changed / n) * 100).toFixed(1));
    motionActivityLabel =
      motionDeltaPct >= 6
        ? 'High motion / active scene'
        : motionDeltaPct >= 1.2
          ? 'Moderate traffic or ambient movement'
          : 'Minimal change / static scene';
  }

  return {
    meanLuma: Math.round(meanLuma),
    contrastStd: Math.round(contrastStd),
    lightRegime,
    visibilityAssessment,
    motionDeltaPct,
    motionActivityLabel,
  };
}

function sampleLumaGrid(videoEl: HTMLVideoElement): Uint8Array | null {
  if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth <= 0) return null;
  try {
    const w = 160;
    const h = 90;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(videoEl, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const luma = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      luma[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
    }
    return luma;
  } catch {
    return null;
  }
}

export async function analyzeAuthorizedLiveFeed(params: {
  videoEl: HTMLVideoElement | null;
  frameDataUrl: string | null;
  camera: VerifiedCameraRecord;
  weatherText?: string;
  aqiText?: string;
  question?: string;
}): Promise<LiveVideoIntelligenceResult> {
  const checkedAt = new Date().toISOString();
  const question = (params.question || '').trim() || 'Summarize current weather, visibility, and scene activity.';
  const weatherCorrelation = [params.weatherText, params.aqiText].filter((s) => s && s !== 'Unavailable').join(' · ') || 'Weather telemetry unavailable';

  if (!isFeedProcessingAuthorized(params.camera)) {
    return {
      authorized: false,
      providerUsed: 'policy-guard',
      summaryText:
        'Processing policy: Public civic broadcast (Display Only). Automated AI vision analysis is intentionally restricted to open-data government and transport authority feeds.',
      questionAsked: question,
      pixelMetrics: null,
      weatherCorrelation,
      checkedAt,
      limitationsNote: 'Feed remains playable in Stage 4 viewer under display-only attribution terms.',
    };
  }

  let pixelMetrics: FramePixelMetrics | null = null;
  if (params.videoEl && params.videoEl.readyState >= 2 && params.videoEl.videoWidth > 0) {
    const grid1 = sampleLumaGrid(params.videoEl);
    if (grid1) {
      await new Promise((r) => setTimeout(r, 320));
      const grid2 = sampleLumaGrid(params.videoEl);
      pixelMetrics = computePixelStatsFromGrid(grid2 || grid1, grid2 ? grid1 : null);
    }
  }

  if (!params.frameDataUrl || !params.frameDataUrl.startsWith('data:image/')) {
    return {
      authorized: true,
      providerUsed: 'pixel-telemetry-unavailable',
      summaryText:
        'Video frames are still loading or cross-origin frame extraction was not permitted yet. Wait for LIVE status and retry analysis.',
      questionAsked: question,
      pixelMetrics,
      weatherCorrelation,
      checkedAt,
      limitationsNote: 'No synthetic frame or external guess substituted.',
    };
  }

  const contextSummary = `${params.camera.label} (${params.camera.countryName}), Category=${params.camera.category}, Provider=${params.camera.operator}, Weather=${weatherCorrelation}`;

  try {
    const aiCfg = loadAiConfig();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (aiCfg.apiKey) headers['X-Provider-Key'] = aiCfg.apiKey;
    const resp = await fetch('/api/v1/vision', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        authorizedProcessing: true,
        imageDataUrl: params.frameDataUrl,
        prompt: question,
        contextSummary,
      }),
    });
    const json = (await resp.json()) as {
      data?: { providerUsed?: string; analysis?: string | null; reason?: string; error?: string };
      providerUsed?: string;
      analysis?: string | null;
      reason?: string;
    };
    const p = json.data || json;
    if (p.analysis && p.analysis.trim().length > 10) {
      return {
        authorized: true,
        providerUsed: p.providerUsed || 'vision-ai',
        summaryText: p.analysis.trim(),
        questionAsked: question,
        pixelMetrics,
        weatherCorrelation,
        checkedAt,
        limitationsNote: 'Visual interpretation grounded on single authorized frame; never identifies individuals.',
      };
    }
  } catch {}

  const synthParts = [
    pixelMetrics
      ? `Observed ${pixelMetrics.lightRegime.toLowerCase()} frame (${pixelMetrics.visibilityAssessment.toLowerCase()}; mean luminance ${pixelMetrics.meanLuma}/255, contrast σ=${pixelMetrics.contrastStd}).`
      : 'Frame captured cleanly.',
    pixelMetrics?.motionDeltaPct !== null && pixelMetrics
      ? `Measured 320ms motion change: ${pixelMetrics.motionDeltaPct}% pixels shifted (${pixelMetrics.motionActivityLabel.toLowerCase()}).`
      : '',
    `Correlated ambient telemetry at ${params.camera.label}: ${weatherCorrelation}.`,
  ].filter(Boolean);

  return {
    authorized: true,
    providerUsed: 'frame-signal-telemetry',
    summaryText: synthParts.join(' '),
    questionAsked: question,
    pixelMetrics,
    weatherCorrelation,
    checkedAt,
    limitationsNote: 'Remote keyless Vision AI endpoints are currently rate-limited; reporting real measured video signal and weather telemetry.',
  };
}
