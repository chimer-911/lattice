export interface ChartSeries {
  label: string;
  values: number[];
  color: string;
}

function buildSmoothPath(pts: Array<[number, number]>): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

let chartUid = 0;

export function renderSvgLineChart(params: {
  series: ChartSeries[];
  labels?: string[];
  unit?: string;
  height?: number;
  eventMarkerIdx?: number;
  eventMarkerLabel?: string;
}): string {
  const valid = params.series.filter((s) => s.values.length >= 2);
  if (!valid.length) {
    return `<div class="gap-callout">Insufficient historical points retrieved to plot series.</div>`;
  }

  const uid = ++chartUid;
  const w = 660;
  const h = params.height || 168;
  const padL = 12;
  const padR = 66;
  const padT = 22;
  const padB = 26;

  const allVals = valid.flatMap((s) => s.values);
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const margin = Math.max(0.01, (rawMax - rawMin) * 0.08);
  const minV = rawMin - margin;
  const maxV = rawMax + margin;
  const span = Math.max(1e-6, maxV - minV);
  const midV = (minV + maxV) / 2;

  const defs: string[] = [];
  const bodies: string[] = [];
  const dots: string[] = [];

  valid.forEach((s, idx) => {
    const pts: Array<[number, number]> = s.values.map((v, i) => [
      padL + (i / (s.values.length - 1)) * (w - padL - padR),
      h - padB - ((v - minV) / span) * (h - padT - padB),
    ]);
    const pathD = buildSmoothPath(pts);
    const areaD = `${pathD} L ${pts[pts.length - 1][0].toFixed(1)},${h - padB} L ${pts[0][0].toFixed(1)},${h - padB} Z`;
    const gid = `rcg_${uid}_${idx}`;
    defs.push(
      `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${s.color}" stop-opacity="${idx === 0 ? 0.28 : 0.12}"/><stop offset="100%" stop-color="${s.color}" stop-opacity="0.0"/></linearGradient>`,
    );
    bodies.push(`<path d="${areaD}" fill="url(#${gid})"/>`);
    bodies.push(`<path d="${pathD}" fill="none" stroke="${s.color}" stroke-width="${idx === 0 ? 2.2 : 1.7}" stroke-linecap="round"/>`);
    const last = pts[pts.length - 1];
    dots.push(
      `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4" fill="${s.color}" fill-opacity="0.28"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.3" fill="${s.color}" stroke="#06080b" stroke-width="1"/>`,
    );
  });

  let markerHtml = '';
  if (params.eventMarkerIdx !== undefined && valid[0].values.length > 1) {
    const mx = padL + (params.eventMarkerIdx / (valid[0].values.length - 1)) * (w - padL - padR);
    markerHtml = `
      <line x1="${mx.toFixed(1)}" y1="${padT - 6}" x2="${mx.toFixed(1)}" y2="${h - padB}" stroke="#f5a524" stroke-dasharray="3 3" stroke-opacity="0.85"/>
      <text x="${Math.min(w - padR - 95, mx + 5).toFixed(1)}" y="${padT - 4}" fill="#f5a524" font-size="10" font-family="JetBrains Mono, monospace">${params.eventMarkerLabel || ''}</text>
    `;
  }

  const fmtAxis = (v: number) =>
    Math.abs(v) >= 1e9
      ? `${(v / 1e9).toFixed(2)}B`
      : Math.abs(v) >= 1e6
        ? `${(v / 1e6).toFixed(1)}M`
        : Math.abs(v) >= 1000
          ? `${(v / 1000).toFixed(1)}k`
          : v.toFixed(1);
  const legend = valid
    .map(
      (s) =>
        `<span style="display:inline-flex;align-items:center;gap:6px;margin-right:14px;"><span style="width:9px;height:9px;border-radius:2px;background:${s.color};display:inline-block;"></span><span style="font-size:12px;">${s.label}: <strong class="mono" style="color:var(--ink);">${s.values[s.values.length - 1].toLocaleString(undefined, { maximumFractionDigits: 2 })}${params.unit ? ' ' + params.unit : ''}</strong></span></span>`,
    )
    .join('');

  const leftLbl = params.labels?.[0] || '';
  const midLbl = params.labels && params.labels.length > 4 ? params.labels[Math.floor(params.labels.length / 2)] : '';
  const rightLbl = params.labels?.[params.labels.length - 1] || '';

  return `
    <div class="chart-box elevated-chart">
      <div style="color:var(--ink-2);margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
        <div>${legend}</div>
        <span class="mono" style="font-size:10.5px;color:var(--muted);">RANGE ${rawMin.toFixed(1)} – ${rawMax.toFixed(1)}</span>
      </div>
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:${h}px;display:block;">
        <defs>${defs.join('')}</defs>
        <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="var(--hairline)" stroke-dasharray="2 3"/>
        <line x1="${padL}" y1="${(padT + h - padB) / 2}" x2="${w - padR}" y2="${(padT + h - padB) / 2}" stroke="var(--hairline)" stroke-dasharray="2 3"/>
        <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="var(--hairline-hi)"/>
        <text x="${w - padR + 6}" y="${padT + 3}" fill="var(--muted)" font-size="9.5" font-family="JetBrains Mono, monospace">${fmtAxis(maxV)}</text>
        <text x="${w - padR + 6}" y="${(padT + h - padB) / 2 + 3}" fill="var(--muted)" font-size="9.5" font-family="JetBrains Mono, monospace">${fmtAxis(midV)}</text>
        <text x="${w - padR + 6}" y="${h - padB + 3}" fill="var(--muted)" font-size="9.5" font-family="JetBrains Mono, monospace">${fmtAxis(minV)}</text>
        ${markerHtml}
        ${bodies.join('')}
        ${dots.join('')}
        ${leftLbl ? `<text x="${padL}" y="${h - 6}" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${leftLbl}</text>` : ''}
        ${midLbl ? `<text x="${(w - padR + padL) / 2}" y="${h - 6}" text-anchor="middle" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${midLbl}</text>` : ''}
        ${rightLbl ? `<text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${rightLbl}</text>` : ''}
      </svg>
    </div>
  `;
}
