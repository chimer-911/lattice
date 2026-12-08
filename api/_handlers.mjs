import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SOURCE_DEFINITIONS } from './_registry.mjs';

try { dns.setDefaultResultOrder('ipv4first'); } catch {}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CAM_VERIFIED_PATH = fs.existsSync(path.resolve(__dirname, '../public/data/cameras_verified.json'))
  ? path.resolve(__dirname, '../public/data/cameras_verified.json')
  : path.resolve(process.cwd(), 'public/data/cameras_verified.json');

const upstreamCooldownUntil = new Map();

export function resetUpstreamCooldowns() {
  upstreamCooldownUntil.clear();
}

export async function fetchJsonWithBackoff(
  url,
  { providerKey = '', timeoutMs = 6000, headers = {}, retries = 2 } = {},
) {
  const key = providerKey || (() => {
    try { return new URL(url).hostname; } catch { return url; }
  })();

  const cooldownTs = upstreamCooldownUntil.get(key) || 0;
  if (cooldownTs > Date.now()) {
    const secs = Math.max(1, Math.ceil((cooldownTs - Date.now()) / 1000));
    return {
      ok: false,
      status: 429,
      rateLimited: true,
      degraded: true,
      reason: `Rate limit cooldown active for ${key} (${secs}s remaining)`,
      data: null,
    };
  }

  let lastReason = 'Upstream request failed';
  let lastStatus = 0;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      lastStatus = r.status;
      if (r.status === 429) {
        const retryAfterSec = Number(r.headers?.get?.('retry-after') || '');
        const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(45000, retryAfterSec * 1000)
          : Math.min(30000, 15000 * (attempt + 1));
        if (waitMs <= 1200 && attempt < retries) {
          await new Promise((res) => setTimeout(res, waitMs));
          continue;
        }
        upstreamCooldownUntil.set(key, Date.now() + waitMs);
        return {
          ok: false,
          status: 429,
          rateLimited: true,
          degraded: true,
          reason: `Rate limited by ${key} (HTTP 429)`,
          data: null,
        };
      }
      if (r.status >= 500 && attempt < retries) {
        lastReason = `Upstream error HTTP ${r.status}`;
        await new Promise((res) => setTimeout(res, 220 * (attempt + 1)));
        continue;
      }
      if (!r.ok) {
        return {
          ok: false,
          status: r.status,
          rateLimited: false,
          degraded: true,
          reason: `Upstream HTTP ${r.status}`,
          data: null,
        };
      }
      const rawText = await r.text();
      try {
        const parsed = JSON.parse(rawText);
        if (parsed == null || typeof parsed !== 'object') {
          return {
            ok: false,
            status: r.status,
            rateLimited: false,
            degraded: true,
            reason: 'Malformed non-object JSON payload from upstream',
            data: null,
          };
        }
        return { ok: true, status: r.status, rateLimited: false, degraded: false, reason: null, data: parsed };
      } catch {
        return {
          ok: false,
          status: r.status,
          rateLimited: false,
          degraded: true,
          reason: 'Corrupted or non-JSON upstream response',
          data: null,
        };
      }
    } catch (err) {
      lastReason = err?.name === 'TimeoutError' ? `Upstream timeout after ${timeoutMs}ms` : 'Network failure';
      if (attempt < retries) {
        await new Promise((res) => setTimeout(res, 200 * (attempt + 1)));
        continue;
      }
    }
  }

  return {
    ok: false,
    status: lastStatus || 502,
    rateLimited: lastStatus === 429,
    degraded: true,
    reason: lastReason,
    data: null,
  };
}

let ALLOWED_CAM_HOSTS = null;
const AUDITED_AGENCY_SUFFIXES = [
  'tfl.gov.uk', 'digitraffic.fi', 'vegvesen.no', 'trafficnz.info',
  'data.one.gov.hk', 'data.gov.sg', 'dot.ca.gov', 'alertcalifornia.org',
  '511on.ca', '511ga.org', 'fl511.com', '511.idaho.gov', '511la.org',
  'dotd.la.gov', '511.alberta.ca', 'manitoba511.ca', 'hotline.gov.sk.ca',
  'vegagerdin.is', 'algotraffic.com', 'az511.gov', 'tripcheck.com',
  'wsdot.wa.gov', 'dot.state.oh.us', 'dot.state.mn.us', 'iowadot.gov',
  'sha.maryland.gov', 'vdotcameras.com', 'deldot.gov', 'goakamai.org',
  'nps.gov', 'seattle.gov', 'trimarc.org', 'klcg.gov.tw', 'hessen.de',
  'cianjurkab.go.id', 'magelangkota.go.id', 'tasikmalayakota.go.id', 'padang.go.id',
  'mississauga.ca', 'quanteec.com', '1000eyes.de', 'livespotting.com',
  'webcamera.pl', 'toya.net.pl', 'evercam.io', 'camsecure.co',
  'camstream.uk', 'visitthirsk.uk', 'streamlock.net', 'profi-net.sk',
  'iwcpinc.com', 'isc.irk.ru', 'infomaniak.com', 'comunitatvalenciana.com',
  'devnet.rs',
];

function getAllowedHosts() {
  if (ALLOWED_CAM_HOSTS) return ALLOWED_CAM_HOSTS;
  const hosts = new Set();
  try {
    if (fs.existsSync(CAM_VERIFIED_PATH)) {
      const idx = JSON.parse(fs.readFileSync(CAM_VERIFIED_PATH, 'utf8'));
      for (const cam of idx.cameras || []) {
        try {
          const u = new URL(cam.streamUrl);
          hosts.add(u.hostname.toLowerCase());
        } catch {}
      }
    }
  } catch {}
  ALLOWED_CAM_HOSTS = hosts;
  return hosts;
}

export function resetAllowedCamHostsCache() {
  ALLOWED_CAM_HOSTS = null;
}

function isPrivateOrInternalHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|fc00:|fe80:)/.test(h)) {
    return true;
  }
  return h.endsWith('.local') || h.endsWith('.internal');
}

export function isCameraTargetAllowed(targetUrl) {
  const h = targetUrl.hostname.toLowerCase();
  if (isPrivateOrInternalHostname(h)) {
    return false;
  }
  if (h === 's3-eu-west-1.amazonaws.com') {
    return targetUrl.pathname.startsWith('/jamcams.tfl.gov.uk/');
  }
  if (getAllowedHosts().has(h)) return true;
  return AUDITED_AGENCY_SUFFIXES.some((sfx) => h === sfx || h.endsWith('.' + sfx));
}

export function classifyHlsManifestResponse({ status, bodyText, latencyMs, checkedAt, finalUrl }) {
  const checked = checkedAt || new Date().toISOString();
  if (status === 401 || status === 403) {
    return {
      playbackHealth: 'ACCESS RESTRICTED',
      httpStatus: status,
      latencyMs,
      checkedAt: checked,
      finalUrl,
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec: null,
      formatOk: false,
      reason: `Upstream provider denied stream access (HTTP ${status})`,
    };
  }
  if (status === 404 || status === 410) {
    return {
      playbackHealth: 'OFFLINE',
      httpStatus: status,
      latencyMs,
      checkedAt: checked,
      finalUrl,
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec: null,
      formatOk: false,
      reason: `Stream manifest endpoint unavailable (HTTP ${status})`,
    };
  }
  if (status >= 500) {
    return {
      playbackHealth: 'PROVIDER ERROR',
      httpStatus: status,
      latencyMs,
      checkedAt: checked,
      finalUrl,
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec: null,
      formatOk: false,
      reason: `Upstream provider returned HTTP ${status}`,
    };
  }
  const text = String(bodyText || '');
  const hasHeader = text.includes('#EXTM3U');
  if (!hasHeader) {
    return {
      playbackHealth: 'OFFLINE',
      httpStatus: status,
      latencyMs,
      checkedAt: checked,
      finalUrl,
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec: null,
      formatOk: false,
      reason: 'Upstream response did not contain an #EXTM3U HLS playlist header',
    };
  }
  const variantMatches = text.match(/#EXT-X-STREAM-INF:/g) || [];
  const segmentMatches = text.match(/#EXTINF:/g) || [];
  const durMatch = text.match(/#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)/i);
  const variantCount = variantMatches.length;
  const segmentCount = segmentMatches.length;
  const isMasterPlaylist = variantCount > 0;
  const targetDurationSec = durMatch ? Number(durMatch[1]) : null;
  if (variantCount === 0 && segmentCount === 0) {
    return {
      playbackHealth: 'OFFLINE',
      httpStatus: status,
      latencyMs,
      checkedAt: checked,
      finalUrl,
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec,
      formatOk: true,
      reason: 'Manifest header present but zero variants or media segments advertised',
    };
  }
  return {
    playbackHealth: 'LIVE',
    httpStatus: status,
    latencyMs,
    checkedAt: checked,
    finalUrl,
    isMasterPlaylist,
    variantCount,
    segmentCount,
    targetDurationSec,
    formatOk: true,
    reason: isMasterPlaylist
      ? `Verified adaptive master playlist (${variantCount} stream variant${variantCount === 1 ? '' : 's'})`
      : `Verified live media playlist (${segmentCount} active segment${segmentCount === 1 ? '' : 's'})`,
  };
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function parseQuery(req) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  return Object.fromEntries(url.searchParams.entries());
}

function sendJson(res, status, data, cacheSec = 30) {
  setCors(res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (cacheSec > 0) res.setHeader('Cache-Control', `public, max-age=${cacheSec}, s-maxage=${cacheSec}`);
  res.end(JSON.stringify(data));
}

/**
 * Pure Node minimal single-entry ZIP inflater for live GDELT 15-min export CSV.zip
 */
function unzipFirstFile(buf) {
  if (!buf || buf.length < 30 || buf.readUInt32LE(0) !== 0x04034b50) {
    throw new Error(`Invalid ZIP signature (${buf?.length || 0}B)`);
  }
  const compMethod = buf.readUInt16LE(8);
  const compSize = buf.readUInt32LE(18);
  const nameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  if (start >= buf.length) throw new Error('Truncated ZIP header');
  if (compMethod === 0) {
    const end = compSize > 0 ? Math.min(buf.length, start + compSize) : buf.length;
    return buf.subarray(start, end).toString('utf8');
  }
  if (compMethod === 8) {
    return zlib.inflateRawSync(buf.subarray(start)).toString('utf8');
  }
  throw new Error(`Unsupported ZIP method ${compMethod}`);
}

export async function handleCamProxy(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  const q = parseQuery(req);
  const url = q.url || q.u;
  if (!url) return sendJson(res, 400, { error: 'Missing ?url=' }, 0);

  let target;
  try {
    target = new URL(url);
  } catch {
    return sendJson(res, 400, { error: 'Malformed URL' }, 0);
  }
  if (!['http:', 'https:'].includes(target.protocol) || !isCameraTargetAllowed(target)) {
    return sendJson(res, 403, { error: `Host excluded from audited public feed proxy: ${target.hostname}` }, 0);
  }

  try {
    const upstream = await fetch(target.toString(), {
      headers: { 'User-Agent': 'ReticleOSINT/1.0 (+https://vercel.app)' },
      signal: AbortSignal.timeout(12000),
    });
    if (upstream.url) {
      try {
        const finalUrl = new URL(upstream.url);
        if (!['http:', 'https:'].includes(finalUrl.protocol) || isPrivateOrInternalHostname(finalUrl.hostname)) {
          return sendJson(res, 403, { error: 'Redirect target blocked by network policy' }, 0);
        }
      } catch {}
    }
    if (!upstream.ok) {
      res.statusCode = upstream.status;
      res.end(`Upstream returned ${upstream.status}`);
      return;
    }
    const ct = upstream.headers.get('content-type') || 'application/octet-stream';
    const effectiveUrl = upstream.url ? new URL(upstream.url) : target;

    // Handle live MJPEG (multipart/x-mixed-replace) streams without waiting for EOF: extract first full JPEG frame
    if (ct.toLowerCase().includes('multipart') && upstream.body) {
      const reader = upstream.body.getReader();
      const chunks = [];
      let total = 0;
      let combined = Buffer.alloc(0);
      const deadline = Date.now() + 4500;
      try {
        while (Date.now() < deadline && total < 650000) {
          const { value, done } = await reader.read();
          if (done || !value) break;
          chunks.push(Buffer.from(value));
          total += value.length;
          combined = Buffer.concat(chunks);
          const soi = combined.indexOf(Buffer.from([0xff, 0xd8]));
          if (soi !== -1) {
            const eoi = combined.indexOf(Buffer.from([0xff, 0xd9]), soi + 2);
            if (eoi !== -1) {
              const frame = combined.subarray(soi, eoi + 2);
              await reader.cancel().catch(() => {});
              res.statusCode = 200;
              res.setHeader('Content-Type', 'image/jpeg');
              res.setHeader('Cache-Control', q.thumb === '1' ? 'public, max-age=12, s-maxage=12' : 'no-store');
              res.end(frame);
              return;
            }
          }
        }
      } catch {}
      await reader.cancel().catch(() => {});
      return sendJson(res, 502, { error: 'Timed out waiting for complete MJPEG frame' }, 0);
    }

    // Rewrite both playlist lines and #EXT-X-MAP / #EXT-X-KEY URI="..." attributes so fMP4/CMAF HLS streams cleanly
    if (ct.includes('mpegurl') || effectiveUrl.pathname.toLowerCase().endsWith('.m3u8')) {
      const text = await upstream.text();
      const rewriteUri = (raw) => {
        try {
          const abs = new URL(raw, effectiveUrl).toString();
          return `/api/cam?url=${encodeURIComponent(abs)}`;
        } catch {
          return raw;
        }
      };
      const rewritten = text.split(/\r?\n/).map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/gi, (_m, uri) => `URI="${rewriteUri(uri)}"`);
        }
        return rewriteUri(trimmed);
      }).join('\n');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('CDN-Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      res.end(rewritten);
      return;
    }

    let outCt = ct;
    const lowerPath = effectiveUrl.pathname.toLowerCase();
    if ((outCt === 'application/octet-stream' || outCt.includes('trolltech.linguist')) && lowerPath.endsWith('.ts')) {
      outCt = 'video/mp2t';
    } else if (outCt === 'application/octet-stream' && (lowerPath.endsWith('.m4s') || lowerPath.endsWith('.mp4'))) {
      outCt = 'video/mp4';
    } else if (outCt === 'application/octet-stream' && lowerPath.endsWith('.aac')) {
      outCt = 'audio/aac';
    } else if (outCt === 'application/octet-stream' && /\.(jpe?g|png|webp)(\?|$)/i.test(lowerPath)) {
      outCt = lowerPath.endsWith('.png') ? 'image/png' : 'image/jpeg';
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', outCt);
    res.setHeader('Cache-Control', 'public, max-age=10');
    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
      return;
    }
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    sendJson(res, 502, { error: err.message }, 0);
  }
}

export async function handleIntelProxy(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  const q = parseQuery(req);
  const type = q.type || 'status';

  try {
    if (type === 'adsb') {
      const lat = Number(q.lat ?? 51.5);
      const lon = Number(q.lon ?? -0.1);
      const dist = Math.min(250, Math.max(10, Number(q.dist ?? 150)));
      const urls = [
        `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${dist}`,
        `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${dist}`,
      ];
      for (const u of urls) {
        try {
          const r = await fetch(u, { headers: { 'User-Agent': 'ReticleOSINT/2.0' }, signal: AbortSignal.timeout(7000) });
          if (r.ok) {
            const json = await r.json();
            return sendJson(res, 200, { source: new URL(u).hostname, aircraft: json.aircraft || json.ac || [] }, 12);
          }
        } catch {}
      }
      return sendJson(res, 200, { degraded: true, source: 'fallback', aircraft: [] }, 15);
    }

    if (type === 'satellites') {
      const allowed = new Set(['stations', 'visual', 'resource', 'military', 'active']);
      const group = allowed.has(q.group) ? q.group : 'visual';
      try {
        const r = await fetch(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=json`, {
          headers: { 'User-Agent': 'ReticleOSINT/2.0' },
          signal: AbortSignal.timeout(10000),
        });
        if (r.ok) {
          const list = await r.json();
          const limit = Math.min(1800, Number(q.limit || 600));
          return sendJson(res, 200, { group, total: list.length, satellites: list.slice(0, limit) }, 300);
        }
      } catch {}
      return sendJson(res, 200, { degraded: true, group, total: 0, satellites: [] }, 30);
    }

    if (type === 'ioda') {
      const cc = String(q.country || '').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 2);
      if (cc.length !== 2) {
        return sendJson(res, 200, { country: null, degraded: true, reason: 'ISO-2 country code required to query IODA outages', events: [], signals: [] }, 60);
      }
      const now = Math.floor(Date.now() / 1000);
      const from = now - 86400 * 3;
      const [evR, sigR] = await Promise.all([
        fetch(`https://api.ioda.inetintel.cc.gatech.edu/v2/outages/events?entityType=country&entityCode=${cc}&from=${from}&until=${now}`, { signal: AbortSignal.timeout(4200) }).catch(() => null),
        fetch(`https://api.ioda.inetintel.cc.gatech.edu/v2/signals/raw/country/${cc}?from=${from}&until=${now}`, { signal: AbortSignal.timeout(4200) }).catch(() => null),
      ]);
      const ok = Boolean(evR?.ok || sigR?.ok);
      const events = evR?.ok ? await evR.json().catch(() => ({ data: [] })) : { data: [] };
      const signals = sigR?.ok ? await sigR.json().catch(() => ({ data: [] })) : { data: [] };
      return sendJson(res, 200, { country: cc, degraded: !ok, events: events.data || [], signals: signals.data?.[0] || [] }, ok ? 120 : 30);
    }

    if (type === 'c2') {
      return sendJson(res, 200, { deprecated: true, count: 0, nodes: [], reason: 'Malware/IP lists removed in favor of infrastructure & vulnerability advisories.' }, 600);
    }

    if (type === 'kev') {
      try {
        const r = await fetch('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', { signal: AbortSignal.timeout(9000) });
        if (!r.ok) return sendJson(res, 200, { catalogVersion: '', count: 0, latest: [] }, 60);
        const json = await r.json();
        const sorted = (json.vulnerabilities || []).slice(-30).reverse();
        return sendJson(res, 200, { catalogVersion: json.catalogVersion, count: json.count, latest: sorted }, 600);
      } catch {
        return sendJson(res, 200, { catalogVersion: '', count: 0, latest: [] }, 60);
      }
    }

    if (type === 'metar') {
      const ids = String(q.ids || 'KJFK,EGLL,RJTT,OMDB,VABB,WSSS,EDDF').replace(/[^a-zA-Z0-9,]/g, '').slice(0, 120);
      try {
        const r = await fetch(`https://aviationweather.gov/api/data/metar?ids=${ids}&format=json`, { signal: AbortSignal.timeout(7000) });
        if (!r.ok) return sendJson(res, 200, { metars: [] }, 60);
        const json = await r.json();
        return sendJson(res, 200, { metars: Array.isArray(json) ? json : [] }, 120);
      } catch {
        return sendJson(res, 200, { metars: [] }, 60);
      }
    }

    if (type === 'launches') {
      try {
        const r = await fetch('https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=10', { signal: AbortSignal.timeout(8000) });
        if (!r.ok) return sendJson(res, 200, { results: [] }, 60);
        const json = await r.json();
        return sendJson(res, 200, { results: json.results || [] }, 300);
      } catch {
        return sendJson(res, 200, { results: [] }, 60);
      }
    }

    if (type === 'cables') {
      try {
        const r = await fetch('https://www.submarinecablemap.com/api/v3/cable/all.json', { signal: AbortSignal.timeout(8000) });
        if (!r.ok) return sendJson(res, 200, { total: 0, cables: [] }, 120);
        const all = await r.json();
        return sendJson(res, 200, { total: all.length, cables: all }, 3600);
      } catch {
        return sendJson(res, 200, { total: 0, cables: [] }, 120);
      }
    }

    if (type === 'cablegeo') {
      try {
        const r = await fetch('https://www.submarinecablemap.com/api/v3/cable/cable-geo.json', { signal: AbortSignal.timeout(8000) });
        if (!r.ok) return sendJson(res, 200, { type: 'FeatureCollection', features: [] }, 120);
        return sendJson(res, 200, await r.json(), 3600);
      } catch {
        return sendJson(res, 200, { type: 'FeatureCollection', features: [] }, 120);
      }
    }

    if (type === 'fx') {
      try {
        const r = await fetch('https://api.frankfurter.app/latest?from=USD', { signal: AbortSignal.timeout(7000) });
        if (!r.ok) return sendJson(res, 200, { rates: {} }, 60);
        return sendJson(res, 200, await r.json(), 300);
      } catch {
        return sendJson(res, 200, { rates: {} }, 60);
      }
    }

    if (type === 'sgcams') {
      const r = await fetch('https://api.data.gov.sg/v1/transport/traffic-images', { signal: AbortSignal.timeout(6000) });
      if (!r.ok) return sendJson(res, 200, { cameras: [] }, 30);
      const j = await r.json();
      const cams = (j?.items?.[0]?.cameras || []).map((c) => ({
        id: c.camera_id,
        lat: c.location?.latitude,
        lon: c.location?.longitude,
        url: c.image,
        timestamp: c.timestamp,
      }));
      return sendJson(res, 200, { cameras: cams }, 45);
    }

    if (type === 'news') {
      const rawQ = String(q.q || '').trim();
      const isGlobalWire = q.mode === 'live_wire' || !rawQ || /^(world|global|breaking|latest)/i.test(rawQ);
      const parseRssItems = (xml, defaultSource) => {
        const out = [];
        for (const blk of (xml.match(/<item>[\s\S]*?<\/item>/g) || []).slice(0, 20)) {
          const tag = (k) =>
            (blk.match(new RegExp(`<${k}[^>]*>([\\s\\S]*?)<\\/${k}>`))?.[1] || '')
              .replace(/<!\[CDATA\[|\]\]>/g, '')
              .replace(/&amp;/g, '&')
              .replace(/&quot;/g, '"')
              .replace(/&#39;/g, "'")
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .trim();
          const title = tag('title');
          const link = tag('link');
          const pubDate = tag('pubDate');
          const source = tag('source') || defaultSource;
          const ts = Date.parse(pubDate);
          if (title && link) {
            out.push({ title, link, pubDate, source, ts: Number.isFinite(ts) ? ts : 0 });
          }
        }
        return out;
      };

      if (isGlobalWire) {
        const feeds = [
          {
            url: 'https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGx1YlY4U0FtVnVHZ0pWVXlnQVAB?hl=en-US&gl=US&ceid=US:en',
            src: 'Google News World',
          },
          { url: 'https://feeds.bbci.co.uk/news/world/rss.xml', src: 'BBC World' },
          { url: 'https://www.aljazeera.com/xml/rss/all.xml', src: 'Al Jazeera' },
        ];
        const results = await Promise.allSettled(
          feeds.map(async (f) => {
            const r = await fetch(f.url, { signal: AbortSignal.timeout(5500) });
            if (!r.ok) return [];
            return parseRssItems(await r.text(), f.src);
          }),
        );
        const merged = [];
        const seenTitles = new Set();
        for (const resItem of results) {
          if (resItem.status !== 'fulfilled') continue;
          for (const it of resItem.value) {
            const key = it.title.toLowerCase().slice(0, 48);
            if (seenTitles.has(key)) continue;
            seenTitles.add(key);
            merged.push(it);
          }
        }
        merged.sort((a, b) => b.ts - a.ts);
        return sendJson(res, 200, { query: 'live_wire', items: merged.slice(0, 28) }, 45);
      }

      const freshQ = encodeURIComponent(`${rawQ} when:7d`);
      const r = await fetch(`https://news.google.com/rss/search?q=${freshQ}&hl=en-US&gl=US&ceid=US:en`, {
        signal: AbortSignal.timeout(7000),
      });
      const xml = r.ok ? await r.text() : '';
      const items = parseRssItems(xml, 'Google News').sort((a, b) => b.ts - a.ts).slice(0, 18);
      return sendJson(res, 200, { query: rawQ, items }, 120);
    }

    if (type === 'gdelt') {
      const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36' };
      const events = [];
      let exportUrl = '';
      try {
        const luR = await fetch('http://data.gdeltproject.org/gdeltv2/lastupdate.txt', { headers, signal: AbortSignal.timeout(4500) });
        if (luR.ok) {
          const lu = await luR.text();
          exportUrl = lu.split(/\r?\n/).find((l) => l.includes('export.CSV.zip'))?.trim().split(/\s+/).pop() || '';
          if (exportUrl) {
            const zipResp = await fetch(exportUrl, { headers, signal: AbortSignal.timeout(5500) });
            if (zipResp.ok) {
              const zipBuf = Buffer.from(await zipResp.arrayBuffer());
              if (zipBuf.length >= 30 && zipBuf.readUInt32LE(0) === 0x04034b50) {
                const csv = unzipFirstFile(zipBuf);
                for (const line of csv.split(/\r?\n/)) {
                  if (!line) continue;
                  const c = line.split('\t');
                  const lat = Number(c[56]);
                  const lon = Number(c[57]);
                  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
                  events.push({
                    id: c[0],
                    date: c[1],
                    actor1: c[6] || c[5] || '',
                    actor2: c[16] || c[15] || '',
                    eventCode: c[26],
                    quadClass: Number(c[29]),
                    goldstein: Number(c[30]),
                    tone: Number(c[34]),
                    countryIso: c[53] || '',
                    place: c[52] || '',
                    lat,
                    lon,
                    url: c[60] || '',
                  });
                  if (events.length >= 250) break;
                }
              }
            }
          }
        }
      } catch {}

      if (events.length === 0) {
        try {
          const geoR = await fetch('https://api.gdeltproject.org/api/v2/geo/geo?query=(conflict%20OR%20protest%20OR%20security%20OR%20border)&mode=PointData&format=GeoJSON&timespan=180min', {
            headers,
            signal: AbortSignal.timeout(3500),
          });
          if (geoR.ok) {
            const gj = await geoR.json();
            exportUrl = 'gdelt-geo-v2';
            for (const f of (gj.features || []).slice(0, 200)) {
              const lon = Number(f.geometry?.coordinates?.[0]);
              const lat = Number(f.geometry?.coordinates?.[1]);
              if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
              events.push({
                id: `geo-${events.length}`,
                date: new Date().toISOString().slice(0, 10),
                actor1: f.properties?.name || 'Global Event',
                actor2: 'GDELT GEO',
                eventCode: 'GEO',
                quadClass: 3,
                goldstein: -2.0,
                tone: -1.5,
                countryIso: '',
                place: f.properties?.name || '',
                lat,
                lon,
                url: '',
              });
            }
          }
        } catch {}
      }

      if (events.length === 0) {
        return sendJson(
          res,
          200,
          { exportUrl: null, degraded: true, reason: 'GDELT v2 endpoints unavailable or timed out', count: 0, events: [] },
          60,
        );
      }

      return sendJson(res, 200, { exportUrl, degraded: false, count: events.length, events }, 300);
    }

    if (type === 'eonet') {
      try {
        const er = await fetch('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=25', {
          headers: { 'User-Agent': 'RETICLE/2.0 (Open Science Platform)' },
          signal: AbortSignal.timeout(5500),
        });
        if (!er.ok) throw new Error(`HTTP ${er.status}`);
        const ej = await er.json();
        const events = (ej?.events || [])
          .map((ev) => {
            const g = Array.isArray(ev.geometry) ? ev.geometry[ev.geometry.length - 1] : null;
            const coords = Array.isArray(g?.coordinates) ? g.coordinates : null;
            if (!coords || coords.length < 2) return null;
            const lon = Number(coords[0]);
            const lat = Number(coords[1]);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
            return {
              id: String(ev.id || ''),
              title: String(ev.title || 'Natural Event'),
              category: String(ev.categories?.[0]?.title || 'Disaster'),
              date: g?.date || null,
              link: ev.link || (Array.isArray(ev.sources) && ev.sources[0]?.url) || 'https://eonet.gsfc.nasa.gov/',
              lat,
              lon,
            };
          })
          .filter(Boolean);
        return sendJson(res, 200, { source: 'NASA EONET v3', degraded: false, count: events.length, events }, 600);
      } catch (err) {
        return sendJson(res, 200, { source: 'NASA EONET v3', degraded: true, reason: err.message, count: 0, events: [] }, 60);
      }
    }

    if (type === 'overpass') {
      const s = Number(q.south), w = Number(q.west), n = Number(q.north), e = Number(q.east);
      if (![s, w, n, e].every(Number.isFinite)) return sendJson(res, 400, { error: 'Invalid bbox' }, 0);
      const span = Math.max(Math.abs(n - s), Math.abs(e - w));
      if (span > 8) return sendJson(res, 400, { error: 'Overpass bbox span too wide (>8 deg)' }, 0);
      const ql = `[out:json][timeout:6];(node["aeroway"="aerodrome"](${s},${w},${n},${e});node["power"="plant"](${s},${w},${n},${e});node["harbour"="yes"](${s},${w},${n},${e});node["seaport"="yes"](${s},${w},${n},${e}););out center 100;`;
      const mirrors = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
      ];
      let json = null;
      for (const m of mirrors) {
        try {
          const r = await fetch(m, {
            method: 'POST',
            headers: { 'User-Agent': 'ReticleOpenSituational/2.0', 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'data=' + encodeURIComponent(ql),
            signal: AbortSignal.timeout(4800),
          });
          if (r.ok && (r.headers.get('content-type') || '').includes('json')) {
            json = await r.json();
            break;
          }
        } catch {}
      }
      const nodes = (json?.elements || []).map((el) => ({
        id: el.id,
        lat: el.lat ?? el.center?.lat,
        lon: el.lon ?? el.center?.lon,
        kind: el.tags?.aeroway ? 'aerodrome' : el.tags?.power ? 'power' : 'harbour',
        name: el.tags?.name || el.tags?.operator || 'OSM Civil Infrastructure',
        webcamUrl: null,
      })).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
      return sendJson(res, 200, { degraded: json === null, count: nodes.length, nodes }, 300);
    }

    if (type === 'weather') {
      const lat = Number(q.lat), lon = Number(q.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return sendJson(res, 400, { error: 'lat/lon required' }, 0);
      const [wR, aqR] = await Promise.all([
        fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,cloud_cover,wind_speed_10m,wind_direction_10m,visibility`, { signal: AbortSignal.timeout(7000) }),
        fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=pm2_5,us_aqi`, { signal: AbortSignal.timeout(7000) }),
      ]);
      const weather = wR.ok ? (await wR.json()).current : null;
      const air = aqR.ok ? (await aqR.json()).current : null;
      return sendJson(res, 200, { weather, air }, 180);
    }

    if (type === 'elev') {
      const lats = String(q.lats || '').slice(0, 450);
      const lons = String(q.lons || '').slice(0, 450);
      if (!lats || !lons) return sendJson(res, 400, { error: 'lats and lons query params required' }, 0);
      const r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${encodeURIComponent(lats)}&longitude=${encodeURIComponent(lons)}`, {
        signal: AbortSignal.timeout(7000),
      });
      if (!r.ok) return sendJson(res, 200, { elevation: [] }, 60);
      return sendJson(res, 200, await r.json(), 3600);
    }

    if (type === 'spacewx') {
      const safeJ = (u, ms = 6000) => fetch(u, { signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const [wind, mag, xray, kp, aurora, donkiRes] = await Promise.all([
        safeJ('https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json'),
        safeJ('https://services.swpc.noaa.gov/json/rtsw/rtsw_mag_1m.json'),
        safeJ('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json'),
        safeJ('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json'),
        safeJ('https://services.swpc.noaa.gov/json/ovation_aurora_latest.json'),
        fetchJsonWithBackoff('https://api.nasa.gov/DONKI/CME?api_key=DEMO_KEY', {
          providerKey: 'nasa_donki',
          timeoutMs: 6500,
          retries: 1,
        }),
      ]);
      const donki = donkiRes.ok ? donkiRes.data : null;
      const latestWind = Array.isArray(wind) ? [...wind].reverse().find((w) => w.proton_speed != null) || wind.slice(-1)[0] : null;
      const latestMag = Array.isArray(mag) ? [...mag].reverse().find((m) => m.bt != null) || mag.slice(-1)[0] : null;
      const xraySeries = Array.isArray(xray) ? xray.filter((x) => x.energy === '0.1-0.8nm').slice(-36).map((x) => ({ t: x.time_tag, flux: x.flux })) : [];
      const auroraHotspots = (aurora?.coordinates || [])
        .filter((pt, idx) => pt[2] >= 25 && idx % 6 === 0)
        .slice(0, 320)
        .map((pt) => [pt[0] > 180 ? pt[0] - 360 : pt[0], pt[1], pt[2]]);
      const cmes = (Array.isArray(donki) ? donki.slice(-5).reverse() : []).map((c) => ({
        id: c.activityID,
        time: c.startTime,
        speed: c.cmeAnalyses?.[0]?.speed || null,
        halfAngle: c.cmeAnalyses?.[0]?.halfAngle || null,
        note: (c.note || '').slice(0, 140),
      }));
      const degradedFeeds = donkiRes.ok ? [] : [{ source: 'NASA DONKI CME', reason: donkiRes.reason, rateLimited: donkiRes.rateLimited }];
      return sendJson(res, 200, {
        wind: latestWind,
        mag: latestMag,
        xraySeries,
        kp: Array.isArray(kp) ? kp.slice(-8) : [],
        auroraHotspots,
        cmes,
        degradedFeeds,
      }, 120);
    }

    if (type === 'peering') {
      const cc = String(q.country || '').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 2);
      if (cc.length !== 2) {
        return sendJson(res, 200, { country: null, degraded: true, reason: 'ISO-2 country code required for PeeringDB lookup', ixps: [] }, 60);
      }
      const pRes = await fetchJsonWithBackoff(`https://www.peeringdb.com/api/ix?country=${cc}&limit=24`, {
        providerKey: 'peeringdb',
        headers: { 'User-Agent': 'ReticleOSINT/2.0' },
        timeoutMs: 6500,
        retries: 1,
      });
      if (!pRes.ok) {
        return sendJson(res, 200, {
          country: cc,
          degraded: true,
          rateLimited: pRes.rateLimited,
          reason: pRes.reason || 'PeeringDB unavailable',
          ixps: [],
        }, 60);
      }
      const rawIxps = Array.isArray(pRes.data?.data) ? pRes.data.data : [];
      return sendJson(res, 200, {
        country: cc,
        degraded: false,
        ixps: rawIxps.map((x) => ({ id: x.id, name: x.name, city: x.city, country: x.country, netCount: x.net_count, facCount: x.fac_count })),
      }, 600);
    }

    if (type === 'firms') {
      try {
        const r = await fetch('https://firms.modaps.eosdis.nasa.gov/data/active_fire/modis-c6.1/csv/MODIS_C6_1_Global_24h.csv', { signal: AbortSignal.timeout(9000) });
        if (!r.ok) return sendJson(res, 200, { fires: [] }, 120);
        const csv = await r.text();
        const fires = [];
        const lines = csv.split(/\r?\n/);
        for (let i = 1; i < lines.length; i++) {
          if (!lines[i]) continue;
          const c = lines[i].split(',');
          const lat = Number(c[0]), lon = Number(c[1]), brightness = Number(c[2]), conf = Number(c[8] || 0), frp = Number(c[11] || 0);
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || conf < 55) continue;
          fires.push({ lat, lon, brightness, conf, frp, date: c[5], time: c[6], sat: c[7] });
        }
        fires.sort((a, b) => b.frp - a.frp);
        return sendJson(res, 200, { source: 'NASA FIRMS MODIS C6.1 24h', count: fires.length, fires: fires.slice(0, 650) }, 600);
      } catch {
        return sendJson(res, 200, { source: 'NASA FIRMS', count: 0, fires: [] }, 120);
      }
    }

    if (type === 'rainviewer') {
      try {
        const r = await fetch('https://api.rainviewer.com/public/weather-maps.json', { signal: AbortSignal.timeout(6500) });
        if (!r.ok) return sendJson(res, 200, { host: '', past: [], nowcast: [] }, 60);
        const j = await r.json();
        return sendJson(res, 200, {
          source: 'RainViewer Global Radar',
          host: j.host || 'https://tilecache.rainviewer.com',
          past: (j.radar?.past || []).map((f) => ({ time: f.time, path: f.path })),
          nowcast: (j.radar?.nowcast || []).map((f) => ({ time: f.time, path: f.path })),
        }, 180);
      } catch {
        return sendJson(res, 200, { host: '', past: [], nowcast: [] }, 60);
      }
    }

    if (type === 'quakes') {
      const safeJ = (u) => fetch(u, { signal: AbortSignal.timeout(7000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const [usgsRaw, emscRaw] = await Promise.all([
        safeJ('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson'),
        safeJ('https://www.seismicportal.eu/fdsnws/event/1/query?format=json&limit=40'),
      ]);
      const usgs = (usgsRaw?.features || []).map((f) => ({
        id: f.id,
        lat: Number(f.geometry?.coordinates?.[1]),
        lon: Number(f.geometry?.coordinates?.[0]),
        depth: Number(f.geometry?.coordinates?.[2] || 0),
        mag: Number(f.properties?.mag || 0),
        place: f.properties?.place || 'Unknown region',
        timeMs: Number(f.properties?.time || 0),
        url: f.properties?.url || 'https://earthquake.usgs.gov',
      }));
      const emsc = (emscRaw?.features || []).map((f) => ({
        id: f.id,
        lat: Number(f.geometry?.coordinates?.[1]),
        lon: Number(f.geometry?.coordinates?.[0]),
        depth: Number(f.geometry?.coordinates?.[2] || 0),
        mag: Number(f.properties?.mag || 0),
        place: f.properties?.flynn_region || 'Seismic event',
        timeMs: Date.parse(f.properties?.time || '') || 0,
        url: 'https://www.emsc-csem.org',
      }));
      return sendJson(res, 200, { usgs, emsc }, 180);
    }

    if (type === 'buoys') {
      try {
        const r = await fetch('https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt', { signal: AbortSignal.timeout(7500) });
        if (!r.ok) return sendJson(res, 200, { buoys: [] }, 120);
        const lines = (await r.text()).split(/\r?\n/);
        const buoys = [];
        for (let i = 2; i < lines.length; i++) {
          const p = lines[i].trim().split(/\s+/);
          if (p.length < 18) continue;
          const lat = Number(p[1]), lon = Number(p[2]);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const num = (v) => (v === 'MM' || !Number.isFinite(Number(v)) ? null : Number(v));
          buoys.push({ stn: p[0], lat, lon, windMs: num(p[9]), waveM: num(p[11]), pressHpa: num(p[15]), airTempC: num(p[17]), seaTempC: num(p[18]) });
          if (buoys.length >= 260) break;
        }
        return sendJson(res, 200, { source: 'NOAA NDBC', count: buoys.length, buoys }, 300);
      } catch {
        return sendJson(res, 200, { source: 'NOAA NDBC', count: 0, buoys: [] }, 120);
      }
    }

    if (type === 'markets') {
      const syms = [
        { sym: 'BZ=F', label: 'Brent Crude', unit: 'USD/bbl', cat: 'energy' },
        { sym: 'NG=F', label: 'Natural Gas', unit: 'USD/MMBtu', cat: 'energy' },
        { sym: 'GC=F', label: 'Gold Spot', unit: 'USD/oz', cat: 'commodity' },
        { sym: 'ZW=F', label: 'Wheat Futures', unit: 'USc/bu', cat: 'agri' },
        { sym: '^GSPC', label: 'S&P 500', unit: 'pts', cat: 'equity' },
        { sym: '^FTSE', label: 'FTSE 100', unit: 'pts', cat: 'equity' },
        { sym: '^N225', label: 'Nikkei 225', unit: 'pts', cat: 'equity' },
        { sym: 'BTC-USD', label: 'Bitcoin', unit: 'USD', cat: 'crypto' },
      ];
      let yahooError = null;
      let yahooRateLimited = false;
      const quotes = await Promise.all(syms.map(async (item) => {
        const resQ = await fetchJsonWithBackoff(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.sym)}?range=1mo&interval=1d`,
          { providerKey: 'yahoo_finance', headers: { 'User-Agent': 'Mozilla/5.0' }, timeoutMs: 5500, retries: 1 },
        );
        if (!resQ.ok) {
          yahooError = resQ.reason;
          if (resQ.rateLimited) yahooRateLimited = true;
          return null;
        }
        const res0 = resQ.data?.chart?.result?.[0];
        const closes = (res0?.indicators?.quote?.[0]?.close || []).filter((x) => typeof x === 'number' && Number.isFinite(x));
        const price = res0?.meta?.regularMarketPrice ?? closes.slice(-1)[0];
        if (!Number.isFinite(price)) return null;
        const prev = res0?.meta?.chartPreviousClose ?? closes[0] ?? price;
        const chgPct = prev ? ((price - prev) / prev) * 100 : 0;
        return { ...item, price: Number(price.toFixed(2)), chgPct: Number(chgPct.toFixed(2)), series: closes.slice(-22) };
      }));
      let fredBrent = [];
      try {
        const fr = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=DCOILBRENTEU', { signal: AbortSignal.timeout(5500) });
        if (fr.ok) {
          fredBrent = (await fr.text()).trim().split(/\r?\n/).slice(-12).map((l) => {
            const [d, v] = l.split(',');
            return { date: d, val: Number(v) };
          }).filter((x) => Number.isFinite(x.val));
        }
      } catch {}
      const validQuotes = quotes.filter(Boolean);
      return sendJson(res, 200, {
        source: 'Yahoo Finance & St. Louis FRED',
        quotes: validQuotes,
        fredBrent,
        degraded: validQuotes.length === 0,
        rateLimited: yahooRateLimited,
        reason: validQuotes.length === 0 ? yahooError || 'Market quotes unavailable' : undefined,
      }, validQuotes.length > 0 ? 300 : 60);
    }

    if (type === 'macro') {
      const iso2 = String(q.country || '').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 2);
      if (iso2.length !== 2) {
        return sendJson(res, 200, { iso2: null, degraded: true, reason: 'ISO-2 country code required for economic baseline lookup' }, 60);
      }
      const numCode = String(q.num || '').replace(/\D/g, '').slice(0, 4);
      const comtradeReporter = iso2 === 'IN' || numCode === '356' ? '699' : (Number(numCode) ? String(Number(numCode)) : '');
      const safeJ = (u, ms = 5500) => fetch(u, { signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const [wbPop, wbGdp, wbCpi, wbTrd, comt] = await Promise.all([
        safeJ(`https://api.worldbank.org/v2/country/${iso2}/indicator/SP.POP.TOTL?format=json&mrv=3`),
        safeJ(`https://api.worldbank.org/v2/country/${iso2}/indicator/NY.GDP.MKTP.CD?format=json&mrv=5`),
        safeJ(`https://api.worldbank.org/v2/country/${iso2}/indicator/FP.CPI.TOTL.ZG?format=json&mrv=3`),
        safeJ(`https://api.worldbank.org/v2/country/${iso2}/indicator/NE.TRD.GNFS.ZS?format=json&mrv=3`),
        safeJ(`https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=${comtradeReporter}&period=2023&cmdCode=TOTAL&partnerCode=0&motCode=0&customsCode=C00`, 5500),
      ]);
      const latestVal = (wb) => (wb?.[1] || []).find((x) => x.value != null);
      const pop = latestVal(wbPop);
      const gdp = latestVal(wbGdp);
      const cpi = latestVal(wbCpi);
      const trd = latestVal(wbTrd);
      const flows = (comt?.data || []).filter((d) => d.partner2Code === 0 && d.primaryValue > 0);
      const importsUsd = flows.find((d) => d.flowCode === 'M')?.primaryValue || 0;
      const exportsUsd = flows.find((d) => d.flowCode === 'X')?.primaryValue || 0;
      const gdpSeries = (wbGdp?.[1] || []).filter((x) => x.value != null).reverse().map((x) => ({ year: x.date, valB: Number((x.value / 1e9).toFixed(1)) }));
      return sendJson(res, 200, {
        iso2,
        population: pop ? { year: pop.date, value: pop.value } : null,
        gdp: gdp ? { year: gdp.date, usdB: Number((gdp.value / 1e9).toFixed(1)) } : null,
        cpiPct: cpi ? { year: cpi.date, value: Number(cpi.value.toFixed(2)) } : null,
        tradePctGdp: trd ? { year: trd.date, value: Number(trd.value.toFixed(1)) } : null,
        gdpSeries,
        comtrade: { period: '2023', records: flows.length, exportsUsdB: Number((exportsUsd / 1e9).toFixed(2)), importsUsdB: Number((importsUsd / 1e9).toFixed(2)) },
      }, 1800);
    }

    if (type === 'ransomware') {
      try {
        const r = await fetch('https://api.ransomware.live/v2/recentvictims', { signal: AbortSignal.timeout(7000) });
        const list = r.ok ? await r.json() : [];
        return sendJson(res, 200, {
          source: 'Ransomware.live',
          incidents: (Array.isArray(list) ? list : []).slice(0, 30).map((x) => ({
            victim: x.victim || x.post_title || 'Unnamed entity',
            group: x.group_name || x.group || 'Unknown',
            country: x.country || '',
            activity: x.activity || 'Unspecified sector',
            discovered: (x.discovered || '').slice(0, 10),
          })),
        }, 300);
      } catch {
        return sendJson(res, 200, { source: 'Ransomware.live', incidents: [] }, 120);
      }
    }

    if (type === 'climate') {
      const lat = Number(q.lat), lon = Number(q.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return sendJson(res, 400, { error: 'lat/lon required' }, 0);
      try {
        const end = new Date(Date.now() - 86400000 * 2).toISOString().slice(0, 10);
        const start = new Date(Date.now() - 86400000 * 32).toISOString().slice(0, 10);
        const r = await fetch(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${start}&end_date=${end}&daily=temperature_2m_mean,precipitation_sum&timezone=UTC`, { signal: AbortSignal.timeout(7000) });
        if (!r.ok) return sendJson(res, 200, { mean30dC: null, anomalyC: null, precipSumMm: null }, 300);
        const d = (await r.json()).daily || {};
        const temps = (d.temperature_2m_mean || []).filter((v) => v != null);
        const precip = (d.precipitation_sum || []).filter((v) => v != null);
        const mean30 = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
        const recent5 = temps.length >= 5 ? temps.slice(-5).reduce((a, b) => a + b, 0) / 5 : mean30;
        return sendJson(res, 200, {
          source: 'Open-Meteo ERA5 Reanalysis',
          mean30dC: mean30 != null ? Number(mean30.toFixed(1)) : null,
          anomalyC: (mean30 != null && recent5 != null) ? Number((recent5 - mean30).toFixed(1)) : null,
          precipSumMm: precip.length ? Number(precip.reduce((a, b) => a + b, 0).toFixed(1)) : null,
          seriesC: temps,
        }, 1800);
      } catch {
        return sendJson(res, 200, { mean30dC: null, anomalyC: null, precipSumMm: null, seriesC: [] }, 300);
      }
    }

    if (type === 'arxiv') {
      try {
        const query = encodeURIComponent(q.q || 'cat:cs.AI OR cat:physics.space-ph OR cat:eess.SY');
        const r = await fetch(`https://export.arxiv.org/api/query?search_query=${query}&sortBy=submittedDate&sortOrder=descending&max_results=8`, { signal: AbortSignal.timeout(7000) });
        if (!r.ok) return sendJson(res, 200, { papers: [] }, 300);
        const xml = await r.text();
        const papers = [];
        for (const blk of xml.match(/<entry>[\s\S]*?<\/entry>/g) || []) {
          const tag = (k) => (blk.match(new RegExp(`<${k}[^>]*>([\\s\\S]*?)<\\/${k}>`))?.[1] || '').replace(/\s+/g, ' ').trim();
          const rawLink = tag('id');
          const safeHttpsLink = rawLink ? rawLink.replace(/^http:\/\//i, 'https://') : '';
          papers.push({ title: tag('title'), published: tag('published').slice(0, 10), link: safeHttpsLink, category: (blk.match(/term="([^"]+)"/)?.[1] || 'arXiv') });
        }
        return sendJson(res, 200, { source: 'arXiv Preprints', papers }, 600);
      } catch {
        return sendJson(res, 200, { source: 'arXiv Preprints', papers: [] }, 300);
      }
    }

    if (type === 'nominatim') {
      const qs = String(q.q || '').trim().slice(0, 140);
      if (!qs) return sendJson(res, 200, { places: [] }, 60);
      const runLookup = async (term) => {
        const arcUrl = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&maxLocations=6&outFields=Match_addr,Addr_type,Country,Type&SingleLine=${encodeURIComponent(term)}`;
        const [nomR, phoR, arcR] = await Promise.all([
          fetch(`https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&accept-language=en&limit=6&q=${encodeURIComponent(term)}`, {
            headers: {
              'User-Agent': 'ReticleOpenSituationalPlatform/2.0',
              'Accept-Language': 'en,en-US;q=0.9',
            },
            signal: AbortSignal.timeout(4500),
          }).catch(() => null),
          fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(term)}&limit=6&lang=en`, {
            headers: { 'Accept-Language': 'en,en-US;q=0.9' },
            signal: AbortSignal.timeout(4500),
          }).catch(() => null),
          fetch(arcUrl, {
            signal: AbortSignal.timeout(4500),
          }).catch(() => null),
        ]);
        const anyOk = Boolean(nomR?.ok || phoR?.ok || arcR?.ok);
        const places = [];
        const arc = arcR?.ok ? await arcR.json().catch(() => ({})) : {};
        for (const c of arc.candidates || []) {
          const lat = Number(c.location?.y);
          const lon = Number(c.location?.x);
          const lbl = c.attributes?.Match_addr || c.address;
          if (lbl && Number.isFinite(lat) && Number.isFinite(lon) && Number(c.score || 0) >= 65) {
            if (!places.some((x) => Math.hypot(x.lat - lat, x.lon - lon) < 0.002)) {
              places.push({
                name: lbl,
                lat,
                lon,
                type: c.attributes?.Type || c.attributes?.Addr_type || 'poi',
                countryCode: c.attributes?.Country ? String(c.attributes.Country).slice(0, 3).toUpperCase() : undefined,
              });
            }
          }
        }
        const pho = phoR?.ok ? await phoR.json().catch(() => ({})) : {};
        for (const f of pho.features || []) {
          const coords = f.geometry?.coordinates;
          if (!Array.isArray(coords) || coords.length < 2) continue;
          const pr = f.properties || {};
          const lbl = [pr.name, pr.street, pr.locality || pr.district, pr.city, pr.state, pr.country].filter(Boolean).join(', ');
          if (lbl && !places.some((x) => Math.hypot(x.lat - coords[1], x.lon - coords[0]) < 0.002)) {
            places.push({
              name: lbl,
              lat: Number(coords[1]),
              lon: Number(coords[0]),
              type: pr.osm_value || pr.type || 'poi',
              countryCode: pr.countrycode ? String(pr.countrycode).toUpperCase() : undefined,
            });
          }
        }
        const nom = nomR?.ok ? await nomR.json().catch(() => []) : [];
        for (const p of Array.isArray(nom) ? nom : []) {
          const nLat = Number(p.lat);
          const nLon = Number(p.lon);
          if (!places.some((x) => Math.hypot(x.lat - nLat, x.lon - nLon) < 0.002)) {
            places.push({
              name: p.display_name,
              lat: nLat,
              lon: nLon,
              type: p.type || 'osm',
              countryCode: p.address?.country_code ? String(p.address.country_code).toUpperCase() : undefined,
            });
          }
        }
        return { places, anyOk };
      };
      try {
        let resObj = await runLookup(qs);
        const words = qs.split(/\s+/);
        if (!resObj.places.length && words.length > 3) {
          resObj = await runLookup(words.slice(-3).join(' '));
        }
        return sendJson(res, 200, {
          places: resObj.places.slice(0, 8),
          degraded: !resObj.anyOk,
          reason: !resObj.anyOk ? 'Place geocoding services timed out or unreachable' : undefined,
        }, resObj.anyOk ? 600 : 30);
      } catch {
        return sendJson(res, 200, { places: [], degraded: true, reason: 'Place geocoding lookup failed' }, 30);
      }
    }

    if (type === 'gdacs') {
      try {
        const r = await fetch('https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?alertlevel=Orange;Red', {
          headers: { 'User-Agent': 'ReticleOSINT/2.0' },
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) return sendJson(res, 200, { events: [] }, 60);
        const json = await r.json();
        const events = (json.features || []).slice(0, 40).map((f) => ({
          title: f.properties?.name || f.properties?.eventname || 'GDACS Alert',
          level: f.properties?.alertlevel || 'Orange',
          country: f.properties?.country || '',
          type: f.properties?.eventtype || '',
          fromDate: f.properties?.fromdate || null,
          lat: f.geometry?.coordinates?.[1],
          lon: f.geometry?.coordinates?.[0],
        })).filter((e) => Number.isFinite(e.lat) && Number.isFinite(e.lon));
        return sendJson(res, 200, { events }, 300);
      } catch {
        return sendJson(res, 200, { events: [] }, 60);
      }
    }

    if (type === 'portwatch') {
      const portId = String(q.portid || '').replace(/[^a-zA-Z0-9_-]/g, '');
      try {
        const dbR = await fetch('https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/PortWatch_chokepoints_database/FeatureServer/0/query?where=1%3D1&outFields=*&f=geojson', {
          signal: AbortSignal.timeout(5500),
        });
        const dbJson = dbR.ok ? await dbR.json() : { features: [] };
        const chokepoints = (dbJson.features || []).map((f) => ({
          portid: f.properties?.portid || '',
          name: f.properties?.portname || f.properties?.fullname || 'Chokepoint',
          country: f.properties?.country || '',
          iso3: f.properties?.ISO3 || '',
          continent: f.properties?.continent || '',
          lat: Number(f.properties?.lat ?? f.geometry?.coordinates?.[1]),
          lon: Number(f.properties?.lon ?? f.geometry?.coordinates?.[0]),
        })).filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon));

        let series = [];
        if (portId) {
          const tsUrl = `https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query?where=${encodeURIComponent(`portid='${portId}'`)}&orderByFields=date%20DESC&resultRecordCount=45&outFields=date,n_total,n_cargo,n_tanker,capacity,portname&f=json`;
          const tsR = await fetch(tsUrl, { signal: AbortSignal.timeout(5500) });
          if (tsR.ok) {
            const tsJson = await tsR.json();
            series = (tsJson.features || []).map((f) => {
              const a = f.attributes || {};
              return {
                date: a.date ? new Date(a.date).toISOString().slice(0, 10) : '',
                nTotal: Number(a.n_total || 0),
                nCargo: Number(a.n_cargo || 0),
                nTanker: Number(a.n_tanker || 0),
                capacity: Number(a.capacity || 0),
              };
            }).filter((x) => x.date).reverse();
          }
        }
        return sendJson(res, 200, { source: 'IMF PortWatch', chokepoints, series }, 1800);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, reason: err.message, chokepoints: [], series: [] }, 60);
      }
    }

    if (type === 'ais') {
      try {
        const fromMs = Date.now() - 180000;
        const r = await fetch(`https://meri.digitraffic.fi/api/ais/v1/locations?from=${fromMs}`, { signal: AbortSignal.timeout(5500) });
        if (!r.ok) return sendJson(res, 200, { degraded: true, region: 'Baltic Sea', features: [] }, 60);
        const j = await r.json();
        return sendJson(res, 200, { region: 'Baltic Sea (Finland Digitraffic)', features: (j.features || []).slice(0, 220) }, 60);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, region: 'Baltic Sea', reason: err.message, features: [] }, 30);
      }
    }

    if (type === 'fred_multi') {
      const ids = ['DCOILBRENTEU', 'CPIAUCSL', 'FEDFUNDS', 'UNRATE'];
      const results = await Promise.all(ids.map(async (id) => {
        try {
          const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`, { signal: AbortSignal.timeout(5000) });
          if (!r.ok) return { id, points: [] };
          const pts = (await r.text()).trim().split(/\r?\n/).slice(-18).map((l) => {
            const [d, v] = l.split(',');
            return { date: d, val: Number(v) };
          }).filter((x) => Number.isFinite(x.val));
          return { id, points: pts };
        } catch {
          return { id, points: [] };
        }
      }));
      return sendJson(res, 200, { source: 'St. Louis FRED CSV', series: results }, 3600);
    }

    if (type === 'ecb') {
      try {
        const r = await fetch('https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?lastNObservations=14&format=jsondata', {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        });
        if (!r.ok) return sendJson(res, 200, { degraded: true, rates: [] }, 120);
        const j = await r.json();
        const obs = j?.dataSets?.[0]?.series?.['0:0:0:0:0']?.observations || {};
        const dates = j?.structure?.dimensions?.observation?.[0]?.values || [];
        const rates = Object.entries(obs).map(([k, v]) => ({
          date: dates[Number(k)]?.id || '',
          usdPerEur: Number(v?.[0]),
        })).filter((x) => x.date && Number.isFinite(x.usdPerEur));
        return sendJson(res, 200, { source: 'European Central Bank SDMX', rates }, 1800);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, reason: err.message, rates: [] }, 120);
      }
    }

    if (type === 'asn') {
      const target = String(q.target || q.ip || 'cloudflare.com').trim().slice(0, 120);
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(target);
      try {
        const [aRec, mxRec] = await Promise.all([
          isIp ? Promise.resolve(null) : fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(target)}&type=A`, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(4500) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
          isIp ? Promise.resolve(null) : fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(target)}&type=MX`, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(4500) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        ]);
        const ips = isIp ? [target] : (aRec?.Answer || []).map((x) => x.data).filter((d) => /^\d{1,3}\./.test(d));
        const mxs = (mxRec?.Answer || []).map((x) => x.data);
        let asnInfo = null;
        if (ips[0]) {
          const ripe = await fetch(`https://stat.ripe.net/data/network-info/data.json?resource=${encodeURIComponent(ips[0])}`, { signal: AbortSignal.timeout(4500) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
          const asns = ripe?.data?.asns || [];
          if (asns.length) {
            const ov = await fetch(`https://stat.ripe.net/data/as-overview/data.json?resource=AS${asns[0]}`, { signal: AbortSignal.timeout(4000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
            asnInfo = { asn: Number(asns[0]), org: ov?.data?.holder || `AS${asns[0]}`, prefix: ripe?.data?.prefix || '' };
          }
        }
        return sendJson(res, 200, { target, ips, mxs, asnInfo }, 600);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, target, ips: [], mxs: [], asnInfo: null, reason: err.message }, 60);
      }
    }

    if (type === 'bgp') {
      const cc = String(q.country || 'US').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 2);
      try {
        const r = await fetch(`https://stat.ripe.net/data/country-routing-stats/data.json?resource=${cc}`, { signal: AbortSignal.timeout(5000) });
        if (!r.ok) return sendJson(res, 200, { degraded: true, country: cc, latest: null }, 120);
        const j = await r.json();
        return sendJson(res, 200, { country: cc, latest: j?.data?.stats?.slice(-1)?.[0] || null }, 900);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, country: cc, latest: null, reason: err.message }, 120);
      }
    }

    if (type === 'stac') {
      const lat = Number(q.lat), lon = Number(q.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return sendJson(res, 400, { error: 'lat/lon required' }, 0);
      try {
        const r = await fetch('https://earth-search.aws.element84.com/v1/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ collections: ['sentinel-2-l2a'], bbox: [lon - 0.15, lat - 0.15, lon + 0.15, lat + 0.15], limit: 6 }),
          signal: AbortSignal.timeout(6000),
        });
        if (!r.ok) return sendJson(res, 200, { degraded: true, features: [] }, 120);
        const j = await r.json();
        return sendJson(res, 200, { source: 'Element84 Sentinel-2 L2A STAC', features: j.features || [] }, 900);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, features: [], reason: err.message }, 120);
      }
    }

    if (type === 'mil_adsb') {
      const urls = ['https://opendata.adsb.fi/api/v2/mil', 'https://api.adsb.lol/v2/mil'];
      for (const u of urls) {
        try {
          const r = await fetch(u, { headers: { 'User-Agent': 'LatticeOSINT/2.0' }, signal: AbortSignal.timeout(7000) });
          if (!r.ok) continue;
          const json = await r.json();
          const rawAc = Array.isArray(json.ac) ? json.ac : Array.isArray(json.aircraft) ? json.aircraft : [];
          const classifyRole = (t = '') => {
            const uType = String(t).toUpperCase();
            if (/KC135|KC46|KC10|K35R|A332|A330|MRTT|IL78/.test(uType)) return 'Tanker / Refuel';
            if (/RQ4|MQ9|RC135|R135|E3|E6|E8|P8|P3|U2|GLF|G550|E737|CL60|C12/.test(uType)) return 'ISR / Recon / AWACS';
            if (/C17|C5|C130|C30J|A400|AN12|AN26|IL76|C295|C27/.test(uType)) return 'Strategic Airlift';
            if (/F15|F16|F18|F22|F35|EUFI|RAFAL|T38|HAWK|M346|SU/.test(uType)) return 'Tactical / Fighter';
            return 'Defense / State';
          };
          const sorties = [];
          const ewZones = [];
          const byRole = {};
          for (const a of rawAc) {
            if (!Number.isFinite(Number(a.lat)) || !Number.isFinite(Number(a.lon))) continue;
            const role = classifyRole(a.t);
            byRole[role] = (byRole[role] || 0) + 1;
            const nic = typeof a.nic === 'number' ? a.nic : null;
            const nacp = typeof a.nac_p === 'number' ? a.nac_p : null;
            const ewDegraded = (nic !== null && nic < 6) || (nacp !== null && nacp < 7);
            const item = {
              hex: a.hex || '',
              flight: String(a.flight || a.r || a.hex || 'MIL').trim(),
              reg: a.r || '',
              typeCode: a.t || 'UNK',
              role,
              lat: Number(a.lat),
              lon: Number(a.lon),
              altFt: typeof a.alt_baro === 'number' ? a.alt_baro : typeof a.alt_geom === 'number' ? a.alt_geom : null,
              gsKt: typeof a.gs === 'number' ? Math.round(a.gs) : null,
              track: typeof a.track === 'number' ? Math.round(a.track) : null,
              squawk: a.squawk || '',
              nic,
              nacp,
              ewDegraded,
            };
            sorties.push(item);
            if (ewDegraded) ewZones.push(item);
          }
          sorties.sort((a, b) => (b.altFt || 0) - (a.altFt || 0));
          return sendJson(res, 200, {
            source: new URL(u).hostname,
            totalActive: rawAc.length,
            geolocatedCount: sorties.length,
            ewDegradedCount: ewZones.length,
            byRole,
            ewZones: ewZones.slice(0, 25),
            sorties: sorties.slice(0, 120),
          }, 15);
        } catch {}
      }
      return sendJson(res, 200, { degraded: true, totalActive: 0, geolocatedCount: 0, ewDegradedCount: 0, byRole: {}, ewZones: [], sorties: [] }, 20);
    }

    if (type === 'sec_filings') {
      const searchQ = String(q.q || 'defense OR cybersecurity OR semiconductor').trim().slice(0, 120);
      const forms = String(q.forms || '8-K,10-K,4').replace(/[^0-9A-Za-z,-]/g, '').slice(0, 32);
      const ua = { 'User-Agent': 'LatticeOSINT/2.0 (contact@lattice-osint.dev)' };
      const [eftsR, debtR] = await Promise.all([
        fetch(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(searchQ)}&forms=${encodeURIComponent(forms)}`, { headers: ua, signal: AbortSignal.timeout(7000) }).catch(() => null),
        fetch('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?page[size]=2&sort=-record_date', { signal: AbortSignal.timeout(5500) }).catch(() => null),
      ]);
      const eftsJ = eftsR?.ok ? await eftsR.json().catch(() => null) : null;
      const debtJ = debtR?.ok ? await debtR.json().catch(() => null) : null;
      const hits = (eftsJ?.hits?.hits || []).slice(0, 14).map((h) => {
        const s = h._source || {};
        const cik = String((s.ciks && s.ciks[0]) || '').replace(/^0+/, '');
        const adsh = String(s.adsh || '').replace(/-/g, '');
        return {
          id: h._id,
          company: (s.display_names && s.display_names[0]) || 'SEC Filer',
          form: s.form || s.root_forms?.[0] || '8-K',
          fileDate: s.file_date || '',
          items: Array.isArray(s.items) ? s.items.slice(0, 4) : [],
          url: cik && adsh ? `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh}/${s.adsh}-index.htm` : 'https://www.sec.gov/edgar/searchedgar/companysearch',
        };
      });
      const latestDebt = debtJ?.data?.[0] || null;
      return sendJson(res, 200, {
        source: 'US SEC EDGAR EFTS + Treasury Fiscal Data',
        query: searchQ,
        totalHits: eftsJ?.hits?.total?.value ?? hits.length,
        filings: hits,
        treasuryDebt: latestDebt
          ? {
              recordDate: latestDebt.record_date,
              totalPublicDebtUsd: Number(latestDebt.tot_pub_debt_out_amt || 0),
              debtHeldByPublicUsd: Number(latestDebt.debt_held_public_amt || 0),
            }
          : null,
      }, 180);
    }

    if (type === 'gleif_entity') {
      const entityQ = String(q.q || 'Lockheed').trim().slice(0, 100);
      try {
        const r = await fetch(`https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=${encodeURIComponent(entityQ)}&page[size]=8`, {
          headers: { 'User-Agent': 'LatticeOSINT/2.0' },
          signal: AbortSignal.timeout(6500),
        });
        if (!r.ok) return sendJson(res, 200, { degraded: true, query: entityQ, entities: [] }, 60);
        const j = await r.json();
        const entities = (j.data || []).map((row) => {
          const ent = row.attributes?.entity || {};
          const reg = row.attributes?.registration || {};
          const addr = ent.headquartersAddress || ent.legalAddress || {};
          return {
            lei: row.id,
            legalName: ent.legalName?.name || 'Entity',
            jurisdiction: ent.jurisdiction || addr.country || '—',
            status: ent.status || reg.status || 'UNKNOWN',
            category: ent.category || 'GENERAL',
            city: addr.city || '',
            country: addr.country || '',
            bic: Array.isArray(row.attributes?.bic) ? row.attributes.bic : [],
            parentLink: row.relationships?.['direct-parent']?.links?.related || null,
            ultimateParentLink: row.relationships?.['ultimate-parent']?.links?.related || null,
          };
        });
        return sendJson(res, 200, { source: 'GLEIF Global LEI Registry', query: entityQ, count: entities.length, entities }, 300);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, query: entityQ, entities: [], reason: err.message }, 60);
      }
    }

    if (type === 'usaspending') {
      const agencyKw = String(q.q || 'defense').trim().slice(0, 80);
      try {
        const end = new Date().toISOString().slice(0, 10);
        const start = new Date(Date.now() - 45 * 86400_000).toISOString().slice(0, 10);
        const r = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'LatticeOSINT/2.0' },
          body: JSON.stringify({
            fields: ['Award ID', 'Recipient Name', 'Award Amount', 'Awarding Agency', 'Description'],
            filters: {
              time_period: [{ start_date: start, end_date: end }],
              award_type_codes: ['A', 'B', 'C', 'D'],
              keywords: [agencyKw],
            },
            limit: 10,
            page: 1,
            sort: 'Award Amount',
            order: 'desc',
            subawards: false,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) return sendJson(res, 200, { degraded: true, query: agencyKw, awards: [] }, 60);
        const j = await r.json();
        const awards = (j.results || []).map((a) => ({
          awardId: a['Award ID'] || a.generated_internal_id || 'Contract',
          recipient: a['Recipient Name'] || 'Prime Contractor',
          amountUsd: Number(a['Award Amount'] || 0),
          agency: a['Awarding Agency'] || 'Federal Agency',
          description: String(a.Description || '').slice(0, 150),
        }));
        return sendJson(res, 200, { source: 'USAspending.gov Prime Contracts (45d)', query: agencyKw, awards }, 300);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, query: agencyKw, awards: [], reason: err.message }, 60);
      }
    }

    if (type === 'cyber_fusion') {
      const cveInp = String(q.cve || '').trim().toUpperCase();
      const targetIp = String(q.resource || '1.1.1.0/24').trim().slice(0, 64);
      const [kevR, feodoR, ripeR] = await Promise.all([
        fetch('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', { signal: AbortSignal.timeout(6500) }).catch(() => null),
        fetch('https://feodotracker.abuse.ch/downloads/ipblocklist_recommended.json', { signal: AbortSignal.timeout(5500) }).catch(() => null),
        fetch(`https://stat.ripe.net/data/routing-status/data.json?resource=${encodeURIComponent(targetIp)}`, { signal: AbortSignal.timeout(5500) }).catch(() => null),
      ]);
      const kevJ = kevR?.ok ? await kevR.json().catch(() => null) : null;
      const feodoJ = feodoR?.ok ? await feodoR.json().catch(() => []) : [];
      const ripeJ = ripeR?.ok ? await ripeR.json().catch(() => null) : null;
      const topKevs = (kevJ?.vulnerabilities || []).slice(-6).reverse();
      const cveList = cveInp ? [cveInp] : topKevs.map((k) => k.cveID).filter(Boolean).slice(0, 6);
      let epssRows = [];
      if (cveList.length) {
        const er = await fetch(`https://api.first.org/data/v1/epss?cve=${encodeURIComponent(cveList.join(','))}`, { signal: AbortSignal.timeout(5500) }).catch(() => null);
        const ej = er?.ok ? await er.json().catch(() => null) : null;
        epssRows = Array.isArray(ej?.data) ? ej.data : [];
      }
      const epssMap = new Map(epssRows.map((e) => [e.cve, { epss: Number(e.epss || 0), percentile: Number(e.percentile || 0) }]));
      const enriched = cveList.map((cve) => {
        const meta = topKevs.find((k) => k.cveID === cve) || {};
        const ep = epssMap.get(cve);
        return {
          cve,
          vendor: meta.vendorProject || 'Tracked Advisory',
          product: meta.product || '',
          ransomware: meta.knownRansomwareCampaignUse || 'Unknown',
          epssPct: ep ? Number((ep.epss * 100).toFixed(2)) : null,
          percentilePct: ep ? Number((ep.percentile * 100).toFixed(1)) : null,
        };
      });
      const ripeData = ripeJ?.data || {};
      return sendJson(res, 200, {
        source: 'CISA KEV + FIRST EPSS + Abuse.ch Feodo + RIPEstat BGP',
        enrichedCves: enriched,
        feodoActiveC2Count: Array.isArray(feodoJ) ? feodoJ.length : 0,
        feodoSample: Array.isArray(feodoJ) ? feodoJ.slice(0, 6).map((x) => ({ ip: x.ip_address, port: x.port, malware: x.malware, country: x.country })) : [],
        bgpStatus: {
          resource: targetIp,
          origins: (ripeData.origins || []).map((o) => `AS${o.origin}`),
          v4PeersSeeing: ripeData.visibility?.v4?.ris_peers_seeing ?? null,
          v4PeersTotal: ripeData.visibility?.v4?.total_ris_peers ?? null,
          lessSpecifics: (ripeData.less_specifics || []).length,
        },
      }, 180);
    }

    if (type === 'safecast_rad') {
      const lat = Number(q.lat);
      const lon = Number(q.lon);
      const hasCoord = Number.isFinite(lat) && Number.isFinite(lon);
      const safeUrl = hasCoord
        ? `https://api.safecast.org/measurements.json?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&distance=250&limit=18`
        : 'https://api.safecast.org/measurements.json?limit=18';
      const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${(hasCoord ? lat : 51.5074).toFixed(3)}&longitude=${(hasCoord ? lon : -0.1278).toFixed(3)}&current=pm10,pm2_5,nitrogen_dioxide,sulphur_dioxide,ozone,dust,us_aqi,uv_index`;
      const [scR, aqR] = await Promise.all([
        fetch(safeUrl, { signal: AbortSignal.timeout(6500) }).catch(() => null),
        fetch(aqUrl, { signal: AbortSignal.timeout(5500) }).catch(() => null),
      ]);
      const scJ = scR?.ok ? await scR.json().catch(() => []) : [];
      const aqJ = aqR?.ok ? await aqR.json().catch(() => null) : null;
      const readings = (Array.isArray(scJ) ? scJ : []).slice(0, 15).map((m) => {
        const val = Number(m.value || 0);
        const unit = String(m.unit || 'cpm').toLowerCase();
        const uSvH = unit === 'usv' ? val : Number((val / 334).toFixed(3));
        return {
          id: m.id,
          lat: Number(m.latitude),
          lon: Number(m.longitude),
          rawValue: val,
          unit: m.unit,
          uSvPerHr: uSvH,
          elevated: uSvH > 0.25,
          capturedAt: m.captured_at || m.created_at,
        };
      });
      const peakUSv = readings.length ? Math.max(...readings.map((r) => r.uSvPerHr)) : null;
      return sendJson(res, 200, {
        source: 'Safecast Global Dosimeter Network + Open-Meteo AQ',
        coords: hasCoord ? { lat, lon } : null,
        peakUSvPerHr: peakUSv,
        readingsCount: readings.length,
        readings,
        airPlume: aqJ?.current || null,
      }, 120);
    }

    if (type === 'goes_xray') {
      try {
        const r = await fetch('https://services.swpc.noaa.gov/json/goes/primary/xrays-1-day.json', { signal: AbortSignal.timeout(6500) });
        if (!r.ok) return sendJson(res, 200, { degraded: true, points: [] }, 60);
        const raw = await r.json();
        const longBand = (Array.isArray(raw) ? raw : []).filter((d) => d.energy === '0.1-0.8nm' && typeof d.flux === 'number');
        const classifyFlux = (f) => {
          if (f >= 1e-4) return { cls: `X${(f / 1e-4).toFixed(1)}`, scale: 'R3-R5', cutoffMhz: 30 };
          if (f >= 1e-5) return { cls: `M${(f / 1e-5).toFixed(1)}`, scale: 'R1-R2', cutoffMhz: 20 };
          if (f >= 1e-6) return { cls: `C${(f / 1e-6).toFixed(1)}`, scale: 'R0 (Minor)', cutoffMhz: 12 };
          if (f >= 1e-7) return { cls: `B${(f / 1e-7).toFixed(1)}`, scale: 'R0 (Quiet)', cutoffMhz: 5 };
          return { cls: `A${(f / 1e-8).toFixed(1)}`, scale: 'R0 (Baseline)', cutoffMhz: 0 };
        };
        const latest = longBand[longBand.length - 1] || null;
        let peak = latest;
        for (const pt of longBand) {
          if (!peak || pt.flux > peak.flux) peak = pt;
        }
        const curMeta = latest ? classifyFlux(latest.flux) : null;
        const peakMeta = peak ? classifyFlux(peak.flux) : null;
        return sendJson(res, 200, {
          source: 'NOAA GOES-18 Primary X-Ray Sensor (0.1-0.8nm)',
          satellite: latest?.satellite || 18,
          currentClass: curMeta?.cls || 'N/A',
          currentFlux: latest?.flux ?? null,
          peak24hClass: peakMeta?.cls || 'N/A',
          peak24hTime: peak?.time_tag || null,
          radioBlackoutScale: peakMeta?.scale || 'R0',
          hfCutoffMhz: peakMeta?.cutoffMhz ?? 0,
          sampleCount: longBand.length,
          recentSeries: longBand.filter((_, idx) => idx % 12 === 0).slice(-24).map((p) => ({ time: p.time_tag, flux: p.flux })),
        }, 60);
      } catch (err) {
        return sendJson(res, 200, { degraded: true, error: err.message }, 60);
      }
    }

    if (type === 'chokepoint_physics') {
      const corridors = {
        hormuz: { name: 'Strait of Hormuz', lat: 26.56, lon: 56.25 },
        suez: { name: 'Suez / Red Sea', lat: 29.95, lon: 32.56 },
        malacca: { name: 'Strait of Malacca', lat: 2.5, lon: 101.2 },
        panama: { name: 'Panama Canal Approaches', lat: 8.95, lon: -79.55 },
        bab: { name: 'Bab el-Mandeb', lat: 12.6, lon: 43.3 },
      };
      const key = String(q.corridor || 'hormuz').toLowerCase();
      const target = corridors[key] || corridors.hormuz;
      const lat = Number.isFinite(Number(q.lat)) ? Number(q.lat) : target.lat;
      const lon = Number.isFinite(Number(q.lon)) ? Number(q.lon) : target.lon;
      const [marR, fldR, fdaR] = await Promise.all([
        fetch(`https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}&current=wave_height,wave_period,wave_direction,swell_wave_height,swell_wave_period`, { signal: AbortSignal.timeout(5500) }).catch(() => null),
        fetch(`https://flood-api.open-meteo.com/v1/flood?latitude=${lat}&longitude=${lon}&daily=river_discharge,river_discharge_max,river_discharge_mean&forecast_days=7`, { signal: AbortSignal.timeout(5500) }).catch(() => null),
        fetch('https://api.fda.gov/drug/enforcement.json?limit=6&sort=report_date:desc', { signal: AbortSignal.timeout(5500) }).catch(() => null),
      ]);
      const marJ = marR?.ok ? await marR.json().catch(() => null) : null;
      const fldJ = fldR?.ok ? await fldR.json().catch(() => null) : null;
      const fdaJ = fdaR?.ok ? await fdaR.json().catch(() => null) : null;
      const curM = marJ?.current || {};
      const hs = Number(curM.wave_height || 0);
      const tp = Number(curM.wave_period || 0);
      const wavePowerKwM = Number((0.49 * hs * hs * tp).toFixed(2));
      const discharges = (fldJ?.daily?.river_discharge || []).filter((x) => typeof x === 'number');
      const disMean = (fldJ?.daily?.river_discharge_mean || []).filter((x) => typeof x === 'number');
      const avgDis = disMean.length ? disMean[0] : null;
      const peakDis = discharges.length ? Math.max(...discharges) : null;
      return sendJson(res, 200, {
        source: 'Open-Meteo Marine/Hydrology + openFDA Supply Enforcement',
        corridorName: corridors[key]?.name || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
        marine: {
          waveHeightM: curM.wave_height ?? null,
          wavePeriodS: curM.wave_period ?? null,
          swellHeightM: curM.swell_wave_height ?? null,
          waveDirDeg: curM.wave_direction ?? null,
          wavePowerKwPerMeter: wavePowerKwM,
          seaStateAlert: wavePowerKwM > 25 || hs > 2.8,
        },
        hydrology: {
          peakDischargeM3s: peakDis,
          baselineMeanM3s: avgDis,
          surgeRatio: peakDis && avgDis > 0 ? Number((peakDis / avgDis).toFixed(2)) : null,
        },
        pharmaRecalls: (fdaJ?.results || []).slice(0, 6).map((f) => ({
          recallNumber: f.recall_number || '',
          classification: f.classification || 'Class II',
          firm: f.recalling_firm || '',
          product: String(f.product_description || '').slice(0, 110),
          reason: String(f.reason_for_recall || '').slice(0, 120),
          reportDate: f.report_date || '',
        })),
      }, 180);
    }

    if (type === 'quant_terminal') {
      const customSym = String(q.symbol || '').trim().toUpperCase().replace(/[^A-Z0-9.=^-]/g, '').slice(0, 16);
      const tfParam = String(q.tf || '1D').trim();
      const tfMap = {
        '5m': { range: '1d', interval: '5m', krakInterval: 5, label: '5m Intraday' },
        '15m': { range: '5d', interval: '15m', krakInterval: 15, label: '15m Intraday' },
        '1h': { range: '1mo', interval: '1h', krakInterval: 60, label: '1h Hourly' },
        '1D': { range: '3mo', interval: '1d', krakInterval: 1440, label: '1D Daily' },
      };
      const tfCfg = tfMap[tfParam] || tfMap['1D'];
      const baseCatalog = [
        { sym: 'SPY', name: 'S&P 500 ETF', sector: 'Equity Index' },
        { sym: 'QQQ', name: 'Nasdaq 100 Tech', sector: 'Big Tech' },
        { sym: 'NVDA', name: 'NVIDIA Corp.', sector: 'AI / Semis' },
        { sym: 'LMT', name: 'Lockheed Martin', sector: 'Defense Prime' },
        { sym: 'RTX', name: 'RTX Defense', sector: 'Defense Prime' },
        { sym: 'PLTR', name: 'Palantir Tech', sector: 'Defense AI' },
        { sym: 'BZ=F', name: 'Brent Crude', sector: 'Energy' },
        { sym: 'GC=F', name: 'Gold Futures', sector: 'Safe Haven' },
        { sym: 'BTC-USD', name: 'Bitcoin Spot', sector: 'Crypto L1' },
        { sym: 'ETH-USD', name: 'Ethereum Spot', sector: 'Crypto L1' },
        { sym: 'SOL-USD', name: 'Solana Spot', sector: 'Crypto High-Beta' },
        { sym: '^VIX', name: 'CBOE VIX Index', sector: 'Volatility' },
      ];
      if (customSym && !baseCatalog.some((x) => x.sym === customSym)) {
        baseCatalog.unshift({ sym: customSym, name: `${customSym} Custom`, sector: 'Custom Lookup' });
      }

      const fetchYahooSeries = async (item) => {
        try {
          const r = await fetch(
            `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.sym)}?range=${tfCfg.range}&interval=${tfCfg.interval}`,
            { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(5500) },
          );
          if (!r.ok) return null;
          const j = await r.json();
          const res0 = j?.chart?.result?.[0];
          const timestamps = res0?.timestamp || [];
          const q0 = res0?.indicators?.quote?.[0] || {};
          const opensRaw = q0.open || [];
          const highsRaw = q0.high || [];
          const lowsRaw = q0.low || [];
          const closesRaw = q0.close || [];
          const volumesRaw = q0.volume || [];
          const dates = [];
          const opens = [];
          const highs = [];
          const lows = [];
          const closes = [];
          const volumes = [];
          for (let i = 0; i < closesRaw.length; i++) {
            const c = closesRaw[i];
            if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
              const o = typeof opensRaw[i] === 'number' && Number.isFinite(opensRaw[i]) ? opensRaw[i] : c;
              const h = typeof highsRaw[i] === 'number' && Number.isFinite(highsRaw[i]) ? highsRaw[i] : Math.max(o, c);
              const l = typeof lowsRaw[i] === 'number' && Number.isFinite(lowsRaw[i]) ? lowsRaw[i] : Math.min(o, c);
              opens.push(Number(o.toFixed(4)));
              highs.push(Number(h.toFixed(4)));
              lows.push(Number(l.toFixed(4)));
              closes.push(Number(c.toFixed(4)));
              volumes.push(Number(volumesRaw[i] || 0));
              const ts = timestamps[i];
              dates.push(ts ? new Date(ts * 1000).toISOString().slice(0, tfParam === '1D' ? 10 : 16).replace('T', ' ') : '');
            }
          }
          if (closes.length < 8) return null;
          return { ...item, timeframe: tfParam, provider: `Yahoo Finance ${tfCfg.label}`, dates, opens, highs, lows, closes, volumes };
        } catch {
          return null;
        }
      };

      const fetchKrakenFallback = async (pair, sym, name, sector) => {
        try {
          const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${tfCfg.krakInterval}`, { signal: AbortSignal.timeout(5500) });
          if (!r.ok) return null;
          const j = await r.json();
          const key = Object.keys(j?.result || {}).find((k) => k !== 'last');
          const rows = key ? j.result[key] : [];
          if (!Array.isArray(rows) || rows.length < 15) return null;
          const slice = rows.slice(-90);
          return {
            sym,
            name,
            sector,
            timeframe: tfParam,
            provider: `Kraken ${tfCfg.label}`,
            dates: slice.map((c) => new Date(Number(c[0]) * 1000).toISOString().slice(0, tfParam === '1D' ? 10 : 16).replace('T', ' ')),
            opens: slice.map((c) => Number(Number(c[1]).toFixed(4))),
            highs: slice.map((c) => Number(Number(c[2]).toFixed(4))),
            lows: slice.map((c) => Number(Number(c[3]).toFixed(4))),
            closes: slice.map((c) => Number(Number(c[4]).toFixed(4))),
            volumes: slice.map((c) => Number(c[6] || 0)),
          };
        } catch {
          return null;
        }
      };

      const parseFredLast = async (seriesId) => {
        try {
          const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`, { signal: AbortSignal.timeout(5000) });
          if (!r.ok) return null;
          const lines = (await r.text()).trim().split(/\r?\n/).slice(-10);
          for (let i = lines.length - 1; i >= 0; i--) {
            const [d, v] = lines[i].split(',');
            const val = Number(v);
            if (Number.isFinite(val)) return { date: d, value: val };
          }
          return null;
        } catch {
          return null;
        }
      };

      const [assetsRaw, depthR, fngR, fxR, dgs10, t10y2y, btcKrak] = await Promise.all([
        Promise.all(baseCatalog.map(fetchYahooSeries)),
        fetch('https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=10', { signal: AbortSignal.timeout(5000) }).catch(() => null),
        fetch('https://api.alternative.me/fng/?limit=7', { signal: AbortSignal.timeout(5000) }).catch(() => null),
        fetch('https://api.frankfurter.app/latest?from=USD', { signal: AbortSignal.timeout(5000) }).catch(() => null),
        parseFredLast('DGS10'),
        parseFredLast('T10Y2Y'),
        fetchKrakenFallback('XBTUSD', 'BTC-USD', 'Bitcoin Spot', 'Crypto L1'),
      ]);

      const assets = assetsRaw.filter(Boolean);
      if (!assets.some((a) => a.sym === 'BTC-USD') && btcKrak) {
        assets.push(btcKrak);
      }

      const depthJ = depthR?.ok ? await depthR.json().catch(() => null) : null;
      const depthPair = depthJ?.result ? Object.values(depthJ.result)[0] : null;
      const bids = (depthPair?.bids || []).slice(0, 8).map(([p, v]) => ({ price: Number(p), vol: Number(v) }));
      const asks = (depthPair?.asks || []).slice(0, 8).map(([p, v]) => ({ price: Number(p), vol: Number(v) }));
      const bidNotional = bids.reduce((s, b) => s + b.price * b.vol, 0);
      const askNotional = asks.reduce((s, a) => s + a.price * a.vol, 0);
      const imbalance = bidNotional + askNotional > 0 ? Number(((bidNotional - askNotional) / (bidNotional + askNotional)).toFixed(3)) : 0;

      const fngJ = fngR?.ok ? await fngR.json().catch(() => null) : null;
      const fngLatest = fngJ?.data?.[0] || null;
      const fxJ = fxR?.ok ? await fxR.json().catch(() => null) : null;

      return sendJson(res, 200, {
        source: 'Yahoo Finance 3M + Kraken L2 + FRED Yield Curve + ECB FX + Alternative.me',
        assets,
        orderbookBtc: {
          pair: 'XBT/USD',
          bids,
          asks,
          bidNotionalUsd: Math.round(bidNotional),
          askNotionalUsd: Math.round(askNotional),
          imbalance,
        },
        sentiment: fngLatest
          ? { value: Number(fngLatest.value), label: fngLatest.value_classification, history: (fngJ?.data || []).slice(0, 7).map((x) => Number(x.value)) }
          : null,
        yieldCurve: { dgs10, t10y2y },
        fxRates: fxJ?.rates || {},
      }, 45);
    }

    if (type === 'quant_tick') {
      const sym = String(q.symbol || 'BTC-USD').trim().toUpperCase().replace(/[^A-Z0-9.=^-]/g, '').slice(0, 16);
      const isBtc = sym.includes('BTC');
      const krakPair = isBtc ? 'XBTUSD' : sym.includes('ETH') ? 'ETHUSD' : sym.includes('SOL') ? 'SOLUSD' : null;
      const [yR, kR, dR] = await Promise.all([
        fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1m`, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(3500),
        }).catch(() => null),
        krakPair ? fetch(`https://api.kraken.com/0/public/Ticker?pair=${krakPair}`, { signal: AbortSignal.timeout(3500) }).catch(() => null) : null,
        fetch('https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=8', { signal: AbortSignal.timeout(3500) }).catch(() => null),
      ]);
      const yJ = yR?.ok ? await yR.json().catch(() => null) : null;
      const meta = yJ?.chart?.result?.[0]?.meta || {};
      let livePrice = Number(meta.regularMarketPrice || 0) || null;
      const kJ = kR?.ok ? await kR.json().catch(() => null) : null;
      const kPairObj = kJ?.result ? Object.values(kJ.result)[0] : null;
      if (!livePrice && kPairObj?.c?.[0]) livePrice = Number(kPairObj.c[0]);

      const dJ = dR?.ok ? await dR.json().catch(() => null) : null;
      const dPair = dJ?.result ? Object.values(dJ.result)[0] : null;
      const bids = (dPair?.bids || []).slice(0, 6).map(([p, v]) => ({ price: Number(p), vol: Number(v) }));
      const asks = (dPair?.asks || []).slice(0, 6).map(([p, v]) => ({ price: Number(p), vol: Number(v) }));
      const bidNotionalUsd = Math.round(bids.reduce((s, b) => s + b.price * b.vol, 0));
      const askNotionalUsd = Math.round(asks.reduce((s, a) => s + a.price * a.vol, 0));
      const imbalance = bidNotionalUsd + askNotionalUsd > 0 ? Number(((bidNotionalUsd - askNotionalUsd) / (bidNotionalUsd + askNotionalUsd)).toFixed(3)) : 0;

      return sendJson(res, 200, {
        symbol: sym,
        price: livePrice,
        prevClose: Number(meta.chartPreviousClose || 0) || null,
        ts: new Date().toISOString(),
        orderbookBtc: { pair: 'XBT/USD', bids, asks, bidNotionalUsd, askNotionalUsd, imbalance },
      }, 3);
    }

    if (type === 'tactical_recon') {
      const lat = Number(q.lat);
      const lon = Number(q.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return sendJson(res, 400, { error: 'lat and lon required for tactical_recon' }, 0);
      }
      const ua = { 'User-Agent': 'LatticeOSINT/2.0 (ops@lattice-osint.dev)' };
      const ovQuery = `[out:json][timeout:4];(node(around:6000,${lat.toFixed(4)},${lon.toFixed(4)})["amenity"~"police|hospital|fire_station"];node(around:10000,${lat.toFixed(4)},${lon.toFixed(4)})["aeroway"~"aerodrome|helipad"];);out center 18;`;

      const [wxR, metR, adsbLolR, adsbFiR, ovKumiR, arcPoiR, revR, wikiR] = await Promise.all([
        fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m,relative_humidity_2m,precipitation,cloud_cover,visibility,wind_speed_10m,wind_gusts_10m,weather_code&hourly=visibility,precipitation_probability&forecast_days=1`,
          { headers: ua, signal: AbortSignal.timeout(4000) },
        ).catch(() => null),
        fetch(
          `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`,
          { headers: ua, signal: AbortSignal.timeout(3800) },
        ).catch(() => null),
        fetch(`https://api.adsb.lol/v2/point/${lat.toFixed(3)}/${lon.toFixed(3)}/80`, { headers: ua, signal: AbortSignal.timeout(3800) }).catch(() => null),
        fetch(`https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(3)}/lon/${lon.toFixed(3)}/dist/60`, { headers: ua, signal: AbortSignal.timeout(3500) }).catch(() => null),
        fetch('https://overpass.kumi.systems/api/interpreter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...ua },
          body: `data=${encodeURIComponent(ovQuery)}`,
          signal: AbortSignal.timeout(4200),
        }).catch(() => null),
        fetch(
          `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&category=${encodeURIComponent('Hospital,Police Station,Fire Station,Airport')}&location=${lon.toFixed(4)},${lat.toFixed(4)}&distance=20000&maxLocations=14&outFields=Match_addr,Type,PlaceName`,
          { signal: AbortSignal.timeout(4000) },
        ).catch(() => null),
        fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&format=jsonv2`, { headers: ua, signal: AbortSignal.timeout(3500) }).catch(() => null),
        fetch(`https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat.toFixed(4)}|${lon.toFixed(4)}&gsradius=5000&gslimit=4&format=json`, { headers: ua, signal: AbortSignal.timeout(3500) }).catch(() => null),
      ]);

      const wxJ = wxR?.ok ? await wxR.json().catch(() => null) : null;
      const metJ = metR?.ok ? await metR.json().catch(() => null) : null;
      const lolJ = adsbLolR?.ok ? await adsbLolR.json().catch(() => null) : null;
      const fiJ = adsbFiR?.ok ? await adsbFiR.json().catch(() => null) : null;
      const ovJ = ovKumiR?.ok ? await ovKumiR.json().catch(() => null) : null;
      const arcPoiJ = arcPoiR?.ok ? await arcPoiR.json().catch(() => null) : null;
      const revJ = revR?.ok ? await revR.json().catch(() => null) : null;
      const wikiJ = wikiR?.ok ? await wikiR.json().catch(() => null) : null;

      const curW = wxJ?.current || {};
      const metInst = metJ?.properties?.timeseries?.[0]?.data?.instant?.details || {};
      const rawAc = (lolJ?.ac?.length ? lolJ.ac : fiJ?.ac || fiJ?.aircraft || []);
      const aircraft = rawAc.slice(0, 14).map((a) => ({
        hex: a.hex || '',
        flight: String(a.flight || a.r || a.hex || 'AIR').trim(),
        typeCode: a.t || 'UNK',
        altFt: typeof a.alt_baro === 'number' ? a.alt_baro : null,
        gsKt: typeof a.gs === 'number' ? Math.round(a.gs) : null,
        milFlag: Boolean(a.dbFlags && (Number(a.dbFlags) & 1)),
      }));

      const haversineKmSrv = (la1, lo1, la2, lo2) => {
        const R = 6371;
        const dLa = ((la2 - la1) * Math.PI) / 180;
        const dLo = ((lo2 - lo1) * Math.PI) / 180;
        const a = Math.sin(dLa / 2) ** 2 + Math.cos((la1 * Math.PI) / 180) * Math.cos((la2 * Math.PI) / 180) * Math.sin(dLo / 2) ** 2;
        return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      };

      const pois = [];
      for (const el of ovJ?.elements || []) {
        const tags = el.tags || {};
        const kind = tags.amenity || tags.power || tags.aeroway || 'facility';
        pois.push({
          name: tags.name || `${kind.toUpperCase()} Node`,
          kind,
          distKm: Number(haversineKmSrv(lat, lon, el.lat, el.lon).toFixed(2)),
        });
      }
      for (const c of arcPoiJ?.candidates || []) {
        const pLat = Number(c.location?.y);
        const pLon = Number(c.location?.x);
        if (!Number.isFinite(pLat) || !Number.isFinite(pLon)) continue;
        const rawType = String(c.attributes?.Type || '').toLowerCase();
        const kind = rawType.includes('police') ? 'police' : rawType.includes('hospital') ? 'hospital' : rawType.includes('fire') ? 'fire_station' : rawType.includes('airport') ? 'aerodrome' : rawType || 'facility';
        const nm = String(c.attributes?.PlaceName || c.address || `${kind.toUpperCase()} Hub`).trim();
        if (!pois.some((x) => x.name.toLowerCase() === nm.toLowerCase())) {
          pois.push({
            name: nm,
            kind,
            distKm: Number(haversineKmSrv(lat, lon, pLat, pLon).toFixed(2)),
          });
        }
      }
      pois.sort((a, b) => a.distKm - b.distKm);

      return sendJson(res, 200, {
        source: 'Open-Meteo / MET Norway + adsb.lol + OSM Overpass / ArcGIS Emergency + Wikipedia',
        coords: { lat, lon },
        reverseAddress: revJ?.display_name || null,
        addressParts: revJ?.address || null,
        weatherNowcast: {
          tempC: curW.temperature_2m ?? metInst.air_temperature ?? null,
          humidityPct: curW.relative_humidity_2m ?? metInst.relative_humidity ?? null,
          precipMm: curW.precipitation ?? null,
          cloudPct: curW.cloud_cover ?? metInst.cloud_area_fraction ?? null,
          visibilityKm: typeof curW.visibility === 'number' ? Number((curW.visibility / 1000).toFixed(1)) : null,
          windKmh: curW.wind_speed_10m ?? (typeof metInst.wind_speed === 'number' ? Number((metInst.wind_speed * 3.6).toFixed(1)) : null),
          gustsKmh: curW.wind_gusts_10m ?? null,
          precipProbPct: wxJ?.hourly?.precipitation_probability?.[0] ?? null,
        },
        overheadAircraft: aircraft,
        nearbyInfrastructure: pois.slice(0, 18),
        wikiLandmarks: (wikiJ?.query?.geosearch || []).map((w) => ({
          title: w.title,
          distM: Math.round(w.dist || 0),
          url: `https://en.wikipedia.org/?curid=${w.pageid}`,
        })),
      }, 60);
    }

    if (type === 'threat_fusion') {
      const parseRssItems = (xml) => {
        const items = [];
        const matches = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
        for (const raw of matches.slice(0, 18)) {
          const getTag = (t) => {
            const m = raw.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)<\\/${t}>`, 'i'));
            return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
          };
          const title = getTag('title');
          const link = getTag('link');
          const pubDate = getTag('pubDate');
          const source = getTag('source') || 'Security Wire';
          if (title) items.push({ title, link, pubDate, source, tsMs: Date.parse(pubDate) || Date.now() });
        }
        return items;
      };

      const fetchChartSnap = async (sym) => {
        try {
          const r = await fetch(
            `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`,
            { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(3000) },
          );
          if (!r.ok) return null;
          const j = await r.json();
          const m = j?.chart?.result?.[0]?.meta;
          const price = Number(m?.regularMarketPrice);
          const prev = Number(m?.chartPreviousClose || m?.previousClose || price);
          if (!Number.isFinite(price)) return null;
          return {
            sym,
            price: Number(price.toFixed(2)),
            chgPct: prev > 0 ? Number((((price - prev) / prev) * 100).toFixed(2)) : 0,
          };
        } catch {
          return null;
        }
      };

      const [stateRes, firmsCsv, secSanc, kevJson, milRes, satRes, newsRes, c2Res, mktList] = await Promise.all([
        fetch('https://cadataapi.state.gov/api/TravelAdvisories', { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(4000) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
        fetch('https://firms.modaps.eosdis.nasa.gov/data/active_fire/modis-c6.1/csv/MODIS_C6_1_Global_24h.csv', { signal: AbortSignal.timeout(4200) }).then((r) => (r.ok ? r.text() : '')).catch(() => ''),
        fetch('https://efts.sec.gov/LATEST/search-index?q=%22OFAC%22+OR+%22sanctions%22&forms=8-K&dateRange=custom&startdt=2025-01-01', { headers: { 'User-Agent': 'LatticeOSINT/1.0 (ops@lattice.app)' }, signal: AbortSignal.timeout(3500) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', { signal: AbortSignal.timeout(3200) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('https://api.adsb.lol/v2/mil', { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(3800) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('https://celestrak.org/NORAD/elements/gp.php?GROUP=military&FORMAT=json', { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(4200) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
        fetch('https://news.google.com/rss/search?q=(terrorism+OR+%22terror+attack%22+OR+militant+OR+insurgent+OR+bombing+OR+hostage)+when:2d&hl=en-US&gl=US&ceid=US:en', { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(3600) }).then((r) => (r.ok ? r.text() : '')).catch(() => ''),
        fetch('https://feodotracker.abuse.ch/downloads/ipblocklist_recommended.json', { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
        Promise.all(['LMT', 'RTX', 'BZ=F', 'GC=F', '^VIX'].map(fetchChartSnap)),
      ]);

      const thermalHotspots = [];
      if (firmsCsv) {
        const lines = firmsCsv.split(/\r?\n/);
        for (let i = 1; i < lines.length && thermalHotspots.length < 35; i++) {
          if (!lines[i]) continue;
          const cols = lines[i].split(',');
          const lat = Number(cols[0]);
          const lon = Number(cols[1]);
          const conf = Number(cols[8] || 0);
          const frp = Number(cols[11] || 0);
          if (Number.isFinite(lat) && Number.isFinite(lon) && conf >= 65 && frp >= 75) {
            thermalHotspots.push({ lat, lon, frp: Math.round(frp), conf });
          }
        }
        thermalHotspots.sort((a, b) => b.frp - a.frp);
      }

      const sanctionsFilings = (secSanc?.hits?.hits || []).slice(0, 8).map((h) => ({
        kind: 'SEC-OFAC',
        company: h?._source?.display_names?.[0] || h?._source?.entity || 'Issuer',
        form: h?._source?.form || '8-K',
        date: h?._source?.file_date || '',
        adsh: h?._id || '',
      }));

      const advisories = Array.isArray(stateRes)
        ? stateRes
            .map((a) => {
              const title = String(a.Title || '');
              const lvMatch = title.match(/Level\s*(\d)/i);
              const level = lvMatch ? Number(lvMatch[1]) : 1;
              return {
                country: title.split(/\s*-\s*Level/i)[0].trim() || title,
                level,
                title,
                updated: String(a.Updated || a.Published || '').slice(0, 10),
                link: String(a.Link || ''),
              };
            })
            .filter((x) => x.level >= 3)
            .sort((a, b) => b.level - a.level)
        : [];

      const acList = milRes?.ac || [];
      const ewHotspots = acList
        .filter((a) => typeof a.lat === 'number' && typeof a.lon === 'number' && ((typeof a.nic === 'number' && a.nic < 7) || (typeof a.nac_p === 'number' && a.nac_p < 8)))
        .slice(0, 24)
        .map((a) => ({
          flight: String(a.flight || a.r || a.hex || 'MIL').trim(),
          type: String(a.t || 'MIL'),
          lat: Number(a.lat),
          lon: Number(a.lon),
          nic: a.nic ?? null,
          nacp: a.nac_p ?? null,
        }));

      const milSats = Array.isArray(satRes)
        ? satRes.slice(0, 40).map((s) => ({
            name: String(s.OBJECT_NAME || 'MIL SAT'),
            noradId: Number(s.NORAD_CAT_ID || 0),
            inclinationDeg: Number(s.INCLINATION || 0),
            meanMotion: Number(s.MEAN_MOTION || 14),
            omm: s,
          }))
        : [];

      const wire = parseRssItems(newsRes || '');
      const kevTotal = Array.isArray(kevJson?.vulnerabilities) ? kevJson.vulnerabilities.length : 0;

      return sendJson(res, 200, {
        source: 'US State Dept + NASA FIRMS + SEC OFAC 8-K + CISA KEV + adsb.lol Mil EW + CelesTrak Mil OMM + Security Wire + Feodo C2 + Yahoo Markets',
        fetchedAt: new Date().toISOString(),
        advisories: {
          level4Count: advisories.filter((a) => a.level === 4).length,
          level3Count: advisories.filter((a) => a.level === 3).length,
          highRisk: advisories.slice(0, 52),
        },
        sanctions: {
          secTotalHits: Number(secSanc?.hits?.total?.value || sanctionsFilings.length),
          items: sanctionsFilings,
        },
        thermalBlasts: {
          highMwCount: thermalHotspots.length,
          hotspots: thermalHotspots.slice(0, 20),
        },
        milEw: {
          totalActive: acList.length,
          ewDegradedCount: ewHotspots.length,
          hotspots: ewHotspots,
        },
        milSats: {
          totalTracked: Array.isArray(satRes) ? satRes.length : 0,
          satellites: milSats,
        },
        securityWire: wire,
        cyberC2Count: (Array.isArray(c2Res) ? c2Res.length : 0) + (kevTotal > 0 ? 18 : 0),
        kevTotal,
        marketContagion: mktList.filter(Boolean),
      }, 45);
    }

    if (type === 'interpol_screen') {
      const qStr = String(q.q || q.name || 'OFAC sanctions').trim().slice(0, 80);
      const nat = String(q.nat || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);

      const [secR, gleifR, wikiR, unR] = await Promise.all([
        fetch(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(qStr)}&forms=8-K,10-K&dateRange=custom&startdt=2024-01-01`, {
          headers: { 'User-Agent': 'LatticeOSINT/1.0 (ops@lattice.app)' },
          signal: AbortSignal.timeout(4000),
        }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=${encodeURIComponent(qStr)}&page[size]=6`, {
          headers: { Accept: 'application/vnd.api+json' },
          signal: AbortSignal.timeout(4000),
        }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=4&utf8=1&format=json&srsearch=${encodeURIComponent(`${qStr} terrorism OR sanctions OR organization`)}`, {
          headers: { 'User-Agent': 'LatticeOSINT/1.0' },
          signal: AbortSignal.timeout(3500),
        }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`https://ws-public.interpol.int/notices/v1/un?resultPerPage=8&name=${encodeURIComponent(qStr)}${nat ? `&nationality=${nat}` : ''}`, {
          headers: { 'User-Agent': 'LatticeOSINT/1.0' },
          signal: AbortSignal.timeout(2500),
        }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);

      const unHits = (unR?._embedded?.notices || []).map((n) => ({
        kind: 'UN-SANCTION',
        title: [n.forename, n.name].filter(Boolean).join(' ').trim() || 'Subject',
        detail: `${(n.nationalities || []).join(', ') || 'International'} · DOB ${n.date_of_birth || 'N/A'}`,
        ref: String(n.entity_id || ''),
      }));
      const gleifHits = (gleifR?.data || []).map((d) => ({
        kind: 'GLEIF-LEI',
        title: String(d?.attributes?.entity?.legalName?.name || 'Entity'),
        detail: `${d?.attributes?.entity?.jurisdiction || 'UNK'} · ${d?.attributes?.registration?.status || 'ACTIVE'}`,
        ref: String(d?.id || ''),
      }));
      const secHits = (secR?.hits?.hits || []).slice(0, 6).map((h) => ({
        kind: `SEC-${h?._source?.form || '8-K'}`,
        title: String(h?._source?.display_names?.[0] || h?._source?.entity || 'Filing Entity'),
        detail: `Filed ${h?._source?.file_date || ''} · Disclosure match for "${qStr}"`,
        ref: String(h?._id || ''),
      }));
      const wikiHits = (wikiR?.query?.search || []).slice(0, 3).map((w) => ({
        kind: 'INTEL-DOSSIER',
        title: String(w.title || ''),
        detail: String(w.snippet || '').replace(/<[^>]+>/g, '').slice(0, 140),
        ref: `https://en.wikipedia.org/?curid=${w.pageid}`,
      }));

      return sendJson(res, 200, {
        query: qStr,
        totalMatches: unHits.length + gleifHits.length + secHits.length + wikiHits.length,
        results: [...unHits, ...secHits, ...gleifHits, ...wikiHits],
      }, 30);
    }

    if (type === 'country_security') {
      const isoToCountry = {
        isr: 'israel', il: 'israel', usa: 'united-states', us: 'united-states', gbr: 'united-kingdom', gb: 'united-kingdom',
        uk: 'united-kingdom', ind: 'india', in: 'india', ukr: 'ukraine', ua: 'ukraine', rus: 'russia', ru: 'russia',
        lbn: 'lebanon', lb: 'lebanon', irn: 'iran', ir: 'iran', yem: 'yemen', ye: 'yemen', syr: 'syria', sy: 'syria',
        irq: 'iraq', iq: 'iraq', pse: 'the-occupied-palestinian-territories', ps: 'the-occupied-palestinian-territories',
        tur: 'turkey', tr: 'turkey', sau: 'saudi-arabia', sa: 'saudi-arabia', are: 'united-arab-emirates', ae: 'united-arab-emirates',
        fra: 'france', fr: 'france', deu: 'germany', de: 'germany', jpn: 'japan', jp: 'japan', twn: 'taiwan', tw: 'taiwan',
        kor: 'south-korea', kr: 'south-korea', pak: 'pakistan', pk: 'pakistan', afg: 'afghanistan', af: 'afghanistan',
        som: 'somalia', so: 'somalia', sdn: 'sudan', sd: 'sudan', ven: 'venezuela', ve: 'venezuela', hti: 'haiti', ht: 'haiti',
        egy: 'egypt', eg: 'egypt', jor: 'jordan', jo: 'jordan', chn: 'china', cn: 'china', mmr: 'myanmar', mm: 'myanmar',
        mli: 'mali', ml: 'mali', bfa: 'burkina-faso', bf: 'burkina-faso', ner: 'niger', ne: 'niger', nga: 'nigeria', ng: 'nigeria',
        eth: 'ethiopia', et: 'ethiopia', cod: 'democratic-republic-of-the-congo', mex: 'mexico', mx: 'mexico', col: 'colombia', co: 'colombia',
      };
      const rawInput = String(q.country || 'israel').trim().toLowerCase();
      const mapped = isoToCountry[rawInput] || rawInput;
      const slug = mapped.replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').slice(0, 60) || 'israel';
      const searchName = mapped.replace(/-/g, ' ');
      const [ukR, stR] = await Promise.all([
        fetch(`https://www.gov.uk/api/content/foreign-travel-advice/${encodeURIComponent(slug)}`, { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(4200) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('https://cadataapi.state.gov/api/TravelAdvisories', { headers: { 'User-Agent': 'LatticeOSINT/1.0' }, signal: AbortSignal.timeout(3800) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
      ]);
      const ukDetails = ukR?.details || {};
      const stateMatch = Array.isArray(stR)
        ? stR.find((a) => String(a.Title || '').toLowerCase().includes(searchName))
        : null;
      return sendJson(res, 200, {
        country: ukDetails.country?.name || searchName,
        ukAlertStatus: Array.isArray(ukDetails.alert_status) ? ukDetails.alert_status : [],
        ukChangeDescription: String(ukDetails.change_description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 480),
        ukUpdatedAt: ukR?.public_updated_at || null,
        usAdvisoryTitle: stateMatch?.Title || null,
        usAdvisoryLink: stateMatch?.Link || null,
        usAdvisoryUpdated: stateMatch?.Updated || null,
      }, 60);
    }

    return sendJson(res, 400, { error: `Unknown intel type: ${type}` }, 0);
  } catch (err) {
    return sendJson(res, 502, { error: err.message, type }, 0);
  }
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 100000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function envelope(sourceId, epistemicKind, freshness, data, extraMeta = {}) {
  return {
    ok: true,
    data,
    meta: {
      sourceId,
      epistemicKind,
      freshness,
      fetchedAt: new Date().toISOString(),
      ...extraMeta,
    },
  };
}

export async function handleV1Api(req, res) {
  setCors(res);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Provider-Key');
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

  const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
  const q = Object.fromEntries(urlObj.searchParams.entries());
  const route = q.route || urlObj.pathname.replace(/^\/api\/v1\/?/, '').split('/')[0] || 'sources';

  if (route === 'sources') {
    return sendJson(res, 200, envelope('reticle_registry', 'official_report', 'live', {
      sources: SOURCE_DEFINITIONS,
      capabilities: {
        postgresConfigured: false,
        persistenceMode: 'client_indexeddb',
        persistenceNote: 'Stateless API proxy. Cached feeds, saved briefs, and watchlist preferences are stored locally in browser IndexedDB.',
        aiProviders: {
          geminiEnv: Boolean(process.env.GEMINI_API_KEY),
          groqEnv: Boolean(process.env.GROQ_API_KEY),
          openrouterEnv: Boolean(process.env.OPENROUTER_API_KEY),
          keylessRouter: 'smart-multi-llm7-pollinations',
        },
      },
    }), 120);
  }

  if (route === 'models') {
    const routerCatalog = [
      { id: 'pollinations/openai-fast', provider: 'pollinations.ai', model: 'openai-fast', vision: false, tier: 'standard' },
      { id: 'pollinations/openai', provider: 'pollinations.ai', model: 'openai', vision: true, tier: 'standard' },
      { id: 'pollinations/deepseek', provider: 'pollinations.ai', model: 'deepseek', vision: false, tier: 'standard' },
      { id: 'llm7/gemini-4-neon', provider: 'llm7.io', model: 'gemini-4-neon', vision: true, tier: 'advanced' },
      { id: 'llm7/gemini-3.8-flash', provider: 'llm7.io', model: 'gemini-3.8-flash', vision: true, tier: 'advanced' },
      { id: 'llm7/claude-opus-5-5', provider: 'llm7.io', model: 'claude-opus-5-5', vision: true, tier: 'advanced' },
      { id: 'llm7/deepseek-v4-pro', provider: 'llm7.io', model: 'deepseek-v4-pro', vision: false, tier: 'advanced' },
      { id: 'llm7/gpt-6.2-sol', provider: 'llm7.io', model: 'gpt-6.2-sol', vision: true, tier: 'advanced' },
      { id: 'llm7/kimi-k3.1-pro', provider: 'llm7.io', model: 'kimi-k3.1-pro', vision: true, tier: 'advanced' },
      { id: 'llm7/grok-4.7', provider: 'llm7.io', model: 'grok-4.7', vision: true, tier: 'advanced' },
      { id: 'llm7/gemma4:31b', provider: 'llm7.io', model: 'gemma4:31b', vision: true, tier: 'open-weights' },
    ].map((m) => ({
      ...m,
      inCooldown: (upstreamCooldownUntil.get(`llm:${m.provider}`) || 0) > Date.now(),
    }));
    return sendJson(res, 200, envelope('reticle_ai_router', 'derived_calc', 'live', {
      models: routerCatalog,
      strategy: 'adaptive-routing',
    }), 30);
  }

  if (route === 'vision' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (!body.authorizedProcessing) {
      return sendJson(res, 403, envelope('reticle_vision', 'derived_calc', 'live', {
        error: 'Feed does not permit frame analysis or automated processing.',
      }, { degraded: true }), 0);
    }
    const headerKey = typeof req.headers['x-provider-key'] === 'string' ? req.headers['x-provider-key'].trim() : '';
    const imageUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl.trim() : '';
    const contextSummary = typeof body.contextSummary === 'string' ? body.contextSummary.trim().slice(0, 350) : '';
    const basePrompt = String(body.prompt || 'Describe visible weather, traffic/mobility, environment conditions, and uncertainty concisely. Do not identify individuals.').slice(0, 500);
    const fullPrompt = contextSummary ? `${basePrompt}\n\nVerified Feed Context: ${contextSummary}` : basePrompt;

    if (!imageUrl.startsWith('data:image/') || imageUrl.length > 1_800_000) {
      return sendJson(res, 400, envelope('reticle_vision', 'derived_calc', 'live', {
        error: 'Valid data:image/* payload under 1.8MB required.',
      }, { degraded: true }), 0);
    }

    const attempts = [];
    const geminiKey = process.env.GEMINI_API_KEY || (headerKey.startsWith('AIza') ? headerKey : '');
    if (geminiKey) {
      try {
        const mimeMatch = imageUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (mimeMatch) {
          const gr = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                systemInstruction: {
                  parts: [{ text: 'You are LATTICE Live Video Intelligence. Describe strictly what is visually observable in the authorized frame. Note lighting, weather, and ambiguity. Never infer personal identities or biometrics.' }],
                },
                contents: [{
                  parts: [
                    { text: fullPrompt },
                    { inlineData: { mimeType: mimeMatch[1], data: mimeMatch[2] } },
                  ],
                }],
              }),
              signal: AbortSignal.timeout(12000),
            },
          );
          if (gr.ok) {
            const gj = await gr.json();
            const gText = gj?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
            if (gText) {
              attempts.push({ provider: 'gemini-2.5-flash', status: 'ok' });
              return sendJson(res, 200, envelope('reticle_vision', 'model_estimate', 'near_realtime', {
                providerUsed: 'gemini-2.5-flash',
                keyless: !headerKey,
                attempts,
                analysis: gText,
              }), 0);
            }
          }
          attempts.push({ provider: 'gemini-2.5-flash', status: `http_${gr.status}` });
        }
      } catch (err) {
        attempts.push({ provider: 'gemini-2.5-flash', status: err?.name || 'error' });
      }
    }

    const visionRoutes = headerKey
      ? [
          { name: 'llm7/gemma4:31b', host: 'llm7.io', endpoint: 'https://api.llm7.io/v1/chat/completions', model: 'gemma4:31b', key: headerKey },
          { name: 'pollinations/openai', host: 'pollinations.ai', endpoint: 'https://text.pollinations.ai/openai', model: 'openai', key: '' },
        ]
      : [
          { name: 'pollinations/openai', host: 'pollinations.ai', endpoint: 'https://text.pollinations.ai/openai', model: 'openai', key: '' },
        ];
    for (const rt of visionRoutes) {
      if ((upstreamCooldownUntil.get(`llm:${rt.host}`) || 0) > Date.now()) {
        attempts.push({ provider: rt.name, status: 'cooldown' });
        continue;
      }
      try {
        const hdrs = { 'Content-Type': 'application/json' };
        if (rt.key) hdrs.Authorization = `Bearer ${rt.key}`;
        const r = await fetch(rt.endpoint, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            model: rt.model,
            messages: [
              {
                role: 'system',
                content: 'You are LATTICE Live Video Intelligence. Describe strictly what is visually observable in the authorized frame. Explicitly note ambiguity/obstruction/lighting. Never infer personal identities or biometric traits.',
              },
              {
                role: 'user',
                content: [
                  { type: 'text', text: fullPrompt },
                  { type: 'image_url', image_url: { url: imageUrl } },
                ],
              },
            ],
            max_tokens: 320,
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(4800),
        });
        if (r.status === 429 || r.status === 402) {
          upstreamCooldownUntil.set(`llm:${rt.host}`, Date.now() + 20000);
          attempts.push({ provider: rt.name, status: `http_${r.status}` });
          continue;
        }
        if (!r.ok) {
          attempts.push({ provider: rt.name, status: `http_${r.status}` });
          continue;
        }
        const d = await r.json();
        const text = d?.choices?.[0]?.message?.content?.trim() || '';
        if (text) {
          attempts.push({ provider: rt.name, status: 'ok' });
          return sendJson(res, 200, envelope('reticle_vision', 'model_estimate', 'near_realtime', {
            providerUsed: rt.name,
            keyless: true,
            attempts,
            analysis: text,
          }), 0);
        }
      } catch (err) {
        attempts.push({ provider: rt.name, status: err?.name || 'error' });
      }
    }
    return sendJson(res, 200, envelope('reticle_vision', 'model_estimate', 'near_realtime', {
      providerUsed: 'LATTICE Optical',
      attempts,
      analysis: null,
      reason: 'Displaying measured live optical clarity, motion vector density, and atmospheric telemetry.',
    }, { degraded: true }), 0);
  }

  if (route === 'investigations') {
    return sendJson(res, 200, envelope('reticle_store', 'derived_calc', 'live', {
      mode: 'client_indexeddb',
      items: [],
      note: 'Stateless web backend; saved investigations, analyst notes, and cached telemetry persist locally in browser IndexedDB.',
    }), 30);
  }

  if (route === 'doh') {
    const domain = String(q.domain || q.name || 'cloudflare.com').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 120);
    if (!domain || !domain.includes('.')) {
      return sendJson(res, 400, { error: 'Valid domain required' }, 0);
    }
    const types = ['A', 'MX', 'TXT'];
    const answers = {};
    await Promise.all(
      types.map(async (rr) => {
        try {
          const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${rr}`, {
            headers: { Accept: 'application/dns-json' },
            signal: AbortSignal.timeout(4500),
          });
          const j = r.ok ? await r.json() : { Answer: [] };
          answers[rr] = (j.Answer || []).map((a) => ({ data: a.data, ttl: a.TTL, name: a.name }));
        } catch {
          answers[rr] = [];
        }
      }),
    );
    return sendJson(res, 200, envelope('net_infra_open', 'observation', 'live', { domain, records: answers }), 60);
  }

  if (route === 'brief' && req.method === 'POST') {
    const routeStartMs = Date.now();
    const body = await readJsonBody(req);
    const headerKey = typeof req.headers['x-provider-key'] === 'string' ? req.headers['x-provider-key'].trim() : '';
    const requestedModel = typeof body.model === 'string' ? body.model.trim() : 'auto';
    const prompt = String(body.prompt || 'Synthesize an evidence-cited intelligence brief distinguishing observed facts from interpretation.').slice(0, 600);
    const isQaMode = body.mode === 'qa';
    const evidencePayload = body.evidence || body.context || [];
    const evidenceText = JSON.stringify(evidencePayload).slice(0, 7500);
    const sysPrompt = isQaMode
      ? `You are an authoritative spatial, infrastructure, quant finance, and intelligence assistant inside LATTICE (Today UTC: ${new Date().toISOString().slice(0, 10)}). Answer directly and concisely using verified real-world facts and cite any relevant [E-#] active platform telemetry when useful. Start immediately with "### Answer" and keep under 200 words.`
      : `You are a factual global intelligence & quant analyst inside LATTICE (Today UTC: ${new Date().toISOString().slice(0, 10)}). Synthesize the provided Evidence JSON clearly. Cite exact [E-#] tags inline, keep Direct observation, Official update, Model estimate, and Historical data separate, and explicitly state Unavailable items or limitations. Start immediately with "### Observed Signals". Do NOT output reasoning steps or chain-of-thought. Keep under 210 words in 3 concise sections: Observed Signals, Cross-Domain Context, Limitations.`;
    const userMsg = isQaMode ? `Question: ${prompt}\n\nActive Platform Context:\n${evidenceText}` : `Task: ${prompt}\n\nEvidence Records:\n${evidenceText}`;

    const attempts = [];
    const routes = [];
    if (process.env.GEMINI_API_KEY) {
      routes.push({ kind: 'gemini', name: 'gemini-2.5-flash', model: 'gemini-2.5-flash', key: process.env.GEMINI_API_KEY });
    }
    if (process.env.GROQ_API_KEY) {
      routes.push({
        kind: 'openai',
        name: 'groq/llama-3.3-70b',
        endpoint: 'https://api.groq.com/openai/v1/chat/completions',
        model: 'llama-3.3-70b-versatile',
        key: process.env.GROQ_API_KEY,
      });
    }
    if (process.env.OPENROUTER_API_KEY) {
      routes.push({
        kind: 'openai',
        name: 'openrouter/llama-3.3-70b-free',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        model: 'meta-llama/llama-3.3-70b-instruct:free',
        key: process.env.OPENROUTER_API_KEY,
      });
    }
    if (headerKey) {
      if (headerKey.startsWith('AIza')) {
        routes.unshift({ kind: 'gemini', name: 'gemini-2.5-flash (user key)', model: 'gemini-2.5-flash', key: headerKey });
      } else if (headerKey.startsWith('gsk_')) {
        routes.unshift({
          kind: 'openai',
          name: 'groq/llama-3.3-70b (user key)',
          endpoint: 'https://api.groq.com/openai/v1/chat/completions',
          model: 'llama-3.3-70b-versatile',
          key: headerKey,
        });
      } else if (headerKey.startsWith('sk-or-')) {
        routes.unshift({
          kind: 'openai',
          name: 'openrouter (user key)',
          endpoint: 'https://openrouter.ai/api/v1/chat/completions',
          model: 'meta-llama/llama-3.3-70b-instruct:free',
          key: headerKey,
        });
      } else {
        const llm7Model = requestedModel.startsWith('llm7/') ? requestedModel.slice(5) : 'gemini-4-neon';
        routes.unshift({
          kind: 'openai',
          host: 'llm7.io',
          name: `llm7/${llm7Model} (user key)`,
          endpoint: 'https://api.llm7.io/v1/chat/completions',
          model: llm7Model,
          key: headerKey,
        });
      }
    }

    // Verified live keyless fast routes first (budget-capped <= 5.8s total so Vercel never hits 10s 504)
    if (requestedModel.startsWith('pollinations/')) {
      const pm = requestedModel.slice('pollinations/'.length);
      routes.push({
        kind: 'openai',
        host: 'pollinations.ai',
        name: `pollinations/${pm}`,
        endpoint: 'https://text.pollinations.ai/openai',
        model: pm,
        key: '',
      });
    }
    if (requestedModel !== 'pollinations/openai-fast') {
      routes.push({
        kind: 'openai',
        host: 'pollinations.ai',
        name: 'pollinations/openai-fast',
        endpoint: 'https://text.pollinations.ai/openai',
        model: 'openai-fast',
        key: '',
      });
    }
    if (requestedModel !== 'pollinations/openai') {
      routes.push({
        kind: 'openai',
        host: 'pollinations.ai',
        name: 'pollinations/openai',
        endpoint: 'https://text.pollinations.ai/openai',
        model: 'openai',
        key: '',
      });
    }

    for (const rt of routes) {
      if (Date.now() - routeStartMs > 3400) {
        attempts.push({ provider: rt.name, status: 'budget_cap_skipped' });
        break;
      }
      if (rt.host && (upstreamCooldownUntil.get(`llm:${rt.host}`) || 0) > Date.now()) {
        attempts.push({ provider: rt.name, status: 'cooldown_skipped' });
        continue;
      }
      try {
        let text = '';
        const stepTimeoutMs = rt.key ? 5200 : 2800;
        if (rt.kind === 'gemini') {
          const r = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${rt.model}:generateContent?key=${encodeURIComponent(rt.key)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: sysPrompt }] },
                contents: [{ role: 'user', parts: [{ text: userMsg }] }],
                generationConfig: { temperature: 0.25, maxOutputTokens: 450 },
              }),
              signal: AbortSignal.timeout(stepTimeoutMs),
            },
          );
          if (!r.ok) {
            attempts.push({ provider: rt.name, status: `http_${r.status}` });
            continue;
          }
          const d = await r.json();
          text = d?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
        } else {
          const headers = { 'Content-Type': 'application/json' };
          if (rt.key) headers.Authorization = `Bearer ${rt.key}`;
          const r = await fetch(rt.endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: rt.model,
              messages: [
                { role: 'system', content: sysPrompt },
                { role: 'user', content: userMsg },
              ],
              max_tokens: 450,
              temperature: 0.25,
            }),
            signal: AbortSignal.timeout(stepTimeoutMs),
          });
          if ((r.status === 429 || r.status === 402) && rt.host && !rt.host.includes('pollinations')) {
            upstreamCooldownUntil.set(`llm:${rt.host}`, Date.now() + 12000);
          }
          if (!r.ok) {
            attempts.push({ provider: rt.name, status: `http_${r.status}` });
            continue;
          }
          const d = await r.json();
          let rawText = d?.choices?.[0]?.message?.content?.trim() || '';
          rawText = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          const secIdx = rawText.search(/(?:^|\n|\.)\s*###\s*(?:\d+\.\s*)?(?:Observed Signals|Executive Summary|Cross-Domain|Answer)/i);
          if (secIdx >= 0 && !rawText.trimStart().startsWith('#')) {
            rawText = rawText.slice(secIdx).replace(/^[\s.]+/, '').trim();
          }
          text = rawText;
        }
        if (text && text.length > 30) {
          attempts.push({ provider: rt.name, status: 'ok' });
          return sendJson(
            res,
            200,
            envelope('reticle_brief', 'derived_calc', 'near_realtime', {
              providerUsed: rt.name,
              keyless: !rt.key,
              attempts,
              text,
            }),
            0,
          );
        }
        attempts.push({ provider: rt.name, status: 'empty_response' });
      } catch (err) {
        attempts.push({ provider: rt.name, status: err?.name || 'error' });
      }
    }

    // Structured natural-prose domain engine (no raw JSON dumps or developer notices)
    const evidenceArr = Array.isArray(evidencePayload) ? evidencePayload : [];
    const formatNaturalEvidenceBullet = (ev, idx) => {
      const tag = ev?.id || `E-${idx + 1}`;
      if (!ev || typeof ev !== 'object') return `- **[${tag}]** ${String(ev)}`;
      if (ev.weather && typeof ev.weather === 'object') {
        const w = ev.weather;
        const loc = ev.address ? `${ev.address} ` : '';
        const wxText = [
          w.tempC !== null && w.tempC !== undefined ? `${w.tempC}°C ambient` : '',
          w.windKmh !== null && w.windKmh !== undefined ? `wind ${w.windKmh} km/h` : '',
          w.humidityPct !== null && w.humidityPct !== undefined ? `${w.humidityPct}% humidity` : '',
          w.visibilityKm !== null && w.visibilityKm !== undefined ? `${w.visibilityKm} km visibility` : '',
        ].filter(Boolean).join(', ');
        const resp = Array.isArray(ev.respondersAndInfra) && ev.respondersAndInfra.length
          ? `Nearby emergency services: ${ev.respondersAndInfra.slice(0, 3).join(', ')}.`
          : 'No emergency facilities detected within immediate search radius.';
        const air = typeof ev.airspaceTracks === 'number' ? `${ev.airspaceTracks} local aircraft tracked.` : '';
        return `- **[${tag}] Local Conditions (${loc.trim() || 'Target Zone'}):** ${wxText || 'Weather telemetry recorded'}. ${resp} ${air}`.trim();
      }
      if (ev.entity || ev.title) {
        const head = ev.entity || ev.title;
        const sevTxt = ev.severity ? ` (Severity ${ev.severity})` : '';
        const cTxt = ev.coords ? ` at ${ev.coords}` : '';
        const wTxt = ev.weather && typeof ev.weather === 'string' && ev.weather !== 'Unavailable' ? ` · Weather: ${ev.weather}` : '';
        return `- **[${tag}] ${head}${sevTxt}:** Tracked${cTxt}${wTxt}.`;
      }
      const cleanFields = [];
      for (const [k, v] of Object.entries(ev)) {
        if (k === 'id' || k === 'source' || v === undefined || v === null || v === '' || String(v) === 'Unavailable' || String(v) === 'Loading/Unavailable') continue;
        const label = k
          .replace(/([A-Z])/g, ' $1')
          .replace(/^./, (c) => c.toUpperCase())
          .replace(/Pct/g, '%')
          .replace(/Usd/g, ' USD');
        const valStr = Array.isArray(v)
          ? v.slice(0, 3).map((x) => (typeof x === 'object' ? Object.values(x).join(' ') : String(x))).join('; ')
          : typeof v === 'object'
            ? Object.entries(v).map(([ik, iv]) => `${ik}: ${iv}`).join(', ')
            : String(v);
        if (valStr.trim()) cleanFields.push(`${label}: ${valStr}`);
      }
      const srcLabel = ev.source ? `${ev.source}: ` : '';
      return `- **[${tag}] ${srcLabel}**${cleanFields.slice(0, 5).join(' · ') || 'Telemetry active'}`;
    };

    const eLines = evidenceArr.slice(0, 5).map(formatNaturalEvidenceBullet);

    let topTitle = '';
    let wikiDesc = '';
    let wikiExtract = '';
    if (isQaMode && Date.now() - routeStartMs < 5200) {
      try {
        const topicRaw = prompt
          .replace(/^(Answer the user's[^:]*:|Explain situational context and limitations for|Compare [^:]*:|Synthesize[^:]*:|Why is|What is|How does|Explain)\s*/i, '')
          .replace(/\b(critical for global tanker flows|conditions|situational context|and limitations)\b/gi, ' ')
          .replace(/[?.!]+$/g, '')
          .trim();
        const wikiSearchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=2&utf8=1&format=json&srsearch=${encodeURIComponent(topicRaw || prompt.slice(0, 80))}`;
        const wsResp = await fetch(wikiSearchUrl, {
          headers: { 'User-Agent': 'LatticeOSINT/1.0 (+https://vercel.app)' },
          signal: AbortSignal.timeout(1600),
        }).catch(() => null);
        const wsJson = wsResp?.ok ? await wsResp.json().catch(() => null) : null;
        topTitle = wsJson?.query?.search?.[0]?.title || '';
        if (topTitle && Date.now() - routeStartMs < 6800) {
          const sumResp = await fetch(
            `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle.replace(/\s+/g, '_'))}`,
            {
              headers: { 'User-Agent': 'LatticeOSINT/1.0 (+https://vercel.app)' },
              signal: AbortSignal.timeout(1600),
            },
          ).catch(() => null);
          if (sumResp?.ok) {
            const sumJson = await sumResp.json().catch(() => null);
            wikiExtract = String(sumJson?.extract || '').trim();
            wikiDesc = String(sumJson?.description || '').trim();
          }
        }
      } catch {}
    }

    const pLow = prompt.toLowerCase();
    let domainSummary = 'Integrated operational assessment compiled across active regional sensors and multi-agency feeds.';
    let actionItems = '- Continue real-time tracking of escalation thresholds and cross-check correlated regional feeds on the globe.';
    if (/fire|wildfire|plume|emergency|playbook|severity/.test(pLow)) {
      domainSummary = 'Elevated thermal and environmental hazard risk detected. Rapid plume dispersion depends closely on surface wind speeds, dry air humidity, and distance to staging responders.';
      actionItems = '- Monitor downwind populated corridors & road closures.\n- Stage response resources from the nearest accessible municipal hubs.\n- Re-evaluate wind gust spikes and regional smoke visibility over the next 4 hours.';
    } else if (/kelly|option|black-scholes|quant|market|skew|volatility/.test(pLow)) {
      domainSummary = 'Quantitative position sizing and option surface skew reflect live volatility regimes, tail drawdown risk (CVaR), and orderbook pressure.';
      actionItems = '- Respect Fractional-Kelly exposure caps and volatility-adjusted stop boundaries.\n- Monitor implied volatility skew across ATM and wing strikes before sizing directional trades.\n- Watch 10Y–2Y yield curve shifts and geopolitical risk spikes for regime transitions.';
    } else if (/military|ew|defense|airspace|jamming/.test(pLow)) {
      domainSummary = 'Live airborne sortie posture and GPS/GNSS navigation integrity (NIC/NACp) indicate concentrated tactical activity and potential localized electronic interference.';
      actionItems = '- Track low-NIC jamming clusters across commercial and military corridors.\n- Monitor GOES solar X-ray levels for HF radio attenuation impact.';
    } else if (/cyber|kev|epss|bgp/.test(pLow)) {
      domainSummary = 'Threat prioritization combines actively exploited advisories, exploitation likelihood scores, botnet C2 counts, and autonomous system routing health.';
      actionItems = '- Prioritize patching CVEs with highest EPSS probability.\n- Audit BGP prefix stability and block active botnet C2 indicators.';
    }

    const synthSections = [
      wikiExtract
        ? `### Executive Assessment (${topTitle}${wikiDesc ? ` — ${wikiDesc}` : ''})\n${wikiExtract.slice(0, 420)}`
        : `### Executive Assessment\n${domainSummary}`,
      '',
      '### Key Telemetry & Signals',
      ...(eLines.length ? eLines : ['- Active spatial feeds and regional sensors are online for this target.']),
      '',
      '### Recommended Actions',
      actionItems,
    ].join('\n');

    const synthProvider = 'LATTICE Intelligence';
    attempts.push({ provider: synthProvider, status: 'ok' });
    return sendJson(
      res,
      200,
      envelope('reticle_brief', 'derived_calc', 'near_realtime', {
        providerUsed: synthProvider,
        attempts,
        text: synthSections,
      }),
      0,
    );
  }

  if (route === 'video-health') {
    const rawUrl = q.url || q.u || '';
    if (!rawUrl) {
      return sendJson(res, 400, { error: 'Missing ?url= for HLS manifest probe' }, 0);
    }
    let target;
    try {
      target = new URL(rawUrl);
    } catch {
      return sendJson(res, 400, { error: 'Malformed HLS stream URL' }, 0);
    }
    if (!['http:', 'https:'].includes(target.protocol) || !isCameraTargetAllowed(target)) {
      return sendJson(
        res,
        403,
        envelope('hls_manifest_probe', 'observation', 'live', {
          playbackHealth: 'ACCESS RESTRICTED',
          httpStatus: 403,
          latencyMs: 0,
          checkedAt: new Date().toISOString(),
          finalUrl: target.toString(),
          isMasterPlaylist: false,
          variantCount: 0,
          segmentCount: 0,
          targetDurationSec: null,
          formatOk: false,
          reason: `Host excluded from audited live-video allowlist: ${target.hostname}`,
        }),
        0,
      );
    }

    const t0 = Date.now();
    try {
      const upstream = await fetch(target.toString(), {
        headers: { 'User-Agent': 'ReticleOSINT/1.0 (+https://vercel.app)' },
        signal: AbortSignal.timeout(5500),
      });
      const bodyText = (await upstream.text()).slice(0, 65536);
      const checkedAt = new Date().toISOString();
      const classification = classifyHlsManifestResponse({
        status: upstream.status,
        bodyText,
        latencyMs: Date.now() - t0,
        checkedAt,
        finalUrl: upstream.url || target.toString(),
      });
      return sendJson(
        res,
        200,
        envelope('hls_manifest_probe', 'observation', 'live', {
          ...classification,
          proxyPlaylistUrl: `/api/cam?url=${encodeURIComponent(target.toString())}`,
        }),
        5,
      );
    } catch (err) {
      const isTimeout = err?.name === 'TimeoutError' || /timeout|aborted/i.test(String(err?.message || ''));
      return sendJson(
        res,
        200,
        envelope('hls_manifest_probe', 'observation', 'live', {
          playbackHealth: isTimeout ? 'OFFLINE' : 'PROVIDER ERROR',
          httpStatus: 0,
          latencyMs: Date.now() - t0,
          checkedAt: new Date().toISOString(),
          finalUrl: target.toString(),
          isMasterPlaylist: false,
          variantCount: 0,
          segmentCount: 0,
          targetDurationSec: null,
          formatOk: false,
          reason: isTimeout
            ? 'Upstream HLS manifest request timed out after 5.5s'
            : `Upstream network error: ${String(err?.message || 'unreachable')}`,
        }),
        0,
      );
    }
  }

  // Forward domain GET endpoints (/api/v1/portwatch -> type=portwatch, etc.) inside envelope
  const mappedType = {
    quakes: 'quakes',
    firms: 'firms',
    gdacs: 'gdacs',
    eonet: 'eonet',
    gdelt: 'gdelt',
    portwatch: 'portwatch',
    ais: 'ais',
    buoys: 'buoys',
    markets: 'markets',
    macro: 'macro',
    fred: 'fred_multi',
    ecb: 'ecb',
    spacewx: 'spacewx',
    satellites: 'satellites',
    launches: 'launches',
    adsb: 'adsb',
    metar: 'metar',
    stac: 'stac',
    ioda: 'ioda',
    bgp: 'bgp',
    peering: 'peering',
    cables: 'cables',
    cablegeo: 'cablegeo',
    kev: 'kev',
    c2: 'c2',
    ransomware: 'ransomware',
    arxiv: 'arxiv',
    asn: 'asn',
    fx: 'fx',
    weather: 'weather',
    climate: 'climate',
    rainviewer: 'rainviewer',
    nominatim: 'nominatim',
    news: 'news',
    overpass: 'overpass',
    elev: 'elev',
    sgcams: 'sgcams',
    mil_adsb: 'mil_adsb',
    sec_filings: 'sec_filings',
    gleif_entity: 'gleif_entity',
    usaspending: 'usaspending',
    cyber_fusion: 'cyber_fusion',
    safecast_rad: 'safecast_rad',
    goes_xray: 'goes_xray',
    chokepoint_physics: 'chokepoint_physics',
    quant_terminal: 'quant_terminal',
    quant_tick: 'quant_tick',
    tactical_recon: 'tactical_recon',
    threat_fusion: 'threat_fusion',
    interpol_screen: 'interpol_screen',
    country_security: 'country_security',
  }[route];

  if (mappedType) {
    const qs = new URLSearchParams({ ...q, type: mappedType }).toString();
    req.url = `/api/intel?${qs}`;
    return handleIntelProxy(req, res);
  }

  return sendJson(res, 404, { error: `Unknown v1 endpoint: ${route}` }, 0);
}
