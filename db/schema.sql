-- RETICLE Reference Relational Schema (PostgreSQL 16 + PostGIS 3.4)
-- NOTE: Optional blueprint only. Active web deployment runs statelessly using browser IndexedDB persistence;
-- no PostgreSQL driver or server database is connected in runtime code.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS spatial_entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL, -- 'country' | 'city' | 'chokepoint' | 'port' | 'power_plant' | 'ixp' | 'cable'
  name TEXT NOT NULL,
  iso2 CHAR(2),
  iso3 CHAR(3),
  geom GEOGRAPHY(Geometry, 4326),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_id TEXT NOT NULL,
  license TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_entities_geom ON spatial_entities USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_entities_kind ON spatial_entities (kind);
CREATE INDEX IF NOT EXISTS idx_entities_name_trgm ON spatial_entities USING GIN (name gin_trgm_ops);

CREATE TABLE IF NOT EXISTS canonical_events (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL, -- 'seismic' | 'wildfire' | 'disaster' | 'maritime' | 'geopolitics' | 'spacewx' | 'network'
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ongoing', 'advisory', 'easing', 'historical')),
  confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  severity DOUBLE PRECISION NOT NULL DEFAULT 0,
  centroid GEOGRAPHY(Point, 4326),
  scope_radius_km DOUBLE PRECISION NOT NULL DEFAULT 50,
  first_observed_at TIMESTAMPTZ NOT NULL,
  last_updated_at TIMESTAMPTZ NOT NULL,
  uncertainties JSONB NOT NULL DEFAULT '[]'::jsonb,
  attributes JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_events_centroid ON canonical_events USING GIST (centroid);
CREATE INDEX IF NOT EXISTS idx_events_time ON canonical_events (last_updated_at DESC);

CREATE TABLE IF NOT EXISTS evidence_records (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  epistemic_kind TEXT NOT NULL CHECK (epistemic_kind IN ('observation', 'official_report', 'media_report', 'model_reanalysis', 'derived_calc')),
  freshness TEXT NOT NULL CHECK (freshness IN ('live', 'near_realtime', 'delayed', 'periodic', 'historical')),
  observed_at TIMESTAMPTZ NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  url TEXT,
  summary TEXT NOT NULL,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS entity_event_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  relation TEXT NOT NULL, -- 'LOCATED_IN' | 'CORROBORATED_BY' | 'PROXIMATE_TO' | 'DISRUPTS_CORRIDOR' | 'EXPOSED_MACRO'
  weight DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  evidence_id TEXT REFERENCES evidence_records(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (from_id, to_id, relation)
);

CREATE TABLE IF NOT EXISTS observations_ts (
  series_key TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  value DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL,
  freshness TEXT NOT NULL,
  PRIMARY KEY (series_key, entity_id, observed_at)
);

CREATE INDEX IF NOT EXISTS idx_obs_entity_time ON observations_ts (entity_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS investigations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  state_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
