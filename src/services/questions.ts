/**
 * Answers questions in English or Bangla from finished analyses only.
 * There is no language model behind it: words are matched to a kind of
 * analysis, and the answer is what that analysis found. What has not been
 * computed is said to be missing.
 */
import type { AppMode } from '../components/Navbar';
import { fromBanglaDigits, nameBn, toBanglaDigits } from './bangla';
import type { StoredRecord } from './results';

export interface Topic {
  kind: string;
  label: string;
  bangla: string;
  words: RegExp;
  open: { mode: AppMode; tab?: string };
}

/** In order: the first match wins, so narrow topics come before wide ones. */
export const TOPICS: Topic[] = [
  { kind: 'attribution', label: 'Did warming change the odds of this event?', bangla: 'উষ্ণায়ন কি ঘটনাটির সম্ভাবনা বদলেছে?', words: /more likely|less likely|\bodds\b|because of climate|due to climate|caused by|did climate change|attribut|সম্ভাবনা|পরিবর্তনের কারণে|দায়ী/, open: { mode: 'climate', tab: 'attribution' } },
  { kind: 'projections', label: 'Future climate', bangla: 'ভবিষ্যতের জলবায়ু', words: /future|projection|scenario|\bssp|by 20[3-9]\d|in 20[3-9]\d|2100|end of (the|this) century|will (it|the|there|temperature|rain)|ভবিষ্য|২০[৩-৯]|শতাব্দীর শেষ/, open: { mode: 'climate', tab: 'future' } },
  { kind: 'compound-events', label: 'Hot and dry at the same time', bangla: 'একই সময়ে গরম ও শুষ্ক', words: /hot and dry|dry and hot|compound|at the same time|গরম ও (শুষ্ক|শুকনো)|গরম আর শুকনো|একসঙ্গে|একই সময়ে/, open: { mode: 'climate', tab: 'compound' } },
  { kind: 'heatwaves', label: 'Heatwaves', bangla: 'তাপপ্রবাহ', words: /heat ?-?waves?|hot spells?|তাপপ্রবাহ|দাবদাহ/, open: { mode: 'climate', tab: 'spells' } },
  { kind: 'cold-spells', label: 'Cold spells', bangla: 'শৈত্যপ্রবাহ', words: /cold ?-?(spells?|waves?|snaps?)|শৈত্যপ্রবাহ/, open: { mode: 'climate', tab: 'spells' } },
  { kind: 'drought', label: 'Drought', bangla: 'খরা', words: /drought|\bsp[e]?i\b|খরা|অনাবৃষ্টি/, open: { mode: 'climate', tab: 'drought' } },
  { kind: 'causal-links', label: 'What drives what?', bangla: 'কোনটি কোনটির কারণ?', words: /what (drives|causes|controls|influences)|\bdrivers?\b|causal|cause and effect|granger|pcmci|কারণ কী|কিসের প্রভাব|কারণ ও প্রভাব/, open: { mode: 'climate', tab: 'causes' } },
  { kind: 'climate-cycles', label: 'El Niño and other climate cycles', bangla: 'এল নিনো ও জলবায়ু চক্র', words: /el ni[nñ]o|la ni[nñ]a|\benso\b|dipole|\bcycles?\b|oscillation|নিনো|নিনা|ডাইপোল|চক্র/, open: { mode: 'climate', tab: 'cycles' } },
  { kind: 'flood-map', label: 'Flood map from radar', bangla: 'রাডার থেকে বন্যার মানচিত্র', words: /flood|inundat|বন্যা|প্লাবন/, open: { mode: 'maps', tab: 'flood' } },
  { kind: 'crop-yield', label: 'Crop yield', bangla: 'ফসলের ফলন', words: /crop|yield|harvest|\brice\b|wheat|ফসল|ফলন|ধান|গম/, open: { mode: 'climate', tab: 'crops' } },
  { kind: 'air-quality', label: 'Air quality and health', bangla: 'বায়ুর মান ও স্বাস্থ্য', words: /air quality|pollut|pm ?2\.?5|smog|বায়ু ?দূষণ|বায়ুর মান|দূষণ/, open: { mode: 'maps', tab: 'air' } },
  { kind: 'station-check', label: 'Comparison with a weather station', bangla: 'আবহাওয়া স্টেশনের সঙ্গে তুলনা', words: /station|স্টেশন/, open: { mode: 'evidence', tab: 'stations' } },
  { kind: 'multiverse', label: 'Does the trend hold whatever the method?', bangla: 'যেকোনো পদ্ধতিতেই কি ফল একই?', words: /multiverse|robust|sensitiv|fragile|depends? on the (method|period|year|dataset)|every (method|period)|other (methods|periods)|মাল্টিভার্স|পদ্ধতি|মজবুত/, open: { mode: 'evidence', tab: 'multiverse' } },
  { kind: 'dataset-agreement', label: 'Do the datasets agree?', bangla: 'ডেটাসেটগুলো কি একমত?', words: /datasets?|reliable|\btrust|নির্ভরযোগ্য|বিশ্বাস|ডেটাসেট|একমত/, open: { mode: 'evidence', tab: 'datasets' } },
  { kind: 'prediction-model', label: 'Machine learning model', bangla: 'মেশিন লার্নিং মডেল', words: /machine learning|\bmodel\b|accura|মডেল|মেশিন লার্নিং|নির্ভুল/, open: { mode: 'phase2' } },
  { kind: 'batch', label: 'Trends at many places', bangla: 'অনেক জায়গার পরিবর্তন', words: /batch|(many|several|all|list of|my) (my )?(places|cities|sites|stations|locations)|অনেক জায়গা|সব জায়গা/, open: { mode: 'maps', tab: 'batch' } },
  { kind: 'comparison', label: 'Comparison of areas', bangla: 'এলাকার তুলনা', words: /compar|\brank|which (country|state|district|division|area|region)|তুলনা|কোন (দেশ|জেলা|বিভাগ|এলাকা)/, open: { mode: 'maps', tab: 'compare' } },
  { kind: 'trend-map', label: 'Trend map', bangla: 'পরিবর্তনের মানচিত্র', words: /\bmap\b|\bwhere\b|which part|মানচিত্র|কোথায়|কোন অংশ/, open: { mode: 'maps', tab: 'trend-map' } },
  { kind: 'climate-extremes', label: 'Climate extremes indices', bangla: 'চরম আবহাওয়ার সূচক', words: /extremes?\b|etccdi|index|indices|heavy rain|চরম|সূচক|ভারী বৃষ্টি/, open: { mode: 'climate', tab: 'extremes' } },
  { kind: 'trend', label: 'Trend', bangla: 'দীর্ঘমেয়াদি পরিবর্তন', words: /trend|chang|ris(e|ing)|increas|decreas|fall(ing)?\b|warm|cool|hott?|cold|wett?|dri(er|est)|dry|rain|temperature|precipitation|soil|vegetation|ndvi|average|mean|পরিবর্তন|বাড়|বেড়|কম|গরম|ঠান্ডা|উষ্ণ|বৃষ্টি|তাপমাত্রা|মাটি|সবুজ|গাছ|শুষ্ক|শুকনো|গড়/, open: { mode: 'explorer' } },
];

/** Words for a variable, matched against the title of a result. */
const VARIABLES: [RegExp, RegExp][] = [
  [/rain|precipitation|wet|\bdr(y|ier|iest)\b|বৃষ্টি|শুষ্ক|শুকনো/, /rain|precipitation/i],
  [/temperature|warm|\bhot|cold|cool|তাপমাত্রা|গরম|ঠান্ডা|উষ্ণ/, /temperature/i],
  [/soil|মাটি/, /soil/i],
  [/vegetation|ndvi|green|সবুজ|গাছ/, /vegetation|ndvi/i],
];

const MOST = /hottest|warmest|highest|wettest|most|maximum|সবচেয়ে (বেশি|গরম|উষ্ণ)|সর্বোচ্চ/;
const LEAST = /coldest|coolest|lowest|driest|least|minimum|সবচেয়ে (কম|ঠান্ডা|শুষ্ক|শুকনো)|সর্বনিম্ন/;

export interface Answer {
  language: 'en' | 'bn';
  /** What the question was understood to be about. */
  topic: Topic | null;
  parts: { record: StoredRecord; lines: string[] }[];
  /** Said when there is nothing to answer from, with where to compute it. */
  missing: string | null;
}

/** Means of the years that have all twelve months. */
function wholeYears(record: StoredRecord): { year: number; mean: number }[] {
  const years = new Map<number, number[]>();
  for (const [month, value] of record.table.rows) {
    if (typeof month !== 'string' || typeof value !== 'number') continue;
    const year = Number(month.slice(0, 4));
    years.set(year, [...(years.get(year) ?? []), value]);
  }
  return [...years].filter(([, v]) => v.length === 12).map(([year, v]) => ({ year, mean: v.reduce((a, b) => a + b, 0) / 12 }));
}

function fromTable(record: StoredRecord, question: string, bn: boolean): string[] | null {
  const asked = [...question.matchAll(/\b(1[89]\d\d|20\d\d)\b/g)].map((m) => Number(m[1]));
  const most = MOST.test(question);
  const least = LEAST.test(question);
  if (!asked.length && !most && !least) return null;
  const years = wholeYears(record);
  if (!years.length) return null;
  const [, name, unit] = /^(.*) \(([^()]*)\)$/.exec(record.table.columns[1]) ?? [null, record.table.columns[1], ''];
  const number = (v: number) => (bn ? toBanglaDigits(v.toFixed(2)) : v.toFixed(2));
  const first = years[0].year;
  const last = years[years.length - 1].year;
  if (asked.length) {
    return asked.map((y) => {
      const found = years.find((v) => v.year === y);
      if (!found) return bn ? `${toBanglaDigits(String(y))} সালের পুরো বছরের তথ্য নেই।` : `There is no complete year of data for ${y}.`;
      const rank = years.filter((v) => v.mean > found.mean).length + 1;
      return bn
        ? `${toBanglaDigits(String(y))} সালে ${nameBn(name)}-এর গড় ছিল ${number(found.mean)} ${unit}; ${toBanglaDigits(String(years.length))} বছরের মধ্যে ওপর থেকে ${toBanglaDigits(String(rank))} নম্বর।`
        : `${name} averaged ${number(found.mean)} ${unit} in ${y}, number ${rank} from the top of ${years.length} years.`;
    });
  }
  const best = years.reduce((a, b) => ((most ? b.mean > a.mean : b.mean < a.mean) ? b : a));
  return [
    bn
      ? `${toBanglaDigits(String(first))}-${toBanglaDigits(String(last))} সময়ে ${nameBn(name)}-এর গড় ${most ? 'সবচেয়ে বেশি' : 'সবচেয়ে কম'} ছিল ${toBanglaDigits(String(best.year))} সালে: ${number(best.mean)} ${unit}।`
      : `Between ${first} and ${last}, the yearly mean of ${name} was ${most ? 'highest' : 'lowest'} in ${best.year}: ${number(best.mean)} ${unit}.`,
  ];
}

export function answer(question: string, records: StoredRecord[]): Answer {
  const language = /[\u0980-\u09ff]/.test(question) ? 'bn' : 'en';
  const bn = language === 'bn';
  // Letters such as য় and ড় can be typed in two ways; NFC makes them one.
  const text = question.normalize('NFC').toLowerCase();
  const matches = (t: Topic) => new RegExp(t.words.source.normalize('NFC')).test(text);
  const topic = TOPICS.find(matches) ?? null;
  if (!topic) {
    return {
      language, topic, parts: [],
      missing: bn
        ? 'প্রশ্নটি কোন হিসাব নিয়ে, তা বোঝা যায়নি। তাপমাত্রা, বৃষ্টি, খরা, তাপপ্রবাহ, এল নিনো বা ভবিষ্যৎ নিয়ে জিজ্ঞেস করুন।'
        : 'I could not tell which analysis this is about. Try asking about temperature, rain, drought, heatwaves, El Niño or the future.',
    };
  }
  const plain = fromBanglaDigits(text);
  const wanted = VARIABLES.find(([words]) => words.test(plain))?.[1];
  let found = records.filter((r) => r.kind === topic.kind);
  if (topic.kind === 'trend' && wanted) found = found.filter((r) => wanted.test(r.title));
  // A place named in the question narrows the answer to that place.
  const named = found.filter((r) => r.place.toLowerCase().split(/[^\p{L}\p{M}]+/u).some((word) => word.length > 3 && !['grid', 'cell', 'whole', 'area', 'with'].includes(word) && plain.includes(word)));
  if (named.length) found = named;
  found = found.slice(-3).reverse();
  if (!found.length) {
    return {
      language, topic, parts: [],
      missing: bn
        ? `"${topic.bangla}" এখনো হিসাব করা হয়নি, তাই উত্তর দেওয়া যাচ্ছে না। আগে হিসাবটি চালান, তারপর আবার জিজ্ঞেস করুন।`
        : `"${topic.label}" has not been computed${topic.kind === 'trend' && wanted ? ' for this variable' : ''} yet, so there is nothing to answer from. Run it first, then ask again.`,
    };
  }
  return {
    language, topic, missing: null,
    parts: found.map((record) => ({ record, lines: (topic.kind === 'trend' && fromTable(record, plain, bn)) || (bn && record.bangla?.length ? record.bangla : record.findings) })),
  };
}
