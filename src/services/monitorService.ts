import type { CanonicalEvent, WatchRule, WatchRuleMatch } from '../types/domain';

export interface KevWatchInput {
  cveID?: string;
  vendorProject?: string;
  vulnerabilityName?: string;
}

export function evaluateWatchRule(
  rule: WatchRule,
  events: CanonicalEvent[],
  kevs: KevWatchInput[] = [],
): WatchRuleMatch[] {
  if (rule.paused) return [];

  const isoFilter = (rule.countryIso2 || 'ALL').toUpperCase();
  const kw = (rule.keyword || '').trim().toLowerCase();
  const catFilter = rule.category || 'all';
  const minSev = Number(rule.minSeverity || 0);

  const seenIds = new Set<string>();
  const matches: WatchRuleMatch[] = [];

  for (const ev of events) {
    if (seenIds.has(ev.id)) continue;
    if (isoFilter !== 'ALL' && (ev.countryIso2 || '').toUpperCase() !== isoFilter) continue;
    if (catFilter !== 'all' && ev.category !== catFilter) continue;
    if (ev.severity < minSev) continue;
    if (kw) {
      const hay = `${ev.title} ${ev.regionLabel} ${ev.countryIso2 || ''} ${ev.sourceIds.join(' ')}`.toLowerCase();
      if (!hay.includes(kw)) continue;
    }
    seenIds.add(ev.id);
    matches.push({
      id: ev.id,
      ruleId: rule.id,
      title: ev.title,
      detail: `${ev.regionLabel} · Severity ${ev.severity} · ${ev.sourceIds.join('+')}`,
      observedAt: ev.lastUpdatedAt,
      epistemicKind: ev.epistemicKind,
      severity: ev.severity,
      event: ev,
    });
  }

  if ((catFilter === 'all' || catFilter === 'cyber') && isoFilter === 'ALL') {
    for (const kev of kevs.slice(0, 30)) {
      const id = `kev-${kev.cveID || kev.vulnerabilityName || ''}`;
      if (!id || seenIds.has(id)) continue;
      const title = `${kev.cveID || 'KEV'}: ${kev.vendorProject || ''} ${kev.vulnerabilityName || ''}`.trim();
      if (kw && !title.toLowerCase().includes(kw)) continue;
      seenIds.add(id);
      matches.push({
        id,
        ruleId: rule.id,
        title,
        detail: 'CISA Known Exploited Vulnerability advisory',
        observedAt: new Date().toISOString(),
        epistemicKind: 'official_report',
        severity: 70,
      });
    }
  }

  return matches.sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
}

export function shouldAutoEvaluateWatchRules(rules: WatchRule[], autoSyncPaused: boolean): boolean {
  if (autoSyncPaused) return false;
  return rules.some((r) => !r.paused && r.cadence !== 'manual');
}

export function summarizeActiveWatches(
  rules: WatchRule[],
  events: CanonicalEvent[],
  kevs: KevWatchInput[] = [],
): {
  perRule: Map<string, WatchRuleMatch[]>;
  deduplicatedMatches: WatchRuleMatch[];
  activeCount: number;
  pausedCount: number;
} {
  const perRule = new Map<string, WatchRuleMatch[]>();
  const dedup = new Map<string, WatchRuleMatch>();
  let activeCount = 0;
  let pausedCount = 0;

  for (const rule of rules) {
    if (rule.paused) {
      pausedCount++;
      perRule.set(rule.id, []);
      continue;
    }
    activeCount++;
    const hits = evaluateWatchRule(rule, events, kevs);
    perRule.set(rule.id, hits);
    for (const m of hits) {
      if (!dedup.has(m.id)) dedup.set(m.id, m);
    }
  }

  const deduplicatedMatches = [...dedup.values()].sort(
    (a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt),
  );
  return { perRule, deduplicatedMatches, activeCount, pausedCount };
}
