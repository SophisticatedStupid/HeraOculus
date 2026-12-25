import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Copy, Download } from 'lucide-react';
import { Choice, Controls, RunButton } from '../ui/controls';
import { drawFigure, figureCsv, Panel } from '../../services/figures/layout';
import { Fonts, loadFonts } from '../../services/figures/font';
import { Palette, paletteFor } from '../../services/figures/palette';
import { POINTS_PER_MM, svgUrl, toPdf, toPng, toSvg } from '../../services/figures/scene';
import { fileName, saveFile } from '../../services/results';

interface FigureStudioProps {
  /** Null while nothing is chosen. */
  build: ((palette: Palette) => Panel[]) | null;
  caption: string;
  /** Short name for the files. */
  name: string;
  meaning?: 'warm' | 'wet';
}

const WIDTHS = [{ value: 89, label: 'One column, 89 mm' }, { value: 120, label: 'One and a half, 120 mm' }, { value: 183, label: 'Two columns, 183 mm' }, { value: 254, label: 'Slide, 254 mm' }];
const SHAPES = [{ value: 0.42, label: 'Flat' }, { value: 0.62, label: 'Normal' }, { value: 0.85, label: 'Tall' }];
const PAGE_MM = 247;

/** Preview, journal settings and downloads for one figure. */
export const FigureStudio: React.FC<FigureStudioProps> = ({ build, caption, name, meaning = 'warm' }) => {
  const [fonts, setFonts] = useState<Fonts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [widthMm, setWidth] = useState(183);
  const [perRow, setPerRow] = useState(2);
  const [shape, setShape] = useState(0.62);
  const [fontSize, setFontSize] = useState(8);
  const [titles, setTitles] = useState(true);
  const [grey, setGrey] = useState(false);
  const [dpi, setDpi] = useState(600);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let open = true;
    loadFonts().then((f) => open && setFonts(f), (e: Error) => open && setError(e.message));
    return () => { open = false; };
  }, []);

  const figure = useMemo(() => {
    if (!fonts || !build) return null;
    const panels = build(paletteFor(meaning, grey));
    const scene = drawFigure(panels, caption, fonts, { widthMm, perRow, shape, fontSize, titles });
    return { panels, scene, svg: toSvg(scene, fonts) };
  }, [fonts, build, caption, meaning, grey, widthMm, perRow, shape, fontSize, titles]);

  const heightMm = figure ? figure.scene.height / POINTS_PER_MM : 0;
  const save = async (kind: 'pdf' | 'svg' | 'png' | 'csv') => {
    if (!figure || !fonts) return;
    setError(null);
    const file = `${fileName('figure', name)}.${kind}`;
    try {
      if (kind === 'pdf') saveFile(file, toPdf(figure.scene, fonts) as Uint8Array<ArrayBuffer>, 'application/pdf');
      else if (kind === 'svg') saveFile(file, figure.svg, 'image/svg+xml');
      else if (kind === 'png') saveFile(file, await toPng(figure.scene, fonts, dpi), 'image/png');
      else saveFile(file, figureCsv(figure.panels), 'text/csv;charset=utf-8');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(caption);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('The browser did not allow copying. Select the text instead.');
    }
  };

  return (
    <div className="space-y-4">
      <Controls>
        <Choice label="Width" value={widthMm} options={WIDTHS} onChange={setWidth} />
        {figure && figure.panels.length > 1 && <Choice label="Panels side by side" value={perRow} options={[1, 2, 3].map((v) => ({ value: v, label: String(v) }))} onChange={setPerRow} />}
        <Choice label="Shape" value={shape} options={SHAPES} onChange={setShape} />
        <Choice label="Text size" value={fontSize} options={[6, 7, 8, 9, 10, 12].map((v) => ({ value: v, label: `${v} pt` }))} onChange={setFontSize} />
        <Choice label="Colours" value={grey ? 'grey' : 'colour'} options={[{ value: 'colour', label: 'Colour-blind safe' }, { value: 'grey', label: 'Greyscale' }]} onChange={(v) => setGrey(v === 'grey')} />
        <Choice label="Titles in the figure" value={titles ? 'yes' : 'no'} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No, only the caption' }]} onChange={(v) => setTitles(v === 'yes')} />
        <Choice label="PNG resolution" value={dpi} options={[{ value: 300, label: '300 dpi' }, { value: 600, label: '600 dpi' }]} onChange={setDpi} />
      </Controls>
      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-gold-400 bg-ink-950 p-3 text-sm text-silver-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-gold-400" aria-hidden /> {error}
        </p>
      )}
      {!build && <p className="rounded-xl border border-ink-700 bg-ink-900 p-4 text-sm text-silver-300">Choose at least one chart.</p>}
      {figure && (
        <>
          <div className="overflow-auto rounded-2xl border border-ink-700 bg-white p-2">
            <img src={svgUrl(figure.svg)} alt={caption} className="mx-auto h-auto w-full" style={{ maxWidth: `${widthMm * 5}px` }} />
          </div>
          <p className="text-xs text-silver-500">
            {widthMm} × {heightMm.toFixed(0)} mm.
            {heightMm > PAGE_MM && widthMm < 254 && ` This is taller than a journal page (about ${PAGE_MM} mm). Choose fewer charts, a flatter shape, or more panels side by side.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <RunButton onClick={() => void save('pdf')}><Download className="h-4 w-4" aria-hidden /> PDF</RunButton>
            {(['svg', 'png', 'csv'] as const).map((kind) => (
              <button key={kind} type="button" onClick={() => void save(kind)} className="inline-flex items-center gap-2 rounded-xl border border-ink-700 bg-ink-900 px-4 py-2 text-sm font-semibold text-silver-100 hover:bg-ink-800">
                <Download className="h-4 w-4 text-gold-400" aria-hidden /> {{ svg: 'SVG', png: `PNG, ${dpi} dpi`, csv: 'Numbers (CSV)' }[kind]}
              </button>
            ))}
          </div>
          <p className="text-xs text-silver-500">PDF and SVG stay sharp at any size, and can be edited in Illustrator or Inkscape. Use PNG for Word or slides.</p>
          <div className="space-y-2 rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-silver-100">Caption</h3>
              <button type="button" onClick={() => void copy()} className="inline-flex items-center gap-1.5 text-xs font-semibold text-gold-400 hover:text-gold-300">
                <Copy className="h-3.5 w-3.5" aria-hidden /> {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="text-sm leading-relaxed text-silver-300">{caption}</p>
          </div>
        </>
      )}
    </div>
  );
};

export default FigureStudio;
