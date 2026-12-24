import { describe, expect, it } from 'vitest';
import { parseTable } from '../src/services/csvTable';
import { buildCitation, buildCsv } from '../src/services/exportDataset';
import { EARTH_VARIABLES, HOTSPOT_REGIONS, generateCuratedTimeSeries } from '../src/services/nasaData';
import { analyzeTrend } from '../src/services/statistics';
import { ProvenanceTier } from '../src/types/earthScience';

const region = HOTSPOT_REGIONS[0];
const variable = EARTH_VARIABLES[0];
const points = generateCuratedTimeSeries(region, variable);
const withSource = (provenance: ProvenanceTier | undefined, provenanceSource?: string) => ({
  ...analyzeTrend(points, variable.id, variable.name, variable.unit, region.name, region.coordinates),
  provenance,
  provenanceSource,
});

describe('exports say where the data came from', () => {
  it('never credits satellite missions for synthetic data', () => {
    const text = buildCitation(region, variable, withSource('synthetic_demo', 'Synthetic demonstration series'));
    expect(text).toMatch(/SYNTHETIC/);
    expect(text).toMatch(/not observations/);
    for (const mission of variable.missions) expect(text).not.toContain(mission);
  });

  it('names the actual source otherwise', () => {
    const live = withSource('reanalysis_model', 'NASA POWER MERRA-2');
    expect(buildCitation(region, variable, live)).toContain('NASA POWER MERRA-2');
    expect(buildCitation(region, variable, withSource('user_upload', 'my.csv'))).toContain('my.csv');
    expect(buildCitation(region, variable, withSource(undefined))).toMatch(/not recorded/);
  });

  it('labels every CSV row, and the file re-imports with gaps intact', () => {
    const gappy = points.map((p, i) => (i === 5 ? { ...p, raw: null } : p));
    const csv = buildCsv(region, variable, gappy, withSource('synthetic_demo', 'Demo, "quoted"'));
    const lines = csv.trim().split('\n');
    expect(lines[0].endsWith('Data_Type,Data_Source')).toBe(true);
    expect(lines.slice(1).every(l => l.endsWith('synthetic_demo,Demo quoted'))).toBe(true);
    const table = parseTable(csv);
    expect(table.rowCount).toBe(points.length);
    expect(table.time?.step).toBe('month');
    expect(table.columns.find(c => c.name === `Raw_${variable.id}`)!.values[5]).toBeNaN();
  });
});
