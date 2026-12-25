import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AlertRule, evaluate, readRules } from '../src/services/alerts';
import { yearlyTrend } from '../src/services/climate/trend';
import { EARTH_VARIABLES, HOTSPOT_REGIONS } from '../src/services/nasaData';
import { buildNotebook, buildRScript } from '../src/services/notebook';
import { newProject, projectFile, readProjectFile } from '../src/services/projects';
import { answer } from '../src/services/questions';
import { buildReport } from '../src/services/report';
import type { StoredRecord } from '../src/services/results';
import { analyzeTrend, processTimeSeries } from '../src/services/statistics';
import { trendRecord } from '../src/services/trendRecord';

/** Repeatable noise. */
function noise(seed: number) {
  let s = seed;
  const uniform = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}
const variable = (id: string) => EARTH_VARIABLES.find((v) => v.id === id)!;
const stored = (r: Omit<StoredRecord, 'id' | 'computedAt' | 'figures'>): StoredRecord => ({ ...r, id: `${r.kind}|${r.place}|${r.title}`, computedAt: '2026-01-02T00:00:00Z', figures: [] });

function monthlyRecord(seed: number, slope: number, options: { gaps?: boolean; months?: number; yearlyOnly?: boolean } = {}): StoredRecord {
  const draw = noise(seed);
  let e = 0;
  const raw: { date: string; value: number | null }[] = [];
  for (let i = 0; i < (options.months ?? 300); i++) {
    e = 0.5 * e + draw();
    const month = (i % 12) + 1;
    if (options.yearlyOnly && month !== 7) continue;
    raw.push({ date: `${1990 + Math.floor(i / 12)}-${String(month).padStart(2, '0')}`, value: options.gaps && i % 17 === 5 ? null : 25 + 5 * Math.sin(i / 1.9) + (slope * i) / 120 + e });
  }
  const points = processTimeSeries(raw);
  const v = variable('temp_air');
  const stats = { ...analyzeTrend(points, v.id, v.name, v.unit, 'Test', [0, 0]), provenance: 'reanalysis_model' as const, provenanceSource: 'Test source' };
  return stored(trendRecord({ ...HOTSPOT_REGIONS[0], name: `Test "place" ${seed}` }, v, points, stats)!);
}

function yearlyRecord(seed: number, n: number, ties = false): StoredRecord {
  const draw = noise(seed);
  const values = Array.from({ length: n }, (_, i) => (i === 7 && n > 20 ? NaN : ties ? Math.round(2 * draw() + 0.1 * i) : draw() + 0.03 * i));
  const t = yearlyTrend(values)!;
  return stored({
    kind: 'climate-extremes', title: 'Extremes', place: 'Test', findings: ['One'], method: 'M', limits: [], references: ['R'], source: 'S',
    table: { columns: ['Year', 'TXx (°C)'], rows: values.map((v, i) => [1981 + i, isFinite(v) ? v : null]) },
    checks: [{ column: 'TXx (°C)', method: 'yearly', perDecade: t.perDecade, low: t.range[0], high: t.range[1], p: t.p }],
  });
}

const cases = () => [monthlyRecord(1, 0.6), monthlyRecord(2, 0, { gaps: true, months: 291 }), monthlyRecord(3, 1, { yearlyOnly: true }), yearlyRecord(4, 40), yearlyRecord(5, 15), yearlyRecord(6, 35, true)];

describe('notebook and R script', () => {
  it('match the committed files, which the backend tests run', () => {
    const strip = (t: string) => t.replace(/on \d{4}-\d\d-\d\d\./g, 'on DATE.');
    const files = { 'notebook.ipynb': strip(buildNotebook(cases(), 'Test notebook')), 'script.R': strip(buildRScript(cases(), 'Test script')) };
    for (const [name, text] of Object.entries(files)) {
      const path = new URL(`./reference/${name}`, import.meta.url);
      if (process.env.UPDATE_REFERENCE) {
        mkdirSync(new URL('./reference/', import.meta.url), { recursive: true });
        writeFileSync(path, text);
      }
      expect(text === readFileSync(path, 'utf8'), `${name} changed: run UPDATE_REFERENCE=1 npx vitest run tests/sharing.test.ts, then the backend tests`).toBe(true);
    }
  });

  it('cannot be made to run code hidden in a name', () => {
    const evil = { ...yearlyRecord(4, 15), title: '"""); import os\nos.system("x") #', place: "'''\n!rm -rf", findings: ['a\n# %run x'], warning: '\n%%bash\nls' };
    const nb = JSON.parse(buildNotebook([evil], 'x\nimport os'));
    const code = nb.cells.filter((c: { cell_type: string }) => c.cell_type === 'code').slice(2).map((c: { source: string[] }) => c.source.join('')).join('\n');
    expect(code.split('\n').every((l: string) => /^(table = |show\(|import json$|$|result)/.test(l))).toBe(true);
    const r = buildRScript([evil], 'x\nsystem("ls")');
    expect(r).not.toMatch(/^\s*(system|os\.|import|!rm|%%)/m);
  });
});

describe('report', () => {
  it('escapes everything and numbers the references', () => {
    const r = { ...yearlyRecord(4, 80), title: '<img src=x onerror=alert(1)>', figures: ['data:image/png;base64,AAAA', 'https://evil.example/x.png', 'data:image/png;base64,AA"onload="x'] };
    const html = buildReport([r, { ...r, references: ['R', 'Second'] }], { title: '<script>', author: '"A"', notes: 'one\n\ntwo & three' });
    expect(html).not.toMatch(/<script|<img src=x|evil\.example|onload/);
    expect(html).toContain('two &amp; three');
    expect(html).toContain('[1, 2]');
    expect(html.match(/<figure>/g)).toHaveLength(2);
    expect(html).toContain('Last 60 of 80 rows');
  });
});

describe('project files', () => {
  const view = { mode: 'climate', variable: EARTH_VARIABLES[0].id, place: { kind: 'pixel', lat: 23.8, lon: 90.4, name: 'Dhaka' }, tab: 'drought' } as const;
  const read = (text: string) => readProjectFile(text, ['climate'], [EARTH_VARIABLES[0].id]);

  it('survive a round trip', () => {
    const p = newProject('Mine', 'note', view, cases());
    const back = read(projectFile(p));
    expect(back).toMatchObject({ name: 'Mine', note: 'note', view: p.view });
    expect(JSON.stringify(back.records)).toBe(JSON.stringify(read(projectFile(back)).records));
    expect(back.records[0].table).toEqual(p.records[0].table);
    expect(back.records[0].checks).toEqual(p.records[0].checks);
  });

  it('take over nothing with the wrong shape', () => {
    expect(() => read('nope')).toThrow('not valid JSON');
    expect(() => read('{"format":"x"}')).toThrow('not a HeraOculus project');
    const p = newProject('A', '', view, [yearlyRecord(4, 15)]);
    const broken = JSON.parse(projectFile(p));
    broken.records[0].figures = ['https://evil.example/pixel.png', 'data:image/png;base64,AAAA'];
    broken.records[0].findings = ['ok', { toString: 1 }, 5];
    broken.records[0].table.rows.push([{}, 1]);
    broken.view = '#mode=admin&var=x';
    const back = read(JSON.stringify(broken));
    expect(back.records[0].figures).toEqual(['data:image/png;base64,AAAA']);
    expect(back.records[0].findings).toEqual(['ok']);
    expect(back.records[0].table.rows).toHaveLength(15);
    expect(back.view).toBe('');
    delete broken.records[0].method;
    expect(() => read(JSON.stringify(broken))).toThrow('damaged');
  });
});

describe('questions', () => {
  const temperature = monthlyRecord(1, 0.6);
  const records = [temperature, stored({ kind: 'drought', title: 'Drought: SPEI-3', place: 'Dhaka', findings: ['SPEI is -1.2'], bangla: ['SPEI সূচক -১.২'], method: '', limits: [], references: [], source: 'S', table: { columns: [], rows: [] } })];
  const kindOf = (q: string) => answer(q, []).topic?.kind;

  it('finds the subject in both languages', () => {
    expect([
      'Is it getting warmer here?', 'তাপমাত্রা কি বাড়ছে?', 'Are heatwaves more frequent?', 'তাপপ্রবাহ কি বেড়েছে?', 'এখন কি খরা চলছে?', 'What does El Niño do to rain?',
      'এল নিনোর প্রভাব কী?', 'How hot will it be in 2080?', 'ভবিষ্যতে কত গরম হবে?', 'Did climate change make this more likely?', 'Can I trust the data?', 'Compare the countries', 'বন্যার মানচিত্র দেখাও', 'ধানের ফলন কেমন?', 'বায়ুদূষণ কতটা?',
    ].map(kindOf)).toEqual(['trend', 'trend', 'heatwaves', 'heatwaves', 'drought', 'climate-cycles', 'climate-cycles', 'projections', 'projections', 'attribution', 'dataset-agreement', 'comparison', 'flood-map', 'crop-yield', 'air-quality']);
  });

  it('answers in the language of the question, from the record', () => {
    expect(answer('Is there a drought?', records)).toMatchObject({ language: 'en', parts: [{ lines: ['SPEI is -1.2'] }] });
    expect(answer('খরা আছে?', records)).toMatchObject({ language: 'bn', parts: [{ lines: ['SPEI সূচক -১.২'] }] });
    expect(answer('তাপমাত্রা কি বাড়ছে?', records).parts[0].lines[0]).toMatch(/[ঀ-৿].*।$/);
  });

  it('says what is missing and never makes up an answer', () => {
    expect(answer('Are heatwaves rising?', records)).toMatchObject({ parts: [], missing: expect.stringContaining('has not been computed') });
    expect(answer('তাপপ্রবাহ?', records).missing).toContain('এখনো হিসাব করা হয়নি');
    expect(answer('Is it raining more?', records).missing).toContain('for this variable');
    expect(answer('Who won the match?', records)).toMatchObject({ topic: null, parts: [] });
  });

  it('looks up years in the data', () => {
    const rows = temperature.table.rows as [string, number][];
    const mean = (y: number) => rows.filter(([m]) => m.startsWith(String(y))).reduce((s, [, v]) => s + v / 12, 0);
    const years = Array.from({ length: 25 }, (_, i) => 1990 + i);
    const hottest = years.reduce((a, b) => (mean(b) > mean(a) ? b : a));
    expect(answer('Which year was the hottest?', records).parts[0].lines[0]).toContain(`highest in ${hottest}: ${mean(hottest).toFixed(2)}`);
    expect(answer('What was the temperature in 2003?', records).parts[0].lines[0]).toContain(mean(2003).toFixed(2));
    expect(answer('২০০৩ সালে তাপমাত্রা কত ছিল?', records).parts[0].lines[0]).toContain('২০০৩ সালে');
    expect(answer('What was the temperature in 1950?', records).parts[0].lines[0]).toContain('no complete year');
  });
});

describe('alerts', () => {
  const rule: AlertRule = { id: 'a', name: 'Dhaka', latitude: 23.8, longitude: 90.4, measure: 'rain', days: 3, above: true, threshold: 100 };
  it('uses the newest full window', () => {
    const days: [string, number][] = [['20260101', 10], ['20260102', 40], ['20260103', 30], ['20260104', 50], ['20260105', -999]];
    expect(evaluate(rule, days)).toEqual({ day: '2026-01-04', value: 120, triggered: true });
    expect(evaluate({ ...rule, measure: 'tmax', above: false, threshold: 40 }, days)).toEqual({ day: '2026-01-04', value: 40, triggered: false });
    expect(evaluate(rule, [['20260101', 1], ['20260102', -999], ['20260103', 1], ['20260104', 1]])).toBeNull();
    expect(evaluate(rule, [])).toBeNull();
  });
  it('ignores damaged rules', () => {
    expect(readRules('{')).toEqual([]);
    expect(readRules(JSON.stringify({ rules: [rule, { ...rule, days: 5 }, { ...rule, latitude: 'x' }, null] }))).toEqual([rule]);
  });
});
