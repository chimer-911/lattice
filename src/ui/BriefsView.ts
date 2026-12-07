import { formatLocalAndUtc, getEpistemicBadge, sanitizeExternalUrl } from '../core/model';
import { assembleCitedBrief } from '../core/ontology';
import { escapeHtml } from './HomeView';
import type { AppState } from '../state/store';
import type { BriefFeedbackEntry, CanonicalEvent, EvidenceRecord } from '../types/domain';

export interface BriefsViewCallbacks {
  onSynthesizeBrief: (
    prompt: string,
    byoKey: string,
  ) => Promise<{
    provider: string;
    text: string;
    attempts?: Array<{ provider: string; status: string }>;
    degraded?: boolean;
    reason?: string;
  }>;
  onUpdateNotes: (notes: string) => void;
  onSubmitFeedback: (entry: BriefFeedbackEntry) => Promise<void>;
}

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

/**
 * Safely renders cited brief text by escaping HTML and turning `[E-#]` or `[E-# · Label]` tokens
 * into interactive source-inspection buttons backed by verified EvidenceRecord entries.
 */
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
      schema: 'reticle-cited-brief-v2',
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

function downloadBlobFile(filename: string, content: string, mime: string): void {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {}
}

export class BriefsView {
  private callbacks: BriefsViewCallbacks;
  private promptText = 'Summarize verified observations, infrastructure dependencies, and active coverage limits using inline [E-#] citations only.';
  private briefText = '';
  private briefProvider = 'Sourced Deterministic Brief (no unverified AI call made yet)';
  private briefDegraded = false;
  private briefReason = '';
  private briefAttempts: Array<{ provider: string; status: string }> = [];
  private activeCiteId: string | null = null;
  private feedbackOpen = false;
  private feedbackNotice = '';
  private busy = false;

  constructor(callbacks: BriefsViewCallbacks) {
    this.callbacks = callbacks;
  }

  hasGeneratedText(): boolean {
    return this.briefText.length > 0;
  }

  setSynthesisResult(res: {
    provider: string;
    text: string;
    attempts?: Array<{ provider: string; status: string }>;
    degraded?: boolean;
    reason?: string;
  }): void {
    this.briefProvider = res.provider;
    this.briefText = res.text;
    this.briefAttempts = res.attempts || [];
    this.briefDegraded = res.provider.toLowerCase().includes('fallback') || Boolean(res.degraded);
    this.briefReason = res.reason || '';
  }

  render(
    container: HTMLElement,
    state: AppState,
    context: {
      citedEvidence: EvidenceRecord[];
      events: CanonicalEvent[];
    },
  ): void {
    const scopeTitle = state.selectedEvent?.title || state.anchor.name || 'Global Context';
    const evidenceList = context.citedEvidence.length
      ? context.citedEvidence
      : Array.from(state.evidenceMap.values()).slice(0, 8);

    const evidenceIndex = new Map<string, EvidenceRecord>();
    for (const ev of state.evidenceMap.values()) {
      evidenceIndex.set(ev.id.toUpperCase(), ev);
    }
    for (const ev of evidenceList) {
      evidenceIndex.set(ev.id.toUpperCase(), ev);
    }

    const deterministicBrief = assembleCitedBrief({
      title: scopeTitle,
      anchor: state.anchor,
      events: context.events.slice(0, 8),
      evidence: evidenceList,
      gaps: ['Commercial imagery tasking omitted; brief relies strictly on audited public feeds in window.'],
    });

    const displayedBrief = this.briefText || deterministicBrief;
    const validation = validateBriefCitations(
      displayedBrief,
      Array.from(evidenceIndex.keys()),
    );
    const activeEvidence = this.activeCiteId ? evidenceIndex.get(this.activeCiteId.toUpperCase()) || null : null;
    const nowUtc = formatLocalAndUtc(new Date()).utc;

    const geoLabel =
      state.anchor.kind === 'global'
        ? 'Global scope'
        : `${state.anchor.name}${state.anchor.iso2 ? ` (${state.anchor.iso2})` : ''}`;

    container.innerHTML = `
      <div class="section-card" id="briefsSection">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
          <div>
            <h2 style="font-size:1.25rem;margin-bottom:4px;">Cited Situation Briefs &amp; Analyst Notes</h2>
            <p class="hr-sub">
              Every factual claim links directly to its underlying evidence record via inline <span class="code-id">[E-#]</span> citations.
              Click any citation badge to inspect the publisher URL, observation timestamp, and reliability tier.
            </p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="pill-btn" id="btnExportBriefMd">Export Markdown</button>
            <button type="button" class="pill-btn" id="btnExportBriefJson">Export JSON</button>
          </div>
        </div>

        <div id="briefScopeHeader" class="kv-box" style="margin-top:10px;display:flex;gap:12px;flex-wrap:wrap;justify-content:space-between;align-items:center;">
          <div style="font-size:13px;">
            <strong>Geographic scope:</strong> ${escapeHtml(geoLabel)}
            &nbsp;&middot;&nbsp;
            <strong>Active window:</strong> Last ${state.timeWindowHours}h
            &nbsp;&middot;&nbsp;
            <strong>Compiled:</strong> ${escapeHtml(nowUtc)}
          </div>
          <span class="tag ${this.briefDegraded ? 'ochre' : 'accent'}">${escapeHtml(this.briefProvider)}</span>
        </div>

        ${
          this.briefDegraded
            ? `<div class="degraded-banner" id="briefDegradedNotice" style="margin-top:10px;">
                ${escapeHtml(this.briefReason || 'AI synthesis endpoint timed out or is unavailable — showing strictly sourced deterministic brief.')}
              </div>`
            : ''
        }

        ${
          validation.uncitedWarning
            ? `<div class="gap-callout" id="briefUncitedWarning" style="margin-top:10px;">
                <strong>Citation check:</strong> Remote model output omitted explicit <code>[E-#]</code> tags. Cross-check claims against the attached evidence pills below or regenerate using deterministic mode.
              </div>`
            : ''
        }

        <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;">
          <input id="pageBriefPrompt" class="ui-inp" style="flex:1;min-width:240px;min-height:40px;" value="${escapeHtml(this.promptText)}" />
          <button type="button" id="pageBriefRun" class="pill-btn active" ${this.busy ? 'disabled' : ''}>${this.busy ? 'Synthesizing...' : 'Generate AI Cited Brief'}</button>
          <button type="button" id="btnDeterministicBrief" class="pill-btn">Use Deterministic Brief</button>
        </div>

        ${
          this.briefAttempts.length
            ? `<div class="hr-sub" style="font-size:11.5px;margin-top:6px;">Attempted routes: ${this.briefAttempts.map((a) => `${escapeHtml(a.provider)} (${escapeHtml(a.status)})`).join(' → ')}</div>`
            : ''
        }

        <div class="briefs-split-grid" style="margin-top:12px;">
          <div style="display:grid;gap:10px;">
            <div class="cited-brief-box" id="pageBriefOut">
              ${renderCitedBriefHtml(displayedBrief, evidenceIndex)}
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;" id="briefEvidenceChips">
              <span class="hr-sub" style="font-size:12px;">Evidence index:</span>
              ${
                evidenceList.length
                  ? evidenceList
                      .map((ev) => {
                        const b = getEpistemicBadge(ev.epistemicKind);
                        return `<button type="button" class="cite-pill ${this.activeCiteId === ev.id ? 'active' : ''}" data-cite-id="${escapeHtml(ev.id)}">[${escapeHtml(ev.id)} &middot; ${escapeHtml(ev.sourceName)} (${escapeHtml(b.label)})]</button>`;
                      })
                      .join('')
                  : '<span class="hr-sub" style="font-size:12px;">No active evidence records attached yet.</span>'
              }
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="pill-btn" id="btnReportInaccurateBrief">Report inaccurate summary</button>
              <span class="hr-sub" style="font-size:12px;">
                ${state.briefFeedback.length ? `${state.briefFeedback.length} feedback report(s) logged locally` : 'Help keep summaries verifiable'}
              </span>
            </div>

            ${
              this.feedbackNotice
                ? `<div class="gap-callout" id="briefFeedbackSaved">${escapeHtml(this.feedbackNotice)}</div>`
                : ''
            }

            ${
              this.feedbackOpen
                ? `
                  <form id="briefFeedbackForm" class="kv-box" style="display:grid;gap:8px;">
                    <div style="font-weight:600;font-size:13.5px;">Flag inaccurate or misleading brief</div>
                    <select id="briefFeedbackReason" class="ui-inp" style="min-height:40px;">
                      <option value="unsupported_claim">Unsupported claim not in cited records</option>
                      <option value="wrong_geography">Wrong country or geographic attribution</option>
                      <option value="misquoted_source">Misquoted or stale source data</option>
                      <option value="other">Other accuracy concern</option>
                    </select>
                    <textarea id="briefFeedbackComment" class="ui-textarea" rows="3" placeholder="Optional detail on which claim or [E-#] citation was inaccurate..."></textarea>
                    <div style="display:flex;gap:8px;justify-content:flex-end;">
                      <button type="button" class="pill-btn" id="btnCancelBriefFeedback">Cancel</button>
                      <button type="submit" class="pill-btn active" id="btnSubmitBriefFeedback">Submit feedback locally</button>
                    </div>
                  </form>
                `
                : ''
            }
          </div>

          <div style="display:grid;gap:10px;align-content:start;">
            ${
              activeEvidence
                ? this.renderSourceDrawer(activeEvidence)
                : `<div class="kv-box" id="briefSourceDrawerPlaceholder">
                    <div style="font-weight:600;font-size:13.5px;margin-bottom:4px;">Interactive Source Drawer</div>
                    <p class="hr-sub" style="font-size:12.5px;">Click any <code>[E-#]</code> badge in the brief above or in the evidence bar to inspect the underlying publisher record, timestamp, license, and link.</p>
                  </div>`
            }
            <div>
              <label for="pageNotesArea" class="hr-sub" style="display:block;font-size:12px;margin-bottom:4px;">Personal Notes (saved locally in browser)</label>
              <textarea id="pageNotesArea" class="ui-textarea" rows="9" style="width:100%;" placeholder="Record verified findings, open checks, and notes...">${escapeHtml(state.analystNotes)}</textarea>
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindEvents(container, state, evidenceList, displayedBrief, scopeTitle, geoLabel, nowUtc);
  }

  private renderSourceDrawer(ev: EvidenceRecord): string {
    const badge = getEpistemicBadge(ev.epistemicKind);
    const obsTs = formatLocalAndUtc(ev.observedAt);
    const fetchTs = formatLocalAndUtc(ev.fetchedAt);
    const safeUrl = sanitizeExternalUrl(ev.url);

    return `
      <aside class="kv-box" id="briefSourceDrawer" style="border-color:var(--accent);background:rgba(56,189,248,0.06);display:grid;gap:8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="tag accent">${escapeHtml(ev.id)}</span>
            <span class="tag ${badge.tone}">${escapeHtml(badge.label)}</span>
          </div>
          <button type="button" class="pill-btn" id="btnCloseBriefDrawer" aria-label="Close source drawer">Close</button>
        </div>
        <div style="font-weight:600;font-size:14px;">${escapeHtml(ev.sourceName)}</div>
        <p style="font-size:13px;line-height:1.45;margin:0;color:var(--ink);">${escapeHtml(ev.summary)}</p>
        <div class="hr-sub" style="font-size:12px;">
          Observed: ${escapeHtml(obsTs.utc)} (${escapeHtml(obsTs.relativeAge)})<br/>
          Fetched: ${escapeHtml(fetchTs.utc)}
          ${ev.license ? `<br/>License: ${escapeHtml(ev.license)}` : ''}
        </div>
        ${
          safeUrl
            ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="pill-btn active" style="text-decoration:none;justify-self:start;">Open upstream record &#8599;</a>`
            : '<div class="hr-sub" style="font-size:12px;">Direct record URL not supplied by upstream feed.</div>'
        }
      </aside>
    `;
  }

  private bindEvents(
    container: HTMLElement,
    state: AppState,
    evidenceList: EvidenceRecord[],
    displayedBrief: string,
    scopeTitle: string,
    geoLabel: string,
    nowUtc: string,
  ): void {
    const reRender = () =>
      this.render(container, state, { citedEvidence: evidenceList, events: state.events });

    container.querySelector('#pageBriefPrompt')?.addEventListener('input', (e) => {
      this.promptText = (e.target as HTMLInputElement).value;
    });

    container.querySelector('#pageBriefRun')?.addEventListener('click', async () => {
      this.busy = true;
      this.feedbackNotice = '';
      reRender();
      const res = await this.callbacks.onSynthesizeBrief(this.promptText, '');
      this.busy = false;
      this.briefProvider = res.provider;
      this.briefText = res.text;
      this.briefAttempts = res.attempts || [];
      this.briefDegraded = res.provider.toLowerCase().includes('fallback') || Boolean(res.degraded);
      this.briefReason = this.briefDegraded
        ? res.reason || 'AI endpoint timed out or returned no output; generated cited deterministic brief strictly from local records.'
        : '';
      reRender();
    });

    container.querySelector('#btnDeterministicBrief')?.addEventListener('click', () => {
      this.briefText = '';
      this.briefProvider = 'Sourced Deterministic Brief';
      this.briefDegraded = false;
      this.briefAttempts = [];
      reRender();
    });

    container.querySelectorAll<HTMLElement>('[data-cite-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.citeId || null;
        this.activeCiteId = this.activeCiteId === id ? null : id;
        reRender();
      });
    });

    container.querySelector('#btnCloseBriefDrawer')?.addEventListener('click', () => {
      this.activeCiteId = null;
      reRender();
    });

    container.querySelector('#btnReportInaccurateBrief')?.addEventListener('click', () => {
      this.feedbackOpen = !this.feedbackOpen;
      reRender();
    });

    container.querySelector('#btnCancelBriefFeedback')?.addEventListener('click', () => {
      this.feedbackOpen = false;
      reRender();
    });

    container.querySelector('#briefFeedbackForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const reason = (container.querySelector('#briefFeedbackReason') as HTMLSelectElement)?.value || 'other';
      const comment = (container.querySelector('#briefFeedbackComment') as HTMLTextAreaElement)?.value.trim() || '';
      const entry: BriefFeedbackEntry = {
        id: `fb-${Date.now()}`,
        createdAt: new Date().toISOString(),
        scope: geoLabel,
        provider: this.briefProvider,
        reason,
        comment,
        excerpt: displayedBrief.slice(0, 240),
      };
      this.feedbackOpen = false;
      this.feedbackNotice = `Feedback logged locally (${reason.replace('_', ' ')}). Thank you for flagging unverified claims.`;
      await this.callbacks.onSubmitFeedback(entry);
      reRender();
    });

    container.querySelector('#btnExportBriefMd')?.addEventListener('click', () => {
      const md = serializeBriefMarkdown({
        title: scopeTitle,
        scopeLabel: geoLabel,
        timeWindowHours: state.timeWindowHours,
        provider: this.briefProvider,
        compiledAtIso: nowUtc,
        bodyText: displayedBrief,
        evidence: evidenceList,
        notes: state.analystNotes,
      });
      const slug = scopeTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'brief';
      downloadBlobFile(`reticle-brief-${slug}.md`, md, 'text/markdown;charset=utf-8');
    });

    container.querySelector('#btnExportBriefJson')?.addEventListener('click', () => {
      const json = serializeBriefJson({
        title: scopeTitle,
        scopeLabel: geoLabel,
        timeWindowHours: state.timeWindowHours,
        provider: this.briefProvider,
        compiledAtIso: nowUtc,
        bodyText: displayedBrief,
        evidence: evidenceList,
        notes: state.analystNotes,
      });
      const slug = scopeTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'brief';
      downloadBlobFile(`reticle-brief-${slug}.json`, json, 'application/json;charset=utf-8');
    });

    container.querySelector('#pageNotesArea')?.addEventListener('input', (e) => {
      this.callbacks.onUpdateNotes((e.target as HTMLTextAreaElement).value);
    });
  }
}
