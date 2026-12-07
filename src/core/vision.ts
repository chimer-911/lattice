export type VisionShaderMode = 'normal' | 'motion' | 'sobel';

export interface FrameTelemetry {
  motionPct: number;
  entropyBits: number;
  meanLuma: number;
}

export interface OpticalVector {
  x: number;
  y: number;
  dx: number;
  dy: number;
  mag: number;
}

export interface DetectedObject {
  class: string;
  score: number;
  bbox: [number, number, number, number];
}

const PRIVACY_REDACT_CLASSES = new Set(['person', 'human']);

export function processFramePixels(
  curr: Uint8ClampedArray,
  prev: Uint8ClampedArray | null,
  width: number,
  height: number,
  mode: VisionShaderMode,
): { out: Uint8ClampedArray; telemetry: FrameTelemetry } {
  const len = width * height * 4;
  const out = new Uint8ClampedArray(len);
  const hist = new Uint32Array(16);
  let sumLuma = 0;
  let movedPx = 0;
  const pxCount = width * height;

  if (mode === 'normal' && !prev) {
    out.set(curr);
  }

  for (let i = 0, p = 0; i < len; i += 4, p++) {
    const r = curr[i];
    const g = curr[i + 1];
    const b = curr[i + 2];
    const y = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
    sumLuma += y;
    hist[y >> 4]++;

    let delta = 0;
    if (prev && prev.length === len) {
      const py = 0.299 * prev[i] + 0.587 * prev[i + 1] + 0.114 * prev[i + 2];
      delta = Math.abs(y - py);
      if (delta > 16) movedPx++;
    }

    if (mode === 'normal') {
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    } else if (mode === 'motion') {
      const m = delta > 14 ? Math.min(255, delta * 3.2) : 0;
      out[i] = m;
      out[i + 1] = Math.round(y * 0.28 + m * 0.45);
      out[i + 2] = Math.round(y * 0.36);
      out[i + 3] = 255;
    } else if (mode === 'sobel') {
      const col = p % width;
      const row = (p / width) | 0;
      let edge = 0;
      if (col > 0 && col < width - 1 && row > 0 && row < height - 1) {
        const right = 0.299 * curr[i + 4] + 0.587 * curr[i + 5] + 0.114 * curr[i + 6];
        const left = 0.299 * curr[i - 4] + 0.587 * curr[i - 3] + 0.114 * curr[i - 2];
        const downIdx = i + width * 4;
        const upIdx = i - width * 4;
        const down = 0.299 * curr[downIdx] + 0.587 * curr[downIdx + 1] + 0.114 * curr[downIdx + 2];
        const up = 0.299 * curr[upIdx] + 0.587 * curr[upIdx + 1] + 0.114 * curr[upIdx + 2];
        edge = Math.min(255, Math.hypot(right - left, down - up) * 1.45);
      }
      out[i] = Math.round(edge * 0.45);
      out[i + 1] = Math.round(edge * 0.72);
      out[i + 2] = Math.round(edge);
      out[i + 3] = 255;
    }
  }

  let entropy = 0;
  for (let b = 0; b < 16; b++) {
    const prob = hist[b] / Math.max(1, pxCount);
    if (prob > 0) entropy -= prob * Math.log2(prob);
  }

  return {
    out,
    telemetry: {
      motionPct: Number(((movedPx / Math.max(1, pxCount)) * 100).toFixed(2)),
      entropyBits: Number(entropy.toFixed(2)),
      meanLuma: Math.round(sumLuma / Math.max(1, pxCount)),
    },
  };
}

export function computeOpticalFlowVectors(
  curr: Uint8ClampedArray,
  prev: Uint8ClampedArray | null,
  width: number,
  height: number,
  gridStep = 24,
): OpticalVector[] {
  if (!prev || prev.length !== curr.length) return [];
  const vecs: OpticalVector[] = [];
  const lumaAt = (buf: Uint8ClampedArray, x: number, y: number): number => {
    const idx = (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * 4;
    return 0.299 * buf[idx] + 0.587 * buf[idx + 1] + 0.114 * buf[idx + 2];
  };

  for (let y = gridStep; y < height - gridStep; y += gridStep) {
    for (let x = gridStep; x < width - gridStep; x += gridStep) {
      let gx = 0;
      let gy = 0;
      let gt = 0;
      for (let dy = -2; dy <= 2; dy += 2) {
        for (let dx = -2; dx <= 2; dx += 2) {
          const ix = (lumaAt(curr, x + dx + 1, y + dy) - lumaAt(curr, x + dx - 1, y + dy)) * 0.5;
          const iy = (lumaAt(curr, x + dx, y + dy + 1) - lumaAt(curr, x + dx, y + dy - 1)) * 0.5;
          const it = lumaAt(curr, x + dx, y + dy) - lumaAt(prev, x + dx, y + dy);
          gx += ix * it;
          gy += iy * it;
          gt += ix * ix + iy * iy;
        }
      }
      if (gt < 160) continue;
      const vx = Math.max(-14, Math.min(14, -(gx / (gt + 40)) * 2.5));
      const vy = Math.max(-14, Math.min(14, -(gy / (gt + 40)) * 2.5));
      const mag = Math.hypot(vx, vy);
      if (mag > 1.35) {
        vecs.push({ x, y, dx: Number(vx.toFixed(1)), dy: Number(vy.toFixed(1)), mag: Number(mag.toFixed(1)) });
      }
    }
  }
  return vecs.slice(0, 120);
}

let cocoModelPromise: Promise<{ detect: (el: HTMLCanvasElement) => Promise<DetectedObject[]> }> | null = null;
let mobilenetPromise: Promise<{ classify: (el: HTMLCanvasElement, topK?: number) => Promise<Array<{ className: string; probability: number }>> }> | null = null;

function loadExternalScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

export async function detectTransitVehicles(
  canvas: HTMLCanvasElement,
): Promise<{ objects: DetectedObject[]; vehicleCount: number }> {
  if (typeof window === 'undefined') return { objects: [], vehicleCount: 0 };
  if (!cocoModelPromise) {
    cocoModelPromise = (async () => {
      await loadExternalScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
      await loadExternalScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
      const w = window as unknown as { cocoSsd?: { load: () => Promise<{ detect: (el: HTMLCanvasElement) => Promise<DetectedObject[]> }> } };
      if (!w.cocoSsd) throw new Error('COCO-SSD global unavailable');
      return w.cocoSsd.load();
    })();
  }
  const model = await cocoModelPromise;
  if (!model) return { objects: [], vehicleCount: 0 };
  const raw = await model.detect(canvas);
  // Privacy guard: omit person detections completely
  const objects = raw.filter((o) => !PRIVACY_REDACT_CLASSES.has(o.class.toLowerCase()) && o.score >= 0.42);
  const transitSet = new Set(['car', 'truck', 'bus', 'motorcycle', 'bicycle', 'train', 'boat', 'airplane']);
  const vehicleCount = objects.filter((o) => transitSet.has(o.class.toLowerCase())).length;
  return { objects, vehicleCount };
}

export async function classifySceneMobilenet(
  canvas: HTMLCanvasElement,
): Promise<Array<{ label: string; score: number }>> {
  if (typeof window === 'undefined') return [];
  if (!mobilenetPromise) {
    mobilenetPromise = (async () => {
      await loadExternalScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
      await loadExternalScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/mobilenet@2.1.1/dist/mobilenet.min.js');
      const w = window as unknown as {
        mobilenet?: { load: () => Promise<{ classify: (el: HTMLCanvasElement, k?: number) => Promise<Array<{ className: string; probability: number }>> }> };
      };
      if (!w.mobilenet) throw new Error('MobileNet global unavailable');
      return w.mobilenet.load();
    })();
  }
  const model = await mobilenetPromise;
  if (!model) return [];
  const preds = await model.classify(canvas, 3);
  return preds.map((p) => ({ label: p.className, score: Number((p.probability * 100).toFixed(1)) }));
}
