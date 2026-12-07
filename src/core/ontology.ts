import type {
  CanonicalEvent,
  CityGazetteerEntry,
  CountryMeta,
  EvidenceRecord,
  OntologyEdge,
  OntologyNode,
  PowerPlantTuple,
  SpatialAnchor,
} from '../types/domain';
import { haversineKm } from './geo';
import { getAnchorCoordinates } from './locations';
import { formatLocalAndUtc, getEpistemicBadge, partitionEvidenceByVerification } from './model';
import type { NormalizedAirTrack } from './mobility';

export interface OntologyBuildContext {
  cities: CityGazetteerEntry[];
  powerPlants: PowerPlantTuple[];
  cables: Array<{ name?: string; id?: string }>;
  chokepoints: Array<{ portid: string; name: string; country: string; lat: number; lon: number }>;
  events: CanonicalEvent[];
  evidenceMap: Map<string, EvidenceRecord>;
  tracks: NormalizedAirTrack[];
  macro?: {
    gdp?: { year: string; usdB: number } | null;
    comtrade?: { period: string; exportsUsdB: number; importsUsdB: number } | null;
  } | null;
  marketBrent?: { price: number; chgPct: number } | null;
  countriesMeta: Record<string, CountryMeta>;
}

export interface ConnectedGraph {
  nodes: OntologyNode[];
  edges: OntologyEdge[];
  nearbyCities: Array<CityGazetteerEntry & { distKm: number }>;
  nearbyPlants: Array<{ name: string; fuel: string; mw: number; lat: number; lon: number; distKm: number }>;
  nearbyChokepoints: Array<{ portid: string; name: string; distKm: number; lat: number; lon: number }>;
  citedEvidence: EvidenceRecord[];
}

export function buildInvestigationGraph(
  focus: { event?: CanonicalEvent | null; anchor?: SpatialAnchor | null },
  ctx: OntologyBuildContext,
): ConnectedGraph {
  const ancCoords = getAnchorCoordinates(focus.anchor);
  const hasSpatialFocus = Boolean(focus.event) || ancCoords.hasCoords;
  const lat = focus.event?.lat ?? ancCoords.lat ?? 0;
  const lon = focus.event?.lon ?? ancCoords.lon ?? 0;
  const radius = focus.event?.radiusKm ?? 260;

  const nodes: OntologyNode[] = [];
  const edges: OntologyEdge[] = [];
  const citedEvidence: EvidenceRecord[] = [];
  const seenIds = new Set<string>();

  const addNode = (n: OntologyNode) => {
    if (!seenIds.has(n.id)) {
      seenIds.add(n.id);
      nodes.push(n);
    }
  };

  // Proximity scans over authoritative datasets (only when a geographic focus exists)
  const nearbyCities = hasSpatialFocus
    ? ctx.cities
        .map((c) => ({ ...c, distKm: Math.round(haversineKm(lat, lon, c.lat, c.lon)) }))
        .filter((c) => c.distKm <= Math.max(radius, 350))
        .sort((a, b) => a.distKm - b.distKm || b.pop - a.pop)
        .slice(0, 6)
    : [];

  const nearbyPlants = hasSpatialFocus
    ? ctx.powerPlants
        .map((p) => ({
          name: p[0],
          fuel: p[2],
          mw: p[3],
          lat: p[4],
          lon: p[5],
          distKm: Math.round(haversineKm(lat, lon, p[4], p[5])),
        }))
        .filter((p) => p.distKm <= Math.max(radius, 300))
        .sort((a, b) => b.mw - a.mw)
        .slice(0, 6)
    : [];

  const nearbyChokepoints = hasSpatialFocus
    ? ctx.chokepoints
        .map((cp) => ({ ...cp, distKm: Math.round(haversineKm(lat, lon, cp.lat, cp.lon)) }))
        .filter((cp) => cp.distKm <= 800)
        .sort((a, b) => a.distKm - b.distKm)
        .slice(0, 3)
    : [];

  const primaryId = focus.event ? `ev-${focus.event.id}` : `anc-${focus.anchor?.id || 'global'}`;
  const regionId = `reg-${focus.anchor?.iso2 || nearbyCities[0]?.iso2 || 'zone'}`;

  if (focus.event) {
    addNode({
      id: primaryId,
      lane: 0,
      kind: 'event',
      title: focus.event.title.slice(0, 32),
      subtitle: `${focus.event.category.toUpperCase()} · ${focus.event.confidence.toUpperCase()}`,
      lat: focus.event.lat,
      lon: focus.event.lon,
      statusColor: focus.event.severity >= 75 ? 'vermilion' : 'ochre',
      event: focus.event,
    });
    for (const eid of focus.event.evidenceIds) {
      const rec = ctx.evidenceMap.get(eid);
      if (rec) citedEvidence.push(rec);
    }
  } else {
    const localEv = ctx.events
      .filter((e) => haversineKm(lat, lon, e.lat, e.lon) <= 950)
      .slice(0, 2);
    if (localEv.length > 0) {
      for (const ev of localEv) {
        const nid = `ev-${ev.id}`;
        addNode({
          id: nid,
          lane: 0,
          kind: 'event',
          title: ev.title.slice(0, 30),
          subtitle: `${ev.category.toUpperCase()} · ${ev.confidence.toUpperCase()}`,
          lat: ev.lat,
          lon: ev.lon,
          statusColor: ev.severity >= 75 ? 'vermilion' : 'ochre',
          event: ev,
        });
        edges.push({ from: nid, to: regionId, relation: 'LOCATED_IN', label: 'AFFECTS_AREA' });
        for (const eid of ev.evidenceIds) {
          const rec = ctx.evidenceMap.get(eid);
          if (rec) citedEvidence.push(rec);
        }
      }
    } else {
      addNode({
        id: 'ev-nominal',
        lane: 0,
        kind: 'event',
        title: 'No Acute Hazard Clustered',
        subtitle: '950 km regional scan nominal',
        statusColor: 'sage',
      });
      edges.push({ from: 'ev-nominal', to: regionId, relation: 'LOCATED_IN', label: 'BASELINE' });
    }
  }

  // Lane 1: Geography / Chokepoint Anchor
  addNode({
    id: regionId,
    lane: 1,
    kind: 'region',
    title: focus.anchor?.name || nearbyCities[0]?.country || focus.event?.regionLabel.slice(0, 28) || 'Region AOI',
    subtitle: `${lat.toFixed(2)}°, ${lon.toFixed(2)}° · ${nearbyCities[0]?.name || 'Spatial Zone'}`,
    lat,
    lon,
    iso2: focus.anchor?.iso2 || nearbyCities[0]?.iso2,
    statusColor: 'accent',
    anchor: focus.anchor || undefined,
  });
  if (focus.event) {
    edges.push({ from: primaryId, to: regionId, relation: 'LOCATED_IN', label: `WITHIN ${radius} KM` });
  }

  for (const cp of nearbyChokepoints.slice(0, 1)) {
    const cpNodeId = `cp-${cp.portid}`;
    addNode({
      id: cpNodeId,
      lane: 1,
      kind: 'infra',
      title: cp.name.slice(0, 28),
      subtitle: `IMF PORTWATCH · ${cp.distKm} km`,
      lat: cp.lat,
      lon: cp.lon,
      statusColor: 'ochre',
    });
    edges.push({
      from: focus.event ? primaryId : regionId,
      to: cpNodeId,
      relation: 'DISRUPTS_CORRIDOR',
      label: 'PROXIMATE_CHOKEPOINT',
    });
  }

  // Lane 2: Connected Infrastructure, Macro & Airspace Systems
  if (nearbyPlants.length > 0) {
    const totalMw = nearbyPlants.reduce((s, p) => s + p.mw, 0);
    const pNodeId = 'sys-wri-grid';
    addNode({
      id: pNodeId,
      lane: 2,
      kind: 'infra',
      title: `${nearbyPlants.length} WRI Power Facilities`,
      subtitle: `${(totalMw / 1000).toFixed(1)} GW within ${Math.max(radius, 300)} km`,
      lat: nearbyPlants[0].lat,
      lon: nearbyPlants[0].lon,
      statusColor: 'accent',
    });
    edges.push({ from: regionId, to: pNodeId, relation: 'PROXIMATE_TO', label: 'GRID_EXPOSURE' });
  }

  if (ctx.macro?.gdp || ctx.macro?.comtrade) {
    const mId = 'sys-macro';
    addNode({
      id: mId,
      lane: 2,
      kind: 'macro',
      title: `Macro: GDP $${ctx.macro.gdp?.usdB ?? '--'}B`,
      subtitle: `Comtrade Exp $${ctx.macro.comtrade?.exportsUsdB ?? '--'}B / Imp $${ctx.macro.comtrade?.importsUsdB ?? '--'}B`,
      statusColor: 'violet',
    });
    edges.push({ from: regionId, to: mId, relation: 'EXPOSED_TRADE', label: 'ECONOMIC_CONTEXT' });
  }

  if (ctx.marketBrent && (nearbyChokepoints.length > 0 || focus.event?.category === 'maritime')) {
    const bId = 'sys-brent';
    addNode({
      id: bId,
      lane: 2,
      kind: 'macro',
      title: `Brent Crude $${ctx.marketBrent.price}`,
      subtitle: `${ctx.marketBrent.chgPct >= 0 ? '+' : ''}${ctx.marketBrent.chgPct}% · Delayed EOD`,
      statusColor: 'ochre',
    });
    edges.push({ from: regionId, to: bId, relation: 'EXPOSED_TRADE', label: 'CORRELATED_BENCHMARK' });
  }

  const degAc = ctx.tracks.filter((t) => t.gpsDegraded && haversineKm(lat, lon, t.lat, t.lon) <= 450);
  if (ctx.tracks.length > 0) {
    const aId = 'sys-airspace';
    addNode({
      id: aId,
      lane: 2,
      kind: 'telecom',
      title: `Airspace: ${ctx.tracks.length} ADS-B`,
      subtitle: degAc.length ? `${degAc.length} low-NACp GNSS flags` : 'Nominal NACp signal integrity',
      statusColor: degAc.length ? 'ochre' : 'sage',
    });
    edges.push({ from: regionId, to: aId, relation: 'PROXIMATE_TO', label: 'AIR_CORRIDOR' });
  }

  // Lane 3: Supporting Evidence Records (unique)
  const lane2Nodes = nodes.filter((n) => n.lane === 2);
  citedEvidence.slice(0, 3).forEach((ev, idx) => {
    const evNodeId = `evd-${ev.id}`;
    const badge = getEpistemicBadge(ev.epistemicKind);
    addNode({
      id: evNodeId,
      lane: 3,
      kind: 'evidence',
      title: `[${ev.id}] ${ev.sourceName}`.slice(0, 28),
      subtitle: `${badge.label} · ${formatLocalAndUtc(ev.observedAt).utc}`,
      statusColor: badge.tone,
      evidence: ev,
    });
    const srcNode = lane2Nodes[idx % Math.max(1, lane2Nodes.length)] || nodes[0];
    if (srcNode) edges.push({ from: srcNode.id, to: evNodeId, relation: 'CORROBORATED_BY', label: 'Evidence' });
  });

  if (nearbyPlants.length > 0 && nodes.filter((n) => n.lane === 3).length < 4) {
    const wriId = 'evd-wri';
    addNode({
      id: wriId,
      lane: 3,
      kind: 'evidence',
      title: 'WRI Global Plant DB v1.3',
      subtitle: 'Historical data · CC BY 4.0',
      statusColor: 'muted',
    });
    edges.push({ from: 'sys-wri-grid', to: wriId, relation: 'CORROBORATED_BY', label: 'Inventory' });
  }

  if (ctx.macro?.comtrade && nodes.filter((n) => n.lane === 3).length < 4) {
    const comId = 'evd-wb-com';
    addNode({
      id: comId,
      lane: 3,
      kind: 'evidence',
      title: 'World Bank & UN Comtrade',
      subtitle: `Historical data · ${ctx.macro.comtrade.period}`,
      statusColor: 'muted',
    });
    edges.push({ from: 'sys-macro', to: comId, relation: 'CORROBORATED_BY', label: 'Baseline series' });
  }

  return { nodes, edges, nearbyCities, nearbyPlants, nearbyChokepoints, citedEvidence };
}

export function assembleCitedBrief(params: {
  title: string;
  anchor?: SpatialAnchor | null;
  events: CanonicalEvent[];
  evidence: EvidenceRecord[];
  macroSummary?: string;
  climateSummary?: string;
  gaps: string[];
}): string {
  const nowFmt = formatLocalAndUtc(new Date());
  const parts = partitionEvidenceByVerification(params.evidence);
  const lines: string[] = [
    `Situation Brief · ${params.title}`,
    `Compiled: ${nowFmt.utc} · Standard: Sourced Records Only`,
    '',
    '1. Direct observations & official updates',
  ];

  if (parts.verified.length) {
    parts.verified.slice(0, 5).forEach((e) => {
      const badge = getEpistemicBadge(e.epistemicKind);
      lines.push(`• [${e.id} · ${badge.label}] ${e.summary} (${formatLocalAndUtc(e.observedAt).utc})`);
    });
  } else {
    lines.push('• No direct sensor observations or official updates matched this geographic scope.');
  }

  lines.push('', '2. Reported by media & unverified claims (requires independent confirmation)');
  if (parts.mediaAndUnverified.length) {
    parts.mediaAndUnverified.slice(0, 4).forEach((e) => {
      const badge = getEpistemicBadge(e.epistemicKind);
      lines.push(`• [${e.id} · ${badge.label}] ${e.summary} (Requires independent corroboration)`);
    });
  } else {
    lines.push('• No uncorroborated media reports attached.');
  }

  if (parts.modelsAndHistory.length || params.macroSummary || params.climateSummary) {
    lines.push('', '3. Model estimates & historical reference');
    parts.modelsAndHistory.slice(0, 3).forEach((e) => {
      const badge = getEpistemicBadge(e.epistemicKind);
      lines.push(`• [${e.id} · ${badge.label}] ${e.summary}`);
    });
    if (params.macroSummary) lines.push(`• [Historical data] ${params.macroSummary}`);
    if (params.climateSummary) lines.push(`• [Model estimate] ${params.climateSummary}`);
  }

  lines.push(
    '',
    '4. Interpretation note (correlation vs. causation)',
    '• Spatial proximity and concurrent movements represent observational or temporal alignment and are not automatically treated as proven causal chains.',
    '',
    '5. Explicit coverage limits & unavailable data',
  );
  parts.unavailable.forEach((e) => {
    lines.push(`• [Unavailable · ${e.sourceName}] ${e.summary}`);
  });
  params.gaps.forEach((g) => lines.push(`• [Unavailable] ${g}`));

  return lines.join('\n');
}
