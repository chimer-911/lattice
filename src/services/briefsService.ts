import type { AppState } from '../state/store';
import type { ComparativeMetricRow, CountryAnalyticalBundle } from '../core/analytics';
import { csvCell, escapeHtml } from '../core/format';
import { getEpistemicBadge, sanitizeExternalUrl } from '../core/model';
import type { EvidenceRecord } from '../types/domain';

export interface CitationValidationResult {
  citedIds: string[];
  unresolvedIds: string[];
  uncitedWarning: boolean;
}

export function validateBriefCitations(
  text: string,
  availableIds: string[],
): CitationValidationResult {
  const avail = new Set(availableIds);
  const cited = new Set<string>();
  const unresolved = new Set<string>();
  const regex = /\[\s*(E-\d+)[^\]]*\]/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const id = m[1].toUpperCase();
    cited.add(id);
    if (!avail.has(id)) unresolved.add(id);
  }
  return {
    citedIds: [...cited],
    unresolvedIds: [...unresolved],
    uncitedWarning: text.trim().length > 40 && cited.size === 0 && avail.size > 0,
  };
}

export function renderCitedBriefHtml(
  rawText: string,
  evidenceIndex: Map<string, EvidenceRecord>,
): string {
  const lines = (rawText || '').split(/\r?\n/);
  const tokenRe = /(\[\s*E-\d+[^\]]*\])/gi;

  const formatLineWithCites = (line: string): string => {
    const parts = line.split(tokenRe);
    return parts
      .map((part) => {
        const idMatch = part.match(/^\[\s*(E-\d+)/i);
        if (!idMatch) return escapeHtml(part);
        const citeId = idMatch[1].toUpperCase();
        const rec = evidenceIndex.get(citeId);
        const label = rec ? `${citeId} · ${rec.sourceName}` : `${citeId} (unlinked)`;
        return `<button type="button" class="cite-pill ${rec ? '' : 'unlinked'}" data-cite-id="${escapeHtml(citeId)}" title="${escapeHtml(label)}">${escapeHtml(part)}</button>`;
      })
      .join('');
  };

  return lines
    .map((rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return '<div style="height:6px;"></div>';
      if (/^#{1,3}\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        const cleanHeading = trimmed.replace(/^#{1,3}\s+/, '');
        return `<div class="brief-sec-heading">${formatLineWithCites(cleanHeading)}</div>`;
      }
      if (/^[•*-]\s+/.test(trimmed)) {
        return `<div class="brief-bullet">${formatLineWithCites(trimmed)}</div>`;
      }
      return `<p class="brief-para">${formatLineWithCites(trimmed)}</p>`;
    })
    .join('');
}

export function serializeBriefMarkdown(params: {
  title: string;
  scopeLabel: string;
  timeWindowHours: number;
  provider: string;
  compiledAtIso: string;
  bodyText: string;
  evidence: EvidenceRecord[];
  notes: string;
}): string {
  const evLines = params.evidence.map((e) => {
    const b = getEpistemicBadge(e.epistemicKind);
    const urlPart = sanitizeExternalUrl(e.url);
    return `- **[${e.id}]** (${b.label}) ${e.sourceName} — ${e.summary}${urlPart ? ` (${urlPart})` : ''} [${e.observedAt}]`;
  });

  return [
    `# ${params.title}`,
    ``,
    `- **Geographic Scope:** ${params.scopeLabel}`,
    `- **Active Time Window:** Last ${params.timeWindowHours}h`,
    `- **Generator / Method:** ${params.provider}`,
    `- **Compiled UTC:** ${params.compiledAtIso}`,
    ``,
    `## Situation Brief`,
    ``,
    params.bodyText.trim(),
    ``,
    `## Attached Evidence Records`,
    ``,
    ...(evLines.length ? evLines : ['- No evidence records attached for this scope.']),
    ...(params.notes.trim() ? ['', '## Analyst Notes', '', params.notes.trim()] : []),
    '',
  ].join('\n');
}

export function serializeBriefJson(params: {
  title: string;
  scopeLabel: string;
  timeWindowHours: number;
  provider: string;
  compiledAtIso: string;
  bodyText: string;
  evidence: EvidenceRecord[];
  notes: string;
}): string {
  return JSON.stringify(
    {
      schema: 'lattice-cited-brief-v2',
      title: params.title,
      scope: {
        geographicArea: params.scopeLabel,
        timeWindowHours: params.timeWindowHours,
      },
      provider: params.provider,
      compiledAt: params.compiledAtIso,
      briefText: params.bodyText,
      evidence: params.evidence.map((e) => ({
        id: e.id,
        sourceId: e.sourceId,
        sourceName: e.sourceName,
        epistemicKind: getEpistemicBadge(e.epistemicKind).label,
        observedAt: e.observedAt,
        fetchedAt: e.fetchedAt,
        url: sanitizeExternalUrl(e.url),
        summary: e.summary,
        license: e.license,
      })),
      analystNotes: params.notes,
    },
    null,
    2,
  );
}

export function serializeComparisonCsv(
  bundles: CountryAnalyticalBundle[],
  matrix: ComparativeMetricRow[],
): string {
  const headers = [
    'Indicator',
    'Source',
    'Methodology',
    ...bundles.flatMap((b) => [`${b.meta.name} (${b.meta.iso2})`, `${b.meta.iso2} Period`]),
  ];
  const rows = [headers.map(csvCell).join(',')];
  for (const row of matrix) {
    const line: Array<string | number | null> = [row.label, row.source, row.methodologyNote];
    for (const val of row.values) {
      line.push(val.formatted, val.period);
    }
    rows.push(line.map(csvCell).join(','));
  }
  return rows.join('\n');
}

export function serializeComparisonJson(
  state: AppState,
  bundles: CountryAnalyticalBundle[],
  matrix: ComparativeMetricRow[],
): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      countries: bundles.map((b) => ({
        iso2: b.meta.iso2,
        name: b.meta.name,
        region: b.meta.region,
      })),
      indicators: matrix,
      benchmarks: {
        delayedNotice: 'Delayed EOD / Session price — not for execution',
        yahooQuotes: state.markets?.quotes || [],
        fredBrent: state.markets?.fredBrent || [],
        fredMacro: state.fredMacro,
        ecbUsdPerEur: state.ecbFx,
      },
    },
    null,
    2,
  );
}
