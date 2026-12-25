import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { useRecords } from '../../hooks/useRecords';
import { answer, Answer, Topic, TOPICS } from '../../services/questions';
import { Intro, RunButton } from '../ui/controls';

const EXAMPLES = ['Is it getting warmer here?', 'Which year was the hottest?', 'Is there a drought now?', 'তাপমাত্রা কি বাড়ছে?', 'এখন কি খরা চলছে?', 'ভবিষ্যতে কত গরম হবে?'];

export const AskPanel: React.FC<{ onOpen: (open: Topic['open']) => void }> = ({ onOpen }) => {
  const records = useRecords();
  const [question, setQuestion] = useState('');
  const [log, setLog] = useState<{ question: string; answer: Answer }[]>([]);
  const ask = (text: string) => {
    if (!text.trim()) return;
    setLog((l) => [{ question: text.trim(), answer: answer(text, records) }, ...l].slice(0, 20));
    setQuestion('');
  };
  const available = TOPICS.filter((t) => records.some((r) => r.kind === t.kind));
  return (
    <div className="space-y-5">
      <Intro title="Ask about your results">
        Ask in English or Bangla (ইংরেজি বা বাংলায় প্রশ্ন করুন). Every answer comes from an analysis you have already run in this visit. There is no chatbot behind it, so it never guesses: if something has not been computed, it says so.
      </Intro>
      <form className="flex flex-col gap-3 sm:flex-row" onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <label className="flex-1">
          <span className="sr-only">Your question</span>
          <input value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} placeholder="Is it getting warmer here? / তাপমাত্রা কি বাড়ছে?" className="w-full rounded-xl border border-ink-700 bg-ink-900 px-4 py-2.5 text-base text-silver-100 placeholder:text-silver-500" />
        </label>
        <RunButton type="submit" disabled={!question.trim()}>Ask</RunButton>
      </form>
      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((x) => (
          <button key={x} type="button" onClick={() => ask(x)} className="rounded-lg border border-ink-700 px-3 py-1.5 text-sm text-silver-300 hover:bg-ink-800">{x}</button>
        ))}
      </div>
      <p className="text-sm text-silver-500">
        {available.length ? `Computed so far: ${available.map((t) => t.label).join('; ')}.` : 'Nothing has been computed yet. Open the Trend explorer or the Climate lab first.'}
      </p>
      <div aria-live="polite" className="space-y-4">
        {log.map(({ question: q, answer: a }, i) => (
          <article key={log.length - i} lang={a.language} className="space-y-3 rounded-2xl border border-ink-700 bg-ink-900 p-4 sm:p-5">
            <h3 className="font-semibold text-silver-100">{q}</h3>
            {a.missing && <p className="text-base leading-relaxed text-silver-300">{a.missing}</p>}
            {a.parts.map(({ record: r, lines }) => (
              <div key={r.id} className="space-y-1.5">
                {lines.map((l) => <p key={l} className="text-base leading-relaxed text-silver-100">{l}</p>)}
                {r.warning && <p lang="en" className="rounded-lg border border-gold-400 p-2 text-sm text-silver-100">{r.warning}</p>}
                <p lang="en" className="text-xs text-silver-500">From: {r.title}, {r.place}. {r.source}{r.downloadedAt && `, downloaded ${r.downloadedAt.slice(0, 10)}`}.</p>
              </div>
            ))}
            {a.topic && (
              <button type="button" onClick={() => onOpen(a.topic!.open)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gold-400 hover:text-gold-300">
                {a.language === 'bn' ? `খুলুন: ${a.topic.bangla}` : `Open: ${a.topic.label}`} <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
            )}
          </article>
        ))}
      </div>
    </div>
  );
};

export default AskPanel;
