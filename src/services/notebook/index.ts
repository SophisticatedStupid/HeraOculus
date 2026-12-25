/**
 * Python notebook and R script that recompute the trends of the chosen results.
 * The data travel inside the file, so it runs offline and gives the same answer
 * after the provider has revised its archive.
 */
import { recordCsv, StoredRecord } from '../results';
import pythonStats from './stats.py?raw';
import rStats from './stats.R?raw';

/** A JSON string is also a valid string literal in Python and R, whatever the text contains. */
const literal = (text: string) => JSON.stringify(text);
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/** Text for a Markdown cell or an R comment, without control over its layout. */
const plain = (text: string) => oneLine(text).replace(/[\\`*_[\]<>#|$]/g, '\\$&');

const csvOf = (r: StoredRecord) => recordCsv({ ...r, table: { columns: r.table.columns, rows: r.table.rows } });

function markdown(r: StoredRecord, n: number): string {
  return [
    `## ${n}. ${plain(r.title)}`,
    `**Place:** ${plain(r.place)}  `,
    `**Data:** ${plain(r.source)}. Version: ${plain(r.dataVersion ?? 'not stated by the source')}.${r.downloadedAt ? ` Downloaded ${r.downloadedAt.slice(0, 10)}.` : ''}`,
    ...(r.warning ? [`**Warning:** ${plain(r.warning)}`] : []),
    'What the app reported:',
    r.findings.map((f) => `- ${plain(f)}`).join('\n'),
    `**Method:** ${plain(r.method)}`,
    `**Limits:**\n${r.limits.map((l) => `- ${plain(l)}`).join('\n')}`,
    r.checks?.length
      ? 'The next cell recomputes these trends from the data and compares them with the numbers of the app.'
      : 'This cell holds the numbers behind the result. This notebook does not repeat the calculation itself.',
  ].join('\n\n');
}

const PYTHON_HELPERS = `import io

import matplotlib.pyplot as plt
import pandas as pd


def show(table, title):
    """Draws the first column of numbers when the first column is a year or a month."""
    first = table.columns[0]
    numbers = [c for c in table.columns[1:] if pd.api.types.is_numeric_dtype(table[c])]
    if first in ("Year", "Month", "Date") and numbers:
        x = pd.to_datetime(table[first].astype(str)) if first != "Year" else table[first]
        plt.figure(figsize=(9, 3))
        plt.plot(x, table[numbers[0]])
        plt.ylabel(numbers[0])
        plt.title(title)
        plt.tight_layout()
        plt.show()


def compare(table, checks):
    """Recomputes each trend and sets it next to the number of the app."""
    rows = []
    for c in checks:
        if c["method"] == "monthly":
            mine = monthly_trend(table[table.columns[0]].astype(str).tolist(), table[c["column"]])
        else:
            yearly = table.set_index(table.columns[0])[c["column"]]
            mine = yearly_trend(yearly.reindex(range(yearly.index.min(), yearly.index.max() + 1)))
        width = abs(c["high"] - c["low"]) + 0.002
        same = all(abs(mine[k] - c[k]) <= 0.01 * width + 0.0006 for k in ("per_decade", "low", "high")) and abs(mine["p"] - c["p"]) < 0.002
        rows.append({"column": c["column"], "app": c["per_decade"], "recomputed": mine["per_decade"], "low_95": mine["low"], "high_95": mine["high"], "p": mine["p"], "p_app": c["p"], "agrees": same})
    return pd.DataFrame(rows)
`;

const checksOf = (r: StoredRecord) =>
  (r.checks ?? []).map((c) => ({ column: c.column, method: c.method, per_decade: c.perDecade, low: c.low, high: c.high, p: c.p }));

/** Jupyter notebook (nbformat 4). */
export function buildNotebook(records: StoredRecord[], title: string): string {
  const cell = (kind: 'markdown' | 'code', source: string, id: string) => ({
    cell_type: kind,
    id,
    metadata: {},
    source: source.split(/(?<=\n)/),
    ...(kind === 'code' ? { execution_count: null, outputs: [] } : {}),
  });
  const cells = [
    cell('markdown', `# ${plain(title)}\n\nExported from HeraOculus on ${new Date().toISOString().slice(0, 10)}. Needs Python with numpy, scipy, pandas and matplotlib. The data are inside this file, so no download is needed.`, 'title'),
    cell('code', pythonStats, 'statistics'),
    cell('code', PYTHON_HELPERS, 'helpers'),
    ...records.flatMap((r, i) => [
      cell('markdown', markdown(r, i + 1), `text-${i + 1}`),
      cell(
        'code',
        [
          `table = pd.read_csv(io.StringIO(${literal(csvOf(r))}))`,
          `show(table, ${literal(r.title)})`,
          ...(r.checks?.length ? ['import json', '', `result = compare(table, json.loads(${literal(JSON.stringify(checksOf(r)))}))`, 'result'] : ['table.head()']),
        ].join('\n'),
        `data-${i + 1}`
      ),
    ]),
    cell('markdown', `## References\n\n${references(records).map((x) => `- ${plain(x)}`).join('\n')}`, 'references'),
  ];
  return JSON.stringify({ cells, metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } }, nbformat: 4, nbformat_minor: 5 }, null, 1);
}

const references = (records: StoredRecord[]) => [...new Set(records.flatMap((r) => r.references))];

export function buildRScript(records: StoredRecord[], title: string): string {
  const parts = [
    `# ${oneLine(title)}\n# Exported from HeraOculus on ${new Date().toISOString().slice(0, 10)}. Needs only base R. The data are inside this file.\n`,
    rStats,
    `compare <- function(table, checks) {
  do.call(rbind, lapply(checks, function(c) {
    if (c$method == "monthly") {
      mine <- monthly_trend(as.character(table[[1]]), table[[c$position]])
    } else {
      years <- min(table[[1]]):max(table[[1]])
      mine <- yearly_trend(table[[c$position]][match(years, table[[1]])])
    }
    app <- c(c$per_decade, c$low, c$high)
    same <- all(abs(mine[1:3] - app) <= 0.01 * (abs(c$high - c$low) + 0.002) + 0.0006) && abs(mine[["p"]] - c$p) < 0.002
    data.frame(column = c$column, app = c$per_decade, recomputed = mine[["per_decade"]], low_95 = mine[["low"]], high_95 = mine[["high"]], p = mine[["p"]], p_app = c$p, agrees = same)
  }))
}
`,
    ...records.map((r, i) =>
      [
        `# ---- ${i + 1}. ${oneLine(r.title)}, ${oneLine(r.place)} ----`,
        ...(r.warning ? [`# Warning: ${oneLine(r.warning)}`] : []),
        ...r.findings.map((f) => `# ${oneLine(f)}`),
        `# Data: ${oneLine(r.source)}; ${oneLine(r.dataVersion ?? 'version not stated')}`,
        // R limits one string to a length that a long table can pass, so each line is its own string.
        `table_${i + 1} <- read.csv(text = c(\n  ${csvOf(r).trimEnd().split('\n').map(literal).join(',\n  ')}\n), check.names = FALSE)`,
        ...(r.checks?.length
          ? [
              `result_${i + 1} <- compare(table_${i + 1}, list(\n${checksOf(r)
                .map((c) => `  list(column = ${literal(c.column)}, position = ${r.table.columns.indexOf(c.column) + 1}, method = ${literal(c.method)}, per_decade = ${c.per_decade}, low = ${c.low}, high = ${c.high}, p = ${c.p})`)
                .join(',\n')}\n))`,
              `print(result_${i + 1})`,
            ]
          : [`print(head(table_${i + 1}))`]),
        '',
      ].join('\n')
    ),
    `# References\n${references(records).map((x) => `# ${oneLine(x)}`).join('\n')}\n`,
  ];
  return parts.join('\n');
}
