import { describe, expect, it } from 'vitest';
import { loadProgress, saveProgress } from '../src/progress.ts';

const fresh = { language: 'en', mode: 'free', done: [] };

describe('progress', () => {
  it('remembers what was saved', () => {
    let saved: string | null = null;
    const storage = { getItem: () => saved, setItem: (_key: string, value: string) => void (saved = value) };
    expect(loadProgress(storage)).toEqual(fresh);
    saveProgress({ language: 'pl', mode: 'fixed', done: ['pl-cafe'] }, storage);
    expect(loadProgress(storage)).toEqual({ language: 'pl', mode: 'fixed', done: ['pl-cafe'] });
  });

  it('still reads what was saved when the app had a choice of models', () => {
    const old = '{"language":"nl","model":"d1","done":["nl-wat-zie-je"]}';
    expect(loadProgress({ getItem: () => old })).toEqual({ language: 'nl', mode: 'free', done: ['nl-wat-zie-je'] });
  });

  it.each(['{broken', 'null', '[]', '{"language":"fr","mode":"gone","done":"x"}'])('starts fresh from %j', (text) => {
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
