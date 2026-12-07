# LATTICE Changelog (v2.0.0 — Rebuild)

## Stage 7 Baseline & Steps L1–L7 — Complete Spatial Environment Rebuild (`Obsidia Cartographica`)
- **Clean Architecture Purge:** Replaced all legacy multi-page dashboard routes and CSS monoliths with a unified full-bleed spatial environment (`LatticeShell.ts`, `lattice-tokens.css`, `lattice-shell.css`) backed by pure domain services.
- **Spatial Canvas (`GlobeWorkspace.ts`):** Built Esri Dark/Light Gray Canvas, Relief, Night Lights, and Satellite basemaps with local Natural Earth 110m geometry, Globe & Flat Mercator projections, dynamic solar terminator, scale-filtered city labels, and non-interleaved WebGL2 deck.gl data layers.
- **Command Search & Chronology (`CommandPalette.ts`):** Added Raycast-style `/` & `Ctrl/Cmd+K` search and NASA Worldview-style tick-ruler temporal filtering (`24h / 7d / 30d`).
- **Contextual Inspector & Perspectives:** Wired all 13 analytical perspectives across 4 dynamic Inspector sections (`Overview | Chronology | Links | Evidence`) including interactive SVG spatial dependency graphs, honest periodic camera viewer + category/reachability filters, and filterable 23-provider Sources modal.
- **Workspaces:** Implemented unit-checked Comparative Analysis (`CompareView.ts`), deterministic Watch Rules (`MonitorView.ts`), and reload-persistent Saved Investigations & Calculators (`SavedWorkView.ts`).

## Step L8 — Real-Time Dynamic Feeds, Hardening & E2E Production Verification
- **Live Telemetry & Dynamic Feeds:** Added 60s background live sync toggle (`Live / Paused` + manual `Sync`), 2-second real-time J2 orbital propagation (`Space & Earth Observation`), dynamic pan-and-scan ADS-B aircraft updates (`Aviation`), Play/Pause RainViewer radar animation (`Climate & Hazards`), clickable flights/satellites/buoys/AIS vessels, and Shift+Click / `Probe` coordinate inspection.
- **On-Demand Entity Recon:** Every selected geographic entity now loads live Open-Meteo weather, CAMS AQI, DEM elevation, regional media headlines, deterministic orbital overpasses, on-demand 150nm ADS-B airspace scans with GNSS integrity flagging, live Sentinel-2 optical STAC captures, and manual camera frame refresh.
- **Investigate Workbench (`InvestigateView.ts`):** Added dedicated live workbench combining NOAA SWPC solar telemetry, markets/FX, CISA KEV advisories, Cloudflare DoH + RIPE ASN lookup, CAIDA IODA/BGP checks, 16-point DEM terrain elevation profiles, and NOAA METAR aviation boards.
