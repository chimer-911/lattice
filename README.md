# LATTICE — Global Spatial Intelligence Environment

LATTICE is a full-bleed spatial intelligence environment built on **MapLibre GL JS v5** and **deck.gl** (`Obsidia Cartographica` dark and daylight themes). Geography is the primary canvas: every country, city, maritime chokepoint, generation facility, hazard event, orbital pass, and audited agency camera is anchored spatially with explicit source provenance.

## Working Environments & Real-Time Capabilities
- **Explore:** Full-bleed interactive globe & flat projection (`Atlas`, `Sat`, `Relief`, `Night`), 13 analytical perspectives, tick-ruler chronology scrubber (`24h / 7d / 30d`), dynamic solar terminator, pan-and-scan civil ADS-B tracks, 2-second Keplerian J2 orbital propagation (`CelesTrak`), Play/Pause RainViewer precipitation radar loops, clickable aircraft/satellites/buoys/AIS vessels, Shift+Click / `Probe` coordinate inspection, live Open-Meteo weather + CAMS AQI + DEM elevation, on-demand Sentinel-2 optical STAC footprints, and audited public camera periodic snapshots.
- **Investigate:** Multi-domain real-time diagnostics workbench featuring NOAA SWPC solar wind / Kp telemetry, macro benchmarks (`Yahoo/FRED/ECB`), CISA KEV advisories, Cloudflare 1.1.1.1 DoH DNS + RIPE/BGPView ASN lookup, CAIDA IODA network outage checks, 16-point Open-Meteo DEM terrain elevation transects, and live airport NOAA METAR boards.
- **Compare:** Unit-checked side-by-side country & city comparative matrices (`World Bank`, `UN Comtrade`, `WRI`, `PeeringDB`), missing-data transparency (`No data` / `Unavailable` instead of `0`), great-circle globe links, CSV export, and Saved Work persistence.
- **Monitor:** Client-persisted (`localStorage`) watch rules evaluated deterministically against loaded observations with Mute/Resume zero-polling states and one-click globe inspection jumps.
- **Saved Work:** Cross-reload persistent viewpoint & comparison workspace with editable field notes, deterministic WGS-84 geodesic distance, and Nadir Optical GSD calculators.

## Audited Upstream Architecture (`23` Registered Providers)
- `api/_handlers.mjs`, `api/_registry.mjs` — Serverless proxy layer with upstream `429` backoff/cooldown isolation, full provider limitations registry (`Sources` modal), and strict SSRF allowlist on public agency camera snapshots (`/api/cam`).
- `src/core/` — Pure orbital propagation (`SGP4`/J2), solar terminator astronomy, great-circle geometry, event deduplication (`USGS` + `EMSC`), GNSS interference detection (`NACp <= 4`), and conceptual entity validation.
- `scripts/audit_cameras.mjs` — Audits public agency camera catalogs into `public/data/cameras_verified.json`.

## Verification & Build
```bash
# Run unit & schema test suite (Vitest)
npm test

# TypeScript strict check + Vite production build
npm run build

# Audit verified public agency cameras
npm run audit:cameras

# Local production preview
npm run preview
```
