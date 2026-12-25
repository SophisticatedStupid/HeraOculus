import { useCallback, useEffect, useRef, useState } from 'react';

export interface JobContext {
  signal: AbortSignal;
  /** Throws once the job is cancelled, and lets the page redraw. */
  progress: (done: number, total: number, message: string) => Promise<void>;
}

export interface JobState {
  running: boolean;
  message: string;
  /** 0 to 1, or null while the length is unknown. */
  fraction: number | null;
  error: string | null;
}

const IDLE: JobState = { running: false, message: '', fraction: null, error: null };

/** One long task at a time, with progress and a real cancel. Starting a new one cancels the last. */
export function useJob<T>() {
  const [state, setState] = useState<JobState>(IDLE);
  const [result, setResult] = useState<T | null>(null);
  const current = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setState(IDLE);
  }, []);

  const run = useCallback(async (message: string, work: (job: JobContext) => Promise<T>) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setResult(null);
    setState({ running: true, message, fraction: null, error: null });
    const isCurrent = () => current.current === controller;
    try {
      const value = await work({
        signal: controller.signal,
        progress: async (done, total, text) => {
          controller.signal.throwIfAborted();
          if (isCurrent()) setState({ running: true, message: text, fraction: total > 0 ? done / total : null, error: null });
          await new Promise((resolve) => setTimeout(resolve, 0));
        },
      });
      if (isCurrent()) {
        setResult(value);
        setState(IDLE);
      }
    } catch (err) {
      if (isCurrent()) setState({ ...IDLE, error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  useEffect(() => () => current.current?.abort(), []);
  return { ...state, result, setResult, run, cancel };
}
