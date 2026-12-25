import React, { Suspense, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { Network, networkMarks } from '../../services/figures/network';
import type { Palette } from '../../services/figures/palette';
import { DIVERGING } from '../../theme/chart';
import { tokens } from '../../theme/tokens';
import { FigureContext } from '../ui/SeriesChart';

const FigureDialog = React.lazy(() => import('../Figures/FigureDialog'));
const FONT = 'Inter, system-ui, sans-serif';

/** Circles and arrows on the dark page. All its facts are also in the table of links. */
export const NetworkChart: React.FC<{ network: Network; title: string }> = ({ network, title }) => {
  const context = useContext(FigureContext);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [saving, setSaving] = useState(false);
  const height = width < 560 ? 360 : 440;
  const build = useCallback((palette: Palette) => [{ title, yLabel: '', layers: [], network: { ...network, positive: palette.high, negative: palette.low } }], [network, title]);

  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const node = canvas.current;
    const g = node?.getContext('2d');
    if (!node || !g || width === 0) return;
    const ratio = window.devicePixelRatio || 1;
    node.width = Math.round(width * ratio);
    node.height = Math.round(height * ratio);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, width, height);
    const measure = (text: string, size: number) => { g.font = `600 ${size}px ${FONT}`; return g.measureText(text).width; };
    const colors = { ink: tokens.silver100, quiet: tokens.silver500, paper: tokens.ink900, positive: DIVERGING[2], negative: DIVERGING[0] };
    for (const m of networkMarks(network, { left: 4, top: 4, width: width - 8, height: height - 8 }, width < 560 ? 11 : 13, measure, colors)) {
      if (m.kind === 'text') {
        g.font = `${m.bold ? 600 : 400} ${m.size}px ${FONT}`;
        g.textAlign = m.anchor === 'middle' ? 'center' : m.anchor ?? 'start';
        g.fillStyle = m.color ?? colors.ink;
        g.fillText(m.text, m.x, m.y);
        continue;
      }
      g.beginPath();
      if (m.kind === 'circle') g.arc(m.x, m.y, m.r, 0, 2 * Math.PI);
      else { m.points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); if (m.closed) g.closePath(); }
      if (m.fill) { g.fillStyle = m.fill; g.fill(); }
      if (m.stroke) { g.strokeStyle = m.stroke; g.lineWidth = m.width ?? 1; g.stroke(); }
    }
  }, [network, width, height]);
  return (
    <div>
      <div ref={box}><canvas ref={canvas} role="img" aria-label={`${title}. ${network.links.length} arrows; the table lists them.`} style={{ width: '100%', height }} className="block" /></div>
      <button type="button" onClick={() => setSaving(true)} className="mt-1 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-silver-300 hover:bg-ink-800 hover:text-silver-100">
        <ImageIcon className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Save as figure
      </button>
      {saving && <Suspense fallback={null}><FigureDialog chart={{ title, context, build }} onClose={() => setSaving(false)} /></Suspense>}
    </div>
  );
};
