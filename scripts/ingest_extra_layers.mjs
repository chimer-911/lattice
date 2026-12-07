import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';

dns.setDefaultResultOrder('ipv4first');
const OUT_DIR = 'C:/Users/aryam/.gemini/antigravity/scratch/aryaman-oss/reticle/public/data';

function parseCsvRow(line) {
  const cols = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { inQ = !inQ; continue; }
    if (ch === ',' && !inQ) { cols.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cols.push(cur.trim());
  return cols;
}

console.log('1. Downloading Natural Earth 50m Populated Places Gazetteer...');
const neR = await fetch('https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_populated_places_simple.geojson', { signal: AbortSignal.timeout(20000) });
const neJson = await neR.json();
const cities = (neJson.features || []).map((f) => {
  const p = f.properties || {};
  const [lon, lat] = f.geometry?.coordinates || [];
  return {
    name: p.name || p.nameascii,
    iso2: p.iso_a2 || '',
    country: p.adm0name || '',
    pop: Number(p.pop_max || p.pop_min || 0),
    lat: Number((lat || 0).toFixed(4)),
    lon: Number((lon || 0).toFixed(4)),
  };
}).filter((c) => c.name && Number.isFinite(c.lat) && Number.isFinite(c.lon))
  .sort((a, b) => b.pop - a.pop);

fs.writeFileSync(path.join(OUT_DIR, 'cities_gazetteer.json'), JSON.stringify(cities));
console.log(`   -> Saved ${cities.length} global cities (${(fs.statSync(path.join(OUT_DIR, 'cities_gazetteer.json')).size / 1024).toFixed(1)} KB)`);

console.log('2. Downloading WRI Global Power Plant Database (35k plants CSV)...');
const wriR = await fetch('https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv', { signal: AbortSignal.timeout(30000) });
const wriTxt = await wriR.text();
const lines = wriTxt.split(/\r?\n/);
const header = parseCsvRow(lines[0]);
const col = (name) => header.indexOf(name);
const cIso3 = col('country'), cName = col('name'), cCap = col('capacity_mw'), cLat = col('latitude'), cLon = col('longitude'), cFuel = col('primary_fuel'), cOwner = col('owner');

const allPlants = [];
const byCountryFuel = {};
for (let i = 1; i < lines.length; i++) {
  if (!lines[i]) continue;
  const r = parseCsvRow(lines[i]);
  const iso3 = r[cIso3];
  const mw = Number(r[cCap] || 0);
  const lat = Number(r[cLat]);
  const lon = Number(r[cLon]);
  const fuel = r[cFuel] || 'Other';
  if (!iso3 || !Number.isFinite(lat) || !Number.isFinite(lon) || mw <= 0) continue;

  if (!byCountryFuel[iso3]) byCountryFuel[iso3] = { totalMw: 0, count: 0, fuels: {} };
  byCountryFuel[iso3].totalMw += mw;
  byCountryFuel[iso3].count += 1;
  byCountryFuel[iso3].fuels[fuel] = Math.round((byCountryFuel[iso3].fuels[fuel] || 0) + mw);

  allPlants.push([r[cName]?.slice(0, 44) || 'Power Station', iso3, fuel, Math.round(mw), Number(lat.toFixed(4)), Number(lon.toFixed(4)), (r[cOwner] || '').slice(0, 32)]);
}
allPlants.sort((a, b) => b[3] - a[3]);
const topPlants = allPlants.slice(0, 2600);
for (const k of Object.keys(byCountryFuel)) byCountryFuel[k].totalMw = Math.round(byCountryFuel[k].totalMw);

const ppPayload = { totalGlobalPlants: allPlants.length, sampleCount: topPlants.length, byCountryFuel, cols: ['name', 'iso3', 'fuel', 'mw', 'lat', 'lon', 'owner'], rows: topPlants };
fs.writeFileSync(path.join(OUT_DIR, 'power_plants.json'), JSON.stringify(ppPayload));
console.log(`   -> Saved top ${topPlants.length}/${allPlants.length} power plants + country fuel mixes (${(fs.statSync(path.join(OUT_DIR, 'power_plants.json')).size / 1024).toFixed(1)} KB)`);
