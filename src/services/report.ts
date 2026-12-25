/** One self-contained HTML page with results, methods, figures and references, ready to print or save as PDF. */
import type { Cell, StoredRecord } from './results';

export interface ReportOptions {
  title: string;
  author: string;
  notes: string;
  /** Link that opens the same view in the app. */
  link?: string;
}

const APP_CITATION = 'HeraOculus (2026). Open-source climate analysis in the browser. https://github.com/SophisticatedStupid/HeraOculus';
const MAX_ROWS = 60;

/** Everything in a report can come from a file or a link of somebody else. */
export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const e = escapeHtml;
const cellText = (v: Cell) => (v === null ? '' : typeof v === 'number' ? String(+v.toPrecision(6)) : e(v));
const isPng = (url: string) => /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(url);

const STYLE = `
@page { size: A4; margin: 18mm; }
body { font: 11pt/1.5 Georgia, 'Noto Serif Bengali', serif; color: #1a1a1a; background: #fff; max-width: 46rem; margin: 2rem auto; padding: 0 1rem; }
h1 { font-size: 20pt; line-height: 1.25; margin: 0 0 .3rem; } h2 { font-size: 14pt; margin: 2rem 0 .3rem; border-bottom: 1px solid #999; padding-bottom: .2rem; } h3 { font-size: 11pt; margin: 1rem 0 .2rem; }
p, li { margin: .3rem 0; } .meta { color: #555; font-size: 9.5pt; } .warning { border: 1.5px solid #9a6700; padding: .5rem .8rem; }
figure { margin: 1rem 0; break-inside: avoid; } figure img { width: 100%; } figcaption { font-size: 9.5pt; color: #444; }
.scroll { overflow-x: auto; } table { border-collapse: collapse; font: 8.5pt/1.35 Arial, sans-serif; margin: .5rem 0; } th, td { border: 1px solid #bbb; padding: .15rem .4rem; text-align: left; } thead { display: table-header-group; } tr { break-inside: avoid; }
ol.references { font-size: 9.5pt; } @media print { body { margin: 0; max-width: none; padding: 0; } h2 { break-after: avoid; } }`;

export function buildReport(records: StoredRecord[], options: ReportOptions): string {
  const references = [...new Set(records.flatMap((r) => r.references))];
  let figure = 0;
  const section = (r: StoredRecord, i: number) => {
    const cited = r.references.map((x) => references.indexOf(x) + 1).sort((a, b) => a - b);
    const rows = r.table.rows;
    // A long table is shown by its end, which is the part people look for.
    const shown = rows.slice(-MAX_ROWS);
    return `
<section>
<h2>${i + 1}. ${e(r.title)}</h2>
<p class="meta">${e(r.place)}. Computed ${e(r.computedAt.slice(0, 10))}.</p>
${r.warning ? `<p class="warning"><strong>Warning.</strong> ${e(r.warning)}</p>` : ''}
<h3>Results</h3>
<ul>${r.findings.map((f) => `<li>${e(f)}</li>`).join('')}</ul>
${r.figures.filter(isPng).map((src) => `<figure><img src="${src}" alt="Chart: ${e(r.title)}, ${e(r.place)}"><figcaption>Figure ${++figure}. ${e(r.title)}, ${e(r.place)}.</figcaption></figure>`).join('')}
<h3>Method</h3>
<p>${e(r.method)}${cited.length ? ` [${cited.join(', ')}]` : ''}</p>
<h3>Data</h3>
<p>${e(r.source)}. Version: ${e(r.dataVersion ?? 'not stated by the source')}.${r.downloadedAt ? ` Downloaded ${e(r.downloadedAt.slice(0, 10))}.` : ''}</p>
${r.limits.length ? `<h3>Limits</h3><ul>${r.limits.map((l) => `<li>${e(l)}</li>`).join('')}</ul>` : ''}
${rows.length ? `<h3>Numbers</h3>${rows.length > MAX_ROWS ? `<p class="meta">Last ${MAX_ROWS} of ${rows.length} rows. The CSV and the notebook hold all of them.</p>` : ''}
<div class="scroll"><table><thead><tr>${r.table.columns.map((c) => `<th>${e(c)}</th>`).join('')}</tr></thead><tbody>${shown.map((row) => `<tr>${row.map((v) => `<td>${cellText(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
</section>`;
  };
  const sections = records.map(section).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(options.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${e(options.title)}</h1>
<p class="meta">${options.author ? `${e(options.author)}. ` : ''}${new Date().toISOString().slice(0, 10)}. Prepared with HeraOculus.</p>
${options.notes ? options.notes.split(/\n{2,}/).map((p) => `<p>${e(p)}</p>`).join('') : ''}
${records.length > 1 ? '<p>Each analysis below corrects for the many tests it runs itself, but not for the other analyses in this report. The more analyses are tried, the more likely it is that one of them looks clear by luck.</p>' : ''}
${sections}
<h2>References</h2>
<ol class="references">${references.map((r) => `<li>${e(r)}</li>`).join('')}</ol>
<h2>How to cite and repeat this</h2>
<p>${e(APP_CITATION)}. Please cite the data providers above as well.</p>
${options.link ? `<p>Open the same place and variable: <a href="${e(options.link)}">${e(options.link)}</a></p>` : ''}
<p class="meta">This report was written by software from computed numbers. It has not been peer reviewed.</p>
</body>
</html>
`;
}
