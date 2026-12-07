import type { SourceDefinition, SourceHealthState } from '../types/domain';

export class SourceRegistry {
  private definitions = new Map<string, SourceDefinition>();
  private health = new Map<string, SourceHealthState>();
  private listeners = new Set<() => void>();

  constructor(initial: SourceDefinition[] = []) {
    for (const def of initial) {
      this.definitions.set(def.id, def);
      this.health.set(def.id, {
        sourceId: def.id,
        status: 'idle',
        lastUpdatedAt: null,
        latencyMs: null,
        recordCount: null,
      });
    }
  }

  loadDefinitions(defs: SourceDefinition[]): void {
    for (const def of defs) {
      this.definitions.set(def.id, def);
      if (!this.health.has(def.id)) {
        this.health.set(def.id, {
          sourceId: def.id,
          status: 'idle',
          lastUpdatedAt: null,
          latencyMs: null,
          recordCount: null,
        });
      }
    }
    this.emit();
  }

  recordHealth(update: SourceHealthState): void {
    this.health.set(update.sourceId, update);
    this.emit();
  }

  getAll(): Array<{ def: SourceDefinition; health: SourceHealthState }> {
    return Array.from(this.definitions.values()).map((def) => ({
      def,
      health: this.health.get(def.id) ?? {
        sourceId: def.id,
        status: 'idle',
        lastUpdatedAt: null,
        latencyMs: null,
        recordCount: null,
      },
    }));
  }

  getDefinition(id: string): SourceDefinition | undefined {
    return this.definitions.get(id);
  }

  getSummaryCounts(): { total: number; ok: number; stale: number; unavailable: number } {
    let ok = 0;
    let stale = 0;
    let unavailable = 0;
    for (const h of this.health.values()) {
      if (h.status === 'ok') ok++;
      else if (h.status === 'stale') stale++;
      else if (h.status === 'unavailable') unavailable++;
    }
    return { total: this.definitions.size, ok, stale, unavailable };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

export const sourceRegistry = new SourceRegistry();
