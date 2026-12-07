import type { OntologyEdge, OntologyNode } from '../types/domain';

interface PositionedNode extends OntologyNode {
  x: number;
  y: number;
  w: number;
  h: number;
}

const LANE_LABELS = ['FOCUS / EVENT', 'GEOGRAPHY', 'CONNECTED SYSTEMS', 'PROVENANCE'];

const COLOR_MAP: Record<string, string> = {
  accent: '#60a5fa',
  sage: '#10b981',
  ochre: '#f59e0b',
  vermilion: '#ef4444',
  violet: '#a78bfa',
  muted: '#748298',
};

function wrapTwoLines(text: string, maxChars: number): string[] {
  const s = String(text || '').trim();
  if (s.length <= maxChars) return [s];
  const words = s.split(/\s+/);
  let l1 = '';
  let i = 0;
  while (i < words.length && (l1 ? l1.length + 1 + words[i].length : words[i].length) <= maxChars) {
    l1 = l1 ? `${l1} ${words[i]}` : words[i];
    i++;
  }
  if (!l1) {
    return [s.slice(0, maxChars - 1) + '…', s.slice(maxChars - 1, maxChars * 2 - 2) + (s.length > maxChars * 2 - 2 ? '…' : '')];
  }
  const rest = words.slice(i).join(' ');
  if (!rest) return [l1];
  return [l1, rest.length > maxChars ? `${rest.slice(0, maxChars - 1)}…` : rest];
}

export class RelationshipGraphCanvas {
  private canvas: HTMLCanvasElement | null = null;
  private positioned: PositionedNode[] = [];
  private edges: OntologyEdge[] = [];
  private hoveredId: string | null = null;
  private connectedIds = new Set<string>();
  private onSelectNode: (node: OntologyNode) => void;
  private onHoverNode?: (node: OntologyNode | null) => void;

  constructor(
    onSelectNode: (node: OntologyNode) => void,
    onHoverNode?: (node: OntologyNode | null) => void,
  ) {
    this.onSelectNode = onSelectNode;
    this.onHoverNode = onHoverNode;
  }

  attach(canvas: HTMLCanvasElement, nodes: OntologyNode[], edges: OntologyEdge[]): void {
    this.canvas = canvas;
    this.edges = edges;
    this.layout(nodes);
    this.render();

    canvas.onmousemove = (ev) => {
      const hit = this.hitTest(ev);
      const next = hit?.id ?? null;
      if (next !== this.hoveredId) {
        this.hoveredId = next;
        this.connectedIds.clear();
        if (next) {
          this.connectedIds.add(next);
          for (const e of this.edges) {
            if (e.from === next) this.connectedIds.add(e.to);
            if (e.to === next) this.connectedIds.add(e.from);
          }
        }
        canvas.style.cursor = hit ? 'pointer' : 'default';
        this.onHoverNode?.(hit || null);
        this.render();
      }
    };
    canvas.onmouseleave = () => {
      if (this.hoveredId) {
        this.hoveredId = null;
        this.connectedIds.clear();
        this.onHoverNode?.(null);
        this.render();
      }
    };
    canvas.onclick = (ev) => {
      const hit = this.hitTest(ev);
      if (hit) this.onSelectNode(hit);
    };
  }

  private hitTest(ev: MouseEvent): PositionedNode | undefined {
    if (!this.canvas) return undefined;
    const rect = this.canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    return this.positioned.find((n) => mx >= n.x && mx <= n.x + n.w && my >= n.y && my <= n.y + n.h);
  }

  private layout(nodes: OntologyNode[]): void {
    if (!this.canvas) return;
    const w = this.canvas.clientWidth || 430;
    const byLane: OntologyNode[][] = [[], [], [], []];
    for (const n of nodes) byLane[n.lane]?.push(n);

    const maxPerLane = Math.max(1, ...byLane.map((l) => l.length));
    const wideMode = w >= 720;
    const rowStep = wideMode ? 66 : 54;
    const h = Math.max(wideMode ? 390 : 290, maxPerLane * rowStep + 58);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.canvas.style.height = `${h}px`;

    const padX = 14;
    const colGap = 20;
    const laneW = (w - padX * 2 - colGap * 3) / 4;
    this.positioned = [];

    for (let lane = 0; lane < 4; lane++) {
      const laneNodes = byLane[lane];
      const topPad = 36;
      const avail = h - topPad - 16;
      const step = laneNodes.length > 1 ? Math.min(rowStep, avail / laneNodes.length) : 0;
      const cardH = Math.min(50, Math.max(40, step ? step - 8 : 46));
      laneNodes.forEach((node, idx) => {
        const y = topPad + idx * (step || 50);
        this.positioned.push({
          ...node,
          x: padX + lane * (laneW + colGap),
          y,
          w: laneW,
          h: cardH,
        });
      });
    }
  }

  render(): void {
    if (!this.canvas) return;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = isLight ? '#f4f6fb' : '#080c12';
    ctx.fillRect(0, 0, w, h);

    // Subtle column lane tint bands
    const colW = (w - 28) / 4;
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    for (let l = 0; l < 4; l++) {
      if (l % 2 === 1) {
        ctx.fillStyle = isLight ? 'rgba(15,23,42,0.025)' : 'rgba(255,255,255,0.015)';
        ctx.fillRect(10 + l * colW, 0, colW, h);
      }
      ctx.fillStyle = isLight ? '#64748b' : '#7b8ca3';
      ctx.fillText(LANE_LABELS[l], 14 + l * colW, 20);
    }

    const byId = new Map(this.positioned.map((n) => [n.id, n]));
    for (const e of this.edges) {
      const a = byId.get(e.from);
      const b = byId.get(e.to);
      if (!a || !b) continue;
      const active = this.hoveredId === a.id || this.hoveredId === b.id;
      const dimmed = Boolean(this.hoveredId && !active);
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const mx = (x1 + x2) / 2;

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2);
      ctx.strokeStyle = active
        ? '#38bdf8'
        : dimmed
          ? isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.04)'
          : isLight ? 'rgba(15,23,42,0.22)' : 'rgba(148,163,184,0.22)';
      ctx.lineWidth = active ? 2 : 1.1;
      ctx.stroke();

      // Tiny target arrowhead when active
      if (active) {
        ctx.beginPath();
        ctx.arc(x2 - 2, y2, 3, 0, Math.PI * 2);
        ctx.fillStyle = '#38bdf8';
        ctx.fill();
      }
    }

    const maxChars = Math.max(12, Math.floor((colW - 22) / 6.3));
    for (const n of this.positioned) {
      const hot = this.hoveredId === n.id;
      const linked = this.connectedIds.has(n.id);
      const dimmed = Boolean(this.hoveredId && !linked);
      const col = COLOR_MAP[n.statusColor] || COLOR_MAP.muted;

      ctx.globalAlpha = dimmed ? 0.34 : 1;

      ctx.fillStyle = hot
        ? isLight ? '#e8f0fc' : '#162030'
        : isLight ? '#ffffff' : '#0f1622';
      ctx.strokeStyle = hot || linked ? col : isLight ? 'rgba(15,23,42,0.16)' : 'rgba(148,163,184,0.18)';
      ctx.lineWidth = hot ? 1.6 : 1;

      ctx.beginPath();
      ctx.roundRect(n.x, n.y, n.w, n.h, 6);
      ctx.fill();
      ctx.stroke();

      // Accent pill strip on left edge
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.roundRect(n.x, n.y + 4, 3, n.h - 8, 2);
      ctx.fill();

      const lines = wrapTwoLines(n.title, maxChars);
      ctx.fillStyle = isLight ? '#0f172a' : '#f1f5f9';
      ctx.font = '600 10.5px "Inter", system-ui, sans-serif';
      ctx.fillText(lines[0], n.x + 9, n.y + (lines.length > 1 ? 15 : 19));
      if (lines[1]) {
        ctx.fillText(lines[1], n.x + 9, n.y + 27);
      }

      ctx.fillStyle = isLight ? '#64748b' : '#8596ad';
      ctx.font = '9px "JetBrains Mono", monospace';
      const subMax = Math.max(12, Math.floor((n.w - 18) / 5.4));
      const subText = n.subtitle.length > subMax ? `${n.subtitle.slice(0, subMax - 1)}…` : n.subtitle;
      ctx.fillText(subText, n.x + 9, n.y + n.h - 6);
      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }
}
