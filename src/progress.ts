// What the app remembers between visits: the chosen language, the kind of
// conversation and the finished conversations. A broken or blocked storage
// never stops the app.

import type { Language } from './types.ts';

const KEY = 'polyglot-talk';

export interface Progress {
  language: Language;
  mode: 'free' | 'fixed'; // what the learner wants; without the writer it is always fixed
  done: string[]; // conversation ids
}

export function loadProgress(storage?: Pick<Storage, 'getItem'>): Progress {
  let saved: Record<string, unknown> = {};

  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(KEY) ?? '{}');

    if (typeof value === 'object' && value !== null) {
      saved = value as Record<string, unknown>;
    }
  } catch {
    // Nothing usable saved: start fresh.
  }

  const { language, mode, done } = saved;

  return {
    language: language === 'en' || language === 'nl' || language === 'pl' ? language : 'en',
    mode: mode === 'fixed' ? 'fixed' : 'free',
    done: Array.isArray(done) ? done.filter((id): id is string => typeof id === 'string') : [],
  };
}

export function saveProgress(progress: Progress, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(KEY, JSON.stringify(progress));
  } catch {
    // Storage is full or blocked; the app works without it.
  }
}
