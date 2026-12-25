/** Reads a zipped shapefile or a GeoJSON file into areas the app can average over. Nothing leaves the browser. */
import type { Country } from './countries';

const EARTH_RADIUS_KM = 6371;
const MAX_AREAS = 500;
const MAX_BYTES = 30e6;

type Ring = number[][];
interface Feature {
  geometry: { type: string; coordinates: unknown } | null;
  properties: Record<string, unknown> | null;
}

/** Area on a sphere, exact for edges that are straight in longitude and sin(latitude). */
export function ringAreaKm2(ring: Ring): number {
  const rad = Math.PI / 180;
  let total = 0;
  for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1];
    const [x2, y2] = ring[i];
    total += ((x2 - x1) * rad * (Math.sin(y1 * rad) + Math.sin(y2 * rad))) / 2;
  }
  return Math.abs(total) * EARTH_RADIUS_KM ** 2;
}

const polygonArea = (polygon: Ring[]) => ringAreaKm2(polygon[0]) - polygon.slice(1).reduce((sum, hole) => sum + ringAreaKm2(hole), 0);

/** The attribute that best names the features: distinct text in most of them, preferring one called "name". */
function nameField(features: Feature[]): string | null {
  const fields = Object.keys(features[0]?.properties ?? {});
  const filled = fields.filter((f) => features.every((x) => ['string', 'number'].includes(typeof x.properties?.[f]) && String(x.properties![f]).trim()));
  const distinct = (f: string) => new Set(features.map((x) => String(x.properties![f]))).size;
  const score = (f: string) => distinct(f) / features.length + (/name|label|title/i.test(f) ? 1 : 0) + (typeof features[0].properties![f] === 'string' ? 0.5 : 0);
  return filled.sort((a, b) => score(b) - score(a))[0] ?? null;
}

export function areasFromGeoJson(json: unknown, fileName: string): Country[] {
  const collections = (Array.isArray(json) ? json : [json]) as { type?: string; features?: Feature[]; geometry?: Feature['geometry']; properties?: Feature['properties'] }[];
  const features = collections
    .flatMap((c) => (c.type === 'FeatureCollection' ? c.features ?? [] : c.type === 'Feature' ? [c as Feature] : [{ geometry: c as unknown as Feature['geometry'], properties: null }]))
    .filter((f) => f.geometry && (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon'));
  if (features.length === 0) throw new Error('No polygons found. Points and lines cannot be averaged over; use an area boundary.');
  if (features.length > MAX_AREAS) throw new Error(`This file has ${features.length} areas; the limit is ${MAX_AREAS}. Save only the ones you need.`);
  const field = nameField(features);
  const stem = fileName.replace(/\.[^.]+$/, '');
  return features.map((f, index) => {
    const raw = (f.geometry!.type === 'Polygon' ? [f.geometry!.coordinates] : f.geometry!.coordinates) as Ring[][];
    const polygons = raw
      .map((polygon) =>
        polygon
          .map((ring) => ring.map(([x, y]) => [x, y]))
          .map((ring) => (ring.length && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) ? [...ring, ring[0]] : ring))
          .filter((ring) => ring.length >= 4)
      )
      .filter((polygon) => polygon.length > 0)
      .sort((a, b) => polygonArea(b) - polygonArea(a));
    if (polygons.length === 0) throw new Error(`Area ${index + 1} has no usable outline.`);
    for (const [x, y] of polygons.flat(2)) {
      if (!(Math.abs(x) <= 180 && Math.abs(y) <= 90)) {
        throw new Error('The coordinates are not in degrees. Include the .prj file in the zip, or save the file in WGS 84 (EPSG:4326).');
      }
    }
    const lons = polygons[0][0].map((p) => p[0]);
    const lats = polygons[0][0].map((p) => p[1]);
    const middle = (v: number[]) => (v.reduce((a, b) => Math.min(a, b)) + v.reduce((a, b) => Math.max(a, b))) / 2;
    const own = field ? String(f.properties![field]).trim() : '';
    return {
      id: `upload.${stem}.${index + 1}`,
      name: own || (features.length > 1 ? `${stem} ${index + 1}` : stem),
      label: [middle(lats), middle(lons)],
      areaKm2: polygons.reduce((sum, p) => sum + polygonArea(p), 0),
      polygons,
      boundarySource: `User file ${fileName}`,
    };
  });
}

export async function readBoundaryFile(file: File): Promise<Country[]> {
  if (file.size > MAX_BYTES) throw new Error('This file is larger than 30 MB. Simplify the outlines first; the climate grid is about 50 km wide.');
  if (/\.zip$/i.test(file.name)) {
    const { default: shp } = await import('shpjs');
    let json: unknown;
    try {
      json = await shp(await file.arrayBuffer());
    } catch (err) {
      throw new Error(`The zip could not be read as a shapefile (${err instanceof Error ? err.message : err}). It must hold the .shp, .shx, .dbf and .prj files.`);
    }
    return areasFromGeoJson(json, file.name);
  }
  if (/\.(geo)?json$/i.test(file.name)) {
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      throw new Error('This file is not valid GeoJSON.');
    }
    return areasFromGeoJson(json, file.name);
  }
  throw new Error('Choose a zipped shapefile (.zip) or a GeoJSON file (.geojson).');
}
