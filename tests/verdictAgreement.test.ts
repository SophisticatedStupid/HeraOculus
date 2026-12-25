import { expect, it } from 'vitest';
import { analyzeTrend, processTimeSeries } from '../src/services/statistics';

it('never reports a detected trend whose own 95% range includes no change', () => {
  let state = 7;
  const uniform = () => ((state = (state * 1664525 + 1013904223) >>> 0) + 0.5) / 4294967296;
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  let disagreements = 0;
  let detected = 0;
  for (let k = 0; k < 150; k++) {
    let noise = normal();
    const series = Array.from({ length: 108 }, (_, i) => {
      noise = 0.5 * noise + normal();
      return { date: `${2018 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, value: 20 + noise + 0.01 * i };
    });
    const r = analyzeTrend(processTimeSeries(series), 'lst_night', 'Night', '°C', 'here', [0, 0]);
    const [low, high] = r.slopeRangePerDecade!;
    const strong = !/^(Not|Marginally) /.test(r.significanceLevel);
    if (strong) {
      detected++;
      expect(low * high).toBeGreaterThan(0);
    } else if (r.mkPValue < 0.05) {
      disagreements++;
      expect(r.significanceLevel).toBe('Marginally Significant');
      expect(r.plainEnglishVerdict).toContain('includes no change');
    }
  }
  expect(disagreements).toBeGreaterThan(0);
  expect(detected).toBeGreaterThan(10);
});
