/**
 * Country boundaries and country means.
 *
 * Boundaries: Natural Earth 1:50m admin-0 countries (public domain), converted
 * by scripts/build_countries.py. They show de facto control on the ground.
 */

export interface Country {
  id: string;
  name: string;
  /** A point inside the country for labels, [lat, lon]. */
  label: [number, number];
  areaKm2: number;
  /** GeoJSON MultiPolygon coordinates, [lon, lat], largest polygon first. */
  polygons: number[][][][];
  /** Origin of the outline when it is not the bundled country file. */
  boundarySource?: string;
}

/** Part of one grid cell that lies inside a country. */
export interface GridCell {
  lat: number;
  lon: number;
  /** Area inside the country, in km². */
  weight: number;
}

export const COUNTRY_DATA_URL = `${import.meta.env?.BASE_URL ?? '/'}data/countries.geojson`;
export const COUNTRY_SHAPEFILE_URL = `${import.meta.env?.BASE_URL ?? '/'}data/ne_50m_admin_0_countries.zip`;

interface CountryCollection {
  features: {
    properties: Omit<Country, 'polygons'>;
    geometry: { coordinates: number[][][][] };
  }[];
}

export function parseCountries(json: CountryCollection): Country[] {
  return json.features.map((f) => ({ ...f.properties, polygons: f.geometry.coordinates }));
}

let pending: Promise<Country[]> | null = null;

/** Downloads the boundaries once; a failed download can be tried again. */
export function loadCountries(): Promise<Country[]> {
  pending ??= fetch(COUNTRY_DATA_URL)
    .then((response) => {
      if (!response.ok) throw new Error(`Country boundaries returned status ${response.status}`);
      return response.json();
    })
    .then(parseCountries)
    .catch((err) => {
      pending = null;
      throw err;
    });
  return pending;
}

/** Longitude spans of the country at one latitude, west to east. */
function spansAt(country: Country, lat: number): [number, number][] {
  const spans: [number, number][] = [];
  for (const polygon of country.polygons) {
    // Crossings of the outer ring and any holes, paired in order (even-odd rule).
    const crossings: number[] = [];
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const [x1, y1] = ring[i - 1];
        const [x2, y2] = ring[i];
        if (y1 > lat !== y2 > lat) crossings.push(x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 1; i < crossings.length; i += 2) spans.push([crossings[i - 1], crossings[i]]);
  }
  return spans;
}

export function findCountryAt(countries: Country[], lat: number, lon: number): Country | undefined {
  return countries.find((c) => spansAt(c, lat).some(([west, east]) => lon >= west && lon <= east));
}

/** Latitude and longitude limits of the largest polygon, so far-off islands don't zoom the map out. */
export function mainBounds(country: Country): [[number, number], [number, number]] {
  const ring = country.polygons[0][0];
  const lats = ring.map((p) => p[1]);
  const lons = ring.map((p) => p[0]);
  return [
    [Math.min(...lats), Math.min(...lons)],
    [Math.max(...lats), Math.max(...lons)],
  ];
}

const KM_PER_DEGREE = (6371 * Math.PI) / 180;

/**
 * Every grid cell that overlaps the country, weighted by the area inside it.
 * Cell centres lie at `latOrigin + i * latStep` and `lonOrigin + j * lonStep`.
 */
export function countryGrid(
  country: Country,
  latStep: number,
  lonStep: number,
  latOrigin = -90,
  lonOrigin = -180
): GridCell[] {
  const lats = country.polygons.flatMap((p) => p[0].map((point) => point[1]));
  const south = lats.reduce((a, b) => Math.min(a, b));
  const north = lats.reduce((a, b) => Math.max(a, b));
  // Cut the country into thin latitude strips; very small countries get finer ones.
  const stripsPerCell = Math.ceil(latStep / Math.min(0.0125, (north - south) / 50));
  const height = latStep / stripsPerCell;
  const columns = Math.round(360 / lonStep);
  const cells = new Map<string, GridCell>();
  const origin = latOrigin - latStep / 2; // lower edge of row 0
  const firstStrip = Math.floor((south - origin) / height);
  const lastStrip = Math.floor((north - origin) / height);

  for (const polygon of country.polygons) {
    // Where each strip's centre line crosses the outline, found one edge at a time.
    const crossings: (number[] | undefined)[] = new Array(lastStrip - firstStrip + 1);
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const [x1, y1] = ring[i - 1];
        const [x2, y2] = ring[i];
        if (y1 === y2) continue;
        const from = Math.ceil((Math.min(y1, y2) - origin) / height - 0.5);
        const to = Math.ceil((Math.max(y1, y2) - origin) / height - 0.5);
        for (let strip = from; strip < to; strip++) {
          const lat = origin + (strip + 0.5) * height;
          (crossings[strip - firstStrip] ??= []).push(x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1));
        }
      }
    }
    crossings.forEach((list, index) => {
      if (!list) return;
      const strip = firstStrip + index;
      const row = Math.floor((strip + 0.5) / stripsPerCell);
      const lat = origin + (strip + 0.5) * height;
      const areaPerDegree = height * KM_PER_DEGREE ** 2 * Math.cos((lat * Math.PI) / 180);
      list.sort((a, b) => a - b);
      for (let i = 1; i < list.length; i += 2) {
        const [west, east] = [list[i - 1], list[i]];
        const first = Math.floor((west - lonOrigin) / lonStep + 0.5);
        const last = Math.floor((east - lonOrigin) / lonStep + 0.5);
        for (let column = first; column <= last; column++) {
          const left = lonOrigin + (column - 0.5) * lonStep;
          const overlap = Math.min(east, left + lonStep) - Math.max(west, left);
          if (overlap <= 0) continue;
          const wrapped = ((column % columns) + columns) % columns;
          const key = `${row}_${wrapped}`;
          const cell = cells.get(key) ?? { lat: latOrigin + row * latStep, lon: lonOrigin + wrapped * lonStep, weight: 0 };
          cell.weight += overlap * areaPerDegree;
          cells.set(key, cell);
        }
      }
    });
  }
  return [...cells.values()];
}

/** Share of the area that must have a value before a month gets a mean. */
export const MIN_MONTH_COVERAGE = 0.9;

/**
 * Area-weighted mean per month, built up cell by cell. A month with values for
 * less than 90% of the area stays missing: averaging whatever is left would mix
 * changes in coverage into the trend.
 */
export class AreaMean {
  private months = new Map<string, { sum: number; covered: number }>();

  add(weight: number, date: string, value: number | null): void {
    const month = this.months.get(date) ?? { sum: 0, covered: 0 };
    if (value !== null) {
      month.sum += weight * value;
      month.covered += weight;
    }
    this.months.set(date, month);
  }

  /** `totalWeight` is the whole area, including cells that were never added. */
  result(totalWeight: number): { date: string; value: number | null }[] {
    return [...this.months.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, { sum, covered }]) => ({
        date,
        value: covered > 0 && covered >= MIN_MONTH_COVERAGE * totalWeight ? sum / covered : null,
      }));
  }
}

/** Perpendicular distance from p to the line a-b, in degrees. */
function offset(p: number[], a: number[], b: number[]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / length;
}

/** Douglas-Peucker line simplification. */
function simplifyLine(points: number[][], tolerance: number): number[][] {
  const keep = new Set([0, points.length - 1]);
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let worst = tolerance;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const d = offset(points[i], points[start], points[end]);
      if (d > worst) {
        worst = d;
        index = i;
      }
    }
    if (index > 0) {
      keep.add(index);
      stack.push([start, index], [index, end]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

/** Boundary with at most about `maxPoints` points, for pasting into a script. */
export function simplifiedBoundary(country: Country, maxPoints = 1500): number[][][][] {
  const count = (polygons: number[][][][]) => polygons.reduce((n, p) => n + p.reduce((m, r) => m + r.length, 0), 0);
  if (count(country.polygons) <= maxPoints) return country.polygons;
  for (let tolerance = 0.01; ; tolerance *= 1.5) {
    const polygons = country.polygons
      .map((polygon) => {
        const rings = polygon.map((ring) => simplifyLine(ring, tolerance));
        // Rings that collapse are smaller than the tolerance. Without its outer ring a polygon goes too.
        return rings[0].length >= 4 ? rings.filter((r) => r.length >= 4) : [];
      })
      .filter((polygon) => polygon.length > 0);
    if (count(polygons) <= maxPoints) return polygons.length > 0 ? polygons : country.polygons.slice(0, 1);
  }
}
