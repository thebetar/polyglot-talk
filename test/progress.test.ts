import { describe, expect, it } from 'vitest';
import { loadProgress, saveProgress } from '../src/progress.ts';

const fresh = { language: 'en', done: [] };

describe('progress', () => {
  it('remembers what was saved', () => {
    let saved: string | null = null;
    const storage = { getItem: () => saved, setItem: (_key: string, value: string) => void (saved = value) };
    expect(loadProgress(storage)).toEqual(fresh);
    saveProgress({ language: 'pl', done: ['pl-cafe'] }, storage);
    expect(loadProgress(storage)).toEqual({ language: 'pl', done: ['pl-cafe'] });
  });

  it.each(['"mode":"fixed"', '"mode":"free"', '"model":"d1"'])('still reads what an older version saved, with %s', (extra) => {
    const old = `{"language":"nl",${extra},"done":["nl-wat-zie-je"]}`;
    expect(loadProgress({ getItem: () => old })).toEqual({ language: 'nl', done: ['nl-wat-zie-je'] });
  });

  it.each(['{broken', 'null', '[]', '{"language":"fr","done":"x"}'])('starts fresh from %j', (text) => {
    expect(loadProgress({ getItem: () => text })).toEqual(fresh);
  });

  it('works when storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    expect(loadProgress({ getItem: blocked })).toEqual(fresh);
    expect(() => saveProgress(loadProgress({ getItem: blocked }), { setItem: blocked })).not.toThrow();
  });
});
