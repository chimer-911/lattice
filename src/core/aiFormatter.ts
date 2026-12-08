import { escapeHtml } from './format';

/**
 * Formats plain/markdown AI prose into clean, LATTICE-themed HTML cards with
 * color-coded section headers, citation badges ([E-#]), bold keys, and risk highlights.
 */
export function renderLatticeAiRichHtml(rawText: string): string {
  const lines = String(rawText || '').trim().split(/\r?\n/);
  const blocks: string[] = [];

  const highlightInline = (raw: string): string => {
    let out = escapeHtml(raw);
    // Bold spans **...**
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong class="ai-rich-strong">$1</strong>');
    // Citation tags [E-1], [E-2], ...
    out = out.replace(/\[E-(\d+)\]/g, '<span class="ai-cite-chip">[E-$1]</span>');
    // Severity / operational keywords
    out = out.replace(
      /\b(CRITICAL|HIGH RISK|HIGH|ELEVATED|ALERT|OFFLINE|ACCESS RESTRICTED|DEGRADED)\b/g,
      '<span class="ai-kw-alert">$1</span>',
    );
    out = out.replace(
      /\b(LIVE|QUIET|NOMINAL|MODERATE|LOW|CLEAR|VERIFIED)\b/g,
      '<span class="ai-kw-ok">$1</span>',
    );
    return out;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Heading ### ... or ## ...
    const hdrMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (hdrMatch) {
      const title = hdrMatch[1];
      const tone = /limit|gap|risk|alert|caution|warning/i.test(title)
        ? 'amber'
        : /context|signal|observ|answer|telemetry|summary|verdict/i.test(title)
          ? 'cyan'
          : 'emerald';
      blocks.push(`<div class="ai-rich-hdr tone-${tone}">${escapeHtml(title)}</div>`);
      continue;
    }

    // Bullet item (- ... or * ...)
    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push(
        `<div class="ai-rich-bullet"><span class="ai-bullet-dot">&#9670;</span><span>${highlightInline(bulletMatch[1])}</span></div>`,
      );
      continue;
    }

    // Numbered item (1. ...)
    const numMatch = trimmed.match(/^(\d+)\.\s+(.+)$/);
    if (numMatch) {
      blocks.push(
        `<div class="ai-rich-bullet"><span class="ai-bullet-num tabular">${escapeHtml(numMatch[1])}.</span><span>${highlightInline(numMatch[2])}</span></div>`,
      );
      continue;
    }

    blocks.push(`<p class="ai-rich-para">${highlightInline(trimmed)}</p>`);
  }

  return `<div class="ai-rich-body">${blocks.join('')}</div>`;
}
