import React, { useEffect, useRef, useState } from 'react';
import { Copy, Download, FolderOpen, Trash2, Upload } from 'lucide-react';
import { useJob } from '../../hooks/useJob';
import { useRecords } from '../../hooks/useRecords';
import type { Explorer } from '../../hooks/useExplorer';
import { AlertRule, AlertState, checkRule, describeRule, loadRules, MAX_RULES, MEASURES, AlertMeasure, rulesFile, saveRules } from '../../services/alerts';
import { clearDownloads, savedDownloads } from '../../services/downloads';
import { EARTH_VARIABLES } from '../../services/nasaData';
import { buildNotebook, buildRScript } from '../../services/notebook';
import { deleteProject, listProjects, newProject, Project, projectFile, readProjectFile, saveProject } from '../../services/projects';
import { buildReport } from '../../services/report';
import { fileName, removeRecord, replaceRecords, saveFile, StoredRecord } from '../../services/results';
import { decodeView, encodeView, ViewState } from '../../services/viewLink';
import { APP_MODES } from '../Navbar';
import { Choice, Controls, Intro, NumberBox, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { Tabs } from '../ui/Tabs';

const BOX = 'w-full rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-silver-100';
const SMALL = 'inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-1.5 text-xs font-semibold text-silver-100 hover:bg-ink-800 disabled:opacity-50';
const linkTo = (hash: string) => `${window.location.origin}${window.location.pathname}${hash}`;

const RecordPicker: React.FC<{ records: StoredRecord[]; off: Set<string>; setOff: (v: Set<string>) => void }> = ({ records, off, setOff }) => (
  <fieldset className="space-y-2 rounded-2xl border border-ink-700 bg-ink-900 p-4">
    <legend className="px-1 text-sm font-semibold text-silver-100">Results from this visit</legend>
    {records.length === 0 && <p className="text-sm text-silver-300">Nothing yet. Every analysis you run appears here by itself.</p>}
    {records.map((r) => (
      <div key={r.id} className="flex items-start gap-3 border-t border-ink-700 pt-2 first-of-type:border-0">
        <label className="flex min-w-0 flex-1 items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 h-4 w-4 accent-gold-400" checked={!off.has(r.id)} onChange={() => { const next = new Set(off); if (!next.delete(r.id)) next.add(r.id); setOff(next); }} />
          <span className="min-w-0"><span className="block font-semibold text-silver-100">{r.title}</span><span className="block text-xs text-silver-500">{r.place}{r.figures.length > 0 && `, ${r.figures.length} ${r.figures.length === 1 ? 'figure' : 'figures'}`}</span></span>
        </label>
        <button type="button" className="p-1 text-silver-500 hover:text-silver-100" aria-label={`Remove ${r.title}, ${r.place}`} onClick={() => removeRecord(r.id)}><Trash2 className="h-4 w-4" aria-hidden /></button>
      </div>
    ))}
  </fieldset>
);

const ReportTab: React.FC<{ view: ViewState }> = ({ view }) => {
  const records = useRecords();
  const [off, setOff] = useState(new Set<string>());
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [notes, setNotes] = useState('');
  const chosen = records.filter((r) => !off.has(r.id));
  const name = title.trim() || `Climate analysis of ${view.place.name ?? 'one place'}`;
  return (
    <div className="space-y-4">
      <Intro title="Report and notebook">Puts your results into one document with methods, figures, data versions and references. The notebook holds the data and recomputes the trends, so a reviewer can check them without this app.</Intro>
      <RecordPicker records={records} off={off} setOff={setOff} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium text-silver-300"><span>Title</span><input className={BOX} maxLength={200} value={title} placeholder={name} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="space-y-1 text-xs font-medium text-silver-300"><span>Author (optional, stays on this device)</span><input className={BOX} maxLength={200} value={author} onChange={(e) => setAuthor(e.target.value)} /></label>
        <label className="space-y-1 text-xs font-medium text-silver-300 sm:col-span-2"><span>Your own notes (optional)</span><textarea className={BOX} rows={3} maxLength={10000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      </div>
      <div className="flex flex-wrap gap-3">
        <RunButton disabled={!chosen.length} onClick={() => saveFile(`${fileName('report', name)}.html`, buildReport(chosen, { title: name, author: author.trim(), notes: notes.trim(), link: linkTo(encodeView(view)) }), 'text/html;charset=utf-8')}><Download className="h-4 w-4" aria-hidden /> Report (HTML, print to PDF)</RunButton>
        <RunButton disabled={!chosen.length} onClick={() => saveFile(`${fileName('notebook', name)}.ipynb`, buildNotebook(chosen, name), 'application/x-ipynb+json')}><Download className="h-4 w-4" aria-hidden /> Python notebook</RunButton>
        <RunButton disabled={!chosen.length} onClick={() => saveFile(`${fileName('script', name)}.R`, buildRScript(chosen, name), 'text/plain;charset=utf-8')}><Download className="h-4 w-4" aria-hidden /> R script</RunButton>
      </div>
    </div>
  );
};

const ProjectsTab: React.FC<{ view: ViewState; onOpenView: (v: ViewState) => void }> = ({ view, onOpenView }) => {
  const records = useRecords();
  const [projects, setProjects] = useState<Project[]>([]);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [disk, setDisk] = useState<{ count: number; megabytes: number } | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  const refresh = () => {
    listProjects().then(setProjects).catch((e: Error) => setMessage(e.message));
    void savedDownloads().then(setDisk);
  };
  useEffect(refresh, []);
  const attempt = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      setMessage(done);
      refresh();
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  const variables = EARTH_VARIABLES.map((v) => v.id);
  const openProject = (p: Project) => {
    replaceRecords(p.records);
    const saved = p.view ? decodeView(p.view, APP_MODES, variables) : null;
    if (saved) onOpenView(saved);
    setMessage(`"${p.name}" is open: its ${p.records.length} results are back in Report and Ask.`);
  };
  return (
    <div className="space-y-4">
      <Intro title="Saved projects">A project keeps the place, the variable and all results with their figures, in this browser only. To share the results themselves, send the project file; a link opens the same view and computes it again.</Intro>
      <div className="grid gap-3 rounded-2xl border border-ink-700 bg-ink-900 p-4 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium text-silver-300"><span>Project name</span><input className={BOX} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="space-y-1 text-xs font-medium text-silver-300"><span>Note (optional)</span><input className={BOX} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <RunButton disabled={!name.trim()} onClick={() => void attempt(() => saveProject(newProject(name.trim(), note.trim(), view, records)), `Saved with ${records.length} results.`).then(() => { setName(''); setNote(''); })}>Save project</RunButton>
          <button type="button" className={SMALL} onClick={() => void attempt(() => navigator.clipboard.writeText(linkTo(encodeView(view))), 'Link copied.')}><Copy className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Copy link to this view</button>
          <button type="button" className={SMALL} onClick={() => file.current?.click()}><Upload className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Open a project file</button>
          <input ref={file} type="file" accept=".json,application/json" className="hidden" aria-label="Project file" onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (chosen) void attempt(async () => { const p = readProjectFile(await chosen.text(), APP_MODES, variables); await saveProject(p).catch(() => undefined); openProject(p); }, 'Project file opened.');
          }} />
        </div>
      </div>
      {message && <p role="status" className="text-sm text-silver-100">{message}</p>}
      <ul className="space-y-2">
        {projects.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <div className="min-w-0 flex-1 basis-60"><p className="font-semibold text-silver-100">{p.name}</p><p className="text-xs text-silver-500">{p.savedAt.slice(0, 10)}, {p.records.length} {p.records.length === 1 ? 'result' : 'results'}{p.note && `. ${p.note}`}</p></div>
            <button type="button" className={SMALL} onClick={() => openProject(p)}><FolderOpen className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Open</button>
            <button type="button" className={SMALL} onClick={() => saveFile(`${fileName('project', p.name)}.json`, projectFile(p), 'application/json')}><Download className="h-3.5 w-3.5 text-gold-400" aria-hidden /> File</button>
            <button type="button" className={SMALL} onClick={() => { if (window.confirm(`Delete the project "${p.name}" from this browser?`)) void attempt(() => deleteProject(p.id), 'Project deleted.'); }}><Trash2 className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Delete</button>
          </li>
        ))}
      </ul>
      {disk && disk.count > 0 && (
        <p className="flex flex-wrap items-center gap-3 text-sm text-silver-300">
          {disk.count} {disk.count === 1 ? 'download is' : 'downloads are'} kept in this browser{disk.megabytes >= 1 && ` (about ${disk.megabytes.toFixed(0)} MB in all)`}, so places you have seen open at once.
          <button type="button" className={SMALL} onClick={() => void attempt(clearDownloads, 'Saved downloads cleared. Projects are untouched.')}>Clear saved downloads</button>
        </p>
      )}
    </div>
  );
};

const AlertsTab: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const [rules, setRules] = useState<AlertRule[]>(loadRules);
  const [measure, setMeasure] = useState<AlertMeasure>('tmax');
  const [days, setDays] = useState<AlertRule['days']>(3);
  const [above, setAbove] = useState('above');
  const [threshold, setThreshold] = useState('38');
  const job = useJob<Record<string, AlertState | string>>();
  const { region } = explorer;
  const change = (next: AlertRule[]) => { setRules(next); saveRules(next); job.setResult(null); };
  const isUsable = threshold !== '' && region.hasCoordinates !== false && rules.length < MAX_RULES;
  const check = () =>
    job.run('Checking the newest days...', async ({ signal, progress }) => {
      const result: Record<string, AlertState | string> = {};
      for (const [i, r] of rules.entries()) {
        await progress(i, rules.length, `Checking ${r.name}...`);
        try {
          result[r.id] = (await checkRule(r, signal)) ?? 'The newest days are not complete yet.';
        } catch (e) {
          signal.throwIfAborted();
          result[r.id] = (e as Error).message;
        }
      }
      return result;
    });
  return (
    <div className="space-y-4">
      <Intro title="Alerts">Get told when a place passes a threshold. Rules can be checked here at any time. For daily emails, download the rules file and follow the short setup in docs/alerts.md of the project: emails need a mail account, whose password belongs in GitHub's secrets and never in this page.</Intro>
      <Controls>
        <Choice label="What" value={measure} onChange={setMeasure} options={(Object.keys(MEASURES) as AlertMeasure[]).map((v) => ({ value: v, label: MEASURES[v].name }))} />
        <Choice label="Over" value={days} onChange={setDays} options={([1, 3, 7, 30, 90] as const).map((v) => ({ value: v, label: v === 1 ? 'One day' : `${v} days (${measure === 'rain' ? 'total' : 'mean'})` }))} />
        <Choice label="Alert when" value={above} onChange={setAbove} options={[{ value: 'above', label: 'Above' }, { value: 'below', label: 'Below' }]} />
        <NumberBox label={`Threshold (${MEASURES[measure].unit})`} value={threshold} onChange={setThreshold} />
        <RunButton disabled={!isUsable} onClick={() => change([...rules, { id: crypto.randomUUID().slice(0, 8), name: region.name, latitude: +region.coordinates[0].toFixed(3), longitude: +region.coordinates[1].toFixed(3), measure, days, above: above === 'above', threshold: Number(threshold) }])}>Add for {region.name.split(',')[0]}</RunButton>
      </Controls>
      <ul className="space-y-2">
        {rules.map((r) => {
          const state = job.result?.[r.id];
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-ink-700 bg-ink-900 p-4">
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-semibold text-silver-100">{r.name}</p>
                <p className="text-sm text-silver-300">{describeRule(r)}</p>
                {typeof state === 'string' && <p className="text-sm text-silver-500">{state}</p>}
                {typeof state === 'object' && <p className={`text-sm font-semibold ${state.triggered ? 'text-gold-400' : 'text-silver-100'}`}>{state.triggered ? 'Threshold crossed' : 'Not crossed'}: {state.value.toFixed(1)} {MEASURES[r.measure].unit} on {state.day}</p>}
              </div>
              <button type="button" className={SMALL} onClick={() => change(rules.filter((x) => x.id !== r.id))}><Trash2 className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Remove</button>
            </li>
          );
        })}
      </ul>
      {rules.length > 0 && (
        <div className="flex flex-wrap gap-3">
          <RunButton disabled={job.running} onClick={() => void check()}>Check now</RunButton>
          <button type="button" className={SMALL} onClick={() => saveFile('rules.json', rulesFile(rules), 'application/json')}><Download className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Rules file for daily emails</button>
        </div>
      )}
      <JobStatus job={job} />
      <p className="text-xs leading-relaxed text-silver-500">NASA POWER runs a few days behind, so this is for keeping watch, not for emergencies. In danger, follow your national weather service.</p>
    </div>
  );
};

const TABS = [{ id: 'report', label: 'Report and notebook' }, { id: 'projects', label: 'Projects' }, { id: 'alerts', label: 'Alerts' }];

export const SharePanel: React.FC<{ explorer: Explorer; view: ViewState; onOpenView: (v: ViewState) => void; tab?: string; onTab: (tab: string) => void }> = ({ explorer, view, onOpenView, tab, onTab }) => {
  const active = TABS.find((t) => t.id === tab)?.id ?? 'report';
  return (
    <div className="space-y-5">
      <Tabs tabs={TABS} active={active} onChange={onTab} />
      {active === 'report' && <ReportTab view={view} />}
      {active === 'projects' && <ProjectsTab view={view} onOpenView={onOpenView} />}
      {active === 'alerts' && <AlertsTab explorer={explorer} />}
    </div>
  );
};

export default SharePanel;
