import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { breakWarning, findDataBreaks } from '../src/services/climate/dataBreaks';
import { parseDaily, parseEra5, toMonthly, type DailySeries } from '../src/services/climate/daily';
import { accumulate, analyzeDrought, droughtEvents, extraterrestrialRadiation, gammaDistribution, hargreaves, logisticDistribution, standardize } from '../src/services/climate/drought';
import { calendarDay, etccdi, extremeSeason, findSpells, percentileExceedance, quantile, runs } from '../src/services/climate/extremes';
import { hotDryMonths } from '../src/services/climate/compound';
import { linkToCycles, persistentCorrelation, type CycleData } from '../src/services/climate/cycles';
import { attribute, exceedance, fitGevWithWarming, returnLevel } from '../src/services/climate/attribution';
import { modelCells, modelsWithinAssessedRange, summarizeChange, type ProjectionMeta } from '../src/services/climate/projections';
import { yearlyTrend } from '../src/services/climate/trend';
import { ar1, normals } from './validation/simulate';

const ref = JSON.parse(readFileSync(new URL('./reference/statistics.json', import.meta.url), 'utf8'));

/** Synthetic weather with known properties; used only to test the calculations. */
function weather(seed: number, firstYear: number, lastYear: number, options: { warming?: number; hotDry?: number; lat?: number } = {}): DailySeries {
  const next = normals(seed);
  const dates: string[] = [];
  for (let t = Date.UTC(firstYear, 0, 1); t <= Date.UTC(lastYear, 11, 31); t += 86_400_000) dates.push(new Date(t).toISOString().slice(0, 10));
  let e = 0;
  const tmax = dates.map((d, i) => {
    e = 0.7 * e + next();
    return 25 + 8 * Math.sin((2 * Math.PI * (calendarDay(d) - 110)) / 365) + 1.5 * e + ((options.warming ?? 0) * i) / 3652.5;
  });
  const rain = dates.map((_, i) => {
    const wet = 0.4 - (options.hotDry ?? 0) * (i % 1 === 0 ? Math.tanh((tmax[i] - 25) / 8) * 0.3 : 0);
    const u = 0.5 * (1 + Math.tanh(next()));
    return u < wet ? -12 * Math.log(1 - u / wet + 1e-9) : 0;
  });
  return {
    lat: options.lat ?? 24, lon: 90, dates, tmax, tmin: tmax.map((v) => v - 9), tmean: tmax.map((v) => v - 4.5), rain,
    humidity: tmax.map(() => 70), wind: tmax.map(() => 2), source: 'test', dataVersion: 'test', downloadedAt: '2026-01-01T00:00:00Z',
  };
}
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

describe('daily data', () => {
  const answer = (skip?: string) => {
    const days = weather(1, 2000, 2001).dates.map((d) => d.replaceAll('-', '')).filter((d) => d !== skip);
    const values = Object.fromEntries(days.map((d, i) => [d, i >= days.length - 3 ? -999 : 20]));
    return { header: { api: { version: 'v9' }, sources: ['MERRA2'] }, properties: { parameter: Object.fromEntries(['T2M_MAX', 'T2M_MIN', 'T2M', 'PRECTOTCORR', 'RH2M', 'WS2M'].map((k) => [k, values])) } };
  };
  it('drops days that are not published yet, and refuses a series with holes', () => {
    const d = parseDaily(answer(), 24, 90, 'now');
    expect(d.dates.length).toBe(731 - 3);
    expect(d.dataVersion).toBe('NASA POWER API v9 (MERRA2)');
    expect(() => parseDaily(answer('20000705'), 24, 90, 'now')).toThrow('left out some days');
  });
  it('gives no monthly value for an unfinished month', () => {
    const d = parseDaily(answer(), 24, 90, 'now');
    const m = toMonthly(d.dates, d.rain, 'sum');
    expect(m.values[0]).toBe(620);
    expect(m.values[23]).toBeNaN();
  });
});

describe('jumps in the data', () => {
  it('reports a jump in rain and a cooling, and stays quiet about steady warming', () => {
    const clean = weather(11, 1981, 2024, { warming: 0.3 });
    expect(breakWarning(clean)).toBeNull();
    const at = clean.dates.indexOf('2000-01-01');
    const broken = { ...clean, rain: clean.rain.map((v, i) => (i >= at ? v * 1.9 : v)), tmax: clean.tmax.map((v, i) => (i >= at ? v - 2.5 : v)) };
    const found = findDataBreaks(broken);
    expect(found.map((b) => b.field).sort()).toEqual(['rain', 'tmax']);
    for (const b of found) expect(Math.abs(b.year - 2000)).toBeLessThanOrEqual(1);
    expect(breakWarning(broken)).toContain('Do not trust trends');
  });
  it('reads the ERA5 archive', () => {
    const d = weather(1, 2000, 2001);
    const cut = d.dates.map((_, i) => i < 720);
    const v = (x: number[]) => x.map((a, i) => (cut[i] ? a : null));
    const era = parseEra5({ daily: { time: d.dates, temperature_2m_max: v(d.tmax), temperature_2m_min: v(d.tmin), temperature_2m_mean: v(d.tmean), precipitation_sum: v(d.rain), relative_humidity_2m_mean: v(d.humidity), wind_speed_10m_mean: v(d.wind) } }, 24, 90, 'now');
    expect(era.dates).toHaveLength(720);
    expect(era.wind[0]).toBeCloseTo(2 * 0.748, 2);
    expect(() => parseEra5({ reason: 'Daily limit exceeded' }, 0, 0, '')).toThrow('Daily limit exceeded');
  });
});

describe('drought indices', () => {
  it('match SciPy and lmoments3', () => {
    const g = gammaDistribution(ref.spi_gamma.x)!;
    // Thom's approximation of the maximum-likelihood fit: within half a percentage point.
    ref.spi_gamma.q.forEach((q: number, i: number) => expect(Math.abs(g(q) - ref.spi_gamma.cdf[i])).toBeLessThan(0.005));
    const l = logisticDistribution(ref.spei_logistic.x)!;
    ref.spei_logistic.q.forEach((q: number, i: number) => expect(l(q)).toBeCloseTo(ref.spei_logistic.cdf[i], 5));
  });
  it('reproduces the worked radiation example of FAO-56, and evapotranspiration never goes negative', () => {
    expect(extraterrestrialRadiation(ref.fao56_radiation.latitude, ref.fao56_radiation.day)).toBeCloseTo(ref.fao56_radiation.ra, 1);
    // FAO-56 example 20: 14.8 to 26.6 °C, Ra 16.59 mm/day (40.6 MJ/m²) gives 5.0 mm/day
    expect(hargreaves(14.8, 26.6, 40.6)).toBeCloseTo(5.0, 1);
    expect(hargreaves(-40, -30, 5)).toBe(0);
  });
  it('is close to a standard normal for every calendar month', () => {
    const d = weather(3, 1981, 2025);
    for (const index of ['spi', 'spei'] as const) {
      const r = analyzeDrought(d, index, 3);
      const v = r.values.filter(isFinite);
      expect(Math.abs(mean(v))).toBeLessThan(0.05);
      expect(Math.sqrt(mean(v.map((x) => x * x)))).toBeCloseTo(1, 1);
      expect(r.latest!.range[0]).toBeLessThanOrEqual(r.latest!.value);
      expect(r.latest!.range[1]).toBeGreaterThanOrEqual(r.latest!.value);
    }
  });
  it('counts a dry month with zeros as dry, not as missing', () => {
    const months = Array.from({ length: 480 }, (_, i) => `${1981 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
    const values = months.map((_, i) => (Math.floor(i / 12) % 3 === 0 ? 0 : 10 + (i % 37)));
    const v = standardize(months, values, 'spi', [1981, 2020]);
    expect(v[0]).toBeLessThan(-0.8);
    expect(v.every(isFinite)).toBe(true);
  });
  it('finds events by the definition of McKee', () => {
    const v = [0.5, -0.4, -1.2, -0.3, 0.1, -0.5, -0.6, 0.2, -1.5, -2];
    const events = droughtEvents(v.map((_, i) => `2000-${String(i + 1).padStart(2, '0')}`), v);
    expect(events.map((e) => [e.start, e.end, e.months, e.peak, e.ended])).toEqual([['2000-02', '2000-04', 3, -1.2, true], ['2000-09', '2000-10', 2, -2, false]]);
    expect(events[0].severity).toBeCloseTo(1.9);
  });
  it('accumulates only complete windows', () => {
    expect(accumulate([1, 2, 3, NaN, 5, 6, 7], 3)).toEqual([NaN, NaN, 6, NaN, NaN, NaN, 18]);
  });
});

describe('climate extremes', () => {
  it('uses the ETCCDI quantile and calendar', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile(Array.from({ length: 10 }, (_, i) => i + 1), 0.9)).toBeCloseTo(9.6333, 3); // R: quantile(1:10, 0.9, type = 8)
    expect([calendarDay('2000-01-01'), calendarDay('2000-02-29'), calendarDay('2000-03-01'), calendarDay('2001-12-31')]).toEqual([0, 58, 59, 364]);
    expect(runs([true, true, false, true, true, true], 3)).toEqual([[3, 5]]);
  });
  it('has no artificial jump at the end of the reference period', () => {
    const inside: number[] = [];
    const outside: number[] = [];
    for (let seed = 1; seed <= 6; seed++) {
      const d = weather(seed, 1981, 2020);
      const years = Array.from({ length: 40 }, (_, i) => 1981 + i);
      const v = percentileExceedance(d.dates, d.tmax, years, [1981, 2005], 0.9, true);
      inside.push(...v.slice(0, 25));
      outside.push(...v.slice(25));
    }
    expect(Math.abs(mean(inside) - mean(outside))).toBeLessThan(1);
    expect(mean(inside)).toBeGreaterThan(9);
    expect(mean(inside)).toBeLessThan(12.5);
  });
  it('gives all 27 indices, and corrects their trends together', async () => {
    const d = weather(4, 1986, 2020, { warming: 0.6 });
    const r = await etccdi(d, [1991, 2020]);
    expect(r.rows).toHaveLength(27);
    expect(r.years).toHaveLength(35);
    const row = (id: string) => r.rows.find((x) => x.id === id)!;
    expect(row('TX90p').trend!.perDecade).toBeGreaterThan(0);
    expect(row('TX10p').trend!.perDecade).toBeLessThan(0);
    expect(row('DTR').values[0]).toBeCloseTo(9, 6);
    for (const x of r.rows) if (x.trend) expect(x.trend.pAdjusted).toBeGreaterThanOrEqual(x.trend.p);
    const first = d.rain.slice(0, 365);
    expect(row('Rx1day').values[0]).toBe(Math.max(...first));
    expect(row('PRCPTOT').values[0]).toBeCloseTo(first.filter((v) => v >= 1).reduce((a, b) => a + b, 0), 6);
    expect(row('SU').values[0]).toBe(d.tmax.slice(0, 365).filter((v) => v > 25).length);
  });
  it('finds a planted heatwave in the warm season only', () => {
    const d = weather(9, 1991, 2020);
    const at = d.dates.indexOf('2010-07-10');
    for (let i = at; i < at + 6; i++) d.tmax[i] = 60;
    const winter = d.dates.indexOf('2010-01-10');
    for (let i = winter; i < winter + 6; i++) d.tmax[i] = 50;
    const r = findSpells(d, { kind: 'heat', base: [1991, 2020], percentile: 90, minDays: 3, seasonOnly: true });
    expect(r.months).toHaveLength(5);
    expect(r.months).toContain(7);
    const hottest = r.spells.reduce((a, b) => (b.peak > a.peak ? b : a));
    expect(hottest.peak).toBe(60);
    expect(hottest.start <= '2010-07-10' && hottest.end >= '2010-07-15').toBe(true);
    expect(extremeSeason(d.dates, d.tmin, 'cold')).toContain(1);
  });
});

describe('compound events and climate cycles', () => {
  it('sees dependence between heat and dryness only where there is one', () => {
    const free = hotDryMonths(weather(21, 1981, 2020)).dependence;
    expect(free.range[0]).toBeLessThan(1);
    expect(free.range[1]).toBeGreaterThan(1);
    const linked = hotDryMonths(weather(22, 1981, 2020, { hotDry: 3 })).dependence;
    expect(linked.ratio).toBeGreaterThan(free.ratio);
  });
  it('recovers the lag of a planted link', () => {
    const next = normals(31);
    const cycle = ar1(next, 552, 0.92);
    const months = cycle.map((_, i) => `${1981 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
    const noise = () => ar1(next, 552, 0.92);
    const data: CycleData = { source: '', downloadedAt: '', base: [1991, 2020], first: '1981-01', indices: { nino34: cycle, dmi: noise(), tna: noise(), soi: noise(), nao: noise() } };
    const r = linkToCycles(months, cycle.map((_, i) => 2 * (cycle[i - 4] ?? 0) + 0.6 * next()), data, 'JJA');
    expect(r.strongest).toMatchObject({ cycle: 'nino34' });
    expect(Math.abs(r.strongest!.lag - 4)).toBeLessThanOrEqual(1);
    expect(r.strongest!.pAdjusted).toBeLessThan(0.001);
    expect(r.phases[2].mean).toBeGreaterThan(r.phases[0].mean);
  });
  it('is not fooled by two trends', () => {
    const next = normals(8);
    const x = Array.from({ length: 40 }, (_, i) => i + next());
    const y = Array.from({ length: 40 }, (_, i) => 2 * i + next());
    expect(Math.abs(persistentCorrelation(x, y)!.r)).toBeLessThan(0.5);
  });
});

describe('extremes and global warming', () => {
  it('fits the same GEV as SciPy', () => {
    const p = fitGevWithWarming(ref.gev_shift.x, ref.gev_shift.t, 'shift');
    ref.gev_shift.params.forEach((v: number, i: number) => expect(p[i]).toBeCloseTo(v, 2));
  });
  it('return level and probability are inverse', () => {
    for (const model of ['shift', 'scale'] as const) {
      const p: [number, number, number, number] = [40, 1.5, 0.3, -0.1];
      expect(exceedance(p, returnLevel(p, 0.02, -1, model), -1, model)).toBeCloseTo(0.02, 8);
    }
  });
  it('says a planted warming made heat more likely and cold nights less so', () => {
    const next = normals(41);
    const years = Array.from({ length: 45 }, (_, i) => 1981 + i);
    const global = { source: '', downloadedAt: '', years: Array.from({ length: 60 }, (_, i) => 1966 + i), values: Array.from({ length: 60 }, (_, i) => 0.02 * i) };
    const x = years.map((_, i) => 38 + 0.04 * i + next());
    const heat = attribute('hot-day', years, x, global, { year: 2025, value: 41 }, { compareWith: 0, draws: 100 });
    expect(heat.ratio.value).toBeGreaterThan(2);
    expect(heat.intensity.value).toBeGreaterThan(1);
    expect(heat.difference).toBeCloseTo(1.15, 2);
    const cold = attribute('cold-night', years, x.map((v) => v - 40), global, { year: 2025, value: -2 }, { compareWith: 0, draws: 100 });
    expect(cold.ratio.value).toBeLessThan(1);
    expect(cold.intensity.value).toBeGreaterThan(1);
  });
});

describe('projections', () => {
  const meta: ProjectionMeta = JSON.parse(readFileSync('public/data/cmip6/meta.json', 'utf8'));
  it('has one run per centre, files of the stated size, and plausible warming', () => {
    expect(meta.models).toHaveLength(16);
    const cells = meta.models.length * meta.periods.length * meta.seasons.length * meta.cells.length;
    for (const v of ['tas', 'pr']) for (const s of meta.scenarios) expect(readFileSync(`public/data/cmip6/${v}_${s}.bin`).length).toBe(2 * cells);
    const last = (s: 'ssp126' | 'ssp245' | 'ssp585') => meta.global_warming[s].map((w) => w[2]).sort((a, b) => a - b)[8];
    expect(last('ssp126')).toBeLessThan(last('ssp245'));
    expect(last('ssp245')).toBeLessThan(last('ssp585'));
    expect(modelsWithinAssessedRange(meta).filter(Boolean).length).toBeGreaterThanOrEqual(10);
  });
  it('finds the cell of a place', () => {
    const [cell] = modelCells(meta, { lat: 23.8, lon: 90.4 });
    const id = meta.cells[cell.index];
    expect([Math.floor(id / 144) * 2.5 - 90, (id % 144) * 2.5 - 180]).toEqual([22.5, 90]);
    expect(modelCells(meta, { lat: 0, lon: -140 })).toEqual([]);
  });
  it('summarizes the spread', () => {
    const c = summarizeChange([-1, 1, 2, 3, 4], 'ssp245', [2041, 2060], 'annual');
    expect(c.median).toBe(2);
    expect(c.agreement).toBe(0.8);
  });
});

describe('trend of yearly values', () => {
  it('gives a range around the slope, and nothing for a short record', () => {
    const next = normals(2);
    const t = yearlyTrend(Array.from({ length: 40 }, (_, i) => 0.1 * i + next()))!;
    expect(t.range[0]).toBeLessThan(t.perDecade);
    expect(t.range[1]).toBeGreaterThan(t.perDecade);
    expect(t.perDecade).toBeCloseTo(1, 0);
    expect(yearlyTrend([1, 2, 3])).toBeNull();
    expect(yearlyTrend(new Array(30).fill(0))!.p).toBe(1);
  });
});
