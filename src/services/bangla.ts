/**
 * The main findings in Bangla. They are written from the computed numbers,
 * not translated from the English text, so both say the same thing.
 */
import type { AirResult } from './climate/air';
import type { AttributionResult } from './climate/attribution';
import type { Batch } from './climate/batch';
import type { CausalResult } from './climate/causal';
import type { CompoundResult } from './climate/compound';
import type { CropResult } from './climate/crops';
import type { CycleResult } from './climate/cycles';
import type { Multiverse } from './climate/multiverse';
import type { Agreement } from './climate/datasets';
import type { DroughtResult } from './climate/drought';
import type { IndexRow, SpellResult } from './climate/extremes';
import type { RankedArea, TrendMap } from './climate/maps';
import type { ProjectionResult } from './climate/projections';
import type { Comparison } from './climate/stations';
import type { YearlyTrend } from './climate/trend';
import type { AutoMlResponse, FloodResponse } from './phase2Api';

const DIGITS = '০১২৩৪৫৬৭৮৯';
export const toBanglaDigits = (text: string) => text.replace(/\d/g, (d) => DIGITS[Number(d)]);
export const fromBanglaDigits = (text: string) => text.replace(/[০-৯]/g, (d) => String(DIGITS.indexOf(d)));

const num = (v: number, digits = Math.abs(v) < 0.1 ? 3 : 2) => toBanglaDigits(v.toFixed(digits));
const signed = (v: number, digits?: number) => `${v > 0 ? '+' : ''}${num(v, digits)}`;
const text = (v: string | number) => toBanglaDigits(String(v));
const range = (r: readonly [number, number], digits?: number) => `${signed(r[0], digits)} থেকে ${signed(r[1], digits)}`;
const pValue = (p: number) => (p < 0.001 ? 'p < ০.০০১' : `p = ${num(p, 3)}`);
const percent = (share: number) => `${num(share * 100, 0)}%`;

const UNITS: Record<string, string> = {
  '°C': '°সে', 'mm/day': 'মিমি/দিন', mm: 'মিমি', days: 'দিন', 'per year': 'টি (বছরে)', 'mm per month': 'মিমি (মাসে)', '°C days': '°সে-দিন',
};
const unitBn = (u: string) => UNITS[u] ?? u;

const NAMES: [RegExp, string][] = [
  [/satellite.*(rain|precip)|imerg/i, 'স্যাটেলাইটে মাপা বৃষ্টিপাত'],
  [/rain|precipitation/i, 'বৃষ্টিপাত'],
  [/sea.*(temperature)|sst/i, 'সমুদ্রপৃষ্ঠের তাপমাত্রা'],
  [/land surface temperature/i, 'ভূপৃষ্ঠের তাপমাত্রা'],
  [/maximum temperature/i, 'দিনের সর্বোচ্চ তাপমাত্রা'],
  [/minimum temperature/i, 'দিনের সর্বনিম্ন তাপমাত্রা'],
  [/temperature/i, 'তাপমাত্রা'],
  [/soil/i, 'মাটির আর্দ্রতা'],
  [/ndvi|vegetation/i, 'উদ্ভিদের সবুজতা (NDVI)'],
  [/humidity/i, 'আর্দ্রতা'],
  [/wind/i, 'বাতাসের গতি'],
  [/snow/i, 'তুষার'],
];
export const nameBn = (name: string) => NAMES.find(([pattern]) => pattern.test(name))?.[1] ?? name;

const change = (perDecade: number, limits: readonly [number, number], p: number, unit: string) =>
  `প্রতি দশকে ${signed(perDecade)} ${unitBn(unit)} (৯৫% সীমা ${range(limits)}, ${pValue(p)})`;

export function banglaTrend(name: string, unit: string, perDecade: number, limits: [number, number], p: number, start: string, end: string): string[] {
  const n = nameBn(name);
  return [
    p < 0.05 ? `${n} স্পষ্টভাবে ${perDecade > 0 ? 'বাড়ছে' : 'কমছে'}।` : `${n}-এ কোনো স্পষ্ট দীর্ঘমেয়াদি পরিবর্তন পাওয়া যায়নি।`,
    `হিসাব: ${change(perDecade, limits, p, unit)}, সময়কাল ${text(start)} থেকে ${text(end)}।`,
  ];
}

const droughtBn = (v: number) => (v <= -2 ? 'চরম খরা' : v <= -1.5 ? 'তীব্র খরা' : v <= -1 ? 'মাঝারি খরা' : v < 1 ? 'স্বাভাবিকের কাছাকাছি' : 'স্বাভাবিকের চেয়ে ভেজা');

export function banglaDrought(r: DroughtResult): string[] {
  const worst = r.events.length ? r.events.reduce((a, b) => (b.severity > a.severity ? b : a)) : null;
  const name = `${r.index.toUpperCase()}-${text(r.scale)}`;
  return [
    r.latest
      ? `${text(r.latest.month)} মাসে ${name} সূচক ${num(r.latest.value)} (৯০% সীমা ${range(r.latest.range)}): বছরের এই সময়ের তুলনায় ${droughtBn(r.latest.value)}।`
      : `সাম্প্রতিক মাসের জন্য ${name} হিসাব করা যায়নি।`,
    `${text(r.months[0])} থেকে ${text(r.events.length)}টি খরা হয়েছে, যেখানে সূচক -১ বা তার নিচে নেমেছে।`,
    ...(worst ? [`সবচেয়ে তীব্র খরা চলেছে ${text(worst.months)} মাস, ${text(worst.start)} থেকে ${text(worst.end)}${worst.ended ? '' : ' (এখনো শেষ হয়নি)'}; সর্বনিম্ন মান ${num(worst.peak)}।`] : []),
  ];
}

const SPELL_ROWS: Record<string, string> = { number: 'বছরে ঘটনার সংখ্যা', days: 'বছরে মোট দিন', longest: 'সবচেয়ে লম্বা ঘটনা', load: 'মোট তীব্রতা' };

export function banglaSpells(r: SpellResult, since: string): string[] {
  const heat = r.options.kind === 'heat';
  const name = heat ? 'তাপপ্রবাহ' : 'শৈত্যপ্রবাহ';
  const worst = r.spells.length ? r.spells.reduce((a, b) => (b.days * b.excess > a.days * a.excess ? b : a)) : null;
  const clear = r.rows.filter((x) => x.trend && x.trend.pAdjusted < 0.05);
  return [
    `${text(since)} সাল থেকে ${text(r.spells.length)}টি ${name} হয়েছে।`,
    ...(worst ? [`সবচেয়ে তীব্রটি ছিল ${text(worst.start)} থেকে ${text(worst.end)} (${text(worst.days)} দিন), ${heat ? 'সর্বোচ্চ' : 'সর্বনিম্ন'} তাপমাত্রা ${num(worst.peak, 1)} °সে।`] : []),
    ...(clear.length
      ? clear.map((x) => `${SPELL_ROWS[x.id] ?? x.name}: ${change(x.trend!.perDecade, x.trend!.range, x.trend!.pAdjusted, x.unit)}।`)
      : [`${name} বাড়ছে বা কমছে, এমন কোনো স্পষ্ট প্রমাণ নেই।`]),
  ];
}

export function banglaExtremes(rows: IndexRow[], first: number, last: number): string[] {
  const tested = rows.filter((x) => x.trend);
  const clear = tested.filter((x) => x.trend!.pAdjusted < 0.05);
  return [
    `${text(first)}-${text(last)} সময়ে ${text(tested.length)}টি আন্তর্জাতিক চরম আবহাওয়া সূচকের মধ্যে ${text(clear.length)}টিতে স্পষ্ট পরিবর্তন আছে।`,
    ...clear.slice(0, 8).map((x) => `${x.id}: ${change(x.trend!.perDecade, x.trend!.range, x.trend!.pAdjusted, x.unit)}।`),
  ];
}

const CYCLES_BN: Record<string, string> = { nino34: 'এল নিনো (Niño 3.4)', dmi: 'ভারত মহাসাগর ডাইপোল' };

export function banglaCycles(target: string, r: CycleResult, cycleName: string): string[] {
  const best = r.strongest!;
  const clear = r.links.filter((l) => l.pAdjusted < 0.05);
  const cycle = CYCLES_BN[best.cycle] ?? cycleName;
  return clear.length
    ? [`${nameBn(target)}-এর সঙ্গে সবচেয়ে জোরালো সম্পর্ক ${cycle}-এর${best.lag ? ` (${text(best.lag)} মাস আগের)` : ''}: সহসম্বন্ধ ${signed(best.r)} (৯৫% সীমা ${range(best.range)}, ${pValue(best.pAdjusted)})। সম্পর্ক মানেই কারণ নয়।`]
    : [`${text(r.links.length)}টি সম্ভাব্য সম্পর্কের কোনোটিই স্পষ্ট নয়।`];
}

export function banglaCompound(r: CompoundResult): string[] {
  const { dependence: d, trend: t } = r;
  return [
    `একই মাসে গরম ও শুষ্ক আবহাওয়া কাকতালীয়ভাবে যতবার হওয়ার কথা, হয়েছে তার ${num(d.ratio)} গুণ (৯৫% সীমা ${num(d.range[0])} থেকে ${num(d.range[1])})।`,
    ...(t ? [`${t.p < 0.05 ? `এমন মাস স্পষ্টভাবে ${t.perDecade > 0 ? 'বাড়ছে' : 'কমছে'}` : 'এমন মাসের সংখ্যায় স্পষ্ট পরিবর্তন নেই'}: ${change(t.perDecade, t.range, t.p, 'days').replace('দিন', 'মাস')}।`] : []),
  ];
}

const SCENARIOS_BN: Record<string, string> = { ssp126: 'কম নিঃসরণ (SSP1-2.6)', ssp245: 'মাঝারি নিঃসরণ (SSP2-4.5)', ssp585: 'খুব বেশি নিঃসরণ (SSP5-8.5)' };

export function banglaProjections(r: ProjectionResult, season: string): string[] {
  const last = r.meta.periods[r.meta.periods.length - 1];
  const find = (list: ProjectionResult['rain'], s: string) => list.find((c) => c && c.scenario === s && c.season === season && c.period[0] === last[0]);
  return r.meta.scenarios.flatMap((s) => {
    const t = find(r.temperature, s);
    const p = find(r.rain, s);
    if (!t) return [];
    return [`${SCENARIOS_BN[s]}, ${text(last[0])}-${text(last[1])}: তাপমাত্রা ${signed(t.median, 1)} °সে (সম্ভাব্য সীমা ${range(t.likely, 1)})${p ? `; বৃষ্টিপাত ${signed(p.median, 0)}% (সম্ভাব্য সীমা ${range(p.likely, 0)}%)` : ''}।`];
  });
}

export function banglaAttribution(r: AttributionResult): string[] {
  const clear = r.ratio.range[0] > 1 || r.ratio.range[1] < 1;
  const times = (v: number) => (v > 1000 ? '১০০০-এর বেশি' : num(v, v < 10 ? 1 : 0));
  return [
    clear
      ? `${text(r.event.year)} সালের ঘটনাটি এখন ${num(r.difference, 1)} °সে ঠান্ডা পৃথিবীর তুলনায় ${times(r.ratio.value)} গুণ সম্ভাব্য (৯৫% সীমা ${times(r.ratio.range[0])} থেকে ${times(r.ratio.range[1])})।`
      : `${text(r.event.year)} সালের ঘটনাটির সম্ভাবনা ${num(r.difference, 1)} °সে ঠান্ডা পৃথিবীর তুলনায় স্পষ্টভাবে বদলায়নি (৯৫% সীমা ${times(r.ratio.range[0])} থেকে ${times(r.ratio.range[1])} গুণ)।`,
    'এই হিসাব দেখায় বৈশ্বিক উষ্ণতার সঙ্গে সম্ভাবনা কীভাবে বদলেছে; মানুষই এর কারণ, তা একা প্রমাণ করে না।',
  ];
}

export const banglaMap = (m: TrendMap, name: string, area: string): string[] => [
  `${area}: এলাকার ${percent(m.rising)} অংশে ${nameBn(name)} স্পষ্টভাবে বাড়ছে, ${percent(m.falling)} অংশে কমছে, আর ${percent(m.unclear)} অংশে স্পষ্ট পরিবর্তন নেই (${text(m.years[0])}-${text(m.years[1])})।`,
];

export function banglaRanking(rows: RankedArea[], name: string, unit: string): string[] {
  const describe = (r: RankedArea) => (r.trend ? `${r.name} (${change(r.trend.perDecade, r.trend.range, r.trend.pAdjusted, unit)})` : r.name);
  return [
    `${nameBn(name)} সবচেয়ে দ্রুত বেড়েছে: ${describe(rows[0])}। সবচেয়ে কম বেড়েছে বা কমেছে: ${describe(rows[rows.length - 1])}।`,
    rows[0].rankRange[1] === 1 ? 'প্রথম স্থানটি নিশ্চিত (অন্তত ৯৫% ক্ষেত্রে)।' : `প্রথম স্থানটি নিশ্চিত নয়: অনিশ্চয়তা ধরলে ${rows[0].name} ${text(rows[0].rankRange[0])} থেকে ${text(rows[0].rankRange[1])} নম্বরে থাকতে পারে।`,
  ];
}

export const banglaStation = (c: Comparison): string[] => [
  c.verdict === 'agree'
    ? 'দীর্ঘমেয়াদি পরিবর্তন নিয়ে স্টেশনের মাপ ও গ্রিড ডেটা একমত।'
    : c.verdict === 'disagree'
      ? 'দীর্ঘমেয়াদি পরিবর্তন নিয়ে স্টেশনের মাপ ও গ্রিড ডেটা একমত নয়।'
      : 'স্টেশনের মাপ ও গ্রিড ডেটা একমত কি না, এই তথ্য থেকে নিশ্চিত বলা যায় না।',
  `মাসে মাসে ওঠানামার সহসম্বন্ধ ${num(c.correlation)}; সাধারণ মাসিক ভুল ${num(c.meanAbsoluteError)}।`,
];

const AGREEMENT_BN: Record<Agreement['verdict'], string> = {
  agree: 'সব ডেটাসেটে একই দিকে স্পষ্ট পরিবর্তন আছে। এটি জোরালো সমর্থন।',
  direction: 'সব ডেটাসেট একই দিকে, কিন্তু সবগুলোতে পরিবর্তন স্পষ্ট নয়। সমর্থন মাঝারি।',
  unclear: 'ডেটাসেটগুলো পরস্পরবিরোধী নয়, তবে বিশ্বাসযোগ্য কোনো পরিবর্তনও দেখায় না।',
  disagree: 'পরিবর্তন নিয়ে ডেটাসেটগুলো একমত নয়। একটি মাত্র ডেটাসেট থেকে সিদ্ধান্ত নেবেন না।',
};
const trendLine = (t: YearlyTrend | null, unit: string) => (t ? change(t.perDecade, t.range, t.p, unit) : 'হিসাবের জন্য বছর কম');
export const banglaAgreement = (a: Agreement, unit: string): string[] => [AGREEMENT_BN[a.verdict], ...a.rows.map((r) => `${r.name}: ${trendLine(r.trend, unit)}।`)];

const MULTIVERSE_BN: Record<Multiverse['verdict'], string> = {
  robust: 'তথ্য, সময়কাল বা পদ্ধতি বদলালেও পরিবর্তনটি প্রায় একই থাকে। ফলটি মজবুত।',
  mostly: 'প্রায় সব বিশ্লেষণ একই দিকে, কিন্তু সবগুলোতে পরিবর্তন স্পষ্ট নয়।',
  depends: 'ফলটি নির্ভর করে কোন তথ্য, সময়কাল বা পদ্ধতি বেছে নেওয়া হয়েছে তার ওপর।',
  none: 'সব বিশ্লেষণ একসঙ্গে দেখলে স্পষ্ট কোনো পরিবর্তন পাওয়া যায় না।',
};
export const banglaMultiverse = (m: Multiverse, unit: string): string[] => [
  MULTIVERSE_BN[m.verdict],
  `${text(m.specs.length)}টি বিশ্লেষণের মাঝামাঝি ফল: প্রতি দশকে ${signed(m.median)} ${unitBn(unit)}; মাঝের ৯৫% ফল ${range(m.spread)}।`,
  `${percent(m.rising)} বিশ্লেষণে স্পষ্ট বৃদ্ধি, ${percent(m.falling)} বিশ্লেষণে স্পষ্ট হ্রাস।`,
];

export const banglaBatch = (b: Batch, names: Map<string, { name: string; unit: string }>): string[] => b.summaries.map((s) => {
  const { name, unit } = names.get(s.variable)!;
  if (s.tested === 0) return `${nameBn(name)}: কোনো জায়গার পরিবর্তন হিসাব করা যায়নি।`;
  const mean = s.together ? ` সব জায়গার গড়: ${change(s.together.perDecade, s.together.range, s.together.pAdjusted, unit)}।` : '';
  return `${nameBn(name)}: ${text(s.tested)}টি জায়গার মধ্যে ${text(s.rising)}টিতে স্পষ্ট বৃদ্ধি, ${text(s.falling)}টিতে স্পষ্ট হ্রাস।${mean}`;
});

export function banglaCausal(r: CausalResult, step: 'month' | 'year'): string[] {
  const clear = r.links.filter((l) => l.pAdjusted < 0.05).sort((a, b) => a.p - b.p);
  const unit = step === 'month' ? 'মাস' : 'বছর';
  if (clear.length === 0) return [`${text(r.links.length)}টি সম্ভাব্য সম্পর্ক পরীক্ষা করে স্পষ্ট কোনো সম্পর্ক পাওয়া যায়নি।`];
  return [
    `${text(r.links.length)}টি সম্ভাব্য সম্পর্কের মধ্যে ${text(clear.length)}টি স্পষ্ট।`,
    ...clear.slice(0, 6).map((l) => `${nameBn(r.names[l.from])} ${l.lag ? '→' : '–'} ${nameBn(r.names[l.to])}, ${l.lag ? `${text(l.lag)} ${unit} পরে` : `একই ${unit}ে (দিক জানা যায় না)`}: ${signed(l.strength)} (৯৫% সীমা ${range(l.range)})।`),
  ];
}

export const banglaAir = (r: AirResult): string[] => {
  const last = r.years.length - 1;
  return [
    ...(r.people > 0
      ? [
          `${text(r.years[last])} সালে এখানকার একজন মানুষ গড়ে প্রতি ঘনমিটারে ${num(r.perPerson[last], 1)} মাইক্রোগ্রাম সূক্ষ্ম ধূলিকণা (PM2.5) শ্বাসে নিয়েছেন। WHO-র নিরাপদ সীমা ৫।`,
          `${percent(1 - r.shares[last][0])} মানুষ WHO-র সীমার চেয়ে দূষিত বাতাসে থাকেন। প্রাপ্তবয়স্কদের স্বাভাবিক কারণে মৃত্যুর আনুমানিক ${percent(r.deaths[0])} থেকে ${percent(r.deaths[1])} এই বাড়তি দূষণের সঙ্গে সম্পর্কিত।`,
        ]
      : [`${text(r.years[last])} সালে গড় PM2.5 ছিল প্রতি ঘনমিটারে ${num(r.areaMean[last], 1)} মাইক্রোগ্রাম। WHO-র নিরাপদ সীমা ৫।`]),
    ...(r.trend ? [`পরিবর্তন: ${change(r.trend.perDecade, r.trend.range, r.trend.p, 'µg/m³')}।`] : []),
  ];
};

export function banglaCrops(r: CropResult): string[] {
  const helps = r.verdict === 'helps';
  return [
    helps ? `আবহাওয়া জানা থাকলে ফলনের অনুমান ${percent(r.gain)} বেশি নির্ভুল হয়।` : 'আবহাওয়া যোগ করলে ফলনের অনুমান স্পষ্টভাবে ভালো হয় না।',
    `মৌসুম ১ °সে বেশি গরম হলে ফলন বদলায় ${signed(r.warming.percent, 1)}% (৯৫% সীমা ${range(r.warming.range, 1)})।`,
    ...(r.next ? [`${text(r.next.year)} সালের অনুমান: হেক্টরে ${num(r.next.value)} টন (৯০% সীমা ${num(r.next.low)} থেকে ${num(r.next.high)})।`] : []),
  ];
}

export const banglaFlood = (r: FloodResponse): string[] => [
  `নতুন প্লাবিত এলাকা ${num(r.flood_km2)} বর্গকিমি, যা মানচিত্রের ${num(r.flood_pct, 1)}%। পানির সীমা ১ ডেসিবেল কম-বেশি ধরলে ${num(r.flood_range_km2[0])} থেকে ${num(r.flood_range_km2[1])} বর্গকিমি।`,
  `দুই ছবিতেই পানি (নদী, বিল): ${num(r.permanent_km2)} বর্গকিমি। গাছপালা ও দালানের নিচের পানি রাডারে ধরা পড়ে না, তাই আসল বন্যা সাধারণত আরও বড়।`,
];

export function banglaModel(r: AutoMlResponse): string[] {
  const score =
    r.task === 'classification'
      ? `আগে না দেখা ডেটায় নির্ভুলতা ${num(r.metrics.accuracy_pct, 0)}%, সাধারণ অনুমানে ${num(r.metrics.baseline_accuracy_pct, 0)}%`
      : `আগে না দেখা ডেটায় মডেলটি ওঠানামার ${num(100 * r.metrics.r2, 0)}% ব্যাখ্যা করে`;
  const verdict = { better: 'মডেলটি সাধারণ অনুমানের চেয়ে স্পষ্টভাবে ভালো', worse: 'মডেলটি সাধারণ অনুমানের চেয়ে খারাপ', no_clear_difference: 'মডেলটি সাধারণ অনুমানের চেয়ে স্পষ্টভাবে ভালো নয়', unclear: 'তুলনার জন্য পরীক্ষার ডেটা কম' }[r.verdict];
  return [`${r.target}: ${score}। ${verdict}।`];
}
