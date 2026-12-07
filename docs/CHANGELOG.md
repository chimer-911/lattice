# RETICLE Rebuild Changelog (v2.0.0)

## Stage 0–1 — Audit, Security Hardening & Truthful Architecture
- Audited legacy HUD dashboard and removed synthetic `depth` shaders, `HUD radar` animations, `0`-for-missing economic coercion, silent GDELT-to-EONET substitution, and India/US regional defaults.
- Hardened backend upstream proxies in `api/_handlers.mjs`, added `/api/v1/eonet`, and introduced normalized 7-class epistemic provenance (`Official update`, `Direct observation`, `Reported by media`, `Model estimate`, `Historical data`, `Unverified`, `Unavailable`).

## Stage 2 — Calm Design System, Lazy Map & Neutral Start
- Implemented calm high-contrast `Obsidia` dark/light design tokens, zero WebGL initialization on startup (`GlobeWorkspace` loaded strictly on demand), hash router (`#/` through `#/sources`) with scroll memory, and mobile-first `390x844` responsive drawer navigation (`>= 40–44px` touch targets).
- Added global ~249-territory `CountrySelector` and neutral Question-First Home (`HomeView.ts`) with natural-language search and ambiguity disambiguation (`CommandPalette.ts`).

## Stage 3–4 — Domain Workspaces (Place, Sources, Events, Economy, Transport, Space, Network)
- Rebuilt `PlaceView.ts` (one-scroll place briefing, unit toggle, ERA5 curve, verified vs media events, opt-in map legend).
- Documented all **23 upstream providers** in `api/_registry.mjs` and `SourcesView.ts` with license links, cadence, limitations, and filters.
- Rebuilt `EventsView.ts` with multi-agency USGS+EMSC deduplication and separate EONET vs GDELT sections; `CompareView.ts` for up to 6 countries (CSV/JSON export + mobile stacked cards); `TransportView.ts` with global ICAO hubs and explicit Baltic AIS bounds; `SpaceView.ts` separating 1-min NOAA SWPC from SGP4/STAC/DONKI; `NetworkView.ts` with geographically independent DoH/PeeringDB context and HTTPS normalized arXiv links.

## Stage 5 — Verified Camera Audit & Honest Public Camera Explorer
- Added `scripts/audit_cameras.mjs` and generated `public/data/cameras_verified.json` (`1,754` audited cameras across `12` countries with operator, official portal link, terms, purpose note, category, and HTTP probe health); purged all `733` scraped YouTube embeds (`ytlive`) and `1,509` commercial/unverified community webcams.
- Tightened `/api/cam` SSRF allowlist strictly around audited agency hosts and removed `/api/v1/ytlive`.
- Replaced CV-tagged `LiveCctvPage` with `CamerasView.ts` (zero surveillance/object-tagging controls, single-stream browser playback verification, dynamic `hls.js` chunking shrinking initial app bundle by ~600 KB, honest uncovered-country notices).

## Stage 6 — Watch Monitor, Cited Briefs & Progressive Technical Tools
- Built `MonitorView.ts` with quiet country/topic/severity watch rules persisted in browser IndexedDB, manual/pause zero-polling guarantee, deduplicated match feed, and delete Undo recovery.
- Built `BriefsView.ts` with geographic scope & time window headers, interactive `[E-#]` citation pills backed by `#briefSourceDrawer`, `"Report inaccurate summary"` local feedback, Markdown/JSON export, and deterministic cited fallback on AI endpoint timeouts.
- Wrapped Solar Shadow, Terrain RF LOS (with explicit Open-Meteo DEM offline error disclosure), Wadati seismic, Optical GSD, and Connected Entity Graph inside collapsed-by-default `TechnicalToolsPanel.ts`.

## Stage 7 — Security Audit, Mobile Perf Profiling & Release Verification
- Verified `0` leaked credentials, strict external URL validation (`sanitizeExternalUrl`) & HTML escaping (`escapeHtml`), full end-to-end Chromium verification across desktop (`1440x900`) and constrained mobile (`390x844`), and updated project documentation (`README.md`, `docs/LIMITATIONS.md`, `docs/CHANGELOG.md`).
