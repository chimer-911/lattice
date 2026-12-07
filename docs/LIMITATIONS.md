# LATTICE — Known Limitations & Coverage Boundaries

LATTICE reports data honestly, separates direct observations from model estimates and media reports, and exposes provider gaps explicitly rather than substituting synthetic values.

## 1. Public Camera Coverage (`Public Cameras & Webcams`, `public/data/cameras_verified.json`)
- **Audited Public Agency Feeds Only:** Unverified community scrapes and YouTube embeds were permanently purged.
- **Regional Coverage:** Currently covers open DOT, road-weather, and municipal portals across **12 countries/territories** (`CA`, `DE`, `FI`, `GB`, `HK`, `ID`, `IS`, `NO`, `NZ`, `SG`, `TW`, `US`). Countries without open unauthenticated portals display explicit coverage notices alongside local weather and hazard alternatives.
- **Periodic Snapshots:** Agency JPEGs (`format: jpg`) are periodically refreshed images — explicitly labeled *"Periodically refreshed public image (not live video)"* — never labeled as `LIVE` streaming video. Unreachable endpoints are filtered out by default (`Verified reachable only`).

## 2. Maritime & Aviation Coverage
- **Baltic AIS Envelope:** Unauthenticated vessel tracks originate strictly from Finland Fintraffic Digitraffic Marine AIS (`Baltic Sea`, lat `53–67°N`, lon `9–31°E`). Outside Baltic AIS coverage, LATTICE explicitly reports `"Outside Baltic AIS coverage"` rather than estimating or fabricating global ship positions.
- **IMF PortWatch Chokepoints:** Reflect delayed/weekly port call volume buckets, explicitly distinct from live vessel transponders.
- **Civil ADS-B (`opendata.adsb.fi` / `adsb.lol`):** Feeder-dependent terrestrial coverage within ~250 nm query rings; oceanic gaps exist where no ground feeders operate. GPS integrity alerts (`NACp <= 4` / `NIC <= 3`) reflect transponder quality reports, not attributed spoofing actors.

## 3. Macro, Markets & Network Diagnostics
- **Macro Lag:** World Bank & UN Comtrade baselines lag by country reporting schedules (`Unavailable` shown instead of coercing missing figures to `0`).
- **Session Markets (`Yahoo/FRED/ECB`):** Delayed/end-of-day reference benchmarks only, subject to upstream `429` limits.
- **DNS/ASN/IODA (`Investigate`):** Uses Cloudflare `1.1.1.1` DoH, RIPE/BGPView ASN lookups, PeeringDB IXPs, and CAIDA IODA 72-hour telemetry — not active packet traceroutes or port scans.

## 4. Orbital, Imagery & Terrain Models
- **J2 Orbital Propagation & Overpasses:** Computed client-side from latest CelesTrak OMM elements (`model_estimate`).
- **Sentinel-2 STAC:** ESA Copernicus / AWS Element84 Earth Search captures (~5-day revisit, subject to cloud cover).
- **Terrain Elevation & RainViewer:** Uses Open-Meteo 90m DEM transects and past ~2-hour RainViewer radar frames (10-minute composite steps).
