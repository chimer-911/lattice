export const EARTH_RADIUS_KM = 6378.137;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface DecodedCountry {
  numId: string;
  name: string;
  polygons: number[][][][];
  bbox: [number, number, number, number];
  centroid: [number, number];
}

interface TopoJsonLike {
  transform?: { scale?: [number, number]; translate?: [number, number] };
  arcs: number[][][];
  objects: {
    countries: {
      geometries?: Array<{
        id?: string | number;
        type: 'Polygon' | 'MultiPolygon';
        properties?: { name?: string };
        arcs: number[][] | number[][][];
      }>;
    };
  };
}

export function decodeWorldTopology(topo: TopoJsonLike): DecodedCountry[] {
  const { scale = [1, 1], translate = [0, 0] } = topo.transform || {};
  const decodedArcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });

  function stitchRing(indices: number[]): number[][] {
    const coords: number[][] = [];
    for (const rawIdx of indices) {
      const arc = rawIdx < 0 ? decodedArcs[~rawIdx].slice().reverse() : decodedArcs[rawIdx];
      for (let i = 0; i < arc.length; i++) {
        if (i === 0 && coords.length > 0) continue;
        coords.push(arc[i]);
      }
    }
    return coords;
  }

  const countries: DecodedCountry[] = [];
  for (const geom of topo.objects.countries.geometries || []) {
    const polys: number[][][][] = [];
    if (geom.type === 'Polygon') {
      polys.push((geom.arcs as number[][]).map(stitchRing));
    } else if (geom.type === 'MultiPolygon') {
      for (const polyArcs of geom.arcs as number[][][]) {
        polys.push(polyArcs.map(stitchRing));
      }
    }

    let minLon = 180;
    let maxLon = -180;
    let minLat = 90;
    let maxLat = -90;
    let mainLon = 0;
    let mainLat = 0;
    let largest = 0;

    for (const poly of polys) {
      const ring = poly[0] || [];
      let sLon = 0;
      let sLat = 0;
      for (const [lon, lat] of ring) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        sLon += lon;
        sLat += lat;
      }
      if (ring.length > largest && ring.length > 0) {
        largest = ring.length;
        mainLon = sLon / ring.length;
        mainLat = sLat / ring.length;
      }
    }

    countries.push({
      numId: String(geom.id || '').padStart(3, '0'),
      name: geom.properties?.name || '',
      polygons: polys,
      bbox: [minLon, minLat, maxLon, maxLat],
      centroid: [mainLon, mainLat],
    });
  }
  return countries;
}

export function computeGreatCircleArc(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
  segments = 32,
): { distanceKm: number; bearingDeg: number; arcCoords: [number, number][] } {
  const distKm = Math.max(0.01, haversineKm(lat1Deg, lon1Deg, lat2Deg, lon2Deg));
  const phi1 = lat1Deg * DEG2RAD;
  const phi2 = lat2Deg * DEG2RAD;
  const dLam = (lon2Deg - lon1Deg) * DEG2RAD;
  const bearingDeg =
    ((Math.atan2(
      Math.sin(dLam) * Math.cos(phi2),
      Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam),
    ) *
      RAD2DEG) +
      360) %
    360;

  const angDist = distKm / EARTH_RADIUS_KM;
  const sinTotal = Math.sin(angDist) || 1e-9;
  const arcCoords: [number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const a = Math.sin((1 - f) * angDist) / sinTotal;
    const b = Math.sin(f * angDist) / sinTotal;
    const x = a * Math.cos(phi1) * Math.cos(lon1Deg * DEG2RAD) + b * Math.cos(phi2) * Math.cos(lon2Deg * DEG2RAD);
    const y = a * Math.cos(phi1) * Math.sin(lon1Deg * DEG2RAD) + b * Math.cos(phi2) * Math.sin(lon2Deg * DEG2RAD);
    const z = a * Math.sin(phi1) + b * Math.sin(phi2);
    arcCoords.push([
      Number((Math.atan2(y, x) * RAD2DEG).toFixed(4)),
      Number((Math.atan2(z, Math.hypot(x, y)) * RAD2DEG).toFixed(4)),
    ]);
  }
  return {
    distanceKm: Number(distKm.toFixed(2)),
    bearingDeg: Number(bearingDeg.toFixed(2)),
    arcCoords,
  };
}
