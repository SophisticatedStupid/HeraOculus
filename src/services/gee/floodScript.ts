/** Earth Engine script that maps the same flood as the app, for areas too large to upload. */
import { GeeScriptError, sanitizeExportName } from './scriptGenerator';

export interface FloodScriptOptions {
  west: number;
  south: number;
  east: number;
  north: number;
  before: [string, string];
  during: [string, string];
  orbit: 'ASCENDING' | 'DESCENDING';
  polarization: 'vh' | 'vv';
  name: string;
}

export const WATER_DB = { vh: -22, vv: -15 };
const isDay = (d: string) => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(d));

export function generateFloodScript(o: FloodScriptOptions): string {
  const box = [o.west, o.south, o.east, o.north];
  if (!box.every(Number.isFinite) || o.west >= o.east || o.south >= o.north || Math.abs(o.south) > 90 || Math.abs(o.north) > 90 || o.west < -180 || o.east > 180) {
    throw new GeeScriptError('The area is not a valid box.');
  }
  for (const [start, end] of [o.before, o.during]) {
    if (!isDay(start) || !isDay(end) || start >= end) throw new GeeScriptError('Each period needs a start date and a later end date.');
  }
  if (o.before[1] > o.during[0]) throw new GeeScriptError('The dry period must end before the flood period starts.');
  const orbit = o.orbit === 'ASCENDING' ? 'ASCENDING' : 'DESCENDING';
  const band = o.polarization === 'vv' ? 'VV' : 'VH';
  const name = sanitizeExportName(o.name) || 'area';
  return `// New flood from Sentinel-1 radar. Made with HeraOculus; paste into https://code.earthengine.google.com
// Same rule as the app: darker than ${WATER_DB[o.polarization]} dB during the flood, brighter before, and at least 3 dB darker.
var area = ee.Geometry.Rectangle([${box.map((v) => +v.toFixed(5)).join(', ')}], null, false);
var band = '${band}';
var waterBelow = ${WATER_DB[o.polarization]};
var smallestDrop = 3;

function scenes(start, end) {
  return ee.ImageCollection('COPERNICUS/S1_GRD')
    .filterBounds(area)
    .filterDate(start, end)
    .filter(ee.Filter.eq('instrumentMode', 'IW'))
    .filter(ee.Filter.eq('orbitProperties_pass', '${orbit}'))
    .filter(ee.Filter.listContains('transmitterReceiverPolarisation', band))
    .select(band);
}

// Speckle is averaged in power and turned back into decibels.
function smooth(image) {
  var power = ee.Image(10).pow(image.divide(10));
  return power.focalMean(2.5, 'square', 'pixels').log10().multiply(10).rename(band);
}

var beforeScenes = scenes('${o.before[0]}', '${o.before[1]}');
var duringScenes = scenes('${o.during[0]}', '${o.during[1]}');
print('Scenes before', beforeScenes.size(), 'during', duringScenes.size());
print('Tracks before and during (they should share at least one)',
  beforeScenes.aggregate_histogram('relativeOrbitNumber_start'),
  duringScenes.aggregate_histogram('relativeOrbitNumber_start'));

// The median hides single bad scenes; the minimum keeps the largest extent of the flood.
var before = smooth(beforeScenes.median()).clip(area);
var during = smooth(duringScenes.min()).clip(area);

var flood = during.lt(waterBelow).and(before.gte(waterBelow)).and(before.subtract(during).gte(smallestDrop));
var permanent = during.lt(waterBelow).and(before.lt(waterBelow));
// Patches of fewer than 16 pixels cannot be told from speckle.
flood = flood.updateMask(flood).updateMask(flood.selfMask().connectedPixelCount(16).gte(16)).rename('flood');
permanent = permanent.updateMask(permanent).updateMask(permanent.selfMask().connectedPixelCount(16).gte(16)).rename('permanent');

Map.centerObject(area);
Map.addLayer(before, {min: -28, max: -8}, 'Before', false);
Map.addLayer(during, {min: -28, max: -8}, 'During', false);
Map.addLayer(permanent, {palette: ['9085e9']}, 'Permanent water');
Map.addLayer(flood, {palette: ['3987e5']}, 'New flood');

var km2 = ee.Image.pixelArea().divide(1e6);
print('New flood (km2)', km2.updateMask(flood).reduceRegion({reducer: ee.Reducer.sum(), geometry: area, scale: 20, maxPixels: 1e10, tileScale: 4}).get('area'));

// Start these from the Tasks tab. The two images can be uploaded to HeraOculus;
// the hosted app takes 4.5 MB together, so keep that area below about 15 x 15 km.
Export.image.toDrive({image: before.toFloat(), description: 'before_${name}', region: area, scale: 20, maxPixels: 1e10});
Export.image.toDrive({image: during.toFloat(), description: 'during_${name}', region: area, scale: 20, maxPixels: 1e10});
Export.image.toDrive({image: flood.unmask(0).toByte(), description: 'flood_${name}', region: area, scale: 20, maxPixels: 1e10});
`;
}
