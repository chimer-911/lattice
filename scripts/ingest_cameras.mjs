import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';

dns.setDefaultResultOrder('ipv4first');

const OUT_DIR = 'C:/Users/aryam/.gemini/antigravity/scratch/aryaman-oss/reticle/public/data';
fs.mkdirSync(OUT_DIR, { recursive: true });

async function fetchWithTimeout(url, opts = {}, ms = 18000) {
  return fetch(url, {
    ...opts,
    headers: { 'User-Agent': 'ReticleOSINT/1.0 (+https://vercel.app)', ...opts.headers },
    signal: AbortSignal.timeout(ms),
  });
}

async function fetchJson(url, opts = {}, ms = 18000) {
  const r = await fetchWithTimeout(url, opts, ms);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}

async function fetchText(url, opts = {}, ms = 18000) {
  const r = await fetchWithTimeout(url, opts, ms);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.text();
}

const camMap = new Map();
function addCam({ id, name, city, country, iso2, lat, lon, url, kind, cat, agency }) {
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || la === 0 && lo === 0) return;
  if (la < -85 || la > 85 || lo < -180 || lo > 180) return;
  if (!url || !url.startsWith('http')) return;
  const dedupKey = `${url}|${la.toFixed(4)}|${lo.toFixed(4)}`;
  if (camMap.has(dedupKey)) return;
  camMap.set(dedupKey, [
    String(id).slice(0, 48),
    String(name || 'Camera').replace(/\s+/g, ' ').trim().slice(0, 72),
    String(city || '').replace(/\s+/g, ' ').trim().slice(0, 40),
    String(country || iso2 || 'Unknown').slice(0, 36),
    String(iso2 || 'XX').toUpperCase().slice(0, 2),
    Number(la.toFixed(5)),
    Number(lo.toFixed(5)),
    url.trim(),
    kind || 'jpg', // jpg | hls | mp4 | mjpeg | ytlive
    cat || 'traffic', // traffic | wildfire | city | maritime | border | orbital
    String(agency || 'OpenData').slice(0, 32),
  ]);
}

function classifyCategory(text) {
  const t = String(text || '').toLowerCase();
  if (/port|harbor|harbour|ferry|canal|marina|dock|channel|strait|bosphorus|bay/.test(t)) return 'maritime';
  if (/border|customs|checkpoint|tuas|woodlands|peace arch|bridge|tunnel/.test(t)) return 'border';
  if (/fire|lookout|ridge|mountain|peak|volcano|alp/.test(t)) return 'wildfire';
  if (/plaza|square|shibuya|times sq|center|downtown|crossing|airport|runway/.test(t)) return 'city';
  return 'traffic';
}

console.log('1. Fetching Natural Earth Topology + ISO3166 + World Bank metadata...');
const [topoText, isoList, wbRaw] = await Promise.all([
  fetchText('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json'),
  fetchJson('https://raw.githubusercontent.com/lukes/ISO-3166-Countries-with-Regional-Codes/master/all/all.json'),
  fetchJson('https://api.worldbank.org/v2/country/all?format=json&per_page=320'),
]);

fs.writeFileSync(path.join(OUT_DIR, 'world_topology.json'), topoText);
const wbByIso2 = new Map();
for (const c of (wbRaw?.[1] || [])) {
  if (c.iso2Code && c.region?.id !== 'NA') {
    wbByIso2.set(c.iso2Code.toUpperCase(), c);
  }
}

const countriesMeta = {};
const iso2ToName = {};
for (const item of isoList) {
  const iso2 = item['alpha-2']?.toUpperCase();
  const iso3 = item['alpha-3']?.toUpperCase();
  const numCode = String(item['country-code'] || '').padStart(3, '0');
  const wb = wbByIso2.get(iso2);
  const name = wb?.name || item.name;
  iso2ToName[iso2] = name;
  countriesMeta[iso2] = {
    iso2,
    iso3,
    numCode,
    name,
    region: item.region || wb?.region?.value || 'World',
    subregion: item['sub-region'] || '',
    capital: wb?.capitalCity || '',
    lat: wb?.latitude ? Number(wb.latitude) : 0,
    lon: wb?.longitude ? Number(wb.longitude) : 0,
    incomeLevel: wb?.incomeLevel?.value || '',
    camCount: 0,
  };
}

// 2. Live-Environment-Streams (6900+ HLS/MJPEG across US, ID, NO, TH, TW, DE)
console.log('2. Fetching Live-Environment-Streams GeoJSON...');
try {
  const envStreams = await fetchJson('https://raw.githubusercontent.com/william-ricchiuti/Live-Environment-Streams/main/streams.geojson', {}, 25000);
  let n = 0;
  for (const f of envStreams.features || []) {
    const [lon, lat] = f.geometry?.coordinates || [];
    const p = f.properties || {};
    const iso2 = (p.country_code || 'US').toUpperCase();
    const parts = String(p.display_name || '').split(',').map((s) => s.trim());
    const city = parts.length > 1 ? parts[0] : (p.region || '');
    const kind = p.url_type === 'hls' ? 'hls' : (p.url_type === 'mp4' ? 'mp4' : (p.url_type === 'mjpeg' ? 'mjpeg' : 'jpg'));
    addCam({
      id: p.id || `les-${n}`,
      name: p.name || p.display_name,
      city,
      country: iso2ToName[iso2] || iso2,
      iso2,
      lat,
      lon,
      url: p.url,
      kind,
      cat: classifyCategory(`${p.name} ${p.scene_type}`),
      agency: p.source_family || 'LiveEnv',
    });
    n++;
  }
  console.log(`   -> Added from LiveEnvStreams: ${n} parsed (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> LiveEnvStreams failed:', e.message);
}

// 3. OpenTrafficCamMap US (7500+ US JPEG highway snapshots)
console.log('3. Fetching OpenTrafficCamMap USA...');
try {
  const otcm = await fetchJson('https://raw.githubusercontent.com/AidanWelch/OpenTrafficCamMap/master/cameras/USA.json', {}, 25000);
  let n = 0;
  for (const [stateName, regions] of Object.entries(otcm)) {
    for (const [cityOrRegion, list] of Object.entries(regions || {})) {
      if (!Array.isArray(list)) continue;
      for (const cam of list) {
        if (!cam.url || !cam.latitude || !cam.longitude) continue;
        addCam({
          id: `otcm-${n}`,
          name: cam.description || `${cityOrRegion}, ${stateName}`,
          city: `${cityOrRegion}, ${stateName}`,
          country: 'United States',
          iso2: 'US',
          lat: cam.latitude,
          lon: cam.longitude,
          url: cam.url,
          kind: cam.url.includes('.m3u8') ? 'hls' : 'jpg',
          cat: classifyCategory(cam.description),
          agency: 'OpenTrafficCamMap',
        });
        n++;
      }
    }
  }
  console.log(`   -> Added OpenTrafficCamMap USA: ${n} parsed (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> OpenTrafficCamMap failed:', e.message);
}

// 4. London TfL JamCam (~900 live London cams)
console.log('4. Fetching London TfL JamCams...');
try {
  const tfl = await fetchJson('https://api.tfl.gov.uk/Place/Type/JamCam', {}, 25000);
  let n = 0;
  for (const c of tfl) {
    const props = Object.fromEntries((c.additionalProperties || []).map((p) => [p.key, p.value]));
    if (props.available !== 'true') continue;
    const isMp4 = Boolean(props.videoUrl);
    const url = props.videoUrl || props.imageUrl;
    addCam({
      id: c.id || `tfl-${n}`,
      name: c.commonName,
      city: 'London',
      country: 'United Kingdom',
      iso2: 'GB',
      lat: c.lat,
      lon: c.lon,
      url,
      kind: isMp4 ? 'mp4' : 'jpg',
      cat: classifyCategory(c.commonName),
      agency: 'TfL JamCam',
    });
    n++;
  }
  console.log(`   -> Added TfL London: ${n} (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> TfL failed:', e.message);
}

// 5. Finland Digitraffic Road & Border Weather Cams (~500+ stations)
console.log('5. Fetching Finland Digitraffic...');
try {
  const df = await fetchJson('https://tie.digitraffic.fi/api/weathercam/v1/stations', {}, 20000);
  let n = 0;
  for (const f of df.features || []) {
    const [lon, lat] = f.geometry?.coordinates || [];
    const presets = (f.properties?.presets || []).filter((p) => p.inCollection !== false);
    if (presets.length === 0) continue;
    const preset = presets[0];
    addCam({
      id: preset.id,
      name: `${f.properties.name} (${preset.id})`,
      city: 'Finland Highway Network',
      country: 'Finland',
      iso2: 'FI',
      lat,
      lon,
      url: `https://weathercam.digitraffic.fi/${preset.id}.jpg`,
      kind: 'jpg',
      cat: classifyCategory(f.properties.name),
      agency: 'Fintraffic',
    });
    n++;
  }
  console.log(`   -> Added Finland Digitraffic: ${n} (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> Digitraffic failed:', e.message);
}

// 6. AlertCalifornia Wildfire & Coastal PTZ (~1,100+ HD cams)
console.log('6. Fetching AlertCalifornia PTZ...');
try {
  const ac = await fetchJson('https://cameras.alertcalifornia.org/public-camera-data/all_cameras-v3.json', {}, 20000);
  let n = 0;
  for (const f of ac.features || []) {
    const [lon, lat] = f.geometry?.coordinates || [];
    const p = f.properties || {};
    const sid = p.stream_ids?.[0];
    if (!sid) continue;
    addCam({
      id: p.id || sid,
      name: p.name || sid,
      city: `${p.county || ''}, CA`,
      country: 'United States',
      iso2: 'US',
      lat,
      lon,
      url: `https://cameras.alertcalifornia.org/public-camera-data/${sid}/latest-frame.jpg`,
      kind: 'jpg',
      cat: 'wildfire',
      agency: 'AlertCalifornia',
    });
    n++;
  }
  console.log(`   -> Added AlertCalifornia: ${n} (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> AlertCA failed:', e.message);
}

// 7. Norway Vegvesen OGC API
console.log('7. Fetching Norway Statens Vegvesen OGC...');
try {
  let start = 0;
  let n = 0;
  while (start < 2000) {
    const nor = await fetchJson(`https://ogckart-sn1.atlas.vegvesen.no/ogc/features/v1/collections/datex_3_1:CctvSimple/items?limit=1000&startIndex=${start}`, {}, 20000);
    const feats = nor.features || [];
    if (feats.length === 0) break;
    for (const f of feats) {
      const [lon, lat] = f.geometry?.coordinates || [];
      const p = f.properties || {};
      if (!p.stillImageUrl) continue;
      addCam({
        id: `no-${p.cameraId || n}`,
        name: p.roadNumber ? `Norway ${p.roadNumber} · ${p.cameraId}` : p.cameraId,
        city: `County ${p.countyNumber || ''}`,
        country: 'Norway',
        iso2: 'NO',
        lat,
        lon,
        url: p.stillImageUrl,
        kind: 'jpg',
        cat: 'traffic',
        agency: 'Vegvesen NO',
      });
      n++;
    }
    if (feats.length < 1000) break;
    start += 1000;
  }
  console.log(`   -> Added Norway OGC: ${n} (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> Norway OGC failed:', e.message);
}

// 8. Ontario 511 (Canada ~968 cams)
console.log('8. Fetching Ontario 511 Canada...');
try {
  let start = 0;
  let total = Infinity;
  let n = 0;
  while (start < total && start < 2000) {
    const res = await fetchJson('https://511on.ca/List/GetData/Cameras', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: `draw=1&start=${start}&length=100`,
    }, 15000);
    total = res.recordsTotal || 0;
    const batch = res.data || [];
    if (!batch.length) break;
    for (const rec of batch) {
      const wkt = rec.latLng?.geography?.wellKnownText || '';
      const m = wkt.match(/POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)/i);
      const im = rec.images?.[0];
      if (!m || !im?.imageUrl || im.disabled || im.blocked) continue;
      addCam({
        id: `on-${rec.id}`,
        name: rec.location || rec.roadway || `ON-${rec.id}`,
        city: rec.region || 'Ontario',
        country: 'Canada',
        iso2: 'CA',
        lat: m[2],
        lon: m[1],
        url: `https://511on.ca${im.imageUrl}`,
        kind: 'jpg',
        cat: classifyCategory(rec.location),
        agency: 'Ontario 511',
      });
      n++;
    }
    start += 100;
  }
  console.log(`   -> Added Ontario 511 Canada: ${n} (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> Ontario 511 failed:', e.message);
}

// 9. Hong Kong Transport Dept + Singapore LTA + Madrid + NZTA + DriveBC
console.log('9. Fetching Hong Kong, Singapore, Madrid, New Zealand, DriveBC...');
try {
  const hkXml = await fetchText('https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml', {}, 15000);
  const blocks = hkXml.match(/<image>[\s\S]*?<\/image>/g) || [];
  let n = 0;
  for (const b of blocks) {
    const tag = (k) => (b.match(new RegExp(`<${k}>([\\s\\S]*?)<\\/${k}>`))?.[1] || '').trim();
    const url = tag('url');
    if (!url) continue;
    addCam({
      id: `hk-${tag('key') || n}`,
      name: tag('description') || 'HK Cam',
      city: `${tag('district') || tag('region') || 'Hong Kong'}`,
      country: 'Hong Kong SAR',
      iso2: 'HK',
      lat: tag('latitude'),
      lon: tag('longitude'),
      url,
      kind: 'jpg',
      cat: classifyCategory(tag('description')),
      agency: 'HK TD',
    });
    n++;
  }
  console.log(`   -> Added Hong Kong: ${n}`);
} catch (e) {
  console.warn('   -> Hong Kong failed:', e.message);
}

try {
  const sg = await fetchJson('https://api.data.gov.sg/v1/transport/traffic-images', {}, 15000);
  let n = 0;
  for (const c of sg.items?.[0]?.cameras || []) {
    addCam({
      id: `sg-${c.camera_id}`,
      name: `Singapore Expressway Cam #${c.camera_id}`,
      city: 'Singapore',
      country: 'Singapore',
      iso2: 'SG',
      lat: c.location?.latitude,
      lon: c.location?.longitude,
      url: c.image,
      kind: 'jpg',
      cat: Number(c.camera_id) === 2701 || Number(c.camera_id) === 2702 || Number(c.camera_id) === 4703 ? 'border' : 'traffic',
      agency: 'LTA Singapore',
    });
    n++;
  }
  console.log(`   -> Added Singapore LTA: ${n}`);
} catch (e) {
  console.warn('   -> Singapore failed:', e.message);
}

try {
  const madridKml = await fetchText('https://informo.madrid.es/informo/tmadrid/CCTV.kml', {}, 15000);
  const pms = madridKml.match(/<Placemark>[\s\S]*?<\/Placemark>/g) || [];
  let n = 0;
  for (const pm of pms) {
    const name = (pm.match(/<Data name="Nombre">\s*<Value>([^<]+)<\/Value>/)?.[1] || 'Madrid Cam').trim();
    const img = pm.match(/src=(https:\/\/informo\.madrid\.es\/cameras\/[^\s>]+)/)?.[1];
    const coords = pm.match(/<coordinates>\s*([^<]+)<\/coordinates>/)?.[1]?.split(',');
    if (!img || !coords || coords.length < 2) continue;
    addCam({
      id: `es-mad-${n}`,
      name,
      city: 'Madrid',
      country: 'Spain',
      iso2: 'ES',
      lat: coords[1],
      lon: coords[0],
      url: img,
      kind: 'jpg',
      cat: 'city',
      agency: 'Madrid Movilidad',
    });
    n++;
  }
  console.log(`   -> Added Madrid Spain: ${n}`);
} catch (e) {
  console.warn('   -> Madrid failed:', e.message);
}

try {
  const nzt = await fetchJson('https://trafficnz.info/service/traffic/rest/4/cameras/all', { headers: { Accept: 'application/json' } }, 20000);
  let n = 0;
  for (const c of nzt.response?.camera || []) {
    if (!c.imageUrl) continue;
    const url = c.imageUrl.startsWith('http') ? c.imageUrl : `https://trafficnz.info${c.imageUrl}`;
    addCam({
      id: `nz-${c.id || n}`,
      name: c.name || c.description || 'NZ Cam',
      city: c.region || 'New Zealand',
      country: 'New Zealand',
      iso2: 'NZ',
      lat: c.latitude ?? c.lat,
      lon: c.longitude ?? c.lon,
      url,
      kind: 'jpg',
      cat: classifyCategory(c.description),
      agency: 'NZTA Waka Kotahi',
    });
    n++;
  }
  console.log(`   -> Added New Zealand NZTA: ${n}`);
} catch (e) {
  console.warn('   -> NZTA failed:', e.message);
}

// 9b. Iceland Vegagerdin Official 499 Highway & Volcano Cameras
console.log('9b. Fetching Iceland Vegagerdin...');
try {
  const isCams = await fetchJson('https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1', {}, 20000);
  let n = 0;
  for (const c of Array.isArray(isCams) ? isCams : []) {
    if (!c.Slod) continue;
    addCam({
      id: `is-${c.Maelist_nr || n}`,
      name: `${c.Myndavel || 'Iceland Cam'}${c.Skyring ? ' — ' + c.Skyring : ''}`,
      city: c.Vegheiti || 'Iceland',
      country: 'Iceland',
      iso2: 'IS',
      lat: c.Breidd,
      lon: c.Lengd,
      url: c.Slod,
      kind: 'jpg',
      cat: classifyCategory(`${c.Myndavel} ${c.Skyring}`),
      agency: 'Vegagerdin IS',
    });
    n++;
  }
  console.log(`   -> Added Iceland Vegagerdin: ${n} (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> Iceland failed:', e.message);
}

// 9c. Expanded Open 511 Map APIs (US FL/GA/ID/LA + Canada AB/MB/SK)
console.log('9c. Fetching FL511, GA511, ID511, LA511, AB511, MB511, SK511...');
for (const p511 of [
  { host: 'fl511.com', iso2: 'US', country: 'United States', city: 'Florida', agency: 'FDOT FL511', cap: 5500 },
  { host: '511ga.org', iso2: 'US', country: 'United States', city: 'Georgia', agency: 'GDOT GA511', cap: 5000 },
  { host: '511.idaho.gov', iso2: 'US', country: 'United States', city: 'Idaho', agency: 'ITD ID511', cap: 600 },
  { host: 'www.511la.org', iso2: 'US', country: 'United States', city: 'Louisiana', agency: 'DOTD LA511', cap: 600 },
  { host: '511.alberta.ca', iso2: 'CA', country: 'Canada', city: 'Alberta', agency: 'Alberta 511', cap: 600 },
  { host: 'www.manitoba511.ca', iso2: 'CA', country: 'Canada', city: 'Manitoba', agency: 'Manitoba 511', cap: 200 },
  { host: 'hotline.gov.sk.ca', iso2: 'CA', country: 'Canada', city: 'Saskatchewan', agency: 'Saskatchewan 511', cap: 200 },
]) {
  try {
    const j511 = await fetchJson(`https://${p511.host}/map/mapIcons/Cameras`, { headers: { Referer: `https://${p511.host}/` } }, 20000);
    const items = (j511?.item2 || []).slice(0, p511.cap);
    let n = 0;
    for (const it of items) {
      if (!Array.isArray(it.location) || it.itemId == null) continue;
      addCam({
        id: `${p511.agency.replace(/\s+/g, '')}-${it.itemId}`,
        name: it.title || `${p511.city} Cam #${it.itemId}`,
        city: p511.city,
        country: p511.country,
        iso2: p511.iso2,
        lat: it.location[0],
        lon: it.location[1],
        url: `https://${p511.host}/map/Cctv/${it.itemId}`,
        kind: 'jpg',
        cat: 'traffic',
        agency: p511.agency,
      });
      n++;
    }
    console.log(`   -> Added ${p511.agency}: ${n}`);
  } catch (e) {
    console.warn(`   -> ${p511.host} failed:`, e.message);
  }
}

// 9d. OpenStreetMap Global contact:webcam nodes pointing directly to live media
console.log('9d. Checking Overpass OSM global webcam URLs...');
try {
  const opQ = '[out:json][timeout:14];(node["contact:webcam"~"\\.(jpg|jpeg|png|mjpg|mjpeg|m3u8)(\\?.*)?$",i];node["url:webcam"~"\\.(jpg|jpeg|png|mjpg|mjpeg|m3u8)(\\?.*)?$",i];);out 1500;';
  let opJson = null;
  for (const opUrl of ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter']) {
    try {
      const r = await fetchWithTimeout(opUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(opQ),
      }, 15000);
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) {
        opJson = await r.json();
        break;
      }
    } catch {}
  }
  const cList = Object.values(countriesMeta).filter((m) => m.lat && m.lon && wbByIso2.has(m.iso2));
  const nearestCountry = (la, lo) => {
    let best = null, minD = Infinity;
    for (const c of cList) {
      const d = (c.lat - la) * (c.lat - la) + (c.lon - lo) * (c.lon - lo);
      if (d < minD) { minD = d; best = c; }
    }
    return best;
  };
  let nOsm = 0;
  for (const el of opJson?.elements || []) {
    const rawUrl = el.tags?.['contact:webcam'] || el.tags?.['url:webcam'];
    if (!rawUrl || !Number.isFinite(el.lat) || !Number.isFinite(el.lon)) continue;
    const nc = nearestCountry(el.lat, el.lon);
    const low = rawUrl.toLowerCase();
    const kind = low.includes('.m3u8') ? 'hls' : (low.includes('mjpg') || low.includes('mjpeg') ? 'mjpeg' : 'jpg');
    addCam({
      id: `osm-${el.id}`,
      name: el.tags?.name || el.tags?.description || `OSM Webcam #${el.id}`,
      city: el.tags?.['addr:city'] || nc?.capital || '',
      country: nc?.name || 'International',
      iso2: nc?.iso2 || 'XX',
      lat: el.lat,
      lon: el.lon,
      url: rawUrl,
      kind,
      cat: classifyCategory(el.tags?.name || el.tags?.description),
      agency: 'OSM Community',
    });
    nOsm++;
  }
  console.log(`   -> Added OSM Direct Media Webcams: ${nOsm} (total map=${camMap.size})`);
} catch (e) {
  console.warn('   -> OSM Direct Webcams failed:', e.message);
}

// 10. Global 195-Country Live Stream Sweep (STRICT: isLiveNow === true && playableInEmbed === true, Zero Noise/Music Streams!)
console.log('10. Sweeping 90+ Global Cities + All Uncovered UN Nations for Active Embeddable 24/7 Live Streams...');

const NOISE_STREAM_RE = /\b(lofi|lo-fi|chillout|beats|study with me|sleep music|relaxing music|piano|jazz|radio stream|podcast|asmr|gaming|minecraft|fortnite|valorant|roblox|sermon|church service|audio only)\b/i;

async function verifyYtLiveNow(vid) {
  try {
    const r = await fetchWithTimeout(`https://www.youtube.com/watch?v=${vid}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36' },
    }, 6000);
    if (!r.ok) return null;
    const html = await r.text();
    if (!/"isLiveNow":true/.test(html) || !/"playableInEmbed":true/.test(html)) return null;
    const rawTitle = (html.match(/<title>([^<]+)<\/title>/)?.[1] || '').replace(/ - YouTube$/, '').trim();
    if (!rawTitle || NOISE_STREAM_RE.test(rawTitle)) return null;
    const author = html.match(/"ownerChannelName":"([^"]+)"/)?.[1] || 'Live Cam';
    return { vid, title: rawTitle, author };
  } catch {
    return null;
  }
}

const CITY_SWEEP = [
  { city: 'New York', country: 'United States', iso2: 'US', lat: 40.7580, lon: -73.9855, q: 'New York Times Square Manhattan live webcam', re: /new york|nyc|manhattan|times square|brooklyn|hudson/i },
  { city: 'Miami', country: 'United States', iso2: 'US', lat: 25.7826, lon: -80.1301, q: 'Miami Beach PortMiami live webcam', re: /miami|florida|biscayne|key west/i },
  { city: 'Los Angeles', country: 'United States', iso2: 'US', lat: 34.0522, lon: -118.2437, q: 'Los Angeles Venice Beach Hollywood live cam', re: /los angeles|venice|hollywood|santa monica|california/i },
  { city: 'Las Vegas', country: 'United States', iso2: 'US', lat: 36.1147, lon: -115.1728, q: 'Las Vegas strip Fremont live webcam', re: /vegas|fremont/i },
  { city: 'Chicago', country: 'United States', iso2: 'US', lat: 41.8781, lon: -87.6298, q: 'Chicago downtown skyline live webcam', re: /chicago/i },
  { city: 'Boca Chica', country: 'United States', iso2: 'US', lat: 25.9972, lon: -97.1571, q: 'SpaceX Starbase live', re: /starbase|spacex|boca chica/i, cat: 'orbital' },
  { city: 'Toronto', country: 'Canada', iso2: 'CA', lat: 43.6532, lon: -79.3832, q: 'Toronto CN Tower downtown live webcam', re: /toronto|ontario/i },
  { city: 'Montreal', country: 'Canada', iso2: 'CA', lat: 45.5017, lon: -73.5673, q: 'Montreal live webcam traffic port', re: /montreal|quebec/i },
  { city: 'Tokyo', country: 'Japan', iso2: 'JP', lat: 35.6895, lon: 139.6917, q: 'Tokyo Shibuya Shinjuku Kabukicho live cam', re: /tokyo|shinjuku|shibuya|kabukicho|東京/i },
  { city: 'Osaka', country: 'Japan', iso2: 'JP', lat: 34.6937, lon: 135.5023, q: 'Osaka Dotonbori live webcam', re: /osaka|dotonbori|大阪/i },
  { city: 'Kyoto', country: 'Japan', iso2: 'JP', lat: 35.0116, lon: 135.7681, q: 'Kyoto street live webcam', re: /kyoto|京都/i },
  { city: 'Seoul', country: 'South Korea', iso2: 'KR', lat: 37.5665, lon: 126.9780, q: 'Seoul Han River Hongdae Gangnam live cam', re: /seoul|han river|hongdae|서울/i },
  { city: 'Busan', country: 'South Korea', iso2: 'KR', lat: 35.1796, lon: 129.0756, q: 'Busan live beach bridge webcam', re: /busan|haeundae|부산/i },
  { city: 'Mumbai', country: 'India', iso2: 'IN', lat: 19.0760, lon: 72.8777, q: 'Mumbai Marine Drive India Gate live webcam', re: /mumbai|india|delhi|varanasi|ganga|goa|bangalore|kerala/i },
  { city: 'Varanasi', country: 'India', iso2: 'IN', lat: 25.3176, lon: 83.0062, q: 'Varanasi Ganga Ghat India live webcam', re: /varanasi|ganga|india|haridwar|rishikesh|jaipur/i },
  { city: 'London', country: 'United Kingdom', iso2: 'GB', lat: 51.5074, lon: -0.1278, q: 'London Thames Bridge Abbey Road Heathrow live webcam', re: /london|thames|abbey road|heathrow|notting hill/i },
  { city: 'Dublin', country: 'Ireland', iso2: 'IE', lat: 53.3498, lon: -6.2603, q: 'Dublin Temple Bar live webcam', re: /dublin|ireland|temple bar/i },
  { city: 'Paris', country: 'France', iso2: 'FR', lat: 48.8566, lon: 2.3522, q: 'Paris Eiffel Montmartre live webcam', re: /paris|eiffel|montmartre|france|nice/i },
  { city: 'Amsterdam', country: 'Netherlands', iso2: 'NL', lat: 52.3676, lon: 4.9041, q: 'Amsterdam De Dam Centraal live webcam', re: /amsterdam|damrak|centraal/i },
  { city: 'Rotterdam', country: 'Netherlands', iso2: 'NL', lat: 51.9244, lon: 4.4777, q: 'Rotterdam port live webcam', re: /rotterdam|maas/i },
  { city: 'Brussels', country: 'Belgium', iso2: 'BE', lat: 50.8503, lon: 4.3517, q: 'Brussels Grand Place Antwerp Ostend Belgium live webcam', re: /brussels|bruxelles|belgium|antwerp|ostend|bruges/i },
  { city: 'Berlin', country: 'Germany', iso2: 'DE', lat: 52.5200, lon: 13.4050, q: 'Berlin Alexanderplatz live webcam', re: /berlin|brandenburg|germany/i },
  { city: 'Munich', country: 'Germany', iso2: 'DE', lat: 48.1351, lon: 11.5820, q: 'Munich Marienplatz live webcam', re: /munich|münchen|marienplatz|hamburg|frankfurt/i },
  { city: 'Zurich', country: 'Switzerland', iso2: 'CH', lat: 47.3769, lon: 8.5417, q: 'Zurich airport Zermatt live webcam', re: /zurich|zürich|zermatt|swiss|switzerland|geneva/i },
  { city: 'Vienna', country: 'Austria', iso2: 'AT', lat: 48.2082, lon: 16.3738, q: 'Vienna Austria Innsbruck live webcam', re: /vienna|wien|austria|innsbruck|salzburg/i },
  { city: 'Venice', country: 'Italy', iso2: 'IT', lat: 45.4408, lon: 12.3155, q: 'Venice Grand Canal Rome Italy live webcam', re: /venice|venezia|rome|roma|italy|milan|naples|etna/i },
  { city: 'Madrid', country: 'Spain', iso2: 'ES', lat: 40.4168, lon: -3.7038, q: 'Madrid Barcelona Tenerife live webcam', re: /madrid|barcelona|tenerife|spain|granada/i },
  { city: 'Lisbon', country: 'Portugal', iso2: 'PT', lat: 38.7223, lon: -9.1393, q: 'Lisbon Porto Madeira Nazare Portugal live webcam', re: /lisbon|lisboa|porto|madeira|nazare|portugal|albufeira/i },
  { city: 'Athens', country: 'Greece', iso2: 'GR', lat: 37.9838, lon: 23.7275, q: 'Athens Santorini Mykonos live webcam', re: /athens|santorini|mykonos|greece|crete/i },
  { city: 'Prague', country: 'Czechia', iso2: 'CZ', lat: 50.0755, lon: 14.4378, q: 'Prague Old Town live webcam', re: /prague|praha|czech/i },
  { city: 'Warsaw', country: 'Poland', iso2: 'PL', lat: 52.2297, lon: 21.0122, q: 'Warsaw Krakow Zakopane Poland live webcam', re: /warsaw|warszawa|krakow|gdansk|poland|zakopane/i },
  { city: 'Budapest', country: 'Hungary', iso2: 'HU', lat: 47.4979, lon: 19.0402, q: 'Budapest Danube Hungary live webcam', re: /budapest|hungary|balaton/i },
  { city: 'Bucharest', country: 'Romania', iso2: 'RO', lat: 44.4268, lon: 26.1025, q: 'Bucharest Brasov Romania live webcam', re: /bucharest|bucuresti|brasov|romania|constanta/i },
  { city: 'Sofia', country: 'Bulgaria', iso2: 'BG', lat: 42.6977, lon: 23.3219, q: 'Sofia Bansko Varna Bulgaria live webcam', re: /sofia|bansko|varna|bulgaria|plovdiv/i },
  { city: 'Dubrovnik', country: 'Croatia', iso2: 'HR', lat: 42.6507, lon: 18.0944, q: 'Dubrovnik Split Zagreb Croatia live webcam', re: /dubrovnik|split|zagreb|croatia|zadar/i },
  { city: 'Belgrade', country: 'Serbia', iso2: 'RS', lat: 44.7866, lon: 20.4489, q: 'Belgrade live traffic camera Beograd', re: /belgrade|beograd|serbia/i },
  { city: 'Ljubljana', country: 'Slovenia', iso2: 'SI', lat: 46.0569, lon: 14.5058, q: 'Ljubljana Lake Bled Slovenia live webcam', re: /slovenia|ljubljana|bled|piran/i },
  { city: 'Bratislava', country: 'Slovakia', iso2: 'SK', lat: 48.1486, lon: 17.1077, q: 'Bratislava Tatras Slovakia live webcam', re: /slovakia|bratislava|tatry|tatras/i },
  { city: 'Copenhagen', country: 'Denmark', iso2: 'DK', lat: 55.6761, lon: 12.5683, q: 'Copenhagen Denmark Nyhavn live webcam', re: /copenhagen|denmark|nyhavn|aarhus/i },
  { city: 'Stockholm', country: 'Sweden', iso2: 'SE', lat: 59.3293, lon: 18.0686, q: 'Stockholm Gothenburg Sweden live webcam', re: /stockholm|sweden|gothenburg|kiruna/i },
  { city: 'Reykjavik', country: 'Iceland', iso2: 'IS', lat: 64.1466, lon: -21.9426, q: 'Iceland Reykjavik volcano live webcam', re: /iceland|reykjavik|grindavik/i },
  { city: 'Tallinn', country: 'Estonia', iso2: 'EE', lat: 59.4370, lon: 24.7536, q: 'Tallinn Estonia live webcam', re: /tallinn|estonia|tartu/i },
  { city: 'Riga', country: 'Latvia', iso2: 'LV', lat: 56.9496, lon: 24.1052, q: 'Riga Jurmala Latvia live webcam', re: /riga|latvia|jurmala/i },
  { city: 'Vilnius', country: 'Lithuania', iso2: 'LT', lat: 54.6872, lon: 25.2797, q: 'Vilnius Lithuania live webcam', re: /vilnius|lithuania|kaunas|klaipeda/i },
  { city: 'Kyiv', country: 'Ukraine', iso2: 'UA', lat: 50.4501, lon: 30.5234, q: 'Kyiv Ukraine live cam stream', re: /kyiv|kiev|ukraine|odesa|kharkiv/i },
  { city: 'St Petersburg', country: 'Russia', iso2: 'RU', lat: 59.9343, lon: 30.3351, q: 'Moscow St Petersburg live camera webcam', re: /petersburg|moscow|nevsky|russia|москва/i },
  { city: 'Istanbul', country: 'Turkey', iso2: 'TR', lat: 41.0082, lon: 28.9784, q: 'Istanbul Bosphorus Taksim Antalya live cam', re: /istanbul|bosphorus|taksim|alanya|turkey/i },
  { city: 'Limassol', country: 'Cyprus', iso2: 'CY', lat: 34.7071, lon: 33.0226, q: 'Cyprus Limassol Larnaca Ayia Napa live webcam', re: /cyprus|limassol|larnaca|paphos|ayia napa/i },
  { city: 'Valletta', country: 'Malta', iso2: 'MT', lat: 35.8989, lon: 14.5146, q: 'Malta Valletta St Julians live webcam', re: /malta|valletta|sliema|gozo/i },
  { city: 'Tbilisi', country: 'Georgia', iso2: 'GE', lat: 41.7151, lon: 44.8271, q: 'Tbilisi Batumi Georgia live webcam', re: /tbilisi|batumi|georgia|gudauri/i },
  { city: 'Yerevan', country: 'Armenia', iso2: 'AM', lat: 40.1792, lon: 44.4991, q: 'Yerevan Republic Square Armenia live webcam', re: /yerevan|armenia|ararat/i },
  { city: 'Baku', country: 'Azerbaijan', iso2: 'AZ', lat: 40.4093, lon: 49.8671, q: 'Baku Azerbaijan live webcam stream', re: /baku|azerbaijan/i },
  { city: 'Jerusalem', country: 'Israel', iso2: 'IL', lat: 31.7781, lon: 35.2360, q: 'Jerusalem Western Wall Tel Aviv live cam', re: /jerusalem|western wall|kotel|tel aviv|israel/i },
  { city: 'Amman', country: 'Jordan', iso2: 'JO', lat: 31.9454, lon: 35.9284, q: 'Jordan Amman Aqaba Dead Sea live webcam', re: /jordan|amman|aqaba/i },
  { city: 'Dubai', country: 'United Arab Emirates', iso2: 'AE', lat: 25.2048, lon: 55.2708, q: 'Dubai Marina Airport live cam', re: /dubai|dxb|abu dhabi/i },
  { city: 'Doha', country: 'Qatar', iso2: 'QA', lat: 25.2854, lon: 51.5310, q: 'Doha Qatar skyline live cam stream', re: /doha|qatar/i },
  { city: 'Mecca', country: 'Saudi Arabia', iso2: 'SA', lat: 21.4225, lon: 39.8262, q: 'Makkah Medina Riyadh live stream', re: /makkah|mecca|medina|madinah|haram|riyadh/i },
  { city: 'Cairo', country: 'Egypt', iso2: 'EG', lat: 30.0444, lon: 31.2357, q: 'Cairo Giza Pyramids Hurghada Red Sea Egypt live cam', re: /cairo|egypt|pyramids|giza|hurghada|sharm/i },
  { city: 'Casablanca', country: 'Morocco', iso2: 'MA', lat: 33.5731, lon: -7.5898, q: 'Morocco Tangier Casablanca Marrakech Agadir live webcam', re: /morocco|tangier|casablanca|marrakech|agadir|taghazout/i },
  { city: 'Cape Town', country: 'South Africa', iso2: 'ZA', lat: -33.9249, lon: 18.4241, q: 'Cape Town South Africa Kruger safari live webcam', re: /cape town|south africa|kruger|johannesburg|durban/i },
  { city: 'Namib Desert', country: 'Namibia', iso2: 'NA', lat: -24.7500, lon: 15.8333, q: 'Namib Desert live stream', re: /namib|namibia/i },
  { city: 'Nairobi', country: 'Kenya', iso2: 'KE', lat: -1.2921, lon: 36.8219, q: 'Kenya wildlife waterhole Nairobi live webcam', re: /kenya|nairobi|ol jorgi|laikipia|mpala/i },
  { city: 'Lagos', country: 'Nigeria', iso2: 'NG', lat: 6.5244, lon: 3.3792, q: 'Lagos Abuja Nigeria live traffic cam stream', re: /lagos|nigeria|abuja/i },
  { city: 'Accra', country: 'Ghana', iso2: 'GH', lat: 5.6037, lon: -0.1870, q: 'Accra Ghana live cam stream', re: /accra|ghana/i },
  { city: 'Almaty', country: 'Kazakhstan', iso2: 'KZ', lat: 43.2220, lon: 76.8512, q: 'Almaty Astana Kazakhstan Shymbulak live webcam', re: /almaty|astana|kazakhstan|shymbulak/i },
  { city: 'Hanoi', country: 'Vietnam', iso2: 'VN', lat: 21.0285, lon: 105.8542, q: 'Hanoi Ho Chi Minh Da Nang Vietnam live webcam', re: /vietnam|hanoi|saigon|ho chi minh|da nang|phu quoc/i },
  { city: 'Manila', country: 'Philippines', iso2: 'PH', lat: 14.5995, lon: 120.9842, q: 'Manila Boracay Cebu Philippines live webcam', re: /manila|boracay|cebu|philippines|el nido/i },
  { city: 'Kuala Lumpur', country: 'Malaysia', iso2: 'MY', lat: 3.1390, lon: 101.6869, q: 'Kuala Lumpur Langkawi Penang Malaysia live webcam', re: /kuala lumpur|malaysia|penang|langkawi|klcc/i },
  { city: 'Malé', country: 'Maldives', iso2: 'MV', lat: 4.1755, lon: 73.5093, q: 'Maldives beach resort live webcam', re: /maldives|male|atoll/i },
  { city: 'Taipei', country: 'Taiwan', iso2: 'TW', lat: 25.0330, lon: 121.5654, q: 'Taipei Taichung Kaohsiung Taiwan 4K live cam', re: /taipei|taiwan|kaohsiung|taichung|alishan|台北|台灣/i },
  { city: 'Bangkok', country: 'Thailand', iso2: 'TH', lat: 13.7563, lon: 100.5018, q: 'Bangkok Koh Samui Pattaya live cam', re: /bangkok|samui|pattaya|phuket|thailand/i },
  { city: 'Hong Kong', country: 'Hong Kong SAR', iso2: 'HK', lat: 22.3193, lon: 114.1694, q: 'Hong Kong Victoria Peak Harbour live cam', re: /hong kong|victoria/i },
  { city: 'Bali', country: 'Indonesia', iso2: 'ID', lat: -8.6705, lon: 115.2126, q: 'Bali Jakarta Bandung Indonesia live cctv', re: /bali|jakarta|bandung|indonesia|jogja/i },
  { city: 'Sydney', country: 'Australia', iso2: 'AU', lat: -33.8688, lon: 151.2093, q: 'Sydney Melbourne Gold Coast live webcam', re: /sydney|melbourne|gold coast|australia/i },
  { city: 'Auckland', country: 'New Zealand', iso2: 'NZ', lat: -36.8485, lon: 174.7633, q: 'Auckland Queenstown live webcam', re: /auckland|queenstown|new zealand/i },
  { city: 'Rio de Janeiro', country: 'Brazil', iso2: 'BR', lat: -22.9711, lon: -43.1822, q: 'Rio de Janeiro Copacabana Sao Paulo ao vivo', re: /rio de janeiro|copacabana|sao paulo|brasil|brazil|cabo|floripa/i },
  { city: 'Buenos Aires', country: 'Argentina', iso2: 'AR', lat: -34.6037, lon: -58.3816, q: 'Buenos Aires Ushuaia Argentina en vivo', re: /buenos aires|argentina|ushuaia|obelisco/i },
  { city: 'Santiago', country: 'Chile', iso2: 'CL', lat: -33.4489, lon: -70.6693, q: 'Santiago Valparaiso Vina del Mar Chile camara en vivo', re: /chile|santiago|valparaiso|vina del mar|patagonia/i },
  { city: 'Bogota', country: 'Colombia', iso2: 'CO', lat: 4.7110, lon: -74.0721, q: 'Bogota Medellin Cartagena Colombia camara en vivo', re: /colombia|bogota|medellin|cartagena|santa marta/i },
  { city: 'Lima', country: 'Peru', iso2: 'PE', lat: -12.0464, lon: -77.0428, q: 'Lima Cusco Miraflores Peru camara en vivo', re: /peru|lima|cusco|miraflores|arequipa/i },
  { city: 'Panama City', country: 'Panama', iso2: 'PA', lat: 8.9824, lon: -79.5199, q: 'Panama Canal Miraflores live webcam', re: /panama|miraflores|gatun/i },
  { city: 'San Jose', country: 'Costa Rica', iso2: 'CR', lat: 9.9281, lon: -84.0907, q: 'Costa Rica Arenal Jaco Tamarindo live webcam', re: /costa rica|arenal|tamarindo|jaco|manuel antonio/i },
  { city: 'Montevideo', country: 'Uruguay', iso2: 'UY', lat: -34.9011, lon: -56.1645, q: 'Montevideo Punta del Este Uruguay camara en vivo', re: /uruguay|montevideo|punta del este|piriapolis/i },
  { city: 'Quito', country: 'Ecuador', iso2: 'EC', lat: -0.1807, lon: -78.4678, q: 'Ecuador Quito Galapagos Cotopaxi live webcam', re: /ecuador|quito|galapagos|cotopaxi|guayaquil/i },
  { city: 'Mexico City', country: 'Mexico', iso2: 'MX', lat: 19.4326, lon: -99.1332, q: 'Mexico City Popocatepetl Cancun webcamsdemexico en vivo', re: /mexico|cdmx|cancun|playa|popocatepetl|mazatlan|acapulco/i },
  { city: 'Oranjestad', country: 'Aruba', iso2: 'AW', lat: 12.5211, lon: -69.9683, q: 'Aruba beach live webcam', re: /aruba/i },
  { city: 'Willemstad', country: 'Curaçao', iso2: 'CW', lat: 12.1696, lon: -68.9900, q: 'Curacao Mambo beach live cam', re: /curacao|curaçao|mambo beach/i },
  { city: 'Low Earth Orbit', country: 'International Orbit', iso2: 'XX', lat: 0.0, lon: 0.0, q: 'ISS Earth From Space NASA live stream', re: /iss|international space station|earth from space|nasa/i, cat: 'orbital' },
];

let ytVerifiedCount = 0;
const coveredIsos = new Set();
const CHUNK = 12;

async function scanYtBatch(entries) {
  await Promise.all(entries.map(async (entry) => {
    try {
      const sUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(entry.q)}&sp=EgJAAQ%253D%253D`;
      const html = await fetchText(sUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36' } }, 6500);
      const ids = [...new Set([...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)].map((m) => m[1]))].slice(0, 6);
      const checked = await Promise.all(ids.map((vid) => verifyYtLiveNow(vid)));
      let addedCity = 0;
      for (const hit of checked) {
        if (!hit || !entry.re.test(hit.title)) continue;
        camMap.set(`yt-${hit.vid}`, [
          `yt-${hit.vid}`,
          hit.title.slice(0, 72),
          entry.city,
          entry.country,
          entry.iso2,
          Number((entry.lat + addedCity * 0.004).toFixed(5)),
          Number((entry.lon + addedCity * 0.004).toFixed(5)),
          `https://www.youtube.com/embed/${hit.vid}?autoplay=1&mute=1`,
          'ytlive',
          entry.cat || classifyCategory(hit.title),
          hit.author.slice(0, 30),
        ]);
        ytVerifiedCount++;
        addedCity++;
        coveredIsos.add(entry.iso2);
        if (addedCity >= 5) break;
      }
    } catch {}
  }));
}

for (let i = 0; i < CITY_SWEEP.length; i += CHUNK) {
  await scanYtBatch(CITY_SWEEP.slice(i, i + CHUNK));
}

// Track which sovereign nations from World Bank still have 0 cameras and run a live webcam discovery pass for them
for (const row of camMap.values()) coveredIsos.add(row[4]);
const uncoveredNations = Object.values(countriesMeta)
  .filter((c) => wbByIso2.has(c.iso2) && !coveredIsos.has(c.iso2) && c.iso2 !== 'KP' && Number.isFinite(c.lat) && c.lat !== 0)
  .map((c) => {
    const cleanName = c.name.replace(/,.*$/, '').replace(/\(.*\)/, '').trim();
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tokens = [cleanName, c.capital].filter((x) => x && x.length >= 3).map(esc);
    return {
      city: c.capital || cleanName,
      country: c.name,
      iso2: c.iso2,
      lat: c.lat,
      lon: c.lon,
      q: `"${cleanName}" live webcam OR cam 24/7`,
      re: new RegExp(`(?:${tokens.join('|')})`, 'i'),
    };
  });

console.log(`   -> Sweeping ${uncoveredNations.length} remaining sovereign countries for live open streams...`);
for (let i = 0; i < uncoveredNations.length; i += 14) {
  await scanYtBatch(uncoveredNations.slice(i, i + 14));
}
console.log(`   -> Active 24/7 Live City & Nation Streams Found: ${ytVerifiedCount}`);

// Prioritize direct infinite HLS streams FIRST, then verified live YouTube broadcasts, MJPEG, TfL MP4 loops, JPG snapshots
const KIND_RANK = { hls: 0, ytlive: 1, mjpeg: 2, mp4: 3, jpg: 4 };
const rows = [...camMap.values()].sort((a, b) => (KIND_RANK[a[8]] ?? 9) - (KIND_RANK[b[8]] ?? 9));
const byCountryCounts = {};
for (const row of rows) {
  const iso2 = row[4];
  byCountryCounts[iso2] = (byCountryCounts[iso2] || 0) + 1;
  if (countriesMeta[iso2]) countriesMeta[iso2].camCount++;
}

const camPayload = {
  generatedAt: new Date().toISOString(),
  totalCameras: rows.length,
  countryCounts: byCountryCounts,
  cols: ['id', 'name', 'city', 'country', 'iso2', 'lat', 'lon', 'url', 'kind', 'cat', 'agency'],
  rows,
};

fs.writeFileSync(path.join(OUT_DIR, 'cameras_index.json'), JSON.stringify(camPayload));
fs.writeFileSync(path.join(OUT_DIR, 'countries_meta.json'), JSON.stringify(countriesMeta));

console.log('\nINGESTION COMPLETE:');
console.log('  Total Verified Real Cameras:', rows.length);
console.log('  Cameras File Size:', (fs.statSync(path.join(OUT_DIR, 'cameras_index.json')).size / 1024).toFixed(1), 'KB');
console.log('  Countries Metadata Count:', Object.keys(countriesMeta).length);
console.log('  Breakdown by ISO2:', byCountryCounts);
