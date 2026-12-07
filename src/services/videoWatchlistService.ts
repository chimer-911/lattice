import { haversineKm } from '../core/geo';
import type { LivePlaybackHealth } from '../core/liveVideo';
import type { CanonicalEvent, VerifiedCameraRecord } from '../types/domain';
import { isFeedProcessingAuthorized, type FramePixelMetrics } from './videoIntelligenceService';
import { verifyLiveStreamManifest } from './videoRegistryService';

export interface WatchedVideoFeed {
  sourceId: string;
  label: string;
  countryIso2: string;
  countryName: string;
  lat: number;
  lon: number;
  operator: string;
  category: string;
  streamUrl: string;
  authorizedAnalysis: boolean;
  motionThresholdPct: number;
  minContrastStd: number;
  paused: boolean;
  pinnedAt: string;
  lastHealth?: LivePlaybackHealth;
  lastLatencyMs?: number;
  lastCheckedAt?: string;
}

export interface VideoChangeIncident {
  id: string;
  dedupKey: string;
  sourceId: string;
  feedLabel: string;
  countryIso2: string;
  kind: 'motion_spike' | 'low_visibility' | 'regional_hazard' | 'stream_outage';
  severity: number;
  title: string;
  detail: string;
  observedAt: string;
  lat: number;
  lon: number;
}

const WATCHED_FEEDS_KEY = 'lattice_watched_video_feeds_v1';
const WATCHED_INCIDENTS_KEY = 'lattice_video_incidents_v1';

export function loadWatchedVideoFeeds(): WatchedVideoFeed[] {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCHED_FEEDS_KEY) || '[]') as WatchedVideoFeed[];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveWatchedVideoFeeds(feeds: WatchedVideoFeed[]): void {
  try {
    localStorage.setItem(WATCHED_FEEDS_KEY, JSON.stringify(feeds));
  } catch {}
}

export function isCameraWatched(sourceId: string): boolean {
  return loadWatchedVideoFeeds().some((f) => f.sourceId === sourceId);
}

export function toggleWatchedCamera(cam: VerifiedCameraRecord): { watched: boolean; feeds: WatchedVideoFeed[] } {
  const existing = loadWatchedVideoFeeds();
  const idx = existing.findIndex((f) => f.sourceId === cam.id);
  if (idx >= 0) {
    const next = existing.filter((f) => f.sourceId !== cam.id);
    saveWatchedVideoFeeds(next);
    return { watched: false, feeds: next };
  }
  const entry: WatchedVideoFeed = {
    sourceId: cam.id,
    label: cam.label,
    countryIso2: cam.countryIso2,
    countryName: cam.countryName,
    lat: cam.lat,
    lon: cam.lon,
    operator: cam.operator,
    category: cam.category,
    streamUrl: cam.streamUrl,
    authorizedAnalysis: isFeedProcessingAuthorized(cam),
    motionThresholdPct: 8,
    minContrastStd: 18,
    paused: false,
    pinnedAt: new Date().toISOString(),
  };
  const next = [entry, ...existing].slice(0, 24);
  saveWatchedVideoFeeds(next);
  return { watched: true, feeds: next };
}

export function loadVideoIncidents(): VideoChangeIncident[] {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCHED_INCIDENTS_KEY) || '[]') as VideoChangeIncident[];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveVideoIncidents(items: VideoChangeIncident[]): void {
  try {
    localStorage.setItem(WATCHED_INCIDENTS_KEY, JSON.stringify(items.slice(0, 40)));
  } catch {}
}

export function evaluateWatchedVideoConditions(params: {
  feed: WatchedVideoFeed;
  pixelMetrics?: FramePixelMetrics | null;
  events: CanonicalEvent[];
  probeHealth?: LivePlaybackHealth;
  nowIso?: string;
}): VideoChangeIncident[] {
  const { feed, pixelMetrics, events, probeHealth } = params;
  if (feed.paused) return [];

  const nowIso = params.nowIso || new Date().toISOString();
  const hourBucket = nowIso.slice(0, 13);
  const detected: VideoChangeIncident[] = [];

  if (pixelMetrics && feed.authorizedAnalysis) {
    if (pixelMetrics.motionDeltaPct !== null && pixelMetrics.motionDeltaPct >= feed.motionThresholdPct) {
      detected.push({
        id: `inc-${feed.sourceId}-motion-${Date.now()}`,
        dedupKey: `${feed.sourceId}:motion_spike:${hourBucket}`,
        sourceId: feed.sourceId,
        feedLabel: feed.label,
        countryIso2: feed.countryIso2,
        kind: 'motion_spike',
        severity: 68,
        title: `High scene motion (${pixelMetrics.motionDeltaPct}%) at ${feed.label}`,
        detail: `Threshold >= ${feed.motionThresholdPct}% · ${pixelMetrics.motionActivityLabel} (${pixelMetrics.lightRegime})`,
        observedAt: nowIso,
        lat: feed.lat,
        lon: feed.lon,
      });
    }
    if (pixelMetrics.contrastStd <= feed.minContrastStd) {
      detected.push({
        id: `inc-${feed.sourceId}-vis-${Date.now()}`,
        dedupKey: `${feed.sourceId}:low_visibility:${hourBucket}`,
        sourceId: feed.sourceId,
        feedLabel: feed.label,
        countryIso2: feed.countryIso2,
        kind: 'low_visibility',
        severity: 54,
        title: `Reduced visual contrast (σ=${pixelMetrics.contrastStd}) at ${feed.label}`,
        detail: `${pixelMetrics.visibilityAssessment} · Light regime: ${pixelMetrics.lightRegime}`,
        observedAt: nowIso,
        lat: feed.lat,
        lon: feed.lon,
      });
    }
  }

  if (probeHealth && ['OFFLINE', 'ACCESS RESTRICTED', 'PROVIDER ERROR'].includes(probeHealth)) {
    detected.push({
      id: `inc-${feed.sourceId}-outage-${Date.now()}`,
      dedupKey: `${feed.sourceId}:stream_outage:${hourBucket}`,
      sourceId: feed.sourceId,
      feedLabel: feed.label,
      countryIso2: feed.countryIso2,
      kind: 'stream_outage',
      severity: 60,
      title: `Feed health degraded (${probeHealth}) — ${feed.label}`,
      detail: `Manifest verification reported ${probeHealth} for ${feed.operator}`,
      observedAt: nowIso,
      lat: feed.lat,
      lon: feed.lon,
    });
  }

  for (const ev of events) {
    if (ev.severity < 40) continue;
    const distKm = haversineKm(feed.lat, feed.lon, ev.lat, ev.lon);
    if (distKm <= 250) {
      detected.push({
        id: `inc-${feed.sourceId}-haz-${ev.id}`,
        dedupKey: `${feed.sourceId}:regional_hazard:${ev.id}`,
        sourceId: feed.sourceId,
        feedLabel: feed.label,
        countryIso2: feed.countryIso2,
        kind: 'regional_hazard',
        severity: ev.severity,
        title: `Regional hazard ${Math.round(distKm)}km from ${feed.label}`,
        detail: `${ev.title} (${ev.sourceIds.join('+')})`,
        observedAt: ev.lastUpdatedAt || nowIso,
        lat: feed.lat,
        lon: feed.lon,
      });
    }
  }

  return detected;
}

export function appendDeduplicatedIncidents(newItems: VideoChangeIncident[]): VideoChangeIncident[] {
  const existing = loadVideoIncidents();
  const seenKeys = new Set(existing.map((i) => i.dedupKey));
  const merged = [...existing];
  for (const item of newItems) {
    if (!seenKeys.has(item.dedupKey)) {
      seenKeys.add(item.dedupKey);
      merged.unshift(item);
    }
  }
  const sliced = merged.slice(0, 40);
  saveVideoIncidents(sliced);
  return sliced;
}

export async function sweepWatchedVideoFeeds(events: CanonicalEvent[]): Promise<{
  feeds: WatchedVideoFeed[];
  incidents: VideoChangeIncident[];
}> {
  const feeds = loadWatchedVideoFeeds();
  const active = feeds.filter((f) => !f.paused).slice(0, 8);
  const newIncidents: VideoChangeIncident[] = [];

  for (const feed of active) {
    const res = await verifyLiveStreamManifest({ streamUrl: feed.streamUrl });
    feed.lastHealth = res.playbackHealth;
    feed.lastLatencyMs = res.latencyMs;
    feed.lastCheckedAt = res.checkedAt;
    newIncidents.push(
      ...evaluateWatchedVideoConditions({
        feed,
        events,
        probeHealth: res.playbackHealth,
      }),
    );
  }

  saveWatchedVideoFeeds(feeds);
  const incidents = appendDeduplicatedIncidents(newIncidents);
  return { feeds, incidents };
}

export function buildVideoWatchEvidenceJson(): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      watchedFeeds: loadWatchedVideoFeeds(),
      incidents: loadVideoIncidents(),
    },
    null,
    2,
  );
}
