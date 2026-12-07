# RETICLE — Global Open Telemetry, Place Intelligence & Verification Environment

RETICLE brings together verified public hazard feeds, macroeconomic statistics, atmospheric/climate series, airspace & maritime observations, space weather & Copernicus imagery catalogs, network routing context, and audited public camera portals — presented cleanly on desktop and mobile with strict source attribution.

## Core Design Principles
- **Worldwide Neutrality:** No hardcoded country defaults; every geographically scoped view provides an independent global country/territory selector (~249 ISO entities).
- **Epistemic Transparency:** Direct sensor observations (`USGS`, `EMSC`, `NOAA SWPC`, `OpenSky/ADS-B`), official agency bulletins (`UN GDACS`, `NASA EONET`, `CISA KEV`), model estimates (`Open-Meteo ERA5`, `SGP4`), historical series (`World Bank`, `UN Comtrade`), and media reports (`GDELT v2`) are labeled and separated cleanly.
- **Audited Public Cameras (`scripts/audit_cameras.mjs`):** Includes only documented official transport, road-weather, harbour, and municipal camera portals with explicit operator attribution, terms links, and probed status (`public/data/cameras_verified.json`). Unverified community streams and YouTube scrapes are excluded; countries without open portals show honest coverage notices.
- **Lazy Visualization & Mobile Performance:** Initial startup paints without WebGL overhead; `MapLibre` / `deck.gl` and `hls.js` load strictly on demand.

## Project Structure
- `api/_handlers.mjs`, `api/_registry.mjs` — Serverless proxy endpoints, upstream backoff/cooldown handling, 23-provider registry, and strict SSRF allowlisted public camera media proxy.
- `src/core/` — Pure spatial math, orbital SGP4 propagation, event deduplication, provenance model (`sanitizeExternalUrl`, canonical epistemic metadata), and deterministic analytics.
- `src/data/` — IndexedDB/LRU cache and gateway with scoped request cancellation (`AbortController`).
- `src/ui/` — Modular route views (`HomeView`, `PlaceView`, `SourcesView`, `EventsView`, `CompareView`, `TransportView`, `SpaceView`, `NetworkView`, `CamerasView`, `MonitorView`, `BriefsView`, `TechnicalToolsPanel`).
- `scripts/audit_cameras.mjs` — Provenance & HTTP health auditor generating `public/data/cameras_verified.json`.
- `docs/LIMITATIONS.md`, `docs/CHANGELOG.md` — Detailed coverage boundaries, assumptions, and rebuild history.

## Development & Verification
```bash
# Run unit and schema verification tests (Vitest)
npm test

# Type-check (tsc --noEmit) and build production bundle (Vite)
npm run build

# Re-run HTTP health & provenance audit against public camera agencies
npm run audit:cameras

# Start production preview / local server
npm run preview
```
