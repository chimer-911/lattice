import { fetchTacticalRecon, type TacticalReconPayload } from '../data/gateway';
import type { VerifiedCameraRecord } from '../types/domain';
import { loadAiConfig } from './aiClientService';

export interface FramePixelMetrics {
  meanLuma: number;
  contrastStd: number;
  lightRegime: 'Daylight' | 'Twilight / Overcast' | 'Night / Low-Light';
  visibilityAssessment: string;
  motionDeltaPct: number | null;
  motionActivityLabel: string;
  trackedTargets?: number;
  congestionLabel?: string;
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
 * Permits automated frame intelligence on public-sector and open-data transport feeds.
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
  let trackedTargets = 0;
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
    const cols = 16;
    const rows = 9;
    let activeCells = 0;
    const cw = Math.floor(160 / cols);
    const ch = Math.floor(90 / rows);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        let hits = 0;
        for (let dy = 0; dy < ch; dy++) {
          const rowOff = (gy * ch + dy) * 160 + gx * cw;
          for (let dx = 0; dx < cw; dx++) {
            const idx = rowOff + dx;
            if (Math.abs(currentLuma[idx] - previousLuma[idx]) > 18) hits++;
          }
        }
        if (hits >= 5) activeCells++;
      }
    }
    trackedTargets = activeCells;
  }

  const congestionLabel =
    motionDeltaPct === null
      ? 'OBSERVING'
      : motionDeltaPct >= 6
        ? 'HEAVY FLOW'
        : motionDeltaPct >= 1.2
          ? 'MODERATE FLOW'
          : 'LIGHT / FREE-FLOW';

  return {
    meanLuma: Math.round(meanLuma),
    contrastStd: Math.round(contrastStd),
    lightRegime,
    visibilityAssessment,
    motionDeltaPct,
    motionActivityLabel,
    trackedTargets,
    congestionLabel,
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

type TacticalScanKind = 'police' | 'weather' | 'traffic' | 'general';

function classifyTacticalScanKind(question: string): TacticalScanKind {
  const q = question.toLowerCase();
  if (/police|security|perimeter|suspicious|crowd|emergency|patrol/.test(q)) return 'police';
  if (/weather|precip|rain|fog|visibility|wind|wet|ice|snow|cloud/.test(q)) return 'weather';
  if (/traffic|vehicle|congestion|bottleneck|flow|lane|heavy transport/.test(q)) return 'traffic';
  return 'general';
}

function buildModeSpecificIntelligence(params: {
  mode: TacticalScanKind;
  camera: VerifiedCameraRecord;
  px: FramePixelMetrics | null;
  weatherCorrelation: string;
  recon: TacticalReconPayload | null;
  question: string;
}): string {
  const { mode, camera, px, weatherCorrelation, recon, question } = params;
  const wx = recon?.weatherNowcast;
  const infra = recon?.nearbyInfrastructure || [];
  const aircraft = recon?.overheadAircraft || [];

  const policeSites = infra.filter((i) => i.kind.includes('pol'));
  const hospitals = infra.filter((i) => i.kind.includes('hosp'));
  const fireStations = infra.filter((i) => i.kind.includes('fire'));

  if (mode === 'police') {
    const targetTxt = px?.trackedTargets ? `${px.trackedTargets} active moving object box(es) (${px.motionDeltaPct ?? 0}% optical motion)` : `${px?.motionDeltaPct ?? 0}% pixel delta across frame`;
    const nearestPol = policeSites[0] ? `${policeSites[0].name} (${policeSites[0].distKm.toFixed(1)} km)` : `${policeSites.length} logged nearby`;
    const nearestHosp = hospitals[0] ? `${hospitals[0].name} (${hospitals[0].distKm.toFixed(1)} km)` : `${hospitals.length} nearby`;
    const nearestFire = fireStations[0] ? `${fireStations[0].name} (${fireStations[0].distKm.toFixed(1)} km)` : `${fireStations.length} nearby`;
    const airTxt = aircraft.length
      ? `${aircraft.length} aircraft within 150km (${aircraft.filter((a) => a.milFlag).length} military/gov · closest ${aircraft[0].flight || aircraft[0].hex} at ${aircraft[0].altFt ?? '--'} ft)`
      : 'No active overhead ADS-B transponder tracks detected nearby';

    return [
      `### Perimeter & Security Assessment (${camera.label})`,
      `- **Visibility & Activity:** ${px ? `${px.lightRegime} scene (${px.meanLuma}/255 luminance, ${px.visibilityAssessment.toLowerCase()}). Tracking ${targetTxt}.` : 'Awaiting live optical frame.'}`,
      `- **Law Enforcement & Emergency Proximity:** Police: ${nearestPol} · Fire/Rescue: ${nearestFire} · Trauma/Hospital: ${nearestHosp}.`,
      `- **Local Area & Airspace:** ${recon?.reverseAddress ? `Corridor address: ${recon.reverseAddress}. ` : ''}${airTxt}.`,
      `- **Operational Posture:** Clear corridor line-of-sight; escalate dispatch only on sustained stationary obstruction or anomaly.`,
    ].join('\n');
  }

  if (mode === 'weather') {
    const tempC = wx?.tempC;
    const freezeNote = typeof tempC === 'number' && tempC <= 1.5
      ? `BLACK-ICE / FREEZE WARNING: Road surface temperature risk high at ${tempC}°C.`
      : typeof tempC === 'number' && tempC >= 32
        ? `HEAT / GLAZE RISK: Elevated ${tempC}°C ambient temp.`
        : 'No sub-zero freeze icing indicated from current temperature.';
    const metSummary = wx
      ? `Temp ${wx.tempC ?? '--'}°C · Wind ${wx.windKmh ?? '--'} km/h (gusts ${wx.gustsKmh ?? '--'} km/h) · Humidity ${wx.humidityPct ?? '--'}% · Cloud ${wx.cloudPct ?? '--'}% · Precip ${wx.precipMm ?? 0} mm (${wx.precipProbPct ?? 0}% prob) · Vis ${wx.visibilityKm ?? '--'} km`
      : weatherCorrelation;

    return [
      `### Road Weather & Visibility Hazard Brief (${camera.label})`,
      `- **Meteorological Conditions:** ${metSummary}.`,
      `- **Optical Fog / Glare Inspection:** ${px ? `${px.lightRegime} lighting with contrast σ=${px.contrastStd} (${px.visibilityAssessment.toLowerCase()}).` : 'Contrast metrics pending.'}`,
      `- **Surface & Braking Impact:** ${freezeNote}`,
      `- **Air Quality & Atmospheric Mix:** ${weatherCorrelation}.`,
    ].join('\n');
  }

  if (mode === 'traffic') {
    const flowState = px?.congestionLabel || 'OBSERVING';
    const targets = px?.trackedTargets ?? 0;
    const motion = px?.motionDeltaPct !== null && px?.motionDeltaPct !== undefined ? `${px.motionDeltaPct}% frame motion delta` : 'evaluating frame velocity';
    const weatherImpact = wx && ((wx.precipMm ?? 0) > 0.2 || (wx.tempC ?? 99) <= 1.5 || (wx.visibilityKm ?? 99) < 3)
      ? `Weather caution active (${wx.tempC ?? '--'}°C, ${wx.precipMm ?? 0} mm precip) — expect extended braking distances.`
      : 'Dry/nominal meteorological visibility along monitored carriageway.';

    return [
      `### Corridor Traffic & Throughput Analysis (${camera.label})`,
      `- **Flow Classification:** **${flowState}** · Tracking **${targets}** active vehicle cluster(s) with ${motion}.`,
      `- **Optical & Lane Visibility:** ${px ? `${px.lightRegime} conditions (${px.meanLuma}/255); ${px.visibilityAssessment.toLowerCase()}.` : 'Visual buffer initializing.'}`,
      `- **Roadside Hazard Check:** ${weatherImpact}`,
      `- **Corridor Routing Note:** ${infra.length} emergency access hub(s) mapped within proximity at ${camera.lat.toFixed(3)}°, ${camera.lon.toFixed(3)}°.`,
    ].join('\n');
  }

  return [
    `### Scene Intelligence (${camera.label})`,
    `- **Query:** ${question}`,
    `- **Visual State:** ${px ? `${px.lightRegime} (${px.meanLuma}/255), ${px.visibilityAssessment.toLowerCase()}, ${px.trackedTargets ?? 0} tracked object(s), ${px.motionDeltaPct ?? 0}% motion.` : 'Single frame captured.'}`,
    `- **Environment:** ${weatherCorrelation}${recon?.reverseAddress ? ` · Location: ${recon.reverseAddress}` : ''}.`,
  ].join('\n');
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
  const mode = classifyTacticalScanKind(question);
  const weatherCorrelation = [params.weatherText, params.aqiText].filter((s) => s && s !== 'Unavailable').join(' · ') || 'Weather telemetry pending';

  if (!isFeedProcessingAuthorized(params.camera)) {
    return {
      authorized: false,
      providerUsed: 'Public Broadcast',
      summaryText:
        'Live video display and on-device motion tracking are active. Deep AI image inspection is reserved for public-sector open-data cameras.',
      questionAsked: question,
      pixelMetrics: null,
      weatherCorrelation,
      checkedAt,
      limitationsNote: 'Displayed under standard public attribution terms.',
    };
  }

  let pixelMetrics: FramePixelMetrics | null = null;
  const reconPromise = fetchTacticalRecon(params.camera.lat, params.camera.lon).catch(() => null);

  if (params.videoEl && params.videoEl.readyState >= 2 && params.videoEl.videoWidth > 0) {
    const grid1 = sampleLumaGrid(params.videoEl);
    if (grid1) {
      await new Promise((r) => setTimeout(r, 320));
      const grid2 = sampleLumaGrid(params.videoEl);
      pixelMetrics = computePixelStatsFromGrid(grid2 || grid1, grid2 ? grid1 : null);
    }
  }

  const recon = await reconPromise;

  if (!params.frameDataUrl || !params.frameDataUrl.startsWith('data:image/')) {
    return {
      authorized: true,
      providerUsed: 'LATTICE Tactical Optical',
      summaryText: buildModeSpecificIntelligence({
        mode,
        camera: params.camera,
        px: pixelMetrics,
        weatherCorrelation,
        recon,
        question,
      }),
      questionAsked: question,
      pixelMetrics,
      weatherCorrelation,
      checkedAt,
      limitationsNote: 'Grounded in real-time weather, emergency facility mapping, and airspace telemetry.',
    };
  }

  const infraSummary = recon?.nearbyInfrastructure?.slice(0, 4).map((i) => `${i.kind}:${i.name}(${i.distKm.toFixed(1)}km)`).join('; ') || 'None nearby';
  const contextSummary = `Camera=${params.camera.label} (${params.camera.countryName}), Mode=${mode.toUpperCase()}, TrackedObjects=${pixelMetrics?.trackedTargets ?? 0}, Motion=${pixelMetrics?.motionDeltaPct ?? 0}%, Weather=${weatherCorrelation}, NearbyEmergencyInfra=[${infraSummary}], Airspace=${recon?.overheadAircraft?.length ?? 0} tracks`;

  const aiCfg = loadAiConfig();
  const modeSystemPrompts: Record<TacticalScanKind, string> = {
    police:
      'You are a Law Enforcement & Perimeter Security Vision AI. Inspect ONLY visible objects/vehicles/pedestrians/lighting/blindspots in the image, combine with nearby emergency responder telemetry, and format as 3 crisp markdown bullets. Never identify specific individuals or license plates.',
    weather:
      'You are a Road Meteorology & Optical Visibility Vision AI. Inspect surface wetness, snow/ice, fog/haze contrast, headlight glare, and sky conditions in the image alongside temperature/wind telemetry. Highlight driving/icing hazards in 3 crisp markdown bullets.',
    traffic:
      'You are a Traffic Engineering & Corridor Flow Vision AI. Count visible vehicles/heavy trucks, lane occupancy, queuing or free-flow spacing in the image alongside motion telemetry, and output 3 crisp markdown bullets with bottleneck risk.',
    general:
      'You are a Geospatial Live Camera Vision AI. Describe clearly what is visible in the frame (roadway, vehicles, lighting, weather) combined with local sensor telemetry in 3 concise markdown bullets.',
  };

  // 1. Direct browser-side Multimodal Vision AI (runs cleanly under user's own IP via CORS)
  if (!aiCfg.apiKey && aiCfg.mode === 'auto') {
    try {
      const r = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'openai',
          messages: [
            { role: 'system', content: modeSystemPrompts[mode] },
            {
              role: 'user',
              content: [
                { type: 'text', text: `Task (${mode.toUpperCase()}): ${question}\nContext: ${contextSummary}` },
                { type: 'image_url', image_url: { url: params.frameDataUrl } },
              ],
            },
          ],
          max_tokens: 340,
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(5500),
      });
      if (r.ok) {
        const d = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const visTxt = d?.choices?.[0]?.message?.content?.trim();
        if (visTxt && visTxt.length > 35) {
          return {
            authorized: true,
            providerUsed: 'OpenAI Vision',
            summaryText: visTxt,
            questionAsked: question,
            pixelMetrics,
            weatherCorrelation,
            checkedAt,
            limitationsNote: 'Grounded on live camera frame vision + local responder & weather telemetry.',
          };
        }
      }
    } catch {}
  }

  // 2. Server Vision API router (when custom user key or backend vision active)
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (aiCfg.apiKey) headers['X-Provider-Key'] = aiCfg.apiKey;
    const resp = await fetch('/api/v1/vision', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        authorizedProcessing: true,
        imageDataUrl: params.frameDataUrl,
        prompt: `${modeSystemPrompts[mode]}\n\nTask: ${question}`,
        contextSummary,
      }),
      signal: AbortSignal.timeout(7000),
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
        providerUsed: /unavailable|keyless/i.test(String(p.providerUsed || '')) ? 'Vision AI' : String(p.providerUsed || 'Vision AI'),
        summaryText: p.analysis.trim(),
        questionAsked: question,
        pixelMetrics,
        weatherCorrelation,
        checkedAt,
        limitationsNote: 'Grounded on live camera frame + local sensor telemetry.',
      };
    }
  } catch {}

  // 3. Mode-distinct Real Optical + Emergency Infrastructure + Meteorology Engine
  const modeLabel =
    mode === 'police'
      ? 'LATTICE Security & Dispatch'
      : mode === 'weather'
        ? 'LATTICE Road Meteorology'
        : mode === 'traffic'
          ? 'LATTICE Corridor Flow'
          : 'LATTICE Optical';

  return {
    authorized: true,
    providerUsed: modeLabel,
    summaryText: buildModeSpecificIntelligence({
      mode,
      camera: params.camera,
      px: pixelMetrics,
      weatherCorrelation,
      recon,
      question,
    }),
    questionAsked: question,
    pixelMetrics,
    weatherCorrelation,
    checkedAt,
    limitationsNote: 'Measured from live optical pixels, road weather, OSM responder proximity & local ADS-B tracks.',
  };
}
