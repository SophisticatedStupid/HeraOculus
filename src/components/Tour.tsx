import React, { useEffect, useRef, useState } from 'react';
import type { AppMode } from './Navbar';

interface Step {
  mode: AppMode;
  /** Element to point at; without it on the page (a small screen), the text stands alone. */
  target?: string;
  title: string;
  text: string;
}

const STEPS: Step[] = [
  { mode: 'explorer', target: '[data-tour="variable"]', title: '1. Choose what to look at', text: 'Temperature, rain, vegetation and more. Each card says which satellite or model the data come from.' },
  { mode: 'explorer', target: '[data-tour="place"]', title: '2. Choose where', text: 'Click a point on the map, or switch to a whole country, state or river basin. You can also upload your own shapefile.' },
  { mode: 'explorer', target: '[data-tour="result"]', title: '3. Read the answer', text: 'The chart shows the data and the trend. Look at the 95% range: if it includes zero, the change is not clear.' },
  { mode: 'climate', target: '[data-tour="nav-climate"]', title: '4. Go deeper', text: 'Drought, heatwaves, extremes, El Niño, future climate, and how warming changed the odds of an event.' },
  { mode: 'maps', target: '[data-tour="nav-maps"]', title: '5. See the whole area', text: 'Trends on a map, year-by-year animation, and a fair ranking of areas.' },
  { mode: 'evidence', target: '[data-tour="nav-evidence"]', title: '6. Check before you trust', text: 'Compare the data with a real weather station and with other datasets. Do this before you publish anything.' },
  { mode: 'ask', target: '[data-tour="nav-ask"]', title: '7. Ask in your own words', text: 'English or Bangla. Answers come only from what you have computed.' },
  { mode: 'share', target: '[data-tour="nav-share"]', title: '8. Share your work', text: 'A report with methods and references, a notebook others can run, saved projects, and alerts.' },
];

const SEEN = 'heraoculus-tour-seen';
export const hasSeenTour = () => { try { return localStorage.getItem(SEEN) !== null; } catch { return true; } };
export const markTourSeen = () => { try { localStorage.setItem(SEEN, '1'); } catch { /* private window */ } };

export const Tour: React.FC<{ onMode: (mode: AppMode) => void; onClose: () => void }> = ({ onMode, onClose }) => {
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<DOMRect | null>(null);
  const next = useRef<HTMLButtonElement | null>(null);
  const step = STEPS[index];

  useEffect(() => onMode(step.mode), [index]);
  useEffect(() => {
    const find = () => {
      const el = step.target ? document.querySelector(step.target) : null;
      const rect = el?.getBoundingClientRect();
      setBox(rect && rect.width > 0 ? rect : null);
    };
    // The page may still be opening another tool.
    const timer = setTimeout(() => {
      document.querySelector(step.target ?? '')?.scrollIntoView({ block: 'center' });
      find();
      next.current?.focus();
    }, 150);
    window.addEventListener('scroll', find, { passive: true });
    window.addEventListener('resize', find);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', find);
      window.removeEventListener('resize', find);
    };
  }, [index]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      {box && (
        <div aria-hidden className="pointer-events-none fixed z-[1100] rounded-2xl border-2 border-gold-400" style={{ left: box.left - 6, top: box.top - 6, width: box.width + 12, height: box.height + 12 }} />
      )}
      <div role="dialog" aria-labelledby="tour-title" className="fixed inset-x-4 bottom-4 z-[1101] mx-auto max-w-md space-y-3 rounded-2xl border border-gold-400 bg-ink-900 p-5 shadow-2xl shadow-black">
        <h2 id="tour-title" className="font-display text-lg font-semibold text-silver-100">{step.title}</h2>
        <p className="text-sm leading-relaxed text-silver-300">{step.text}</p>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onClose} className="mr-auto rounded-lg px-2 py-1.5 text-sm text-silver-300 hover:text-silver-100">Close</button>
          <span className="text-xs text-silver-500">{index + 1} of {STEPS.length}</span>
          {index > 0 && <button type="button" onClick={() => setIndex(index - 1)} className="rounded-lg border border-ink-700 px-3 py-1.5 text-sm text-silver-100">Back</button>}
          <button ref={next} type="button" onClick={() => (index + 1 < STEPS.length ? setIndex(index + 1) : onClose())} className="rounded-lg bg-gold-400 px-3 py-1.5 text-sm font-semibold text-ink-950">{index + 1 < STEPS.length ? 'Next' : 'Done'}</button>
        </div>
      </div>
    </>
  );
};

export default Tour;
