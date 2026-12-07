import type { SourceDefinition, SourceHealthState } from '../types/domain';

export interface SourcesFilterState {
  query: string;
  coverage: 'all' | 'global' | 'regional';
  cadence: 'all' | 'realtime' | 'delayed' | 'historical';
  status: 'all' | 'ok' | 'stale' | 'unavailable' | 'idle';
}

export interface SourcesEntry {
  def: SourceDefinition;
  health: SourceHealthState;
}

export function filterSourceEntries(entries: SourcesEntry[], filters: SourcesFilterState): SourcesEntry[] {
  const q = filters.query.trim().toLowerCase();
  return entries.filter(({ def, health }) => {
    if (filters.coverage !== 'all' && def.coverage !== filters.coverage) return false;

    if (filters.cadence === 'realtime') {
      if (def.freshness !== 'live' && def.freshness !== 'near_realtime' && def.freshness !== 'periodic') return false;
    } else if (filters.cadence === 'delayed') {
      if (def.freshness !== 'delayed') return false;
    } else if (filters.cadence === 'historical') {
      if (def.freshness !== 'historical') return false;
    }

    if (filters.status !== 'all' && health.status !== filters.status) return false;

    if (q) {
      const hay = `${def.id} ${def.name} ${def.owner} ${def.coverageNote} ${def.license} ${def.limitations} ${def.attribution}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function buildAttributionText(entries: SourcesEntry[]): string {
  const lines = [
    'LATTICE Public Data Sources & Attribution Notice',
    `Generated: ${new Date().toISOString()}`,
    '',
  ];
  for (const { def } of entries) {
    lines.push(`- ${def.name} — ${def.attribution} (${def.license}) · ${def.url}`);
  }
  return lines.join('\n');
}
