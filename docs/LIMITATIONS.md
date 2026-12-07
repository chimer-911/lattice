# RETICLE — Known Limitations & Coverage Boundaries

RETICLE reports data honestly, separates verified observations from model estimates and media reports, and exposes provider gaps explicitly rather than substituting synthetic values.

## 1. Public Camera Coverage (`#/cameras`, `public/data/cameras_verified.json`)
- **Audited Public Agency Feeds Only:** All `733` scraped YouTube embeds (`ytlive`) and `1,509` commercial/unverified community webcams were purged.
- **Uneven Global Coverage:** Currently covers **12 audited countries/territories** (`CA`, `DE`, `FI`, `GB`, `HK`, `ID`, `IS`, `NO`, `NZ`, `SG`, `TW`, `US`) publishing open DOT, road-weather, or municipal traffic portals. Countries without documented open unauthenticated portals explicitly show `"No verified public feeds currently available"` alongside local weather and hazard alternatives.
- **Availability Status:** Streams marked `temporarily_unavailable` (`93` at baseline audit) or `access_restricted` (`13` returning HTTP `403`, e.g. ALDOT ALGO) are hidden from default working browse results and viewable strictly in the availability filter.
- **No Surveillance or Object Tracking:** Client-side person/vehicle detection, optical flow, and synthetic depth overlays are removed.

## 2. Maritime AIS Coverage (`#/transport`)
- **Baltic AIS Envelope Only:** Unauthenticated live vessel tracks come from Finland Digitraffic Marine AIS (`lat 53–67°N`, `lon 9–31°E`). Outside the Baltic corridor, RETICLE explicitly reports `"Outside Baltic AIS coverage"` rather than estimating or fabricating vessel positions globally.
- **Chokepoint Transit Volume (`IMF PortWatch`):** Updates weekly with delayed reporting (`epistemicKind: delayed`), shown strictly separate from live tracks.

## 3. Macro, Trade & Financial Benchmarks (`#/compare`)
- **Currency & Reporting Lag:** World Bank macro series (`GDP`, `CPI`, `GDP per capita`) typically reflect the latest finalized annual release (`2023`–`2024`); UN Comtrade merchandise series may lag by country reporting schedules (`Unavailable — non-reporting or API lag`, never coerced to `0`).
- **Session Market Quotes (`Yahoo Finance` / `FRED` / `ECB`):** Delayed / end-of-day reference benchmarks only — **not for financial execution**. Subject to upstream HTTP `429` rate limits, during which cached series remain readable and ECB/FRED macro baselines remain isolated.

## 4. Network Diagnostics & Peering Context (`#/network`)
- **Not a Traceroute:** Combines Cloudflare DoH DNS records (`1.1.1.1`) and ASN ownership lookups (`RIPEstat` / `BGPView`) with selected-country PeeringDB exchange hubs and CAIDA IODA 72-hour outage telemetry.
- **Authorized Defensive Research Only:** RETICLE never performs active port scanning or intrusive probing.

## 5. Climate, Weather & Space Imagery (`#/place`, `#/space`)
- **Weather vs. Climate Modeling:** Open-Meteo `ERA5` 30-day history is a gridded reanalysis model (`model_estimate`), whereas NOAA/FAA `METAR` airport reports and NOAA `SWPC` solar wind data are station measurements (`direct_observation`).
- **Orbital Passes:** Computed client-side via `SGP4` from CelesTrak GP/OMM elements (`model_estimate`); atmospheric drag gradually degrades TLE accuracy over days.
- **Sentinel-2 Imagery:** Cataloged via ESA Copernicus Open / AWS Element84 Earth Search STAC (`10m` nominal RGB preview, filtered by cloud threshold); imagery is non-real-time (~5-day revisit cycle).

## 6. AI Briefs & Deterministic Physics Calculators (`#/briefs`, `#/monitor`)
- **Bounded Brief Synthesis:** Optional remote brief synthesis routes through `/api/v1/brief` with `[E-#]` citation verification. When remote endpoints time out or omit citations, RETICLE falls back to a strictly sourced deterministic brief citing local `EvidenceRecord` items and allows flagging inaccurate summaries locally.
- **Physics Calculators (`Technical tools` panel):** Collapsed by default. Assumptions: NOAA solar chronometer assumes a flat vertical shadow caster on WGS-84; Wadati seismic distance uses uniform crustal velocities (`Vp = 6.1 km/s`, `Vs = 3.55 km/s`); optical GSD assumes a nadir `36 mm` full-frame sensor at `4000 px` width (`9 μm` pixel pitch); RF terrain profile relies on Open-Meteo DEM (`90m/30m`) under `k = 4/3` Earth curvature and reports an explicit offline error if DEM fails.
