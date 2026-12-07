import type { NormalizedAirTrack, GnssIntegrityZone } from '../core/mobility';
import type { SolarPosition, ShadowInverseMatch } from '../core/solar';

function setupHiDpiCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(280, Math.round(rect.width || canvas.clientWidth || 500));
  const h = Math.max(200, Math.round(rect.height || canvas.clientHeight || 300));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function getThemePalette() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  return {
    isLight,
    bg: isLight ? '#f4f6fb' : '#05080d',
    bgRadial: isLight ? '#ffffff' : '#0c1320',
    grid: isLight ? 'rgba(15,23,42,0.08)' : 'rgba(148,163,184,0.09)',
    gridStrong: isLight ? 'rgba(15,23,42,0.22)' : 'rgba(148,163,184,0.22)',
    ink: isLight ? '#0f172a' : '#f1f5f9',
    muted: isLight ? '#64748b' : '#8596ad',
    accent: '#60a5fa',
    cyan: '#38bdf8',
    sage: '#10b981',
    ochre: '#f59e0b',
    vermilion: '#ef4444',
    violet: '#a78bfa',
  };
}

export function drawAirspaceScopeCanvas(
  canvas: HTMLCanvasElement,
  tracks: NormalizedAirTrack[],
  ewZones: GnssIntegrityZone[],
  aisVessels: Array<{ geometry?: { coordinates: [number, number] }; mmsi?: number }>,
  centerLat: number,
  centerLon: number,
  rangeKm = 240,
): void {
  if (!document.body.contains(canvas)) return;
  const s = setupHiDpiCanvas(canvas);
  if (!s) return;
  const { ctx, w, h } = s;
  const pal = getThemePalette();

  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.min(w, h) * 0.42;

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

    // Outer degree compass ticks (every 15 deg, labeled every 45 deg)
    for (let deg = 0; deg < 360; deg += 15) {
      const a = ((deg - 90) * Math.PI) / 180;
      const major = deg % 45 === 0;
      const rIn = major ? maxR - 7 : maxR - 3;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * rIn, cy + Math.sin(a) * rIn);
      ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
      ctx.strokeStyle = major ? pal.gridStrong : pal.grid;
      ctx.lineWidth = major ? 1.4 : 0.9;
      ctx.stroke();

      if (deg % 90 === 0) {
        const lbl = deg === 0 ? '360° N' : deg === 90 ? '090° E' : deg === 180 ? '180° S' : '270° W';
        ctx.fillStyle = pal.muted;
        ctx.font = '600 9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, cx + Math.cos(a) * (maxR + 13), cy + Math.sin(a) * (maxR + 13) + 3);
      }
    }
    ctx.textAlign = 'left';

    // Range rings
    [0.33, 0.66, 1].forEach((f, idx) => {
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * f, 0, Math.PI * 2);
      ctx.strokeStyle = idx === 2 ? pal.gridStrong : pal.grid;
      ctx.lineWidth = idx === 2 ? 1.25 : 1;
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.font = '9.5px "JetBrains Mono", monospace';
      ctx.fillText(`${Math.round(rangeKm * f)}km`, cx + 5, cy - maxR * f + 11);
    });

    // Crosshairs
    ctx.beginPath();
    ctx.moveTo(cx - maxR, cy);
    ctx.lineTo(cx + maxR, cy);
    ctx.moveTo(cx, cy - maxR);
    ctx.lineTo(cx, cy + maxR);
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 0.8;
    ctx.stroke();

    const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
    const project = (lat: number, lon: number): [number, number] | null => {
      const dyKm = (lat - centerLat) * 111.32;
      const dxKm = (lon - centerLon) * 111.32 * cosLat;
      if (Math.hypot(dxKm, dyKm) > rangeKm * 1.1) return null;
      return [cx + (dxKm / rangeKm) * maxR, cy - (dyKm / rangeKm) * maxR];
    };

    // GNSS integrity cells
    for (const z of ewZones) {
      const pt = project(z.lat, z.lon);
      if (!pt) continue;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 22, 0, Math.PI * 2);
      ctx.fillStyle = z.severity === 'HIGH' ? 'rgba(239,68,68,0.16)' : 'rgba(245,158,11,0.14)';
      ctx.fill();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = z.severity === 'HIGH' ? pal.vermilion : pal.ochre;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // AIS vessels inside range
    for (const v of aisVessels.slice(0, 120)) {
      const c = v.geometry?.coordinates;
      if (!c) continue;
      const pt = project(c[1], c[0]);
      if (!pt) continue;
      ctx.fillStyle = pal.sage;
      ctx.fillRect(pt[0] - 2.2, pt[1] - 2.2, 4.4, 4.4);
    }

    // Aircraft diamond chevrons + proportional speed leader
    let drawn = 0;
    for (const ac of tracks.slice(0, 180)) {
      const pt = project(ac.lat, ac.lon);
      if (!pt) continue;
      drawn++;
      const color = ac.phase === 'advisory'
        ? pal.vermilion
        : ac.gpsDegraded
          ? pal.ochre
          : ac.phase === 'cruise'
            ? pal.cyan
            : pal.sage;

      const hdgRad = ((ac.heading - 90) * Math.PI) / 180;
      const len = Math.max(8, Math.min(20, (ac.speedKt || 280) / 32));

      // Leader line
      ctx.beginPath();
      ctx.moveTo(pt[0], pt[1]);
      ctx.lineTo(pt[0] + Math.cos(hdgRad) * len, pt[1] + Math.sin(hdgRad) * len);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Rotated Chevron glyph
      ctx.save();
      ctx.translate(pt[0], pt[1]);
      ctx.rotate(hdgRad + Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(0, -4.5);
      ctx.lineTo(3.4, 3.5);
      ctx.lineTo(0, 1.5);
      ctx.lineTo(-3.4, 3.5);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();

      if (drawn <= 22 || ac.gpsDegraded || ac.phase === 'advisory') {
        const tag = `${ac.callsign} ${Math.round(ac.altFt / 100)}`;
        ctx.font = '9px "JetBrains Mono", monospace';
        const tw = ctx.measureText(tag).width + 6;
        ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.82)' : 'rgba(6,10,16,0.78)';
        ctx.fillRect(pt[0] + 6, pt[1] - 8, tw, 12);
        ctx.fillStyle = color;
        ctx.fillText(tag, pt[0] + 9, pt[1] + 1);
      }
    }

    // Center focus crosshair
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = pal.muted;
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.fillText(`Origin ${centerLat.toFixed(2)}°, ${centerLon.toFixed(2)}° · ${drawn} tracks in range`, 10, h - 10);
}

export function drawOrbitalSkyDomeCanvas(
  canvas: HTMLCanvasElement,
  passes: Array<{ name: string; azimuthDeg: number; elevationDeg: number; dopplerKhz: number; visible: boolean }>,
  sunPos?: SolarPosition,
): void {
  const s = setupHiDpiCanvas(canvas);
  if (!s) return;
  const { ctx, w, h } = s;
  const pal = getThemePalette();

  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.min(w, h) * 0.41;

  const skyGrad = ctx.createRadialGradient(cx, cy, 10, cx, cy, maxR * 1.15);
  skyGrad.addColorStop(0, pal.bgRadial);
  skyGrad.addColorStop(1, pal.bg);
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, h);

  // Elevation circles
  [1, 0.66, 0.33].forEach((f, idx) => {
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * f, 0, Math.PI * 2);
    ctx.strokeStyle = idx === 0 ? pal.gridStrong : pal.grid;
    ctx.lineWidth = idx === 0 ? 1.3 : 0.9;
    ctx.stroke();
    ctx.fillStyle = pal.muted;
    ctx.font = '9.5px "JetBrains Mono", monospace';
    ctx.fillText(`EL ${idx * 30}°`, cx + 4, cy - maxR * f + 11);
  });

  // Azimuthal axes
  for (let d = 0; d < 360; d += 45) {
    const a = ((d - 90) * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
    ctx.strokeStyle = d % 90 === 0 ? pal.gridStrong : pal.grid;
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  ['N 000°', 'E 090°', 'S 180°', 'W 270°'].forEach((dir, idx) => {
    const a = ((idx * 90 - 90) * Math.PI) / 180;
    ctx.fillStyle = pal.ink;
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(dir, cx + Math.cos(a) * (maxR + 14), cy + Math.sin(a) * (maxR + 14) + 3);
  });
  ctx.textAlign = 'left';

  if (sunPos && sunPos.elevationDeg > 0) {
    const r = ((90 - sunPos.elevationDeg) / 90) * maxR;
    const a = ((sunPos.sunAzimuthDeg - 90) * Math.PI) / 180;
    const sx = cx + Math.cos(a) * r;
    const sy = cy + Math.sin(a) * r;

    const sunGlow = ctx.createRadialGradient(sx, sy, 2, sx, sy, 18);
    sunGlow.addColorStop(0, 'rgba(245, 158, 11, 0.85)');
    sunGlow.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = sunGlow;
    ctx.beginPath();
    ctx.arc(sx, sy, 18, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = pal.ochre;
    ctx.fill();
    ctx.fillStyle = pal.ochre;
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.fillText(`SOL ${sunPos.elevationDeg.toFixed(0)}°`, sx + 9, sy + 3);
  }

  for (const p of passes.slice(0, 36)) {
    const clampedEl = Math.max(0, Math.min(90, p.elevationDeg));
    const r = ((90 - clampedEl) / 90) * maxR;
    const a = ((p.azimuthDeg - 90) * Math.PI) / 180;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;

    if (p.visible) {
      // Halo ring
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(167, 139, 250, 0.18)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = pal.violet;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.8;
      ctx.stroke();

      const tag = `${p.name.slice(0, 12)} ${p.dopplerKhz >= 0 ? '+' : ''}${p.dopplerKhz}k`;
      ctx.font = '9px "JetBrains Mono", monospace';
      const tw = ctx.measureText(tag).width + 6;
      ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.85)' : 'rgba(6,10,16,0.82)';
      ctx.fillRect(x + 7, y - 7, tw, 12);
      ctx.fillStyle = pal.ink;
      ctx.fillText(tag, x + 10, y + 2);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, 2, 0, Math.PI * 2);
      ctx.fillStyle = pal.gridStrong;
      ctx.fill();
    }
  }
}

export function drawAsnMeshCanvas(
  canvas: HTMLCanvasElement,
  domain: string,
  ips: string[],
  asnLabels: string[],
  ixps: Array<{ name: string; city?: string }>,
): void {
  const s = setupHiDpiCanvas(canvas);
  if (!s) return;
  const { ctx, w, h } = s;
  const pal = getThemePalette();

  const cx = w * 0.5;
  const cy = h * 0.5;
  const radBg = ctx.createRadialGradient(cx, cy, 8, cx, cy, Math.max(w, h) * 0.65);
  radBg.addColorStop(0, pal.bgRadial);
  radBg.addColorStop(1, pal.bg);
  ctx.fillStyle = radBg;
  ctx.fillRect(0, 0, w, h);

  // Concentric topology tier rings
  [0.24, 0.39].forEach((f) => {
    ctx.beginPath();
    ctx.ellipse(cx, cy, w * f, h * f * 0.9, 0, 0, Math.PI * 2);
    ctx.strokeStyle = pal.grid;
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  });

  const drawNodePill = (x: number, y: number, label: string, color: string, isCore = false) => {
    ctx.beginPath();
    ctx.arc(x, y, isCore ? 13 : 8, 0, Math.PI * 2);
    ctx.fillStyle = `${color}28`;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, isCore ? 7 : 4.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    const text = label.slice(0, 22);
    ctx.font = isCore ? '600 11px "JetBrains Mono", monospace' : '500 9.5px "JetBrains Mono", monospace';
    const tw = ctx.measureText(text).width + 10;
    const rx = Math.max(4, Math.min(w - tw - 4, x - tw / 2));
    const ry = y + (isCore ? 17 : 12);

    ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.9)' : 'rgba(10,14,22,0.88)';
    ctx.strokeStyle = `${color}66`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(rx, ry, tw, 15, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pal.ink;
    ctx.textAlign = 'center';
    ctx.fillText(text, rx + tw / 2, ry + 11);
  };

  const ipSlice = ips.slice(0, 4);
  const asnSlice = asnLabels.slice(0, 4);
  const ixpSlice = ixps.slice(0, 4);

  const peers = [
    ...ipSlice.map((ip, i) => ({
      label: `A ${ip}`,
      color: pal.cyan,
      rx: 0.23,
      ry: 0.25,
      ang: -Math.PI * 0.8 + (i / Math.max(1, ipSlice.length)) * Math.PI * 0.7,
    })),
    ...asnSlice.map((a, i) => ({
      label: a,
      color: pal.ochre,
      rx: 0.37,
      ry: 0.34,
      ang: Math.PI * 0.12 + (i / Math.max(1, asnSlice.length)) * Math.PI * 0.75,
    })),
    ...ixpSlice.map((x, i) => ({
      label: `IXP ${x.name}`,
      color: pal.sage,
      rx: 0.39,
      ry: 0.37,
      ang: Math.PI * 0.9 + (i / Math.max(1, ixpSlice.length)) * Math.PI * 0.75,
    })),
  ];

  // Draw curved glowing peering paths
  for (const p of peers) {
    const px = cx + Math.cos(p.ang) * (w * p.rx);
    const py = cy + Math.sin(p.ang) * (h * p.ry);
    const mx = (cx + px) / 2 + (py - cy) * 0.14;
    const my = (cy + py) / 2 - (px - cx) * 0.14;

    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.quadraticCurveTo(mx, my, px, py);
    ctx.strokeStyle = `${p.color}55`;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    drawNodePill(px, py, p.label, p.color);
  }

  drawNodePill(cx, cy, domain || 'cloudflare.com', pal.violet, true);
  ctx.textAlign = 'left';
}

export function drawSolarShadowRoseCanvas(
  canvas: HTMLCanvasElement,
  sunPos: SolarPosition,
  matches: ShadowInverseMatch[] = [],
): void {
  const s = setupHiDpiCanvas(canvas);
  if (!s) return;
  const { ctx, w, h } = s;
  const pal = getThemePalette();

  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.36;

  const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, r * 1.3);
  grad.addColorStop(0, pal.bgRadial);
  grad.addColorStop(1, pal.bg);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Surveyor protractor ticks
  for (let d = 0; d < 360; d += 10) {
    const a = ((d - 90) * Math.PI) / 180;
    const major = d % 30 === 0;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (r - (major ? 8 : 4)), cy + Math.sin(a) * (r - (major ? 8 : 4)));
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    ctx.strokeStyle = major ? pal.gridStrong : pal.grid;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = pal.gridStrong;
  ctx.lineWidth = 1.3;
  ctx.stroke();

  ['N', 'E', 'S', 'W'].forEach((dir, idx) => {
    const a = ((idx * 90 - 90) * Math.PI) / 180;
    ctx.fillStyle = pal.ink;
    ctx.font = '600 10.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(dir, cx + Math.cos(a) * (r + 14), cy + Math.sin(a) * (r + 14) + 4);
  });
  ctx.textAlign = 'left';

  // Inverse candidate probability arc hits
  for (const m of matches.slice(0, 6)) {
    const sa = ((m.sunAzimuthDeg + 180 - 90) * Math.PI) / 180;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(sa) * r, cy + Math.sin(sa) * r, 4, 0, Math.PI * 2);
    ctx.fillStyle = pal.violet;
    ctx.fill();
  }

  const sunAng = ((sunPos.sunAzimuthDeg - 90) * Math.PI) / 180;
  const shdAng = ((sunPos.shadowAzimuthDeg - 90) * Math.PI) / 180;

  // Translucent shadow uncertainty wedge cone
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, r * 0.92, shdAng - 0.14, shdAng + 0.14);
  ctx.closePath();
  ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
  ctx.fill();

  // Solar illumination vector
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(sunAng) * r, cy + Math.sin(sunAng) * r);
  ctx.strokeStyle = pal.ochre;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Cast shadow centerline
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(shdAng) * r, cy + Math.sin(shdAng) * r);
  ctx.strokeStyle = pal.cyan;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fillStyle = pal.ink;
  ctx.fill();

  ctx.fillStyle = pal.ochre;
  ctx.font = '600 10.5px "JetBrains Mono", monospace';
  ctx.fillText(`SUN AZ ${sunPos.sunAzimuthDeg}° · EL ${sunPos.elevationDeg}°`, 12, 20);
  ctx.fillStyle = pal.cyan;
  ctx.fillText(`SHADOW AZ ${sunPos.shadowAzimuthDeg}° · L/H ${sunPos.shadowRatio ?? 'Grazing'}`, 12, h - 10);
}

export function drawRfTerrainProfileCanvas(
  canvas: HTMLCanvasElement,
  elevationsM: number[],
  distanceKm: number,
  losClear: boolean,
): void {
  const s = setupHiDpiCanvas(canvas);
  if (!s) return;
  const { ctx, w, h } = s;
  const pal = getThemePalette();

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const vals = elevationsM.length >= 2 ? elevationsM : [10, 10];
  const rEffM = 6371_000 * (4 / 3);
  const dTotalM = Math.max(1000, distanceKm * 1000);

  // Include 4/3-Earth curvature bulge in plotted terrain heights
  const curvedTerrain = vals.map((e, i) => {
    const f = i / Math.max(1, vals.length - 1);
    const bulge = (f * dTotalM * ((1 - f) * dTotalM)) / (2 * rEffM);
    return e + bulge;
  });

  const maxE = Math.max(...curvedTerrain, vals[0] + 55, vals[vals.length - 1] + 55) * 1.16;
  const minE = Math.min(...vals, 0);
  const span = Math.max(60, maxE - minE);
  const padL = 18;
  const padR = 18;
  const padT = 26;
  const padB = 22;

  const xy = (i: number, e: number): [number, number] => [
    padL + (i / (vals.length - 1)) * (w - padL - padR),
    h - padB - ((e - minE) / span) * (h - padT - padB),
  ];

  // Filled mountain DEM terrain polygon w/ 4/3 curvature bulge
  const terGrad = ctx.createLinearGradient(0, padT, 0, h - padB);
  terGrad.addColorStop(0, 'rgba(96, 165, 250, 0.36)');
  terGrad.addColorStop(1, 'rgba(96, 165, 250, 0.04)');

  ctx.beginPath();
  ctx.moveTo(padL, h - padB);
  curvedTerrain.forEach((e, i) => {
    const [x, y] = xy(i, e);
    ctx.lineTo(x, y);
  });
  ctx.lineTo(w - padR, h - padB);
  ctx.closePath();
  ctx.fillStyle = terGrad;
  ctx.fill();

  ctx.beginPath();
  curvedTerrain.forEach((e, i) => {
    const [x, y] = xy(i, e);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = pal.accent;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Direct RF beam + Fresnel ellipsoid envelope
  const h1 = vals[0] + 45;
  const h2 = vals[vals.length - 1] + 35;
  const [x1, y1] = xy(0, h1);
  const [x2, y2] = xy(vals.length - 1, h2);

  // Fresnel envelope lower curve
  ctx.beginPath();
  for (let i = 0; i < vals.length; i++) {
    const f = i / Math.max(1, vals.length - 1);
    const losH = h1 + f * (h2 - h1);
    const fRadius = Math.sqrt(Math.max(0, 0.125 * f * dTotalM * (1 - f))) * 0.6;
    const [fx, fy] = xy(i, losH - fRadius);
    if (i === 0) ctx.moveTo(fx, fy);
    else ctx.lineTo(fx, fy);
  }
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = losClear ? pal.sage : pal.vermilion;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = pal.ink;
  ctx.font = '600 10px "JetBrains Mono", monospace';
  ctx.fillText(
    `4/3-EARTH RF PATH: ${distanceKm.toFixed(1)} km · PEAK ${Math.round(Math.max(...curvedTerrain))} m ASL · ${losClear ? 'FRESNEL CLEAR' : 'TERRAIN PINCH'}`,
    padL,
    15,
  );
}
