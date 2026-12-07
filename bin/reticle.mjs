#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { handleCamProxy, handleIntelProxy, handleV1Api } from '../api/_handlers.mjs';
import { computeSolarPosition } from '../src/core/solar.ts';
import { findOverpasses } from '../src/core/orbital.ts';
import { normalizeAircraftTrack, detectGnssIntegrityZones } from '../src/core/mobility.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      flags[k] = v !== undefined ? v : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
    } else {
      pos.push(a);
    }
  }
  return { cmd: pos[0] || 'help', flags };
}

function help() {
  console.log(`reticle - Open Global Intelligence & Spatial Operations CLI

Usage:
  reticle ui [--port 4330]
  reticle stats
  reticle solar --lat 51.5074 --lon -0.1278 [--utc 2026-12-06T12:00:00Z]
  reticle overpass --lat 51.5074 --lon -0.1278 [--group stations]
  reticle adsb --lat 51.5074 --lon -0.1278 [--dist 120]
`);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'help' || flags.help) { help(); return; }

  if (cmd === 'stats') {
    const idx = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/cameras_index.json'), 'utf8'));
    console.log(JSON.stringify({ generatedAt: idx.generatedAt, optionalFeeds: idx.totalCameras, regions: Object.keys(idx.countryCounts).length }, null, 2));
    return;
  }

  if (cmd === 'solar') {
    const lat = Number(flags.lat ?? 51.5074);
    const lon = Number(flags.lon ?? -0.1278);
    const d = flags.utc ? new Date(flags.utc) : new Date();
    console.log(JSON.stringify({ utc: d.toISOString(), lat, lon, solar: computeSolarPosition(d, lat, lon) }, null, 2));
    return;
  }

  if (cmd === 'overpass') {
    const lat = Number(flags.lat ?? 51.5074);
    const lon = Number(flags.lon ?? -0.1278);
    const group = flags.group || 'stations';
    const r = await fetch(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=json`);
    const list = await r.json();
    const hits = findOverpasses(list, lat, lon, 1600, 10);
    console.log(JSON.stringify({ target: [lat, lon], group, overpasses: hits }, null, 2));
    return;
  }

  if (cmd === 'adsb') {
    const lat = Number(flags.lat ?? 51.5074);
    const lon = Number(flags.lon ?? -0.1278);
    const dist = Number(flags.dist ?? 120);
    const r = await fetch(`https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${dist}`);
    const j = await r.json();
    const ac = (j.aircraft || []).map(normalizeAircraftTrack);
    console.log(JSON.stringify({ total: ac.length, gpsDegraded: ac.filter((a) => a.gpsDegraded).length, gnssZones: detectGnssIntegrityZones(ac), sample: ac.slice(0, 8) }, null, 2));
    return;
  }

  if (cmd === 'ui') {
    const port = Number(flags.port || 4330);
    const serveRoot = fs.existsSync(path.join(DIST_DIR, 'index.html')) ? DIST_DIR : ROOT_DIR;
    const MIME = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
    };
    const server = http.createServer(async (req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      if (urlObj.pathname === '/api/cam') return handleCamProxy(req, res);
      if (urlObj.pathname === '/api/intel') return handleIntelProxy(req, res);
      if (urlObj.pathname.startsWith('/api/v1')) return handleV1Api(req, res);

      const rel = urlObj.pathname === '/' ? 'index.html' : urlObj.pathname.replace(/^\/+/, '');
      let abs = path.resolve(serveRoot, rel);
      if (!fs.existsSync(abs) && rel.startsWith('data/')) abs = path.resolve(PUBLIC_DIR, rel);
      if ((!abs.startsWith(serveRoot) && !abs.startsWith(PUBLIC_DIR)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404); res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream' });
      fs.createReadStream(abs).pipe(res);
    });
    server.listen(port, '127.0.0.1', () => console.log(`RETICLE listening on http://127.0.0.1:${port} (root: ${serveRoot})`));
    return;
  }

  help();
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exitCode = 1;
});
