import type {
  AssetOrSystem,
  CanonicalEpistemicKind,
  CanonicalEvent,
  ConfidenceAssessment,
  CountryMeta,
  EpistemicKind,
  EventOrObservation,
  EvidenceRecord,
  IndicatorSeries,
  Place,
  PowerPlantTuple,
  SpatialAnchor,
} from '../types/domain';

export interface EpistemicMeta {
  kind: CanonicalEpistemicKind;
  label:
    | 'Official update'
    | 'Direct observation'
    | 'Reported by media'
    | 'Model estimate'
    | 'Historical data'
    | 'Unverified'
    | 'Unavailable';
  shortDescription: string;
  tone: 'sage' | 'accent' | 'ochre' | 'violet' | 'muted' | 'vermilion';
  requiresCorroboration: boolean;
}

export const CANONICAL_EPISTEMIC_META: Record<CanonicalEpistemicKind, EpistemicMeta> = {
  official_update: {
    kind: 'official_update',
    label: 'Official update',
    shortDescription: 'Issued directly by a recognized public agency, statistical body, or treaty authority.',
    tone: 'sage',
    requiresCorroboration: false,
  },
  direct_observation: {
    kind: 'direct_observation',
    label: 'Direct observation',
    shortDescription: 'Measured directly by physical instruments, sensors, telemetry stations, or active network probes.',
    tone: 'accent',
    requiresCorroboration: false,
  },
  reported_by_media: {
    kind: 'reported_by_media',
    label: 'Reported by media',
    shortDescription: 'Extracted from news publishers or press wires; not independently verified by physical sensors.',
    tone: 'ochre',
    requiresCorroboration: true,
  },
  model_estimate: {
    kind: 'model_estimate',
    label: 'Model estimate',
    shortDescription: 'Calculated from weather reanalysis, orbital mechanics, or mathematical engineering formulas.',
    tone: 'violet',
    requiresCorroboration: false,
  },
  historical_data: {
    kind: 'historical_data',
    label: 'Historical data',
    shortDescription: 'Published reference inventory or baseline series reflecting earlier recorded periods.',
    tone: 'muted',
    requiresCorroboration: false,
  },
  unverified: {
    kind: 'unverified',
    label: 'Unverified',
    shortDescription: 'Single-source or uncorroborated claim requiring independent confirmation before acting.',
    tone: 'ochre',
    requiresCorroboration: true,
  },
  unavailable: {
    kind: 'unavailable',
    label: 'Unavailable',
    shortDescription: 'Data source offline, rate-limited, timed out, or lacks geographic coverage for this area.',
    tone: 'vermilion',
    requiresCorroboration: false,
  },
};

const LEGACY_TO_CANONICAL: Record<string, CanonicalEpistemicKind> = {
  official_update: 'official_update',
  official_report: 'official_update',
  direct_observation: 'direct_observation',
  observation: 'direct_observation',
  reported_by_media: 'reported_by_media',
  media_report: 'reported_by_media',
  model_estimate: 'model_estimate',
  model_reanalysis: 'model_estimate',
  derived_calc: 'model_estimate',
  historical_data: 'historical_data',
  unverified: 'unverified',
  unavailable: 'unavailable',
  gap: 'unavailable',
};

export function normalizeEpistemicKind(kind?: EpistemicKind | string | null): CanonicalEpistemicKind {
  if (!kind) return 'unverified';
  return LEGACY_TO_CANONICAL[String(kind).trim().toLowerCase()] || 'unverified';
}

export function getEpistemicBadge(kind?: EpistemicKind | string | null): EpistemicMeta {
  return CANONICAL_EPISTEMIC_META[normalizeEpistemicKind(kind)];
}

export interface FormattedTimestamp {
  valid: boolean;
  utc: string;
  local: string;
  combined: string;
  relativeAge: string;
}

export function formatLocalAndUtc(
  input: string | Date | number | null | undefined,
  opts: { timeZone?: string; locale?: string; nowMs?: number } = {},
): FormattedTimestamp {
  if (input == null || input === '') {
    return {
      valid: false,
      utc: 'Unavailable',
      local: 'Unavailable',
      combined: 'Timestamp unavailable',
      relativeAge: 'Unknown',
    };
  }
  const date = input instanceof Date ? input : new Date(input);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) {
    return {
      valid: false,
      utc: 'Unavailable',
      local: 'Unavailable',
      combined: 'Timestamp unavailable',
      relativeAge: 'Unknown',
    };
  }

  const locale = opts.locale || undefined;
  const utc =
    new Intl.DateTimeFormat(locale || 'en-GB', {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date) + ' UTC';

  let local = utc;
  try {
    local = new Intl.DateTimeFormat(locale, {
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    local = utc;
  }

  const refNow = opts.nowMs ?? Date.now();
  const diffMin = Math.round((refNow - ms) / 60000);
  let relativeAge = 'Just now';
  if (diffMin < -5) relativeAge = `In ${Math.abs(diffMin)}m`;
  else if (diffMin >= 1 && diffMin < 60) relativeAge = `${diffMin}m ago`;
  else if (diffMin >= 60 && diffMin < 24 * 60) relativeAge = `${Math.round(diffMin / 60)}h ago`;
  else if (diffMin >= 24 * 60) relativeAge = `${Math.round(diffMin / (24 * 60))}d ago`;

  return {
    valid: true,
    utc,
    local,
    combined: local === utc ? utc : `${local} (${utc})`,
    relativeAge,
  };
}

export function createUnavailableIndicator(params: {
  id: string;
  label: string;
  unit?: string;
  sourceName: string;
  reason: string;
  countryIso2?: string;
  periodLabel?: string;
}): IndicatorSeries {
  return {
    id: params.id,
    label: params.label,
    unit: params.unit || '',
    countryIso2: params.countryIso2,
    periodLabel: params.periodLabel || 'Current',
    value: null,
    status: 'unavailable',
    unavailableReason: params.reason.trim() || 'Provider data unavailable',
    epistemicKind: 'unavailable',
    sourceName: params.sourceName,
    updatedAt: null,
    points: [],
  };
}

export function formatIndicatorValue(series: IndicatorSeries): string {
  if (series.status === 'unavailable' || series.value == null || !Number.isFinite(series.value)) {
    return `Unavailable (${series.unavailableReason || 'No data returned'})`;
  }
  return series.unit ? `${series.value.toLocaleString()} ${series.unit}` : series.value.toLocaleString();
}

export interface EvidencePartition {
  verified: EvidenceRecord[];
  modelsAndHistory: EvidenceRecord[];
  mediaAndUnverified: EvidenceRecord[];
  unavailable: EvidenceRecord[];
}

/** Keeps direct observations / official updates strictly separate from media reports and models. */
export function partitionEvidenceByVerification(evidence: EvidenceRecord[]): EvidencePartition {
  const result: EvidencePartition = {
    verified: [],
    modelsAndHistory: [],
    mediaAndUnverified: [],
    unavailable: [],
  };
  for (const rec of evidence) {
    const k = normalizeEpistemicKind(rec.epistemicKind);
    if (k === 'direct_observation' || k === 'official_update') {
      result.verified.push(rec);
    } else if (k === 'model_estimate' || k === 'historical_data') {
      result.modelsAndHistory.push(rec);
    } else if (k === 'unavailable') {
      result.unavailable.push(rec);
    } else {
      result.mediaAndUnverified.push(rec);
    }
  }
  return result;
}

export function placeFromAnchor(anchor: SpatialAnchor, meta?: CountryMeta): Place {
  const kind: Place['kind'] =
    anchor.kind === 'country'
      ? 'country'
      : anchor.kind === 'chokepoint' || anchor.kind === 'airport'
        ? 'port'
        : anchor.kind === 'city'
          ? 'city'
          : 'coordinate';
  return {
    id: anchor.id,
    kind,
    name: anchor.name,
    countryIso2: anchor.iso2 || meta?.iso2,
    countryName: meta?.name,
    region: meta?.region,
    lat: Number.isFinite(anchor.lat) ? anchor.lat : null,
    lon: Number.isFinite(anchor.lon) ? anchor.lon : null,
  };
}

export function buildConfidenceAssessment(ev: CanonicalEvent): ConfidenceAssessment {
  const kind = normalizeEpistemicKind(ev.epistemicKind);
  if (kind === 'reported_by_media' || kind === 'unverified') {
    return {
      tier: ev.sourceIds.length >= 2 ? 'medium' : 'low',
      basis: 'Aggregated from news or unverified reports',
      limitations: ev.uncertainties.length ? ev.uncertainties : ['Requires independent confirmation before operational decisions.'],
    };
  }
  return {
    tier: ev.confidence,
    basis:
      ev.sourceIds.length >= 2
        ? `Corroborated across ${ev.sourceIds.length} independent agency/sensor feeds`
        : 'Reported by a single agency or sensor network',
    limitations: ev.uncertainties,
  };
}

export function eventOrObservationFromCanonical(ev: CanonicalEvent): EventOrObservation {
  const scaleMetric = ev.metrics?.Magnitude
    ? { label: 'Magnitude', value: String(ev.metrics.Magnitude) }
    : ev.metrics?.FRP
      ? { label: 'Fire radiative power', value: String(ev.metrics.FRP) }
      : ev.metrics?.Alert
        ? { label: 'Alert level', value: String(ev.metrics.Alert) }
        : ev.metrics?.MaxKp
          ? { label: 'Geomagnetic Kp', value: String(ev.metrics.MaxKp) }
          : undefined;

  return {
    id: ev.id,
    category: ev.category,
    title: ev.title,
    status: ev.status === 'easing' ? 'reviewing' : ev.status,
    epistemicKind: normalizeEpistemicKind(ev.epistemicKind),
    confidence: buildConfidenceAssessment(ev),
    scaleMetric,
    placeName: ev.regionLabel,
    countryIso2: ev.countryIso2,
    lat: ev.lat,
    lon: ev.lon,
    radiusKm: ev.radiusKm,
    firstObservedAt: ev.firstObservedAt,
    lastUpdatedAt: ev.lastUpdatedAt,
    sources: [...ev.sourceIds],
    evidenceIds: [...ev.evidenceIds],
    uncertainties: [...ev.uncertainties],
  };
}

export function assetFromPowerPlant(plant: PowerPlantTuple): AssetOrSystem {
  return {
    id: `pp-${plant[1]}-${plant[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28)}`,
    kind: 'power_plant',
    name: plant[0],
    owner: plant[6] || undefined,
    status: 'historical',
    epistemicKind: 'historical_data',
    lat: plant[4],
    lon: plant[5],
    capacityLabel: `${Math.round(plant[3]).toLocaleString()} MW · ${plant[2]}`,
  };
}

export function sanitizeExternalUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}
